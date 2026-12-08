import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { compileSession, createRetconServer, resolveDialect, validateCheckpoint, type CuratedCheckpoint } from "../src/index.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURE = join(ROOT, "test", "fixtures", "repo");
const BIN = join(ROOT, "bin", "retcon");
const tmp = (p = "retcon-pipe-") => mkdtempSync(join(tmpdir(), p));

const CP: CuratedCheckpoint = {
  schema_version: 2,
  task: { goal: "Fix rounding in money.js" },
  recommended_thinking: "low",
  files: ["src/money.js", "src/tax.js"],
  baseline_cmd: "true",
  orient_think: "Read money first.",
  closing_anchor: { think: "Loaded.", say: "Context loaded. Next: implement." },
};

const thinkingBlocks = (lines: any[]) =>
  lines.filter((l) => l.type === "message").flatMap((l) => l.message.content ?? []).filter((c: any) => c.type === "thinking");

test("pipeline: compile --stdout emits a valid Pi session JSONL", () => {
  const out = execFileSync(BIN, ["compile", "--cwd", FIXTURE, "--stdout"], {
    input: JSON.stringify(CP),
    encoding: "utf8",
  });
  const lines = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines[0].type, "session");
  const roles = lines.filter((l) => l.type === "message").map((l) => l.message.role);
  assert.equal(roles[0], "user");
  assert.equal(roles.at(-1), "assistant");
  assert.ok(roles.includes("toolResult"));
  assert.ok(thinkingBlocks(lines).length > 0, "deepseek dialect injects thinking");
});

test("pipeline: signed_boundary emits zero thinking and ends on a completed assistant turn", async () => {
  for (const target of [{ dialect: "signed" }, { provider: "anthropic", model: "claude-opus-5-5" }]) {
    const r = await compileSession({ cwd: FIXTURE, checkpoint: CP, target, format: "jsonl" });
    assert.equal(r.dialect, "signed_boundary");
    const lines = r.jsonl!.trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(thinkingBlocks(lines).length, 0);
    const last = lines.filter((l) => l.type === "message").at(-1).message;
    assert.equal(last.role, "assistant");
    assert.equal(last.stopReason, "stop");
    if (target.provider) assert.equal(last.api, "anthropic-messages");
  }
});

test("pipeline: none dialect strips thinking metadata; thinking off resolves to none", async () => {
  assert.equal(resolveDialect({ provider: "commandcode", model: "x", thinking: "off" }).kind, "none");
  const r = await compileSession({ cwd: FIXTURE, checkpoint: CP, target: { dialect: "none" }, format: "jsonl" });
  assert.equal(r.dialect, "none");
  assert.equal(thinkingBlocks(r.jsonl!.trim().split("\n").map((l) => JSON.parse(l))).length, 0);
  assert.ok(!r.jsonl!.includes("thinkingSignature"));
});

test("pipeline: messages emitter writes OpenAI-style chat messages", async () => {
  const outDir = tmp();
  const r = await compileSession({ cwd: FIXTURE, checkpoint: CP, outDir, target: { harness: "messages" }, format: "jsonl" });
  assert.equal(r.harness, "messages");
  assert.equal(r.path, join(outDir, "messages.jsonl"));
  assert.equal(readFileSync(r.path!, "utf8"), r.jsonl);
  const msgs = r.jsonl!.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(msgs[0].role, "user");
  const withCalls = msgs.find((m) => m.tool_calls);
  assert.equal(withCalls.tool_calls[0].type, "function");
  assert.equal(typeof withCalls.tool_calls[0].function.arguments, "string");
  assert.ok(withCalls.reasoning_content);
  const tool = msgs.find((m) => m.role === "tool");
  assert.ok(msgs.some((m) => m.tool_calls?.some((c: any) => c.id === tool.tool_call_id)));
});

test("pipeline: concurrent compiles in different cwds do not interfere", async () => {
  const a = tmp();
  const b = tmp();
  cpSync(FIXTURE, a, { recursive: true });
  cpSync(FIXTURE, b, { recursive: true });
  writeFileSync(join(b, "src", "money.js"), "// changed in b\n");
  const envBefore = JSON.stringify(process.env);
  const cwdBefore = process.cwd();
  const [ra, rb] = await Promise.all([
    compileSession({ cwd: a, checkpoint: CP, format: "jsonl" }),
    compileSession({ cwd: b, checkpoint: CP, format: "jsonl" }),
  ]);
  assert.notEqual(ra.payloadSha256, rb.payloadSha256);
  assert.ok(rb.jsonl!.includes("changed in b"));
  assert.ok(!ra.jsonl!.includes("changed in b"));
  assert.equal(JSON.stringify(process.env), envBefore);
  assert.equal(process.cwd(), cwdBefore);
});

