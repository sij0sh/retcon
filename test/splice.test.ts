import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { approxTokens } from "../src/prune.ts";
import {
  compileSession,
  compileSteps,
  editedPaths,
  hasOrphanedToolResult,
  lastThought,
  pairIntegrity,
  prepareTail,
  rebaseMessages,
  refreshTailReads,
  tailRounds,
  type CuratedCheckpoint,
  type Msg,
  type RetconPlugin,
} from "../src/index.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURE = join(ROOT, "test", "fixtures", "repo");
const tmp = (p = "retcon-splice-") => mkdtempSync(join(tmpdir(), p));
const USAGE = {
  input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const CP: CuratedCheckpoint = {
  schema_version: 2,
  task: { goal: "Fix rounding in money.js" },
  recommended_thinking: "low",
  files: ["src/money.js", "src/tax.js"],
  closing_anchor: { say: "Context loaded." },
};

let n = 0;
const call = (name: string, args: any, isError = false, think?: string): Msg[] => {
  const id = `call_${++n}`;
  return [
    {
      role: "assistant",
      content: [
        ...(think ? [{ type: "thinking", thinking: think, thinkingSignature: "sig" }] : []),
        { type: "toolCall", id, name, arguments: args },
      ],
      stopReason: "toolUse",
      usage: USAGE,
      timestamp: 1000 * n,
    },
    { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "ok" }], isError, timestamp: 1000 * n + 1 },
  ];
};
const user = (text: string): Msg => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
const done = (text: string, think?: string): Msg => ({
  role: "assistant",
  content: [...(think ? [{ type: "thinking", thinking: think, thinkingSignature: "sig" }] : []), { type: "text", text }],
  stopReason: "stop",
  usage: USAGE,
  timestamp: 99_000,
});

const TAIL: Msg[] = [
  user("old round"),
  done("old"),
  user("make tax round half-even"),
  ...call("read", { path: "src/tax.js" }, false, "Look at tax first."),
  ...call("edit", { path: "src/tax.js", edits: [] }),
  ...call("bash", { command: "npm test" }, true),
  ...call("bash", { command: "npm test" }),
  done("Done: tax rounds half-even.", "Tests pass now."),
];

test("splice: pair integrity flags orphans and dangling calls", () => {
  const orphan: Msg = { role: "toolResult", toolCallId: "nope", content: [] };
  assert.ok(hasOrphanedToolResult([user("x"), orphan]));
  const dangling = call("read", { path: "a" })[0];
  assert.deepEqual(pairIntegrity([dangling]).danglingCalls, [dangling.content[0].id]);
});

test("splice: tailRounds/lastThought/editedPaths", () => {
  assert.equal(tailRounds(TAIL, 1)[0].content[0].text, "make tax round half-even");
  assert.equal(lastThought(TAIL), "Tests pass now.");
  assert.deepEqual(editedPaths(TAIL), ["src/tax.js"]);
});

test("splice: plaintext keeps real thinking; signed strips thinking + signatures; errored retry pruned", () => {
  const raw = tailRounds(TAIL, 1);
  const ds = prepareTail(raw, { dialect: "plaintext_inject" });
  assert.equal(ds.report.pruned, 1, "errored npm test dropped");
  assert.ok(JSON.stringify(ds.messages).includes("Look at tax first."));
  const sg = prepareTail(raw, { dialect: "signed_boundary" });
  assert.ok(!JSON.stringify(sg.messages).includes("thinking"));
  assert.ok(!JSON.stringify(sg.messages).includes("sig"));
  assert.equal(sg.messages.at(-1)!.stopReason, "stop");
  assert.ok(sg.messages.some((m) => m.content?.some?.((c: Msg) => c.name === "edit")), "edits never pruned");
});

test("splice: incomplete trailing round is trimmed to the last completed assistant turn", () => {
  const raw = [...tailRounds(TAIL, 1), user("next"), ...call("read", { path: "x" }).slice(0, 1)];
  const r = prepareTail(raw, { dialect: "plaintext_inject" });
  assert.equal(r.messages.at(-1)!.stopReason, "stop");
  assert.equal(pairIntegrity(r.messages).danglingCalls.length, 0);
});

test("splice: synthetic closing turn is a Pi-valid assistant message", () => {
  const raw = [...tailRounds(TAIL, 1), ...call("read", { path: "src/money.js" })];
  const identity = { api: "openai-completions", provider: "commandcode", model: "deepseek/deepseek-v4.1-flash" };
  const closing = prepareTail(raw, { dialect: "plaintext_inject", closingIdentity: identity }).messages.at(-1)!;
  assert.equal(closing.content.at(-1).text, "Continuing.");
  assert.equal(closing.api, identity.api);
  assert.equal(closing.provider, identity.provider);
  assert.equal(closing.model, identity.model);
  assert.deepEqual(closing.usage, {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  });
  // Pi requires usage even when the caller does not supply an identity.
  assert.ok(prepareTail(raw, { dialect: "none" }).messages.at(-1)!.usage);
});

