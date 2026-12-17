import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createRetconServer, isRetconError } from "../src/index.ts";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "src", "cli.ts");
const FIXTURE_REPO = join(ROOT, "test", "fixtures", "repo");
const MINIMAL_CP = join(ROOT, "schemas", "fixtures", "valid-minimal.json");

function runCli(args: string[], input?: string, env?: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", CLI, ...args], {
    cwd: ROOT,
    input,
    encoding: "utf8",
    ...(env ? { env: { ...process.env, ...env } } : {}),
  });
}

test("CLI rejects invalid input, harness, and style with exit 2 (BOM accepted)", () => {
  const unknown = runCli(["compile", "--modle", "foo"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /\[INVALID_INPUT\]/);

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

  const start = runCli(["start", "--cwd", FIXTURE_REPO, "--checkpoint", MINIMAL_CP, "--harness", "messages"]);
  assert.equal(start.status, 2);
  assert.match(start.stderr, /\[INVALID_HARNESS\]/);

  const outDir = mkdtempSync(join(tmpdir(), "retcon-style-"));
  try {
    const style = runCli([
      "compile", "--cwd", FIXTURE_REPO, "--goal", "x", "--out-dir", outDir, "--prompt-style", "plain", "--json",
    ]);
    // --prompt-style was removed in 0.2.0: strict parseArgs rejects it.
    assert.equal(style.status, 2, style.stderr);
    assert.match(style.stderr, /\[INVALID_INPUT\] Unknown option '--prompt-style'/);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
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

  // 4. compile pi session (contract prompt style) then inspect --strict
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
    assert.equal(meta.promptStyle, undefined);

    const inspected = runCli(["inspect", meta.fork, "--strict"]);
    assert.equal(inspected.status, 0, inspected.stderr);
    const report = JSON.parse(inspected.stdout);
    assert.equal(report.ok, true);
    assert.ok(report.messageCount > 0);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }

  // 5. compile via --goal/--files flags (no checkpoint file)
  const flagsDir = mkdtempSync(join(tmpdir(), "retcon-cli-flags-"));
  try {
    const flagged = runCli([
      "compile", "--cwd", FIXTURE_REPO, "--goal", "Fix promo cache mutation",
      "--files", "src/discounts.js,src/cache.js", "--thinking", "low", "--baseline", "true",
      "--out-dir", flagsDir, "--json",
    ]);
    assert.equal(flagged.status, 0, flagged.stderr);
    assert.ok(existsSync(JSON.parse(flagged.stdout).fork));
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("CLI compile --dry-run parity with compileSession: target promotion, omitted manifest, env budgets, prefix thinking", () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-dryrun-"));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "t0.ts"), Array.from({ length: 60 }, (_, i) => `export const x${i} = ${i};`).join("\n") + "\n");
    writeFileSync(join(dir, "src", "big.ts"), "x\n".repeat(9000));
    const cpFile = join(dir, "cp.json");
    writeFileSync(cpFile, JSON.stringify({
      schema_version: 2,
      task: { goal: "Fix t0", targets: ["src/t0.ts"] },
      recommended_thinking: "low",
      files: [{ path: "src/t0.ts", offset: 8, limit: 10 }, "src/missing.ts", "src/big.ts"],
      baseline_cmd: "true",
      closing_anchor: { say: "Context loaded. Next: implement." },
    }));
    const baseEnv = {
      RETCON_CONFIG: join(dir, "absent.json"),
      RETCON_MAX_READ_BYTES: "48000",
      RETCON_MAX_SINGLE_FILE_BYTES: "16000",
    };
    const expectedSelected = [{ path: "src/t0.ts" }, { path: "src/big.ts", offset: 1, limit: 100 }];

    const dryRun = (extra: string[] = [], env: NodeJS.ProcessEnv = baseEnv) =>
      runCli(["compile", "--cwd", dir, "--checkpoint", cpFile, "--dry-run", ...extra], undefined, env);

    const dry = dryRun();
    assert.equal(dry.status, 0, dry.stderr);
    const dryJson = JSON.parse(dry.stdout);
    assert.deepEqual(dryJson.selected, expectedSelected);
    assert.deepEqual(dryJson.omitted, ["src/missing.ts"]);
    assert.deepEqual(dryJson.downgraded, ["src/big.ts"]);
    const readCalls = dryJson.steps.flatMap((s: any) => (s.calls ?? []).filter((c: any) => c.tool === "read").map((c: any) => c.args));
    assert.deepEqual(readCalls, expectedSelected);
    const closing = dryJson.steps.find((s: any) => s.say)?.say as string;
    assert.match(closing, /Already read in full above.*src\/t0\.ts/);
    assert.match(closing, /Not loaded above \(read if needed\): src\/missing\.ts/);
    const baselineStep = dryJson.steps.find((s: any) => s.calls?.[0]?.args?.command === "true");
    assert.ok(baselineStep && "think" in baselineStep, "baseline step carries think when prefix thinking is on");

    // Parity: real compile metadata matches the dry-run plan exactly.
    const real = runCli(
      ["compile", "--cwd", dir, "--checkpoint", cpFile, "--harness", "messages", "--json",
        "--prefix-thinking", "off", "--prefix-model", "scout"],
      undefined,
      baseEnv,
    );
    assert.equal(real.status, 0, real.stderr);
    const meta = JSON.parse(real.stdout);
    assert.deepEqual(meta.fileSlices, dryJson.selected);
    assert.deepEqual(meta.omitted, dryJson.omitted);
    assert.deepEqual(meta.downgraded, dryJson.downgraded);
    assert.equal(meta.prefixThinking, "off");
    assert.equal(meta.prefixModel, "scout");

    // Env budgets must not change dry-run selection (real compile ignores them for --checkpoint input).
    const envDry = dryRun([], { ...baseEnv, RETCON_MAX_SINGLE_FILE_BYTES: "100" });
    assert.equal(envDry.status, 0, envDry.stderr);
    assert.deepEqual(JSON.parse(envDry.stdout).selected, expectedSelected);

    // --prefix-thinking off: no step carries think (including baseline).
    const offDry = dryRun(["--prefix-thinking", "off"]);
    assert.equal(offDry.status, 0, offDry.stderr);
    const offJson = JSON.parse(offDry.stdout);
    assert.ok(offJson.steps.every((s: any) => !("think" in s)), "no think blocks with --prefix-thinking off");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI --baseline-recorded: goal, --checkpoint (replaces baseline_cmd) and validate paths; conflicts with --baseline", () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-cli-baseline-"));
  try {
    const rec = join(dir, "baseline.json");
    writeFileSync(rec, JSON.stringify({ command: "npm test", content: "not ok 1 - money", exitCode: 1 }));
    const cpFile = join(dir, "cp.json");
    writeFileSync(cpFile, JSON.stringify({ ...JSON.parse(readFileSync(MINIMAL_CP, "utf8")), baseline_cmd: "exit 9" }));
    const turn3 = (stdout: string) =>
      stdout
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
        .filter((l) => l.type === "message" && l.message.role === "toolResult" && l.message.content[0]?.text === "not ok 1 - money");
    for (const input of [["--goal", "Fix rounding", "--files", "src/money.js"], ["--checkpoint", cpFile]]) {
      const r = runCli(["compile", "--cwd", FIXTURE_REPO, ...input, "--baseline-recorded", rec, "--stdout"]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(turn3(r.stdout).length, 1, input.join(" "));
      assert.equal(r.stdout.includes("exit 9"), false, "--checkpoint baseline_cmd replaced by the recorded run");
    }
    const v = runCli(["validate", "--cwd", FIXTURE_REPO, "--checkpoint", cpFile, "--baseline-recorded", rec, "--json"]);
    assert.equal(v.status, 0, v.stderr);
    const conflict = runCli(["compile", "--cwd", FIXTURE_REPO, "--goal", "x", "--baseline", "npm test", "--baseline-recorded", rec, "--stdout"]);
    assert.equal(conflict.status, 2);
    assert.match(conflict.stderr, /\[INVALID_INPUT\] Use either --baseline or --baseline-recorded/);
    writeFileSync(rec, JSON.stringify({ command: "npm test" }));
    const bad = runCli(["compile", "--cwd", FIXTURE_REPO, "--goal", "x", "--baseline-recorded", rec, "--stdout"]);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /INVALID_CHECKPOINT.*baseline_recorded\.content: required/);
    writeFileSync(rec, "[1,2,3]");
    const arr = runCli(["compile", "--cwd", FIXTURE_REPO, "--goal", "x", "--baseline-recorded", rec, "--stdout"]);
    assert.equal(arr.status, 2);
    assert.match(arr.stderr, /INVALID_CHECKPOINT.*baseline_recorded: expected object/);
    const recCp = join(dir, "cp-recorded.json");
    writeFileSync(recCp, JSON.stringify({ ...JSON.parse(readFileSync(MINIMAL_CP, "utf8")), baseline_recorded: { command: "old", content: "stale-recorded" } }));
    const over = runCli(["compile", "--cwd", FIXTURE_REPO, "--checkpoint", recCp, "--baseline", "echo fresh-baseline", "--stdout"]);
    assert.equal(over.status, 0, over.stderr);
    assert.equal(over.stdout.includes("stale-recorded"), false, "--baseline replaces checkpoint baseline_recorded");
    assert.ok(over.stdout.includes("fresh-baseline"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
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

test("pi-free: claude-code and messages compile succeed with @earendil-works/pi-coding-agent resolution blocked", () => {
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
          FIXTURE_REPO,
          "--checkpoint",
          MINIMAL_CP,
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
