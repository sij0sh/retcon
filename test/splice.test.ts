import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  compileSession,
  editedPaths,
  hasOrphanedToolResult,
  lastThought,
  pairIntegrity,
  prepareTail,
  rebaseMessages,
  tailRounds,
  type CuratedCheckpoint,
  type Msg,
  type RetconPlugin,
} from "../src/index.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURE = join(ROOT, "test", "fixtures", "repo");
const tmp = (p = "retcon-splice-") => mkdtempSync(join(tmpdir(), p));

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

test("core never imports plugins; plugins import core only via its public index", () => {
  const files = (readdirSync(join(ROOT, "src"), { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
  for (const f of files) {
    const src = readFileSync(join(ROOT, "src", f), "utf8");
    const imports = [...src.matchAll(/from "(\.[^"]+)"/g)].map((m) => m[1]);
    if (f.startsWith("plugins/")) {
      for (const i of imports.filter((x) => x.startsWith("../../"))) assert.equal(i, "../../index.ts", `${f}: ${i}`);
    } else {
      assert.ok(!imports.some((i) => /(^|\/)plugins\//.test(i)), `${f} imports a plugin`);
    }
  }
});
