import { SessionManager } from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { compileSession, createRetconServer, resolveDialect, selectFiles, validateCheckpoint, type CuratedCheckpoint } from "../src/index.ts";
import { FIXTURE, ROOT, messagesOf, parseJsonl, tmpDir } from "./helpers.ts";

const BIN = join(ROOT, "bin", "retcon");
const tmp = (p = "retcon-pipe-") => tmpDir(p);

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
  const out = execFileSync(
    BIN,
    ["compile", "--cwd", FIXTURE, "--provider", "commandcode", "--model", "deepseek/deepseek-v4.1-flash", "--stdout"],
    {
      input: JSON.stringify(CP),
      encoding: "utf8",
    },
  );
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

test("pipeline: session_info title is goal line 1; title:false omits it", async () => {
  const goal = "Fix rounding\nApproach: keep simple\nAlready done: tests";
  const names = (jsonl: string) => parseJsonl(jsonl).filter((l: any) => l.type === "session_info").map((l: any) => l.name);
  const r = await compileSession({ cwd: FIXTURE, checkpoint: { ...CP, task: { goal } }, format: "jsonl" });
  assert.deepEqual(names(r.jsonl!), ["Fix rounding"]);
  const off = await compileSession({ cwd: FIXTURE, checkpoint: { ...CP, task: { goal } }, format: "jsonl", title: false });
  assert.deepEqual(names(off.jsonl!), []);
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
      headers: { accept: "application/x-ndjson" },
      body: JSON.stringify({ cwd: FIXTURE, checkpoint: CP }),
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
    // ContextPacket body (graph kernels): adapter runs server-side; recorded baseline replayed, never run.
    const ctx = await fetch(`${base}/v1/compile`, {
      method: "POST",
      headers: { accept: "application/x-ndjson" },
      body: JSON.stringify({
        cwd: FIXTURE,
        context: { goal: "Fix rounding", files: ["src/money.js"], baseline_recorded: { command: "npm test", content: "not ok 1", exitCode: 1 } },
        contextOptions: { maxReadBytes: 8_000 },
      }),
    });
    assert.equal(ctx.status, 200);
    const ctxMsgs = messagesOf(parseJsonl(await ctx.text()));
    assert.ok(ctxMsgs.some((m) => m.role === "toolResult" && m.isError && m.content[0].text === "not ok 1"));
    for (const body of [{ cwd: FIXTURE, checkpoint: CP, context: { goal: "x" } }, { cwd: FIXTURE }, { cwd: FIXTURE, checkpoint: CP, contextOptions: {} }]) {
      const r = await fetch(`${base}/v1/compile`, { method: "POST", body: JSON.stringify(body) });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    // Raw checkpoint bodies (former x-retcon-* header path) are rejected: JSON envelope only.
    const raw = await fetch(`${base}/v1/compile`, { method: "POST", headers: { "x-retcon-cwd": FIXTURE }, body: JSON.stringify(CP) });
    assert.equal(raw.status, 400);
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
  } finally {
    server.close();
  }
});