test("pipeline: serve POST /v1/compile returns NDJSON and JSON meta", async () => {
  const server = createRetconServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const nd = await fetch(`${base}/v1/compile`, {
      method: "POST",
      headers: { accept: "application/x-ndjson", "x-retcon-cwd": FIXTURE },
      body: JSON.stringify(CP),
    });
    assert.equal(nd.status, 200);
    assert.match(nd.headers.get("content-type") ?? "", /x-ndjson/);
    const lines = (await nd.text()).trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines[0].type, "session");

    const outDir = tmp();
    const js = await fetch(`${base}/v1/compile`, {
      method: "POST",
      body: JSON.stringify({ cwd: FIXTURE, checkpoint: CP, outDir }),
    });
    const body = await js.json();
    assert.equal(js.status, 200);
    assert.ok(body.fork.startsWith(outDir));
    assert.equal(body.meta.dialect, "plaintext_inject");

    const bad = await fetch(`${base}/v1/compile`, {
      method: "POST",
      body: JSON.stringify({ cwd: FIXTURE, checkpoint: { ...CP, cites: [] } }),
    });
    assert.equal(bad.status, 400);
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
  } finally {
    server.close();
  }
});

test("boundary: src/ is zero-LLM and never imports bench/fixture code", () => {
  const files = readdirSync(join(ROOT, "src"), { recursive: true }).filter((f) => String(f).endsWith(".ts"));
  for (const f of files) {
    const s = readFileSync(join(ROOT, "src", String(f)), "utf8");
    assert.ok(!/from ["'][^"']*(evals|fixture|curate)/.test(s), `${f} imports bench/curate code`);
    assert.ok(!/createAgentSession|ModelRuntime/.test(s), `${f} makes LLM calls`);
  }
});

// ---------- momentum: recall prelude + fork-boundary transitions ----------
const RECALL_CP: CuratedCheckpoint = {
  ...CP,
  task: { goal: "Fix rounding in money.js", targets: ["src/money.js"] },
  verified_invariants: ["Never change the public API of money.js"],
  verified_pitfalls: ["toFixed rounds half-even on some inputs"],
  verification_state: [{ status: "verified", text: "tax.js is unaffected" }],
};
const parse = (jsonl: string) => jsonl.trim().split("\n").map((l) => JSON.parse(l));
const msgsOf = (lines: any[]) => lines.filter((l) => l.type === "message").map((l) => l.message);

test("recall prelude: verbatim goal, recorded remember call (not run), rationale + real reads, ledger", async () => {
  const seen: string[] = [];
  const { piRunner } = await import("../src/executor.ts");
  const real = piRunner(FIXTURE);
  const runner = { execute: (c: any, id: string) => (seen.push(c.args.command ?? c.args.path), real.execute(c, id)) };
  const r = await compileSession({ cwd: FIXTURE, checkpoint: RECALL_CP, prelude: "recall", runner, format: "jsonl" });
  assert.equal(r.prelude, "recall");
  const msgs = msgsOf(parse(r.jsonl!));
  assert.equal(msgs[0].content[0].text, "Fix rounding in money.js");
  const recallCall = msgs[1].content.find((c: any) => c.type === "toolCall");
  assert.match(recallCall.arguments.command, /^remember investigate '.*' --path 'src\/money\.js' --format table$/);
  assert.deepEqual(Object.keys(recallCall.arguments), ["command"]);
  assert.ok(!seen.some((s) => /^remember/.test(s)), "recorded call never reaches the runner");
  const packet = msgs[2].content[0].text;
  assert.match(packet, /^ok \| investigate \| 3 of 3 rows/);
  assert.match(packet, /pitfall \| session \| unverified \| toFixed/);
  assert.match(packet, /verification \| session \| unverified \(recorded verified\)/);
  assert.match(packet, /verify against current source/);
  const orient = msgs[3];
  assert.match(orient.content.find((c: any) => c.type === "text").text, /Packet flags: toFixed.*Leads point at src\/money\.js, src\/tax\.js\./);
  assert.ok(orient.content.some((c: any) => c.type === "toolCall" && c.name === "read"));
  const last = msgs.at(-1);
  assert.equal(last.stopReason, "stop");
  assert.match(last.content.find((c: any) => c.type === "text").text, /Confirmed on disk this session: read src\/money\.js, src\/tax\.js; baseline ok\. Packet items not re-checkable here: 3\./);
  assert.equal(r.turn1Chars, "Fix rounding in money.js".length);
});

test("recall prelude: none keeps the existing plan byte-identical", async () => {
  const a = await compileSession({ cwd: FIXTURE, checkpoint: CP, format: "jsonl" });
  const b = await compileSession({ cwd: FIXTURE, checkpoint: CP, prelude: "none", format: "jsonl" });
  assert.equal(a.turn1Sha256, b.turn1Sha256);
  assert.equal(a.messageCount, b.messageCount);
  assert.equal(a.continuePrompt, "Proceed with the task.");
});

test("prefixThinking off: zero thinking, boundary switch after messages, live dialect kept", async () => {
  const outDir = tmp();
  const r = await compileSession({
    cwd: FIXTURE, checkpoint: CP, outDir, target: { thinking: "low", prefixThinking: "off" },
  });
  assert.equal(r.dialect, "plaintext_inject");
  assert.equal(r.thinking, "low");
  assert.equal(r.prefixThinking, "off");
  assert.match(r.continuePrompt, /^Proceed with the task\.\n\n\[Earlier turns ran without reasoning; reasoning is now on \(low\)\.\]$/);
  const lines = parse(readFileSync(r.fork!, "utf8"));
  assert.equal(thinkingBlocks(lines).length, 0);
  const tl = lines.filter((l) => l.type === "thinking_level_change");
  assert.deepEqual(tl.map((l) => l.thinkingLevel), ["off", "low"]);
  const firstMsg = lines.findIndex((l) => l.type === "message");
  const lastMsg = lines.findLastIndex((l) => l.type === "message");
  assert.ok(lines.indexOf(tl[0]) < firstMsg && lines.indexOf(tl[1]) > lastMsg);
  const ts = lines.slice(1).map((l) => Date.parse(l.timestamp));
  for (let i = 1; i < ts.length; i++) assert.ok(ts[i] >= ts[i - 1], `timestamps monotonic at ${i}`);
  assert.ok(Date.parse(lines[lastMsg + 1].timestamp) > Date.parse(lines[lastMsg].timestamp));
  for (const m of msgsOf(lines).filter((m: any) => m.role === "assistant")) assert.equal(m.thinkingLevel, "off");
});

test("prefix model switch: prefix stamped with scout model; Pi resolves live model + thinking", async () => {
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const outDir = tmp();
  const r = await compileSession({
    cwd: FIXTURE, checkpoint: CP, outDir,
    target: { provider: "commandcode", model: "deepseek-v4.1-flash", thinking: "low", prefixThinking: "off", prefixModel: "deepseek/deepseek-chat" },
  });
  const lines = parse(readFileSync(r.fork!, "utf8"));
  const mc = lines.filter((l) => l.type === "model_change");
  assert.deepEqual(mc.map((l) => l.modelId), ["deepseek/deepseek-chat", "deepseek-v4.1-flash"]);
  for (const m of msgsOf(lines).filter((m: any) => m.role === "assistant")) assert.equal(m.model, "deepseek/deepseek-chat");
  assert.match(r.continuePrompt, /model is now deepseek-v4\.1-flash, reasoning is now on \(low\)/);
  const ctx = SessionManager.open(r.fork!).buildSessionContext();
  assert.deepEqual(ctx.model, { provider: "commandcode", modelId: "deepseek-v4.1-flash" });
  assert.equal(ctx.thinkingLevel, "low");
});

test("cli: --prelude/--prefix-* flags reach the compile result; bad prelude rejected", () => {
  const out = execFileSync(BIN, ["compile", "--cwd", FIXTURE, "--json", "--out-dir", tmp(), "--prelude", "recall", "--prefix-thinking", "off", "--prefix-model", "scout"], {
    input: JSON.stringify(CP), encoding: "utf8",
  });
  const r = JSON.parse(out);
  assert.equal(r.prelude, "recall");
  assert.equal(r.prefixThinking, "off");
  assert.equal(r.prefixModel, "scout");
  assert.throws(() => execFileSync(BIN, ["compile", "--cwd", FIXTURE, "--stdout", "--prelude", "x"], { input: JSON.stringify(CP), stdio: "pipe" }));
});

// --- hybrid B-map / B-primer -------------------------------------------------

/** Repo with one 40 KB monolith and six ~4 KB targets. */
function monolithRepo(): string {
  const dir = tmp("retcon-mono-");
  execFileSync("mkdir", ["-p", join(dir, "src")]);
  const line = (i: number) => `export const v${i} = ${"x".repeat(60)}; // filler line ${i}`;
  writeFileSync(join(dir, "src/big.ts"), Array.from({ length: 500 }, (_, i) => line(i)).join("\n"));
  for (let f = 0; f < 6; f++) {
    writeFileSync(join(dir, `src/t${f}.ts`), Array.from({ length: 50 }, (_, i) => line(i)).join("\n"));
  }
  return dir;
}

const readCalls = (jsonl: string) =>
  jsonl.trim().split("\n").map((l) => JSON.parse(l))
    .filter((l) => l.type === "message" && l.message.role === "assistant")
    .flatMap((l) => l.message.content.filter((c: any) => c.type === "toolCall" && c.name === "read").map((c: any) => c.arguments));

const lastSay = (jsonl: string) => {
  const last = jsonl.trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.type === "message").at(-1).message;
  return { last, text: last.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("") };
};

test("selectFiles: a monolith first in line is downgraded to a header read; all small targets still load", async () => {
  const { selectFiles } = await import("../src/manifest.ts");
  const dir = monolithRepo();
  const files = ["src/big.ts", ...Array.from({ length: 6 }, (_, i) => `src/t${i}.ts`)];
  const r = selectFiles(dir, files);
  assert.deepEqual(r.selected[0], { path: "src/big.ts", offset: 1, limit: 100 });
  assert.deepEqual(r.downgraded, ["src/big.ts"]);
  assert.equal(r.selected.length, 7);
  assert.deepEqual(r.omitted, []);
  assert.ok(r.bytes < 48_000);
});

test("selectFiles: binary artifacts (by extension or NUL probe) are omitted, text files load", async () => {
  const { selectFiles } = await import("../src/manifest.ts");
  const dir = monolithRepo();
  writeFileSync(join(dir, "mesh.glb"), "glTF");
  writeFileSync(join(dir, "blob.dat"), Buffer.from([0x41, 0x00, 0x42]));
  const r = selectFiles(dir, ["mesh.glb", "blob.dat", "src/t0.ts"]);
  assert.deepEqual(r.selected.map((f) => (typeof f === "string" ? f : f.path)), ["src/t0.ts"]);
  assert.deepEqual(r.omitted.sort(), ["blob.dat", "mesh.glb"]);
});

test("selectFiles: explicit slices of one file each charge only their own bytes", async () => {
  const { selectFiles } = await import("../src/manifest.ts");
  const dir = monolithRepo();
  const r = selectFiles(dir, [
    { path: "src/big.ts", offset: 10, limit: 20, symbols: ["v10"] },
    { path: "src/big.ts", offset: 300, limit: 20 },
    { path: "src/big.ts", offset: 10, limit: 20 },
  ]);
  assert.equal(r.selected.length, 2);
  assert.deepEqual(r.downgraded, []);
  assert.ok(r.bytes > 0 && r.bytes < 4_000, String(r.bytes));
});

test("compile: slices become offset/limit reads; repo_map adds git ls-files + symbol map; legacy closing stays verbatim", async () => {
  const dir = monolithRepo();
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=t", "add", "."], { cwd: dir });
  execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=t", "commit", "-qm", "init"], { cwd: dir });
  const cp: CuratedCheckpoint = {
    ...CP,
    baseline_cmd: undefined,
    files: ["src/t0.ts", { path: "src/big.ts", offset: 100, limit: 30 }, "src/missing.ts"],
    repo_map: { tree_paths: ["src"], symbols: ["src/big.ts: v100(101-101)"] },
  };
  const r = await compileSession({ cwd: dir, checkpoint: cp, format: "jsonl" });
  assert.deepEqual(r.files, ["src/t0.ts", "src/big.ts"]);
  assert.deepEqual(r.fileSlices[1], { path: "src/big.ts", offset: 100, limit: 30 });
  assert.deepEqual(r.omitted, ["src/missing.ts"]);
  assert.deepEqual(readCalls(r.jsonl!), [{ path: "src/t0.ts" }, { path: "src/big.ts", offset: 100, limit: 30 }]);
  assert.match(r.jsonl!, /git ls-files -- 'src' \| head -n 120/);
  assert.match(r.jsonl!, /src\/t0\.ts/); // ls-files actually ran
  const { text } = lastSay(r.jsonl!);
  assert.match(text, /^Context loaded\. Next: implement\./);
  assert.match(text, /Symbol map \(line ranges\):\n- src\/big\.ts: v100\(101-101\)/);

  const legacy = await compileSession({ cwd: FIXTURE, checkpoint: CP, format: "jsonl" });
  assert.equal(lastSay(legacy.jsonl!).text, CP.closing_anchor.say);
  assert.equal(legacy.hasPrimer, false);
  assert.deepEqual(legacy.warnings, []);
});

test("compile: downgraded monolith is noted in the closing turn", async () => {
  const dir = monolithRepo();
  const r = await compileSession({ cwd: dir, checkpoint: { ...CP, baseline_cmd: undefined, files: ["src/big.ts"] }, format: "jsonl" });
  assert.deepEqual(r.downgraded, ["src/big.ts"]);
  assert.match(lastSay(r.jsonl!).text, /Only the first lines of src\/big\.ts are loaded/);
});

test("primer: rendered own-voice in the closing turn; concise thinking on deepseek, stripped on signed", async () => {
  const cp: CuratedCheckpoint = {
    ...CP,
    closing_anchor: { say: "Context loaded." },
    primer: {
      diagnosis: ["roundCents uses toFixed on floats."],
      decisions: ["Round on integer cents."],
      dead_ends: ["Number.EPSILON nudge"],
      edit_plan: [{ path: "src/money.js", change: "round via Math.round" }, { path: "test/money.test.js", change: "add 1.005 case" }],
    },
  };
  const ds = await compileSession({ cwd: FIXTURE, checkpoint: cp, format: "jsonl" });
  assert.equal(ds.hasPrimer, true);
  const { last, text } = lastSay(ds.jsonl!);
  assert.match(text, /Diagnosis:\n- roundCents/);
  assert.match(text, /Settled choices:\n- Round on integer cents\./);
  assert.match(text, /Ruled out:\n- Number\.EPSILON nudge/);
  assert.match(text, /Edit sequence:\n1\. `src\/money\.js`: round via Math\.round\n2\. `test\/money\.test\.js`/);
  const think = last.content.find((c: any) => c.type === "thinking")?.thinking ?? "";
  assert.match(think, /Starting edits: src\/money\.js, test\/money\.test\.js/);

  const signed = await compileSession({ cwd: FIXTURE, checkpoint: cp, target: { dialect: "signed" }, format: "jsonl" });
  const s = lastSay(signed.jsonl!);
  assert.equal(s.last.stopReason, "stop");
  assert.equal(s.last.content.filter((c: any) => c.type === "thinking").length, 0);
  assert.match(s.text, /Edit sequence:/);
});

test("primer: unverified causes render as hypotheses, never as diagnosis", async () => {
  const cp: CuratedCheckpoint = {
    ...CP,
    closing_anchor: { say: "Context loaded." },
    primer: {
      diagnosis: [],
      hypotheses: ["roundCents may use toFixed on floats."],
      edit_plan: [{ path: "src/money.js", change: "round via Math.round" }],
    },
  };
  assert.doesNotThrow(() => validateCheckpoint(cp));
  const ds = await compileSession({ cwd: FIXTURE, checkpoint: cp, format: "jsonl" });
  const { last, text } = lastSay(ds.jsonl!);
  assert.doesNotMatch(text, /Diagnosis:/);
  assert.match(text, /Hypotheses \(not yet confirmed[^\n]*\n- roundCents may/);
  const think = last.content.find((c: any) => c.type === "thinking")?.thinking ?? "";
  assert.match(think, /still hypotheses/);
  assert.throws(() => validateCheckpoint({ ...cp, primer: { diagnosis: [], edit_plan: [] } }), /primer\.diagnosis/);
});

test("prefixThinking off on a plaintext_inject dialect warns", async () => {
  const r = await compileSession({ cwd: FIXTURE, checkpoint: CP, target: { prefixThinking: "off" }, format: "jsonl" });
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /prefixThinking=off/);
});
