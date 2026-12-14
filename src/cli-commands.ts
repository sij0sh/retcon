import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { contextToCheckpoint } from "./adapters/context.ts";
import type { ResolvedRetconConfig } from "./config.ts";
import { writeForkedSession } from "./emitters/index.ts";
import { RetconError } from "./errors.ts";
import { compileHistoricSliceSet, historicPrompt, type HistoricMode, validateHistoricSliceSet } from "./historic.ts";
import { selectFiles, type ThinkingLevel, validateCheckpoint } from "./manifest.ts";
import {
  approxTokens,
  dropPairs,
  errorRetryIds,
  loadPiMessages,
  refreshReads,
  supersededIds,
  uncitedIds,
} from "./prune.ts";
import { editedPaths, lastThought, pairIntegrity, signatureIntegrity } from "./splice.ts";

export const TARGET_OPTS: ParseArgsOptionsConfig = {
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

export function parseSubcommand(args: string[], options: ParseArgsOptionsConfig, allowPositionals = false) {
  try {
    return parseArgs({ args, options, strict: true, allowPositionals });
  } catch (err) {
    throw new RetconError("INVALID_INPUT", err instanceof Error ? err.message : String(err), { cause: err });
  }
}

export function posInt(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new RetconError("INVALID_INPUT", `--${flag} must be a positive integer`);
  return n;
}

export function readJsonInput(file: string | undefined, label: string): unknown {
  let src: string;
  try {
    src = file && file !== "-" ? readFileSync(file, "utf8") : readFileSync(0, "utf8");
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new RetconError("INVALID_INPUT", `${label}: cannot read ${file && file !== "-" ? file : "stdin"} (${why})`, {
      cause: err,
    });
  }
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  if (!src.trim()) throw new RetconError("INVALID_INPUT", `${label}: empty input`);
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

export function runValidate(rest: string[], cfg: ResolvedRetconConfig, usage: string): void {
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
  if (v.help) return void console.log(usage);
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
}

export function runInspect(rest: string[], usage: string): void {
  const { values: v, positionals } = parseSubcommand(
    rest,
    {
      strict: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    true,
  );
  if (v.help) return void console.log(usage);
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
}

export async function runHistoric(rest: string[], cfg: ResolvedRetconConfig, usage: string): Promise<void> {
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
  if (v.help) return void console.log(usage);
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
}

export async function runPrune(rest: string[], usage: string): Promise<void> {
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
  if (v.help) return void console.log(usage);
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
}
