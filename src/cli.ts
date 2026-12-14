#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ParseArgsOptionsConfig } from "node:util";
import { contextToCheckpoint } from "./adapters/context.ts";
import {
  parseSubcommand,
  posInt,
  readJsonInput,
  runHistoric,
  runInspect,
  runPrune,
  runValidate,
  TARGET_OPTS,
} from "./cli-commands.ts";
import { loadRetconConfig, type ResolvedRetconConfig } from "./config.ts";
import { isRetconError, RetconError } from "./errors.ts";
import { compileSteps, gitState } from "./ir.ts";
import {
  type CuratedCheckpoint,
  type PromptStyle,
  type ThinkingLevel,
  validateCheckpoint,
} from "./manifest.ts";
import { loadPiMessages } from "./pi-loader.ts";
import { createRetconServer } from "./serve.ts";
import { compileSession, planCompileFiles, resolvePrefixThinking } from "./session.ts";
import { tailRounds } from "./splice.ts";

const PKG = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const USAGE = `retcon v${PKG.version} — deterministic synthetic session compiler

Usage:
  retcon compile  --cwd <dir> [--checkpoint <file> | --from-context <file|-> | --goal <text> --files a,b] [options]
  retcon start    --cwd <dir> [same options as compile; launches the harness session via its launch spec]
  retcon historic --cwd <dir> [--slices <file> | stdin] [--slice-id <id>] [--mode auto|native|synthetic] [options]
  retcon prune    <session.jsonl> --cwd <dir> [--out-dir <dir>] [--refresh] [--keep-paths a,b] [--json]
  retcon validate [--checkpoint <file> | --slices <file> | --from-context <file>] [--cwd <dir>] [--json]
  retcon inspect  <session.jsonl> [--strict] [--json]
  retcon serve    [--port 7433] [--host 127.0.0.1] [--timeout <ms>] [--allow-remote --token <secret>]

Global:
  -h, --help      Show usage (or per-command options: retcon <cmd> --help)
  -v, --version   Print version`;

const COMPILE_OPTS: ParseArgsOptionsConfig = {
  ...TARGET_OPTS,
  checkpoint: { type: "string" },
  "from-context": { type: "string" },
  goal: { type: "string" },
  files: { type: "string" },
  baseline: { type: "string" },
  budget: { type: "string" },
  "max-single-file-bytes": { type: "string" },
  "prompt-style": { type: "string" },
  "prefix-thinking": { type: "string" },
  "prefix-api": { type: "string" },
  "prefix-provider": { type: "string" },
  "prefix-model": { type: "string" },
  tail: { type: "string" },
  "tail-rounds": { type: "string" },
  "max-tail-tokens": { type: "string" },
  "no-tail-prune": { type: "boolean", default: false },
  "refresh-tail-reads": { type: "boolean", default: false },
  "include-git-diff": { type: "boolean", default: false },
  "parent-session": { type: "string" },
  register: { type: "boolean", default: false },
  "print-cmd": { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false },
};

const PROMPT_STYLES: readonly PromptStyle[] = ["plain", "contract", "prose"];

