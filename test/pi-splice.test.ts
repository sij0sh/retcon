import { SessionManager } from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import {
  discoverLineage,
  readSession,
  reduceLedger,
  spliceFork,
  toRetconThinking,
  type LedgerDelta,
  type LedgerEvent,
} from "../src/plugins/pi-splice/index.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURE = join(ROOT, "test", "fixtures", "repo");

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-splice-repo-"));
  cpSync(FIXTURE, dir, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
  git("init", "-q");
  git("-c", "user.email=t@t", "-c", "user.name=t", "add", ".");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
  return dir;
}

let n = 0;
const ts = () => Date.now() - 600_000 + ++n * 1000;
const U = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: ts() });
const A = (content: any[], stopReason = "stop") => ({
  role: "assistant", content, stopReason, timestamp: ts(),
  api: "openai-completions", provider: "deepseek", model: "deepseek-v4", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});
function round(sm: SessionManager, ask: string, tool?: { name: string; args: any }, think?: string): string {
  sm.appendMessage(U(ask) as any);
  if (tool) {
    const id = `call_${++n}`;
    sm.appendMessage(A([...(think ? [{ type: "thinking", thinking: think }] : []), { type: "toolCall", id, name: tool.name, arguments: tool.args }], "toolUse") as any);
    sm.appendMessage({ role: "toolResult", toolCallId: id, toolName: tool.name, content: [{ type: "text", text: "ok" }], isError: false, timestamp: ts() } as any);
  }
  return sm.appendMessage(A([{ type: "text", text: `done: ${ask}` }]) as any);
}
const delta = (d: Omit<LedgerDelta, "v">): LedgerDelta => ({ v: 1, ...d });
const msgs = (file: string) => readSession(file).branch.filter((e) => e.type === "message").map((e) => e.message);
const turn1 = (file: string) => msgs(file)[0].content[0].text as string;

test("ledger: ids, supersede via new:i, guardrails, unknown ids rejected", () => {
  const ev = (data: LedgerDelta, i: number): LedgerEvent => ({ session: "s", entryId: `e${i}`, timestamp: "", data });
  const s = reduceLedger([
    ev(delta({ coverage_end_id: "m1", add: [
      { kind: "invariant", text: "Keep money() signature." },
      { kind: "decision", text: "Use floats." },
      { kind: "pitfall", text: "fx cache is stale", paths: ["src/fx.js"] },
    ] }), 1),
    ev(delta({ coverage_end_id: "m2", add: [{ kind: "decision", text: "Use integer cents." }], transitions: [
      { op: "supersede", id: "D1", by: "new:0" },
      { op: "supersede", id: "I1" },
      { op: "resolve", id: "Z9" },
      { op: "resolve", id: "P1", evidence: "tests pass" },
    ] }), 2),
  ]);
  assert.deepEqual(s.items.map((i) => `${i.id}:${i.status}`), ["I1:active", "D1:superseded", "P1:resolved", "D2:active"]);
  assert.equal(s.items[1].supersededBy, "D2");
  assert.deepEqual(s.rejected.map((r) => r.transition.id), ["I1", "Z9"]);
  assert.deepEqual(s.coverage, { session: "s", end_id: "m2" });
});

test("extension: Pi thinking levels map onto retcon's", () => {
  assert.deepEqual(["off", "minimal", "medium", "xhigh"].map(toRetconThinking), ["off", "low", "high", "max"]);
});

