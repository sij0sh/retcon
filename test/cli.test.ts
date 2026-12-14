import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createRetconServer, isRetconError } from "../src/index.ts";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "src", "cli.ts");
const FIXTURE_REPO = join(ROOT, "test", "fixtures", "repo");
const MINIMAL_CP = join(ROOT, "schemas", "fixtures", "valid-minimal.json");
const PKG_VERSION = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version;

function runCli(args: string[], input?: string, env?: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", CLI, ...args], {
    cwd: ROOT,
    input,
    encoding: "utf8",
    ...(env ? { env: { ...process.env, ...env } } : {}),
  });
}

test("CLI rejects unknown flag with exit code 2 and [INVALID_INPUT]", () => {
  const r = runCli(["compile", "--modle", "foo"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /\[INVALID_INPUT\]/);
});

test("CLI JSON input: BOM accepted; empty, truncated, missing file → [INVALID_INPUT] exit 2", () => {
  const dry = ["validate", "--cwd", FIXTURE_REPO, "--checkpoint", "-"];
  const bom = runCli(dry, `﻿${readFileSync(MINIMAL_CP, "utf8")}`);
  assert.equal(bom.status, 0, bom.stderr);
  for (const [args, input, msg] of [
    [dry, "  \n", /empty input/],
    [dry, '{"goal": ', /invalid JSON/],
    [["validate", "--cwd", FIXTURE_REPO, "--checkpoint", join(ROOT, "nope.json")], undefined, /cannot read/],
  ] as const) {
    const r = runCli([...args], input);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /\[INVALID_INPUT\]/);
    assert.match(r.stderr, msg);
  }
});

test("CLI --version prints package.json version", () => {
  const r = runCli(["--version"]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), PKG_VERSION);
});

test("CLI validate, compile --dry-run, compile --from-context -, and inspect --strict work end-to-end", () => {
  // 1. validate
  const val = runCli(["validate", "--cwd", FIXTURE_REPO, "--checkpoint", MINIMAL_CP]);
  assert.equal(val.status, 0, val.stderr);
  const valJson = JSON.parse(val.stdout);
  assert.equal(valJson.valid, true);
  assert.equal(valJson.kind, "curated-checkpoint.v2");

  // 2. compile --dry-run
  const dry = runCli(["compile", "--cwd", FIXTURE_REPO, "--checkpoint", MINIMAL_CP, "--dry-run"]);
  assert.equal(dry.status, 0, dry.stderr);
  const dryJson = JSON.parse(dry.stdout);
  assert.equal(dryJson.dryRun, true);
  assert.ok(dryJson.stepCount >= 2);

  // 3. compile --from-context -
  const ctxPacket = JSON.stringify({
    goal: "Check money.js",
    files: ["src/money.js"],
    pitfalls: [{ text: "Keep integer cents", verified: true }],
  });
  const fromCtx = runCli(
    ["compile", "--cwd", FIXTURE_REPO, "--from-context", "-", "--harness", "messages", "--stdout"],
    ctxPacket,
  );
  assert.equal(fromCtx.status, 0, fromCtx.stderr);
  const lines = fromCtx.stdout.trim().split("\n");
  assert.ok(lines.length >= 2);

  // 4. compile pi session then inspect --strict
  const outDir = mkdtempSync(join(tmpdir(), "retcon-cli-inspect-"));
  try {
    const compiled = runCli([
      "compile",
      "--cwd",
      FIXTURE_REPO,
      "--checkpoint",
      MINIMAL_CP,
      "--out-dir",
      outDir,
      "--json",
    ]);
    assert.equal(compiled.status, 0, compiled.stderr);
    const meta = JSON.parse(compiled.stdout);
    assert.ok(meta.fork);

    const inspected = runCli(["inspect", meta.fork, "--strict"]);
    assert.equal(inspected.status, 0, inspected.stderr);
    const report = JSON.parse(inspected.stdout);
    assert.equal(report.ok, true);
    assert.ok(report.messageCount > 0);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("CLI --print-cmd prints the launch shell line for pi/claude-code and rejects messages", () => {
  const base = ["compile", "--cwd", FIXTURE_REPO, "--checkpoint", MINIMAL_CP];
  const claude = runCli([...base, "--harness", "claude-code", "--print-cmd"]);
  assert.equal(claude.status, 0, claude.stderr);
  assert.match(claude.stdout.trim(), /^claude --resume \S+\.jsonl$/);

  const pi = runCli([...base, "--harness", "pi", "--print-cmd"]);
  assert.equal(pi.status, 0, pi.stderr);
  assert.match(pi.stdout.trim(), /^pi --session \S+\.jsonl$/);

  const messages = runCli([...base, "--harness", "messages", "--print-cmd"]);
  assert.equal(messages.status, 2);
  assert.match(messages.stderr, /\[INVALID_HARNESS\]/);
});

test("CLI --register places claude and pi sessions in their native stores", () => {
  const home = mkdtempSync(join(tmpdir(), "retcon-cli-reg-"));
  try {
    const claudeHome = join(home, "claude");
    const claude = runCli(
      ["compile", "--cwd", FIXTURE_REPO, "--checkpoint", MINIMAL_CP, "--harness", "claude-code", "--register", "--json"],
      undefined,
      { CLAUDE_CONFIG_DIR: claudeHome },
    );
    assert.equal(claude.status, 0, claude.stderr);
    const claudeRes = JSON.parse(claude.stdout);
    assert.equal(claudeRes.registered, true);
    assert.ok(claudeRes.path.startsWith(join(claudeHome, "projects")));
    assert.deepEqual(claudeRes.launch.args, ["--resume", claudeRes.sessionId]);

    const inspected = runCli(["inspect", claudeRes.path, "--strict"]);
    assert.equal(inspected.status, 0, inspected.stderr);
    assert.equal(JSON.parse(inspected.stdout).format, "claude-code");

    const piHome = join(home, "pi");
    const pi = runCli(
      ["compile", "--cwd", FIXTURE_REPO, "--checkpoint", MINIMAL_CP, "--harness", "pi", "--register", "--json"],
      undefined,
      { PI_CODING_AGENT_DIR: piHome },
    );
    assert.equal(pi.status, 0, pi.stderr);
    const piRes = JSON.parse(pi.stdout);
    assert.equal(piRes.registered, true);
    assert.ok(piRes.path.startsWith(join(piHome, "sessions")));
    assert.equal(piRes.launch.cmd, "pi");
    assert.deepEqual(piRes.launch.args, ["--session", piRes.path]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("CLI start with --harness messages fails with INVALID_HARNESS (no launch spec)", () => {
  const r = runCli([
    "start",
    "--cwd",
    FIXTURE_REPO,
    "--checkpoint",
    MINIMAL_CP,
    "--harness",
    "messages",
  ]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /\[INVALID_HARNESS\]/);
});

test("createRetconServer refuses non-loopback bind unless allowRemote and authToken are set", () => {
  assert.throws(
    () => createRetconServer({ host: "0.0.0.0" }),
    (err: unknown) => isRetconError(err) && err.code === "INVALID_INPUT",
  );
  assert.throws(
    () => createRetconServer({ host: "0.0.0.0", allowRemote: true }),
    (err: unknown) => isRetconError(err) && err.code === "INVALID_INPUT",
  );
  const server = createRetconServer({ host: "0.0.0.0", allowRemote: true, authToken: "secret-token" });
  assert.ok(server);
  server.close();
});
