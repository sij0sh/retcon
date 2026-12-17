import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  compileSession,
  inspectSession,
  isRetconError,
  type CuratedCheckpoint,
  type Msg,
} from "../src/index.ts";
import { claudeProjectSlug, claudeStoreDir, toClaudeEntries, type EmitContext } from "../src/emitters/index.ts";
import { detectSessionFormat } from "../src/inspect.ts";
import { FIXTURE, withEnv, withTempDir } from "./helpers.ts";

const cp = (goal = "Fix rounding in money.js"): CuratedCheckpoint => ({
  schema_version: 2,
  task: { goal },
  recommended_thinking: "off",
  files: ["src/money.js"],
  closing_anchor: { say: "Context loaded." },
});

const ctx = (over: Partial<EmitContext> = {}): EmitContext => ({
  cwd: FIXTURE,
  outDir: join(FIXTURE, "out"),
  provider: "anthropic",
  model: "claude-sonnet-4-5",
  thinking: "off",
  startMs: 1_700_000_000_000,
  ...over,
});

const sampleMessages = (): Msg[] => [
  { role: "user", content: [{ type: "text", text: "Fix it" }], timestamp: 1_700_000_000_000 },
  {
    role: "assistant",
    content: [
      { type: "toolCall", id: "call_abc|fc_def", name: "read", arguments: { path: "src/money.js", offset: 2, limit: 3 } },
      { type: "toolCall", id: "call_123", name: "bash", arguments: { command: "git status", timeout: 5 } },
    ],
    stopReason: "toolUse",
    timestamp: 1_700_000_001_000,
  },
  {
    role: "toolResult",
    toolCallId: "call_abc|fc_def",
    toolName: "read",
    content: [{ type: "text", text: "file body" }],
    isError: false,
    timestamp: 1_700_000_002_000,
  },
  {
    role: "toolResult",
    toolCallId: "call_123",
    toolName: "bash",
    content: [{ type: "text", text: "boom" }],
    isError: true,
    timestamp: 1_700_000_003_000,
  },
  { role: "assistant", content: [{ type: "text", text: "Done" }], stopReason: "stop", timestamp: 1_700_000_004_000 },
];

test("claude: project slug/store dir match on-disk layout; toClaudeEntries remaps ids, batches tool_results, maps Read/Bash, stamps title", () => {
  assert.equal(claudeProjectSlug("/home/joshsimon/Projects/retcon"), "-home-joshsimon-Projects-retcon");
  const env = { CLAUDE_CONFIG_DIR: "/tmp/claude-home" };
  assert.equal(
    claudeStoreDir(FIXTURE, env),
    join("/tmp/claude-home", "projects", claudeProjectSlug(FIXTURE)),
  );

  const sid = "11111111-2222-4333-8444-555555555555";
  const entries = toClaudeEntries(sampleMessages(), ctx({ title: "Fix it now", gitBranch: "main" }), sid);
  const types = entries.map((e) => e.type);
  assert.deepEqual(types, ["user", "assistant", "user", "assistant", "custom-title"]);

  assert.equal(entries[0].parentUuid, null);
  for (let i = 1; i < 4; i++) assert.equal(entries[i].parentUuid, entries[i - 1].uuid);

  const assistant = entries[1].message as Msg;
  const [read, bash] = assistant.content;
  assert.equal(read.name, "Read");
  assert.equal(read.input.file_path, join(resolve(FIXTURE), "src/money.js"));
  assert.equal(read.input.offset, 2);
  assert.equal(read.input.limit, 3);
  assert.equal(bash.name, "Bash");
  assert.deepEqual(bash.input, { command: "git status", timeout: 5000 });
  assert.match(read.id, /^toolu_[0-9a-f]{24}$/);
  assert.match(bash.id, /^toolu_[0-9a-f]{24}$/);
  assert.equal(assistant.stop_reason, "tool_use");

  const batch = (entries[2].message as Msg).content;
  assert.equal(batch.length, 2);
  assert.deepEqual(
    batch.map((b: Msg) => b.tool_use_id),
    [read.id, bash.id],
  );
  assert.equal(batch[1].is_error, true);
  assert.equal(batch[0].content, "file body");

  const lastAssistant = entries[3].message as Msg;
  assert.equal(lastAssistant.stop_reason, "end_turn");
  assert.equal(entries.at(-1)?.customTitle, "Fix it now");
  assert.ok(entries.slice(0, 4).every((e) => e.sessionId === sid && e.gitBranch === "main"));
});

test("claude: signed-boundary defenses reject thinking blocks and non-stop endings", () => {
  const sid = "11111111-2222-4333-8444-555555555555";
  const withThinking = sampleMessages().map((m, i) =>
    i === 1 ? { ...m, content: [{ type: "thinking", thinking: "hmm" }] } : m,
  );
  assert.throws(
    () => toClaudeEntries(withThinking, ctx(), sid),
    (err: unknown) => isRetconError(err) && err.code === "INTEGRITY_ERROR" && /thinking/.test(err.message),
  );
  assert.throws(
    () => toClaudeEntries(sampleMessages().slice(0, -1), ctx(), sid),
    (err: unknown) => isRetconError(err) && err.code === "INTEGRITY_ERROR" && /completed assistant/.test(err.message),
  );
});