test("spliceFork: S1 → S2 → S3 with ledger fold, verbatim tail, marker, and dormant reactivation", async () => {
  const cwd = repo();
  const sessions = mkdtempSync(join(tmpdir(), "pi-splice-sessions-"));
  const s1 = SessionManager.create(cwd, sessions);
  round(s1, "Try fx caching", { name: "read", args: { path: "src/fx.js" } });
  const m1 = round(s1, "Fix invoice rounding", { name: "read", args: { path: "src/invoice.js" } });
  s1.appendCustomEntry("pi-ledger", delta({ coverage_end_id: m1, rolling_state: { goal: "Fix invoice rounding", next_step: "patch money.js" }, key_files: ["src/invoice.js"], add: [
    { kind: "invariant", text: "Never change the money() signature." },
    { kind: "decision", text: "Round with Math.round on floats." },
    { kind: "pitfall", text: "fx.js caches rates across tests.", paths: ["src/fx.js"] },
    { kind: "dead_end", text: "Caching in cache.js breaks invoice totals.", paths: ["src/cache.js"] },
  ] }));
  const m2 = round(s1, "No floats, use integer cents");
  s1.appendCustomEntry("pi-ledger", delta({ coverage_end_id: m2, has_user_message: true, add: [{ kind: "decision", text: "Use integer cents everywhere." }], transitions: [
    { op: "supersede", id: "D1", by: "new:0" }, { op: "resolve", id: "P1" },
  ], rolling_state: { goal: "Fix invoice rounding with integer cents", next_step: "patch money.js" } }));
  round(s1, "Check the docs", { name: "read", args: { path: "docs/ARCHITECTURE.md" } });
  round(s1, "Patch money", { name: "edit", args: { path: "src/money.js", edits: [] } }, "money.js needs cents.");
  round(s1, "Run tests", { name: "bash", args: { command: "true" } });
  const p1 = s1.getSessionFile()!;

  const r2 = await spliceFork({ sessionFile: p1 });
  assert.equal(dirname(r2.fork), sessions);
  assert.equal(r2.uncoveredRounds, 3);
  assert.equal(r2.tailRounds, 3);
  const h2 = JSON.parse(readFileSync(r2.fork, "utf8").split("\n")[0]);
  assert.equal(h2.parentSession, p1);
  const t1 = turn1(r2.fork);
  assert.match(t1, /integer cents/);
  assert.match(t1, /Never change the money\(\) signature/);
  assert.match(t1, /Dead end: Caching in cache.js/);
  assert.doesNotMatch(t1, /Math.round on floats/, "superseded decision excluded");
  assert.doesNotMatch(t1, /fx.js caches/, "resolved pitfall dormant: fx.js not in working set");
  assert.ok(!r2.compile.files.includes("src/money.js"), "tail edits money.js; prefix must not pre-read it");
  const m = msgs(r2.fork);
  assert.equal(m.at(-1).content.at(-1).text, "done: Run tests");
  assert.ok(JSON.stringify(m).includes("money.js needs cents."), "plaintext dialect keeps real tail thinking");
  const marker = readSession(r2.fork).branch.at(-1)!;
  assert.equal(marker.customType, "pi-splice");
  assert.ok(marker.data.covered_through_id);
  assert.ok(!readdirSync(sessions).some((f) => f.endsWith(".tmp")));

  // Hop 2: touch fx.js again in S2 → the resolved P1 from S1 resurfaces.
  const s2 = SessionManager.open(r2.fork);
  round(s2, "Now handle fx conversion", { name: "read", args: { path: "src/fx.js" } });
  appendFileSync(join(cwd, "src/fx.js"), "\n// wip\n");
  const r3 = await spliceFork({ sessionFile: s2.getSessionFile()!, target: { dialect: "signed" } });
  assert.deepEqual(r3.lineage, [p1, r2.fork]);
  assert.deepEqual(discoverLineage(r3.fork).map((s) => s.path), [p1, r2.fork, r3.fork]);
  assert.deepEqual(r3.reactivated.map((i) => i.id), ["P1"]);
  assert.match(turn1(r3.fork), /Earlier \(pitfall, resolved\): fx.js caches rates/);
  assert.equal(r3.compile.files[0], "src/fx.js", "dirty files first");
  assert.equal(r3.uncoveredRounds, 4, "S1 tail carried into S2 is still unannotated, plus the new round");
  assert.ok(!readFileSync(r3.fork, "utf8").includes('"thinking"'), "signed dialect strips tail thinking");
});

test("spliceFork: large uncovered tail triggers flush, then keeps few verbatim rounds", async () => {
  const cwd = repo();
  const sm = SessionManager.create(cwd, mkdtempSync(join(tmpdir(), "pi-splice-sessions-")));
  for (let i = 0; i < 4; i++) round(sm, `step ${i}`, { name: "read", args: { path: "src/tax.js" } });
  const file = sm.getSessionFile()!;
  let flushed = 0;
  const r = await spliceFork({
    sessionFile: file,
    maxTailRounds: 2,
    keepRounds: 1,
    flush: async (f) => {
      flushed++;
      const leaf = readSession(f).branch.at(-1)!.id;
      appendFileSync(f, JSON.stringify({ type: "custom", customType: "pi-ledger", id: "flush001", parentId: leaf, timestamp: new Date().toISOString(),
        data: delta({ coverage_end_id: leaf, rolling_state: { goal: "Finish tax steps", next_step: "step 4" } }) }) + "\n");
    },
  });
  assert.equal(flushed, 1);
  assert.equal(r.flushed, true);
  assert.equal(r.uncoveredRounds, 0);
  assert.match(turn1(r.fork), /Finish tax steps/);

  const sm2 = SessionManager.create(cwd, mkdtempSync(join(tmpdir(), "pi-splice-sessions-")));
  for (let i = 0; i < 4; i++) round(sm2, `step ${i}`, { name: "read", args: { path: "src/tax.js" } });
  const noFlush = await spliceFork({ sessionFile: sm2.getSessionFile()!, maxTailRounds: 2, keepRounds: 1 });
  assert.equal(noFlush.flushed, false);
  assert.equal(noFlush.uncoveredRounds, 4);
  assert.equal(noFlush.tailRounds, 1);
  assert.equal(msgs(noFlush.fork).at(-1).content.at(-1).text, "done: step 3");
});