test("splice: replayed assistant turns get zero usage + backfilled identity; resetUsage:false keeps parent usage", () => {
  const raw = [...tailRounds(TAIL, 1)];
  const identity = { api: "openai-completions", provider: "commandcode", model: "m" };
  const out = prepareTail(raw, { dialect: "plaintext_inject", closingIdentity: identity }).messages.filter((m) => m.role === "assistant");
  assert.ok(out.length > 1);
  for (const m of out) {
    assert.equal(m.usage.totalTokens, 0);
    assert.equal(m.usage.input, 0);
    assert.equal(m.provider, identity.provider);
  }
  const kept = prepareTail(raw, { dialect: "plaintext_inject", resetUsage: false }).messages.filter((m) => m.role === "assistant");
  for (const m of kept) assert.deepEqual(m.usage, USAGE);
  // Existing identity is never overwritten.
  const own = prepareTail([user("q"), { ...done("a"), provider: "orig" }], { dialect: "none", closingIdentity: identity }).messages.at(-1)!;
  assert.equal(own.provider, "orig");
  assert.equal(own.model, identity.model);
});

test("splice: rebaseMessages is monotonic, after the prefix, never in the future", () => {
  const now = Date.now();
  const out = rebaseMessages(TAIL, now - 5000, now);
  assert.ok(out[0].timestamp > now - 5000);
  assert.ok(out.at(-1)!.timestamp <= now);
  for (let i = 1; i < out.length; i++) assert.ok(out[i].timestamp > out[i - 1].timestamp);
});

test("compileSession: tail spliced after prefix, tail-edited files not pre-read, parentSession relinked, plugin hooks run", async () => {
  const outDir = tmp();
  const seen: string[] = [];
  const plugin: RetconPlugin = {
    name: "probe",
    checkpoint: (cp) => (seen.push("checkpoint"), { ...cp, verified_invariants: ["Keep API stable."] }),
    steps: (s) => (seen.push("steps"), s),
    messages: (m) => (seen.push("messages"), m),
  };
  const r = await compileSession({
    cwd: FIXTURE,
    checkpoint: CP,
    outDir,
    tail: tailRounds(TAIL, 1),
    parentSession: "/tmp/parent.jsonl",
    plugins: [plugin],
  });
  assert.deepEqual(seen, ["checkpoint", "steps", "messages"]);
  assert.deepEqual(r.tailEdited, ["src/tax.js"]);
  assert.deepEqual(r.files, ["src/money.js"]);
  assert.ok(r.tailMessages > 0);
  const lines = readFileSync(r.fork!, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines[0].parentSession, "/tmp/parent.jsonl");
  const msgs = lines.filter((l) => l.type === "message").map((l) => l.message);
  assert.ok(msgs[0].content[0].text.includes("Keep API stable."));
  assert.equal(msgs.at(-1).content.at(-1).text, "Done: tax rounds half-even.");
  for (let i = 1; i < msgs.length; i++) assert.ok(msgs[i].timestamp > msgs[i - 1].timestamp);
  assert.ok(readdirSync(join(outDir, "sessions", "fork")).length === 1);
});

test("compileSession: emitted fork carries usage on every assistant message", async () => {
  const outDir = tmp();
  const r = await compileSession({
    cwd: FIXTURE,
    checkpoint: CP,
    outDir,
    tail: [...tailRounds(TAIL, 1), ...call("read", { path: "src/money.js" })],
  });
  const msgs = readFileSync(r.fork!, "utf8").trim().split("\n")
    .map((l) => JSON.parse(l))
    .filter((l) => l.type === "message")
    .map((l) => l.message);
  const assistants = msgs.filter((m) => m.role === "assistant");
  for (const m of assistants) assert.ok(m.usage, "every assistant message carries usage");
  const closing = assistants.at(-1);
  assert.equal(closing.content.at(-1).text, "Continuing.");
  assert.equal(closing.api, "openai-completions");
  assert.equal(closing.provider, "commandcode");
  assert.equal(closing.model, "deepseek/deepseek-v4.1-flash");
  assert.equal(closing.usage.totalTokens, 0);
});