function resolveCheckpointInput(v: Record<string, any>, cfg: ResolvedRetconConfig): CuratedCheckpoint {
  const rawStyle = v["prompt-style"] as string | undefined;
  if (rawStyle !== undefined && !PROMPT_STYLES.includes(rawStyle as PromptStyle)) {
    throw new RetconError("INVALID_INPUT", `Unknown --prompt-style ${rawStyle} (expected ${PROMPT_STYLES.join("|")})`);
  }
  const style = rawStyle as PromptStyle | undefined;
  const budget = posInt(v.budget, "budget");
  const single = posInt(v["max-single-file-bytes"], "max-single-file-bytes");
  const files = (v.files ?? "")
    .split(",")
    .map((s: string) => s.trim())
    .filter(Boolean);

  if (v["from-context"] !== undefined) {
    if (v["from-context"] === "-" && process.stdin.isTTY) {
      throw new RetconError("INVALID_INPUT", "--from-context - requires JSON on stdin");
    }
    return contextToCheckpoint(readJsonInput(v["from-context"], "--from-context"), {
      goal: v.goal,
      files,
      baseline: v.baseline,
      thinking: (v.thinking as ThinkingLevel | undefined) ?? cfg.thinking,
      promptStyle: style ?? cfg.promptStyle,
      maxReadBytes: budget ?? cfg.maxReadBytes,
      maxSingleFileBytes: single ?? cfg.maxSingleFileBytes,
    });
  }

  if (v.checkpoint || (!process.stdin.isTTY && !v.goal)) {
    const cp = validateCheckpoint(readJsonInput(v.checkpoint, "checkpoint"));
    const mergedOpts = {
      ...cp.options,
      ...(budget ? { maxReadBytes: budget } : {}),
      ...(single ? { maxSingleFileBytes: single } : {}),
      ...(style ? { prompt_style: style } : {}),
    };
    return style || budget || single ? validateCheckpoint({ ...cp, options: mergedOpts }) : cp;
  }

  if (!v.goal) {
    throw new RetconError(
      "INVALID_INPUT",
      "Supply --checkpoint <file>, --from-context <file|->, stdin JSON, or --goal <text>",
    );
  }
  return contextToCheckpoint(
    { goal: v.goal, files, ...(v.baseline ? { baseline_cmd: v.baseline } : {}) },
    {
      thinking: (v.thinking as ThinkingLevel | undefined) ?? cfg.thinking,
      promptStyle: style ?? cfg.promptStyle,
      maxReadBytes: budget ?? cfg.maxReadBytes,
      maxSingleFileBytes: single ?? cfg.maxSingleFileBytes,
    },
  );
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(USAGE);
    return;
  }
  if (cmd === "-v" || cmd === "--version") {
    console.log(PKG.version);
    return;
  }
  const rest = argv.slice(1);
  const cfg = loadRetconConfig();

  if (cmd === "serve") {
    const { values: v } = parseSubcommand(rest, {
      port: { type: "string", default: "7433" },
      host: { type: "string", default: "127.0.0.1" },
      timeout: { type: "string" },
      "allow-remote": { type: "boolean", default: false },
      token: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    });
    if (v.help) return void console.log(USAGE);
    const port = posInt(v.port as string, "port")!;
    const host = String(v.host);
    const token = (v.token as string | undefined) ?? process.env.RETCON_SERVE_TOKEN;
    const server = createRetconServer({
      host,
      allowRemote: Boolean(v["allow-remote"]),
      authToken: token,
      commandTimeoutMs: posInt(v.timeout as string | undefined, "timeout") ?? cfg.commandTimeoutMs,
    });
    server.listen(port, host, () => console.error(`retcon serve: http://${host}:${port}/v1/compile`));
    return;
  }

  if (cmd === "compile" || cmd === "start") {
    const { values: v } = parseSubcommand(rest, COMPILE_OPTS);
    if (v.help) return void console.log(USAGE);
    const cwd = resolve((v.cwd as string | undefined) ?? process.cwd());
    const checkpoint = resolveCheckpointInput(v, cfg);
    const commandTimeoutMs = posInt(v.timeout as string | undefined, "timeout") ?? cfg.commandTimeoutMs;

    if (v["dry-run"]) {
      const sel = planCompileFiles(cwd, checkpoint);
      const repo = gitState(cwd);
      const { prefixThinking } = resolvePrefixThinking(
        {
          thinking: v.thinking as ThinkingLevel | undefined,
          prefixThinking: v["prefix-thinking"] as ThinkingLevel | undefined,
        },
        checkpoint.recommended_thinking,
      );
      const steps = compileSteps({ ...checkpoint, files: sel.selected }, repo, prefixThinking, {
        includeGitDiff: Boolean(v["include-git-diff"]),
        downgraded: sel.downgraded,
        omitted: sel.omitted,
      });
      console.log(
        JSON.stringify({ dryRun: true, cwd, gitRepo: repo.repo, ...sel, stepCount: steps.length, steps }, null, 2),
      );
      return;
    }

    let tail = v.tail ? loadPiMessages(resolve(String(v.tail))) : undefined;
    const roundsN = posInt(v["tail-rounds"] as string | undefined, "tail-rounds");
    if (tail && roundsN) tail = tailRounds(tail, roundsN);

    const stdout = Boolean(v.stdout);
    const outDir = v["out-dir"]
      ? resolve(String(v["out-dir"]))
      : stdout
        ? undefined
        : mkdtempSync(join(tmpdir(), "retcon-"));
    const result = await compileSession({
      cwd,
      checkpoint,
      outDir,
      format: stdout ? "jsonl" : "file",
      commandTimeoutMs,
      tail,
      tailPrune: !v["no-tail-prune"],
      maxTailTokens: posInt(v["max-tail-tokens"] as string | undefined, "max-tail-tokens"),
      refreshTailReads: Boolean(v["refresh-tail-reads"]),
      includeGitDiff: Boolean(v["include-git-diff"]),
      parentSession: v["parent-session"] ? resolve(String(v["parent-session"])) : undefined,
      register: Boolean(v.register),
      target: {
        harness: (v.harness as any) ?? cfg.harness,
        api: (v.api as string | undefined) ?? cfg.api,
        provider: (v.provider as string | undefined) ?? cfg.provider,
        model: (v.model as string | undefined) ?? cfg.model,
        thinking: (v.thinking as ThinkingLevel | undefined) ?? undefined,
        dialect: (v.dialect as string | undefined) ?? cfg.dialect,
        prefixThinking: v["prefix-thinking"] as ThinkingLevel | undefined,
        prefixApi: v["prefix-api"] as string | undefined,
        prefixProvider: v["prefix-provider"] as string | undefined,
        prefixModel: v["prefix-model"] as string | undefined,
      },
    });
    if (cmd === "start") {
      if (!result.launch) {
        throw new RetconError("INVALID_HARNESS", `harness ${result.harness} has no launch command (use pi or claude-code)`);
      }
      const child = spawnSync(result.launch.cmd, result.launch.args, { cwd: result.launch.cwd, stdio: "inherit" });
      process.exit(child.status ?? 0);
    }
    for (const w of result.warnings) console.error(`retcon: warning: ${w}`);
    if (v["print-cmd"]) {
      if (!result.launch) {
        throw new RetconError("INVALID_HARNESS", `harness ${result.harness} has no launch command (use pi or claude-code)`);
      }
      process.stdout.write(`${result.launch.shell}\n`);
      return;
    }
    if (stdout) process.stdout.write(result.jsonl ?? "");
    else console.log(v.json ? JSON.stringify(result, null, 2) : result.path);
    return;
  }

  if (cmd === "validate") return runValidate(rest, cfg, USAGE);
  if (cmd === "inspect") return runInspect(rest, USAGE);
  if (cmd === "historic") return await runHistoric(rest, cfg, USAGE);
  if (cmd === "prune") return await runPrune(rest, USAGE);

  throw new RetconError("INVALID_INPUT", `Unknown command: ${cmd}\n\n${USAGE}`);
}

main().catch((err) => {
  const code = isRetconError(err) ? err.exitCode : 1;
  const tag = isRetconError(err) ? `[${err.code}] ` : "";
  console.error(`retcon: ${tag}${err instanceof Error ? err.message : String(err)}`);
  process.exit(code);
});