test("boundary: src/ is zero-LLM, imports no bench/fixture/plugin code, and package.json declares no pi extension", () => {
  const files = readdirSync(join(ROOT, "src"), { recursive: true }).filter((f) => String(f).endsWith(".ts"));
  for (const f of files) {
    const s = readFileSync(join(ROOT, "src", String(f)), "utf8");
    assert.ok(!/from ["'][^"']*(evals|fixture|curate)/.test(s), `${f} imports bench/curate code`);
    assert.ok(!/createAgentSession|ModelRuntime/.test(s), `${f} makes LLM calls`);
    assert.ok(!/pi-splice|pi-ledger/.test(s), `${f} references pi-splice or pi-ledger`);
    const imports = [...s.matchAll(/from "(\.[^"]+)"/g)].map((m) => m[1]);
    assert.ok(!imports.some((i) => /(^|\/)plugins\//.test(i)), `${f} imports a plugin`);
  }
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.pi, undefined, "retcon package.json must not declare a pi extension");
  assert.ok(!/pi-splice|pi-ledger/.test(JSON.stringify(pkg)), "package.json must not reference pi-splice or pi-ledger");
});

// ---------- momentum: fork-boundary transitions ----------
const parse = parseJsonl;
const msgsOf = messagesOf;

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
  for (const m of msgsOf(lines).filter((m: any) => m.role === "assistant")) assert.equal(m.thinkingLevel, "off");
});

test("prefix model switch: prefix stamped with scout model; Pi resolves live model + thinking", async () => {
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

// --- hybrid B-map / B-primer -------------------------------------------------

/** Repo with one 40 KB monolith and six ~4 KB targets. */
function monolithRepo(): string {
  const dir = tmpDir("retcon-mono-");
  mkdirSync(join(dir, "src"), { recursive: true });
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

test("selectFiles: monolith downgrade, binary omission, slice charging, whole-target promotion, tiny budget, downgrade noted in closing", async () => {
  const dir = monolithRepo();
  {
    const files = ["src/big.ts", ...Array.from({ length: 6 }, (_, i) => `src/t${i}.ts`)];
    const r = selectFiles(dir, files);
    assert.deepEqual(r.selected[0], { path: "src/big.ts", offset: 1, limit: 100 });
    assert.deepEqual(r.downgraded, ["src/big.ts"]);
    assert.equal(r.selected.length, 7);
    assert.deepEqual(r.omitted, []);
    assert.ok(r.bytes < 48_000);
  }
  {
    writeFileSync(join(dir, "mesh.glb"), "glTF");
    writeFileSync(join(dir, "blob.dat"), Buffer.from([0x41, 0x00, 0x42]));
    const r = selectFiles(dir, ["mesh.glb", "blob.dat", "src/t0.ts"]);
    assert.deepEqual(r.selected.map((f) => (typeof f === "string" ? f : f.path)), ["src/t0.ts"]);
    assert.deepEqual(r.omitted.sort(), ["blob.dat", "mesh.glb"]);
  }
  {
    const r = selectFiles(dir, [
      { path: "src/big.ts", offset: 10, limit: 20, symbols: ["v10"] },
      { path: "src/big.ts", offset: 300, limit: 20 },
      { path: "src/big.ts", offset: 10, limit: 20 },
    ]);
    assert.equal(r.selected.length, 2);
    assert.deepEqual(r.downgraded, []);
    assert.ok(r.bytes > 0 && r.bytes < 4_000, String(r.bytes));
  }
  {
    const r = selectFiles(
      dir,
      [
        { path: "src/t0.ts", offset: 5, limit: 10 },
        { path: "src/t0.ts", offset: 25, limit: 10 },
        { path: "src/big.ts", offset: 100, limit: 20 },
      ],
      48_000,
      16_000,
      { wholeTargets: ["src/t0.ts", "src/big.ts"] },
    );
    assert.deepEqual(r.selected, [{ path: "src/t0.ts" }, { path: "src/big.ts", offset: 100, limit: 20 }]);
    assert.deepEqual(r.downgraded, []);
  }
  {
    const { selected, omitted, bytes } = selectFiles(
      FIXTURE,
      ["src/discounts.js", "src/discounts.js", "src/cache.js", "src/nonexistent.js", "src/invoice.js"],
      10, // tiny budget: first 2 existing files must still be kept, others omitted
    );
    assert.deepEqual(selected, [{ path: "src/discounts.js" }, { path: "src/cache.js" }]);
    assert.ok(omitted.includes("src/nonexistent.js"));
    assert.ok(omitted.includes("src/invoice.js"));
    assert.ok(bytes > 0);
  }
  {
    const r = await compileSession({ cwd: dir, checkpoint: { ...CP, baseline_cmd: undefined, files: ["src/big.ts"] }, format: "jsonl" });
    assert.deepEqual(r.downgraded, ["src/big.ts"]);
    assert.match(lastSay(r.jsonl!).text, /Only the first lines of src\/big\.ts are loaded/);
  }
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

test("primer: rendered own-voice in the closing turn; unverified causes render as hypotheses, never as diagnosis", async () => {
  {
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
  }
  {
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
  }
});

test("compile: post-budget closing manifest lists whole/sliced/omitted files and deduplicates whole files from repo_map", async () => {
  const dir = monolithRepo();
  const cp: CuratedCheckpoint = {
    ...CP,
    baseline_cmd: undefined,
    files: ["src/t0.ts", "src/t1.ts", { path: "src/big.ts", offset: 100, limit: 30 }, "src/missing.ts"],
    repo_map: {
      symbols: [
        "src/t0.ts: v0(1-1)",
        "src/big.ts: v100(101-101)",
        "src/t5.ts: v5(1-1)",
      ],
    },
  };
  const r = await compileSession({ cwd: dir, checkpoint: cp, format: "jsonl" });
  const { text } = lastSay(r.jsonl!);
  assert.match(text, /Already read in full above \(no need to re-read unless modified\): src\/t0\.ts, src\/t1\.ts\./);
  assert.match(text, /Already read as partial slices above: src\/big\.ts \(L100-129\)\./);
  assert.match(text, /Not loaded above \(read if needed\): src\/missing\.ts\./);
  // Whole-loaded src/t0.ts is pruned from Symbol map; sliced src/big.ts and unloaded src/t5.ts remain.
  assert.doesNotMatch(text, /- src\/t0\.ts:/);
  assert.match(text, /- src\/big\.ts: v100\(101-101\)/);
  assert.match(text, /- src\/t5\.ts: v5\(1-1\)/);
});

test("baseline_recorded: Turn 3 replays verbatim (runner never runs it), isError from exitCode, thinking kept", async () => {
  const ran: string[] = [];
  const runner = {
    execute: async (c: { tool: string; args: Record<string, unknown> }) => {
      ran.push(String(c.args.command ?? c.args.path));
      return { content: [{ type: "text" as const, text: "live" }], isError: false };
    },
  };
  const { baseline_cmd: _cmd, ...base } = CP;
  const turn3 = async (recorded: NonNullable<CuratedCheckpoint["baseline_recorded"]>, thinking: "low" | "off" = "low") => {
    const r = await compileSession({ cwd: FIXTURE, checkpoint: { ...base, baseline_recorded: recorded }, format: "jsonl", runner, target: { thinking } });
    const msgs = messagesOf(parseJsonl(r.jsonl ?? ""));
    const i = msgs.findIndex((m) => m.role === "assistant" && m.content.some((c: any) => c.type === "toolCall" && c.arguments.command === recorded.command));
    return { call: msgs[i], result: msgs[i + 1] };
  };
  const red = await turn3({ command: "npm test", content: "not ok 1 - rounds", exitCode: 1 });
  assert.deepEqual([red.result.role, red.result.isError, red.result.content[0].text], ["toolResult", true, "not ok 1 - rounds"]);
  assert.ok(red.call.content.some((c: any) => c.type === "thinking" && /baseline/.test(c.thinking)), "Turn 3 keeps brief thinking (DeepSeek/Kimi)");
  assert.equal((await turn3({ command: "npm test", content: "ok", exitCode: 1, isError: false })).result.isError, false);
  assert.equal((await turn3({ command: "npm test", content: "ok" })).result.isError, false);
  const off = await turn3({ command: "npm test", content: "ok" }, "off");
  assert.equal(off.call.content.some((c: any) => c.type === "thinking"), false);
  assert.equal(ran.includes("npm test"), false, "recorded baseline never reaches the runner");
  await assert.rejects(
    compileSession({ cwd: FIXTURE, checkpoint: { ...CP, baseline_recorded: { command: "npm test", content: "ok" } }, format: "jsonl", runner }),
    /specify either baseline_cmd or baseline_recorded/,
  );
});