test("claude: compileSession defaults api=anthropic-messages and returns a launch spec", async () => {
  const res = await compileSession({
    cwd: FIXTURE,
    checkpoint: cp(),
    format: "jsonl",
    target: { harness: "claude-code", thinking: "off" },
  });
  assert.equal(res.harness, "claude-code");
  assert.equal(res.api, "anthropic-messages");
  assert.equal(res.apiSource, "harness-default");
  assert.equal(res.dialect, "none");
  assert.equal(res.registered, false);
  assert.ok(res.sessionId);
  assert.equal(res.launch?.cmd, "claude");
  // format=jsonl on a temp outDir drops result.path, but the launch argv still names the file.
  assert.equal(res.path, undefined);
  assert.equal(res.launch?.args[0], "--resume");
  assert.match(res.launch?.args[1] ?? "", /\.jsonl$/);
  assert.equal(res.launch?.cwd, resolve(FIXTURE));
  assert.match(res.launch?.shell ?? "", /^claude --resume /);
  assert.equal(detectSessionFormat(res.jsonl!.trim().split("\n").map((l) => JSON.parse(l))), "claude-code");
});

test("claude: --register writes into CLAUDE_CONFIG_DIR store and inspect --strict passes", async () => {
  await withTempDir("retcon-claude-home-", async (home) => {
    await withEnv({ CLAUDE_CONFIG_DIR: home }, async () => {
      const res = await compileSession({
        cwd: FIXTURE,
        checkpoint: cp("Register this session"),
        format: "file",
        register: true,
        target: { harness: "claude-code", thinking: "off" },
      });
      assert.equal(res.registered, true);
      assert.ok(res.sessionId);
      assert.equal(res.path, join(claudeStoreDir(FIXTURE, process.env), `${res.sessionId}.jsonl`));
      assert.ok(existsSync(res.path!));
      assert.deepEqual(res.launch?.args, ["--resume", res.sessionId]);
      const lines = readFileSync(res.path!, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      assert.equal(lines.at(-1).type, "custom-title");
      assert.equal(lines.at(-1).customTitle, "Register this session");

      const report = inspectSession(res.path!);
      assert.equal(report.format, "claude-code");
      assert.equal(report.ok, true, JSON.stringify(report.claudeIntegrity));
      assert.equal(report.sessionId, res.sessionId);
    });
  });
});

test("inspect: detects pi/messages formats and flags claude-code integrity failures", async () => {
  await withTempDir("retcon-inspect-", async (dir) => {
    const pi = await compileSession({ cwd: FIXTURE, checkpoint: cp(), format: "jsonl", target: { harness: "pi", thinking: "off" } });
    const piFile = join(dir, "pi.jsonl");
    writeFileSync(piFile, pi.jsonl!);
    const piReport = inspectSession(piFile);
    assert.equal(piReport.format, "pi");
    assert.equal(piReport.ok, true);
    assert.equal(piReport.sessionId, pi.sessionId);

    const msgs = await compileSession({ cwd: FIXTURE, checkpoint: cp(), format: "jsonl", target: { harness: "messages", thinking: "off" } });
    const msgFile = join(dir, "messages.jsonl");
    writeFileSync(msgFile, msgs.jsonl!);
    const msgReport = inspectSession(msgFile);
    assert.equal(msgReport.format, "messages");
    assert.equal(msgReport.ok, true);

    // Broken claude transcript: dangling parent, unbatched consecutive users, bad tool id, unsigned thinking, no stop.
    const sid = "11111111-2222-4333-8444-555555555555";
    const broken = [
      { parentUuid: null, type: "user", uuid: "u1", sessionId: sid, cwd: FIXTURE, timestamp: "2026-01-01T00:00:00.000Z", message: { role: "user", content: "hi" } },
      { parentUuid: "missing", type: "assistant", uuid: "a1", sessionId: sid, cwd: FIXTURE, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "assistant", content: [{ type: "thinking", thinking: "x" }, { type: "tool_use", id: "bad id!", name: "Read", input: {} }], stop_reason: "tool_use" } },
      { parentUuid: "a1", type: "user", uuid: "u2", sessionId: sid, cwd: FIXTURE, timestamp: "2026-01-01T00:00:02.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "bad id!", content: "r" }] } },
      { parentUuid: "u2", type: "user", uuid: "u3", sessionId: sid, cwd: FIXTURE, timestamp: "2026-01-01T00:00:03.000Z", message: { role: "user", content: "again" } },
    ];
    const brokenFile = join(dir, "broken.jsonl");
    writeFileSync(brokenFile, broken.map((e) => JSON.stringify(e)).join("\n") + "\n");
    const brokenReport = inspectSession(brokenFile);
    assert.equal(brokenReport.format, "claude-code");
    assert.equal(brokenReport.ok, false);
    assert.ok(brokenReport.claudeIntegrity!.parentChainIssues.some((s) => /dangling/.test(s)));
    assert.ok(brokenReport.claudeIntegrity!.alternationIssues.length > 0);
    assert.deepEqual(brokenReport.claudeIntegrity!.invalidToolIds, ["bad id!", "bad id!"]);
    assert.ok(brokenReport.claudeIntegrity!.unsignedThinking.includes(1));
    assert.equal(brokenReport.claudeIntegrity!.endsOnStop, false);
  });
});