test("splice: plaintext normalizes thinkingSignature and strips foreign redacted_thinking", () => {
  const raw: Msg[] = [
    user("check"),
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "real thought", thinkingSignature: "foreign_sig" },
        { type: "redacted_thinking", data: "opaque" },
        { type: "text", text: "answer" },
      ],
      stopReason: "stop",
      timestamp: 100,
    },
  ];
  const r = prepareTail(raw, { dialect: "plaintext_inject" });
  assert.equal(r.report.strippedThinking, 1);
  const content = r.messages[1].content;
  assert.equal(content.length, 2);
  assert.equal(content[0].thinkingSignature, "reasoning_content");
  assert.equal(content[0].thinking, "real thought");
});

test("splice: maxTailTokens drops oldest complete rounds while keeping final round", () => {
  const r = prepareTail(TAIL, { dialect: "plaintext_inject", maxTailTokens: 190 });
  assert.equal(r.messages[0].content[0].text, "make tax round half-even");
  assert.equal(r.messages.at(-1)!.content.at(-1).text, "Done: tax rounds half-even.");
});

test("splice: single-round overflow bridges to the fitting tail steps or drops to empty", () => {
  const bridged = prepareTail(TAIL, { dialect: "plaintext_inject", maxTailTokens: 80 });
  const opening = bridged.messages[0].content[0].text as string;
  assert.ok(opening.startsWith("make tax round half-even"), "opening human ask survives the cut");
  assert.match(opening, /\[Earlier 3 step\(s\) in this round were trimmed/);
  assert.ok(approxTokens(bridged.messages) <= 80, "bridge counted inside the budget");
  assert.equal(bridged.messages.at(-1)!.content.at(-1).text, "Done: tax rounds half-even.");
  const empty = prepareTail(TAIL, { dialect: "plaintext_inject", maxTailTokens: 45 });
  assert.deepEqual(empty.messages, []);
});

test("splice: refreshTailReads refreshes unedited reads and skips reads before a tail edit", async () => {
  const raw: Msg[] = [
    user("check both"),
    ...call("read", { path: "src/money.js" }),
    ...call("read", { path: "src/tax.js" }),
    ...call("edit", { path: "src/tax.js", edits: [] }),
    done("done"),
  ];
  const refreshedPaths: string[] = [];
  const res = await refreshTailReads(raw, {
    cwd: FIXTURE,
    runner: {
      async execute(c) {
        refreshedPaths.push((c.args as { path: string }).path);
        return { content: [{ type: "text", text: "FRESH" }], isError: false };
      },
    },
  });
  assert.deepEqual(refreshedPaths, ["src/money.js"]);
  assert.deepEqual(res.changed, ["src/money.js"]);
  const moneyResult = res.messages.find((m) => m.role === "toolResult" && m.toolCallId === raw[1].content[0].id);
  const taxResult = res.messages.find((m) => m.role === "toolResult" && m.toolCallId === raw[3].content[0].id);
  assert.equal(moneyResult?.content[0].text, "FRESH");
  assert.equal(taxResult?.content[0].text, "ok");
});

test("ir: compileSteps includeGitDiff adds bounded diff excluding tail-edited paths", () => {
  const steps = compileSteps(
    CP,
    { repo: true, head: "abcdef1234", branch: "main", dirty: true },
    "low",
    { includeGitDiff: { maxBytes: 4096 }, excludeDiffPaths: ["src/tax.js"] },
  );
  const orient = steps[1] as { calls?: Array<{ tool: string; args: { command?: string } }> };
  const diffCall = orient.calls?.find((c) => c.tool === "bash" && c.args.command?.includes("git diff"));
  assert.ok(diffCall, "expected git diff bash call");
  assert.ok(diffCall.args.command!.includes(":(exclude)src/tax.js"));
  assert.ok(diffCall.args.command!.includes("head -c 4096"));
});

test("purity: core has zero references to pi-splice/pi-ledger and no pi extension manifest", () => {
  const files = (readdirSync(join(ROOT, "src"), { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
  for (const f of files) {
    const src = readFileSync(join(ROOT, "src", f), "utf8");
    assert.ok(!/pi-splice|pi-ledger/.test(src), `${f} references pi-splice or pi-ledger`);
    const imports = [...src.matchAll(/from "(\.[^"]+)"/g)].map((m) => m[1]);
    assert.ok(!imports.some((i) => /(^|\/)plugins\//.test(i)), `${f} imports a plugin`);
  }
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.pi, undefined, "retcon package.json must not declare a pi extension");
  assert.ok(!/pi-splice|pi-ledger/.test(JSON.stringify(pkg)), "package.json must not reference pi-splice or pi-ledger");
});
