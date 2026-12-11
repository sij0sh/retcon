#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { contextToCheckpoint } from "./adapters/context.ts";
import { loadRetconConfig, type ResolvedRetconConfig } from "./config.ts";
import { writeForkedSession } from "./emitters/index.ts";
import { isRetconError, RetconError } from "./errors.ts";
import { compileHistoricSliceSet, historicPrompt, type HistoricMode, validateHistoricSliceSet } from "./historic.ts";
import { compileSteps, gitState } from "./ir.ts";
import {
  type CuratedCheckpoint,
  type PromptStyle,
  selectFiles,
  type ThinkingLevel,
  validateCheckpoint,
} from "./manifest.ts";
import {
  approxTokens,
  dropPairs,
  errorRetryIds,
  loadPiMessages,
  refreshReads,
  supersededIds,
  uncitedIds,
} from "./prune.ts";
import { createRetconServer } from "./serve.ts";
import { compileSession } from "./session.ts";
import { editedPaths, lastThought, pairIntegrity, signatureIntegrity, tailRounds } from "./splice.ts";

const PKG = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const USAGE = `retcon v${PKG.version} — deterministic synthetic session compiler

Usage:
  retcon compile  --cwd <dir> [--checkpoint <file> | --from-context <file|-> | --goal <text> --files a,b] [options]
  retcon start    --cwd <dir> [same options as compile; launches pi --session <fork>]
  retcon historic --cwd <dir> [--slices <file> | stdin] [--slice-id <id>] [--mode auto|native|synthetic] [options]
  retcon prune    <session.jsonl> --cwd <dir> [--out-dir <dir>] [--refresh] [--keep-paths a,b] [--json]
  retcon validate [--checkpoint <file> | --slices <file> | --from-context <file>] [--cwd <dir>] [--json]
  retcon inspect  <session.jsonl> [--strict] [--json]
  retcon serve    [--port 7433] [--host 127.0.0.1] [--timeout <ms>] [--allow-remote --token <secret>]

Global:
  -h, --help      Show usage (or per-command options: retcon <cmd> --help)
  -v, --version   Print version`;

const TARGET_OPTS: ParseArgsOptionsConfig = {
  cwd: { type: "string" },
  harness: { type: "string" },
  dialect: { type: "string" },
  api: { type: "string" },
  provider: { type: "string" },
  model: { type: "string" },
  thinking: { type: "string" },
  "out-dir": { type: "string" },
  stdout: { type: "boolean", default: false },
  json: { type: "boolean", default: false },
  timeout: { type: "string" },
  help: { type: "boolean", short: "h", default: false },
};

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
  "dry-run": { type: "boolean", default: false },
};

function parseSubcommand(args: string[], options: ParseArgsOptionsConfig, allowPositionals = false) {
  try {
    return parseArgs({ args, options, strict: true, allowPositionals });
  } catch (err) {
    throw new RetconError("INVALID_INPUT", err instanceof Error ? err.message : String(err), { cause: err });
  }
}

function posInt(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new RetconError("INVALID_INPUT", `--${flag} must be a positive integer`);
  return n;
}

