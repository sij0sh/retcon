import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { approxTokens } from "../src/prune.ts";
import {
  compileSession,
  pairIntegrity,
  prepareTail,
  refreshReads,
  signatureIntegrity,
  tailRounds,
  type CuratedCheckpoint,
  type Msg,
  type RetconPlugin,
} from "../src/index.ts";
import { compileSteps } from "../src/ir.ts";
import { editedPaths, lastThought, rebaseMessages } from "../src/splice.ts";
import { FIXTURE, tmpDir } from "./helpers.ts";

const tmp = (p = "retcon-splice-") => tmpDir(p);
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

test("splice helpers: pairIntegrity, tailRounds/lastThought/editedPaths, rebaseMessages monotonic", () => {
  {
    const orphan: Msg = { role: "toolResult", toolCallId: "nope", content: [] };
    assert.deepEqual(pairIntegrity([user("x"), orphan]).orphanedResults, [orphan.toolCallId]);
    const dangling = call("read", { path: "a" })[0];
    assert.deepEqual(pairIntegrity([dangling]).danglingCalls, [dangling.content[0].id]);
  }
  {
    assert.equal(tailRounds(TAIL, 1)[0].content[0].text, "make tax round half-even");
    assert.equal(lastThought(TAIL), "Tests pass now.");
    assert.deepEqual(editedPaths(TAIL), ["src/tax.js"]);
  }
  {
    const now = Date.now();
    const out = rebaseMessages(TAIL, now - 5000, now);
    assert.ok(out[0].timestamp > now - 5000);
    assert.ok(out.at(-1)!.timestamp <= now);
    for (let i = 1; i < out.length; i++) assert.ok(out[i].timestamp > out[i - 1].timestamp);
  }
});

