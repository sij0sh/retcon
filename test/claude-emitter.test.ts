import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import type { AddressInfo } from "node:net";
import {
  claudeProjectSlug,
  claudeStoreDir,
  compileHistoricSliceSet,
  compileSession,
  createRetconServer,
  detectSessionFormat,
  inspectSession,
  isRetconError,
  toClaudeEntries,
  type CuratedCheckpoint,
  type EmitContext,
  type Msg,
} from "../src/index.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURE = join(ROOT, "test", "fixtures", "repo");
const CLI = join(ROOT, "src", "cli.ts");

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

test("claude: project slug and store dir match Claude Code's on-disk layout", () => {
  assert.equal(claudeProjectSlug("/home/joshsimon/Projects/retcon"), "-home-joshsimon-Projects-retcon");
  assert.equal(claudeProjectSlug(FIXTURE), resolve(FIXTURE).replace(/[^a-zA-Z0-9-]/g, "-"));
  const env = { CLAUDE_CONFIG_DIR: "/tmp/claude-home" };
  assert.equal(
    claudeStoreDir(FIXTURE, env),
    join("/tmp/claude-home", "projects", claudeProjectSlug(FIXTURE)),
  );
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

test("claude: toClaudeEntries remaps ids, batches tool_results, maps Read/Bash, stamps title", () => {
  const sid = "11111111-2222-4333-8444-555555555555";
  const entries = toClaudeEntries(sampleMessages(), ctx({ title: "Fix it now", gitBranch: "main" }), sid);
  const types = entries.map((e) => e.type);
  assert.deepEqual(types, ["user", "assistant", "user", "assistant", "custom-title"]);

  // Unbroken parent chain.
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

  // Both tool_results batched into the single following user entry, ids consistent.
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
  const home = mkdtempSync(join(tmpdir(), "retcon-claude-home-"));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  try {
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
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("inspect: detects pi/messages/claude-code and flags claude integrity failures", async () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-inspect-"));
  try {
    const pi = await compileSession({ cwd: FIXTURE, checkpoint: cp(), format: "jsonl", target: { harness: "pi", thinking: "off" } });
    const piFile = join(dir, "pi.jsonl");
    writeFileSync(piFile, pi.jsonl!);
    const piReport = inspectSession(piFile);
    assert.equal(piReport.format, "pi");
    assert.equal(piReport.ok, true);
    assert.equal(piReport.sessionId, pi.sessionId);
    assert.equal(pi.launch?.cmd, "pi");
    assert.equal(pi.launch?.args[0], "--session");
    assert.match(pi.launch?.args[1] ?? "", /\.jsonl$/);

    const msgs = await compileSession({
      cwd: FIXTURE,
      checkpoint: cp(),
      format: "jsonl",
      target: { harness: "messages", thinking: "off" },
    });
    assert.equal(msgs.launch, undefined);
    assert.equal(msgs.sessionId, undefined);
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("serve: x-retcon-register registers a claude-code session and returns launch", async () => {
  const home = mkdtempSync(join(tmpdir(), "retcon-serve-reg-"));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  const server = createRetconServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/v1/compile`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-retcon-cwd": FIXTURE,
        "x-retcon-harness": "claude-code",
        "x-retcon-register": "true",
        "x-retcon-thinking": "off",
      },
      body: JSON.stringify(cp()),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.registered, true);
    assert.ok(body.sessionId);
    assert.equal(body.launch.cmd, "claude");
    assert.deepEqual(body.launch.args, ["--resume", body.sessionId]);
    assert.ok(existsSync(body.path));
    assert.equal(body.meta.registered, true);
  } finally {
    server.close();
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("historic: claude-code target propagates register/launch/sessionId", async () => {
  const home = mkdtempSync(join(tmpdir(), "retcon-hist-reg-"));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  try {
    const set = JSON.parse(readFileSync(join(ROOT, "schemas", "fixtures", "historic", "valid-bare.json"), "utf8"));
    const out = await compileHistoricSliceSet(set, {
      cwd: FIXTURE,
      format: "file",
      register: true,
      target: { harness: "claude-code", thinking: "off" },
    });
    const r = out.results[0];
    assert.equal(r.harness, "claude-code");
    assert.equal(r.registered, true);
    assert.ok(r.sessionId);
    assert.equal(r.launch?.cmd, "claude");
    assert.deepEqual(r.launch?.args, ["--resume", r.sessionId]);
    assert.ok(existsSync(r.path!));
    assert.equal(inspectSession(r.path!).ok, true);
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("pi-free: claude-code compile succeeds with @earendil-works/pi-coding-agent resolution blocked", () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-pifree-"));
  try {
    writeFileSync(
      join(dir, "block.mjs"),
      'import { register } from "node:module";\nregister("./hook.mjs", import.meta.url);\n',
    );
    writeFileSync(
      join(dir, "hook.mjs"),
      'export async function resolve(specifier, context, nextResolve) {\n' +
        '  if (specifier.includes("pi-coding-agent")) throw new Error("BLOCKED pi-coding-agent");\n' +
        "  return nextResolve(specifier, context);\n}\n",
    );
    for (const harness of ["claude-code", "messages"] as const) {
      const r = spawnSync(
        process.execPath,
        [
          "--experimental-strip-types",
          "--no-warnings",
          "--import",
          join(dir, "block.mjs"),
          CLI,
          "compile",
          "--cwd",
          FIXTURE,
          "--checkpoint",
          join(ROOT, "schemas", "fixtures", "valid-minimal.json"),
          "--harness",
          harness,
          "--stdout",
        ],
        { cwd: ROOT, encoding: "utf8", timeout: 60_000 },
      );
      assert.equal(r.status, 0, `${harness}: ${r.stderr}`);
      assert.ok(r.stdout.trim().length > 0, harness);
      assert.ok(!r.stderr.includes("BLOCKED"), harness);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