function readJsonInput(file: string | undefined, label: string): unknown {
  const src = file && file !== "-" ? readFileSync(file, "utf8") : readFileSync(0, "utf8");
  try {
    return JSON.parse(src);
  } catch (err) {
    throw new RetconError(
      "INVALID_INPUT",
      `${label}: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
      { cause: err },
    );
  }
}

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
      const sel = selectFiles(
        cwd,
        checkpoint.files,
        checkpoint.options?.maxReadBytes ?? cfg.maxReadBytes,
        checkpoint.options?.maxSingleFileBytes ?? cfg.maxSingleFileBytes,
      );
      const repo = gitState(cwd);
      const thinking = (v.thinking as ThinkingLevel | undefined) ?? checkpoint.recommended_thinking ?? cfg.thinking;
      const steps = compileSteps({ ...checkpoint, files: sel.selected }, repo, thinking, {
        includeGitDiff: Boolean(v["include-git-diff"]),
        downgraded: sel.downgraded,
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
      target: {
        harness: cmd === "start" ? "pi" : ((v.harness as any) ?? cfg.harness),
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
      const child = spawnSync("pi", ["--session", result.fork!], { cwd, stdio: "inherit" });
      process.exit(child.status ?? 0);
    }
    for (const w of result.warnings) console.error(`retcon: warning: ${w}`);
    if (stdout) process.stdout.write(result.jsonl ?? "");
    else console.log(v.json ? JSON.stringify(result, null, 2) : result.path);
    return;
  }

  if (cmd === "validate") {
    const { values: v } = parseSubcommand(rest, {
      cwd: { type: "string" },
      checkpoint: { type: "string" },
      slices: { type: "string" },
      "from-context": { type: "string" },
      goal: { type: "string" },
      budget: { type: "string" },
      "max-single-file-bytes": { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    });
    if (v.help) return void console.log(USAGE);
    const cwd = resolve((v.cwd as string | undefined) ?? process.cwd());
    if (v.slices) {
      const set = validateHistoricSliceSet(readJsonInput(String(v.slices), "--slices"));
      console.log(JSON.stringify({ valid: true, kind: "historic-slice-set", sliceCount: set.slices.length }, null, 2));
      return;
    }
    const cp =
      v["from-context"] !== undefined
        ? contextToCheckpoint(readJsonInput(String(v["from-context"]), "--from-context"), {
            goal: v.goal as string | undefined,
          })
        : validateCheckpoint(readJsonInput(v.checkpoint as string | undefined, "checkpoint"));
    const sel = selectFiles(
      cwd,
      cp.files,
      posInt(v.budget as string | undefined, "budget") ?? cp.options?.maxReadBytes ?? cfg.maxReadBytes,
      posInt(v["max-single-file-bytes"] as string | undefined, "max-single-file-bytes") ??
        cp.options?.maxSingleFileBytes ??
        cfg.maxSingleFileBytes,
    );
    console.log(JSON.stringify({ valid: true, kind: "curated-checkpoint.v2", ...sel }, null, 2));
    return;
  }

  if (cmd === "inspect") {
    const { values: v, positionals } = parseSubcommand(
      rest,
      {
        strict: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      true,
    );
    if (v.help) return void console.log(USAGE);
    const file = positionals[0];
    if (!file) throw new RetconError("INVALID_INPUT", "inspect requires a <session.jsonl> path");
    const msgs = loadPiMessages(resolve(file));
    const pairsStatus = pairIntegrity(msgs);
    const sigStatus = signatureIntegrity(msgs);
    const report = {
      file: resolve(file),
      messageCount: msgs.length,
      approxTokens: approxTokens(msgs),
      editedPaths: editedPaths(msgs),
      hasLastThought: Boolean(lastThought(msgs)),
      pairIntegrity: pairsStatus,
      signatureIntegrity: sigStatus,
      ok: pairsStatus.orphanedResults.length === 0 && pairsStatus.danglingCalls.length === 0 && sigStatus.length === 0,
    };
    console.log(JSON.stringify(report, null, 2));
    if (v.strict && !report.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "historic") {
    const { values: v } = parseSubcommand(rest, {
      ...TARGET_OPTS,
      slices: { type: "string" },
      "slice-id": { type: "string" },
      mode: { type: "string", default: "auto" },
      "max-tokens": { type: "string" },
      "max-read-bytes": { type: "string" },
      "max-single-file-bytes": { type: "string" },
      question: { type: "string" },
    });
    if (v.help) return void console.log(USAGE);
    if (!v.slices && process.stdin.isTTY) {
      throw new RetconError("INVALID_INPUT", "Supply --slices <file> or pipe a HistoricSliceSet JSON on stdin");
    }
    const mode = String(v.mode) as HistoricMode;
    if (!["auto", "native", "synthetic"].includes(mode)) {
      throw new RetconError("INVALID_INPUT", `Unknown --mode ${mode} (expected auto|native|synthetic)`);
    }
    const cwd = resolve((v.cwd as string | undefined) ?? process.cwd());
    const set = validateHistoricSliceSet(readJsonInput(v.slices as string | undefined, "HistoricSliceSet"));
    const id = v["slice-id"] as string | undefined;
    const slices = id ? set.slices.filter((s) => s.slice_id === id) : set.slices;
    if (id && !slices.length) throw new RetconError("INVALID_INPUT", `${id} not in HistoricSliceSet`);
    const stdout = Boolean(v.stdout);
    const outDir = v["out-dir"]
      ? resolve(String(v["out-dir"]))
      : stdout
        ? undefined
        : mkdtempSync(join(tmpdir(), "retcon-"));
    const batch = await compileHistoricSliceSet(
      { ...set, slices },
      {
        cwd,
        mode,
        maxTokens: posInt(v["max-tokens"] as string | undefined, "max-tokens"),
        maxReadBytes: posInt(v["max-read-bytes"] as string | undefined, "max-read-bytes"),
        maxSingleFileBytes: posInt(v["max-single-file-bytes"] as string | undefined, "max-single-file-bytes"),
        commandTimeoutMs: posInt(v.timeout as string | undefined, "timeout") ?? cfg.commandTimeoutMs,
        outDir,
        format: stdout ? "jsonl" : "file",
        target: {
          harness: (v.harness as any) ?? cfg.harness,
          api: (v.api as string | undefined) ?? cfg.api,
          provider: (v.provider as string | undefined) ?? cfg.provider,
          model: (v.model as string | undefined) ?? cfg.model,
          thinking: (v.thinking as ThinkingLevel | undefined) ?? cfg.thinking,
          dialect: (v.dialect as string | undefined) ?? cfg.dialect,
        },
      },
    );
    for (const r of batch.results) for (const w of r.warnings) console.error(`retcon: ${r.sliceId}: warning: ${w}`);
    if (batch.noneFound) console.error("retcon: no slices to compile");
    const question = (v.question as string | undefined) ?? set.query?.goal ?? undefined;
    const bySlice = new Map(set.slices.map((s) => [s.slice_id, s]));
    const results = batch.results.map((r) => ({
      ...r,
      ...(question ? { prompt: historicPrompt(bySlice.get(r.sliceId)!, question) } : {}),
    }));
    if (stdout) for (const r of results) process.stdout.write(`${JSON.stringify(r)}\n`);
    else console.log(JSON.stringify({ query: batch.query, noneFound: batch.noneFound, results }, null, 2));
    return;
  }

  if (cmd === "prune") {
    const { values: v, positionals } = parseSubcommand(
      rest,
      {
        cwd: { type: "string" },
        "out-dir": { type: "string" },
        refresh: { type: "boolean", default: false },
        "keep-paths": { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      true,
    );
    if (v.help) return void console.log(USAGE);
    const sessionFile = positionals[0];
    if (!sessionFile) throw new RetconError("INVALID_INPUT", "prune requires a <session.jsonl> path");
    const cwd = resolve((v.cwd as string | undefined) ?? process.cwd());
    const outDir = v["out-dir"] ? resolve(String(v["out-dir"])) : mkdtempSync(join(tmpdir(), "retcon-"));
    const before = loadPiMessages(resolve(sessionFile));
    const drop = new Set<string>([...supersededIds(before), ...errorRetryIds(before)]);
    const keepPaths = (v["keep-paths"] as string | undefined)
      ?.split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (keepPaths?.length) for (const id of uncitedIds(before, keepPaths)) drop.add(id);
    let messages = dropPairs(before, drop);
    let refreshed: string[] = [];
    if (v.refresh) {
      const r = await refreshReads(cwd, messages);
      messages = r.messages;
      refreshed = r.changed;
    }
    const { fork } = writeForkedSession(cwd, join(outDir, "sessions"), messages, Date.now() - 3600e3);
    const summary = {
      fork,
      droppedPairs: drop.size,
      refreshedFiles: refreshed,
      tokensBefore: approxTokens(before),
      tokensAfter: approxTokens(messages),
    };
    console.log(v.json ? JSON.stringify(summary, null, 2) : fork);
    return;
  }

  throw new RetconError("INVALID_INPUT", `Unknown command: ${cmd}\n\n${USAGE}`);
}

main().catch((err) => {
  const code = isRetconError(err) ? err.exitCode : 1;
  const tag = isRetconError(err) ? `[${err.code}] ` : "";
  console.error(`retcon: ${tag}${err instanceof Error ? err.message : String(err)}`);
  process.exit(code);
});