test("prepareTail: dialect stripping, signature normalization, pruning modes", () => {
  const raw = tailRounds(TAIL, 1);
  {
    const ds = prepareTail(raw, { dialect: "plaintext_inject" });
    assert.equal(ds.report.pruned, 1, "errored npm test dropped");
    assert.ok(JSON.stringify(ds.messages).includes("Look at tax first."));
    const sg = prepareTail(raw, { dialect: "signed_boundary" });
    assert.ok(!JSON.stringify(sg.messages).includes("thinking"));
    assert.ok(!JSON.stringify(sg.messages).includes("sig"));
    assert.equal(sg.messages.at(-1)!.stopReason, "stop");
    assert.ok(sg.messages.some((m) => m.content?.some?.((c: Msg) => c.name === "edit")), "edits never pruned");
  }
  {
    // plaintext normalizes thinkingSignature and strips foreign redacted_thinking
    const foreign: Msg[] = [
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
    const r = prepareTail(foreign, { dialect: "plaintext_inject" });
    assert.equal(r.report.strippedThinking, 1);
    const content = r.messages[1].content;
    assert.equal(content.length, 2);
    assert.equal(content[0].thinkingSignature, "reasoning_content");
    assert.equal(content[0].thinking, "real thought");
  }
  const makeResponsesTail = (omitApi = false): Msg[] => [
    { role: "user", content: [{ type: "text", text: "Inspect a.ts" }], timestamp: 1 },
    {
      role: "assistant",
      ...(omitApi ? {} : { api: "openai-responses" }),
      provider: "meta",
      model: "muse-ember-1.1",
      content: [
        { type: "thinking", thinking: "Need to verify the handler.", thinkingSignature: JSON.stringify({ encrypted_content: "opaque-blob" }) },
        { type: "text", text: "Checked a.ts and ready to proceed." },
      ],
      usage: USAGE,
      stopReason: "stop",
      timestamp: 2,
    },
  ];
  {
    // signed-api turns under plaintext_inject: no reasoning_content poisoning
    const { messages, report } = prepareTail(makeResponsesTail(), {
      dialect: "plaintext_inject",
      closingIdentity: { api: "openai-completions", provider: "commandcode", model: "deepseek/deepseek-v4.1-flash" },
    });
    assert.equal(report.strippedThinking, 1);
    assert.equal(report.strippedSignedThinking, 1);
    assert.deepEqual(signatureIntegrity(messages), []);
    const asst = messages.find((m) => m.role === "assistant")!;
    assert.equal(asst.api, "openai-responses");
    assert.equal(asst.content.some((c: Msg) => c.type === "thinking"), false);
  }
  {
    // omitted m.api: normalizeAssistants backfill race must not resurrect stripped thinking
    const { messages, report } = prepareTail(makeResponsesTail(true), {
      dialect: "plaintext_inject",
      closingIdentity: { api: "openai-responses", provider: "meta", model: "muse-ember-1.1" },
    });
    assert.equal(report.strippedThinking, 1);
    assert.equal(report.strippedSignedThinking, 1);
    assert.deepEqual(signatureIntegrity(messages), []);
    const asst = messages.find((m) => m.role === "assistant")!;
    assert.equal(asst.api, "openai-responses");
    assert.equal(asst.content.some((c: Msg) => c.type === "thinking"), false);
  }
  {
    // Pi-format redacted:true thinking under plaintext_inject
    const redacted: Msg[] = [
      user("Go"),
      {
        role: "assistant",
        api: "openai-completions",
        provider: "commandcode",
        model: "deepseek/deepseek-v4.1-flash",
        content: [
          { type: "thinking", thinking: "[Reasoning redacted]", redacted: true, thinkingSignature: "blob" },
          { type: "text", text: "done" },
        ],
        stopReason: "stop",
        timestamp: 2,
      },
    ];
    const { messages, report } = prepareTail(redacted, { dialect: "plaintext_inject" });
    assert.ok(report.strippedThinking >= 1);
    const asst = messages.find((m) => m.role === "assistant")!;
    assert.ok(!asst.content.some((c: Msg) => c.type === "thinking"));
    assert.ok(asst.content.some((c: Msg) => c.type === "text" && c.text === "done"));
  }
  {
    // historic prune mode keeps errored retries; live drops them; closingText closes toolResult ends
    const errs = (ms: Msg[]) => ms.filter((m) => m.role === "toolResult" && m.isError).length;
    assert.equal(errs(prepareTail(raw, { dialect: "plaintext_inject", prune: "historic" }).messages), 1);
    assert.equal(errs(prepareTail(raw, { dialect: "plaintext_inject" }).messages), 0);
    const cut = prepareTail(raw.slice(0, -1), { dialect: "none", prune: "historic", closingText: "STATE LOADED" }).messages;
    assert.equal(cut.at(-1)!.content.at(-1).text, "STATE LOADED");
  }
});

test("splice: incomplete trailing round is trimmed to the last completed assistant turn", () => {
  const raw = [...tailRounds(TAIL, 1), user("next"), ...call("read", { path: "x" }).slice(0, 1)];
  const r = prepareTail(raw, { dialect: "plaintext_inject" });
  assert.equal(r.messages.at(-1)!.stopReason, "stop");
  assert.equal(pairIntegrity(r.messages).danglingCalls.length, 0);
});

test("splice usage: synthetic closing is Pi-valid; replayed turns zeroed + backfilled, resetUsage:false keeps", () => {
  {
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
    assert.ok(prepareTail(raw, { dialect: "none" }).messages.at(-1)!.usage);
  }
  {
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
    const own = prepareTail([user("q"), { ...done("a"), provider: "orig" }], { dialect: "none", closingIdentity: identity }).messages.at(-1)!;
    assert.equal(own.provider, "orig");
    assert.equal(own.model, identity.model);
  }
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

  await assert.rejects(
    () =>
      compileSession({
        cwd: FIXTURE,
        checkpoint: CP,
        format: "jsonl",
        plugins: [{ name: "boom", steps() { throw new Error("kaboom"); } }],
      }),
    /plugin boom.steps: kaboom/,
  );
});

test("splice: maxTailTokens drops oldest rounds, bridges single-round overflow, drops to empty", () => {
  {
    const r = prepareTail(TAIL, { dialect: "plaintext_inject", maxTailTokens: 190 });
    assert.equal(r.messages[0].content[0].text, "make tax round half-even");
    assert.equal(r.messages.at(-1)!.content.at(-1).text, "Done: tax rounds half-even.");
  }
  {
    const bridged = prepareTail(TAIL, { dialect: "plaintext_inject", maxTailTokens: 80 });
    const opening = bridged.messages[0].content[0].text as string;
    assert.ok(opening.startsWith("make tax round half-even"), "opening human ask survives the cut");
    assert.match(opening, /\[Earlier 3 step\(s\) in this round were trimmed/);
    assert.ok(approxTokens(bridged.messages) <= 80, "bridge counted inside the budget");
    assert.equal(bridged.messages.at(-1)!.content.at(-1).text, "Done: tax rounds half-even.");
    const empty = prepareTail(TAIL, { dialect: "plaintext_inject", maxTailTokens: 45 });
    assert.deepEqual(empty.messages, []);
  }
});

test("splice: refreshReads refreshes unedited reads and skips reads before a later edit", async () => {
  const raw: Msg[] = [
    user("check both"),
    ...call("read", { path: "src/money.js" }),
    ...call("read", { path: "src/tax.js" }),
    ...call("edit", { path: "src/tax.js", edits: [] }),
    done("done"),
  ];
  const refreshedPaths: string[] = [];
  const res = await refreshReads(raw, {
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

test("plugins: steps hook replays generic RecordedCall (incl. non-bash and isError) without workspace execution", async () => {
  const executed: string[] = [];
  const plugin: RetconPlugin = {
    name: "replay-probe",
    steps(steps) {
      const closing = steps.at(-1)!;
      return [
        ...steps.slice(0, -1),
        {
          calls: [
            { tool: "grep", args: { pattern: "tax" }, recorded: { content: "src/tax.js:1:export function tax()", isError: false } },
            { tool: "bash", args: { command: "npm test" }, recorded: { content: "FAIL: 1 failed", isError: true } },
          ],
        },
        closing,
      ];
    },
  };
  const r = await compileSession({
    cwd: FIXTURE,
    checkpoint: CP,
    format: "jsonl",
    plugins: [plugin],
    runner: {
      async execute(c) {
        executed.push(`${c.tool}:${c.tool === "bash" ? c.args.command : c.args.path}`);
        return { content: [{ type: "text", text: "live-ok" }], isError: false };
      },
    },
  });
  assert.ok(!executed.some((x) => x.startsWith("grep:")), "recorded grep must not hit WorkspaceRunner");
  assert.ok(!executed.includes("bash:npm test"), "recorded bash must not hit WorkspaceRunner");
  const lines = r.jsonl!.trim().split("\n").map((l) => JSON.parse(l));
  const toolResults = lines.filter((l) => l.type === "message" && l.message.role === "toolResult").map((l) => l.message);
  const grepRes = toolResults.find((m) => m.toolName === "grep");
  const bashRes = toolResults.findLast((m) => m.toolName === "bash");
  assert.equal(grepRes?.content[0].text, "src/tax.js:1:export function tax()");
  assert.equal(grepRes?.isError, false);
  assert.equal(bashRes?.content[0].text, "FAIL: 1 failed");
  assert.equal(bashRes?.isError, true);
});
