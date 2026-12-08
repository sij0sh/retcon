// compileSession(): the single entry point. Planner → Executor → Dialect → Emitter.
// Stateless and concurrency-safe: no process.env / process.cwd mutation.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_THINKING } from "./defaults.ts";
import { apiFor, resolveDialect } from "./dialects/index.ts";
import type { DialectKind } from "./dialects/types.ts";
import { resolveEmitter, type Harness } from "./emitters/index.ts";
import { executeSteps, piRunner, type ExecutedTurn, type WorkspaceRunner } from "./executor.ts";
import { compileSteps, gitState, renderRecallPacket, turn1For, type PreludeMode } from "./ir.ts";
import {
  DEFAULT_MAX_READ_BYTES,
  DEFAULT_MAX_SINGLE_FILE_BYTES,
  filePath,
  selectFiles,
  validateCheckpoint,
  type CuratedCheckpoint,
  type FileSlice,
  type PromptStyle,
  type ThinkingLevel,
} from "./manifest.ts";
import { runHook, type PluginContext, type RetconPlugin } from "./plugins.ts";
import { approxTokens, type Msg } from "./prune.ts";
import { editedPaths, pairIntegrity, prepareTail, rebaseMessages, refreshTailReads, type TailReport } from "./splice.ts";

export interface CompileTarget {
  harness?: Harness;
  provider?: string;
  model?: string;
  thinking?: ThinkingLevel;
  /** Dialect name/kind (deepseek|signed|instruct|plaintext_inject|signed_boundary|none); auto-resolved if omitted. */
  dialect?: string;
  /** Thinking level the synthetic prefix is shaped under ("off": no seeded thinking). Defaults to `thinking`. */
  prefixThinking?: ThinkingLevel;
  /** Provider/model stamped on the synthetic prefix; the fork switches back to provider/model at the boundary. */
  prefixProvider?: string;
  prefixModel?: string;
}

export const CONTINUE_PROMPT = "Proceed with the task.";

export interface CompileRequest {
  cwd: string;
  checkpoint: CuratedCheckpoint;
  target?: CompileTarget;
  /** Where session files go. Omitted: a temp dir, removed afterwards when format is "jsonl". */
  outDir?: string;
  /** "file" (default): keep files, return paths. "jsonl": also return the session text in `jsonl`. */
  format?: "file" | "jsonl";
  /** Override tool execution (defaults to Pi coding tools in `cwd`). */
  runner?: WorkspaceRunner;
  /** SpliceTail: real parent-session messages appended verbatim after the synthetic prefix (see splice.ts). */
  tail?: Msg[];
  /** Pair-level pruning inside the tail (superseded reads, errored retries). Default true. */
  tailPrune?: boolean;
  /** Upper bound on spliced tail tokens (drops oldest complete rounds first). */
  maxTailTokens?: number;
  /** Re-execute kept tail reads against disk when no later tail edit touches that path. */
  refreshTailReads?: boolean;
  /** Include a bounded `git diff` in Turn 2 when the repo is dirty (automatically excluding tail-edited paths). */
  includeGitDiff?: boolean | { maxBytes?: number };
  /** Pi: written as the fork header's `parentSession` (real parent instead of the synthetic source). */
  parentSession?: string;
  /** "recall": verbatim goal, recorded `remember investigate` packet, then reads (default "none"). */
  prelude?: PreludeMode;
  plugins?: RetconPlugin[];
}

export interface CompileResult {
  harness: Harness;
  dialect: DialectKind;
  /** Primary session file (absent when format "jsonl" used a temp dir). */
  path?: string;
  fork?: string;
  source?: string;
  jsonl?: string;
  thinking: ThinkingLevel;
  /** Unique paths read in the prefix (whole or sliced). */
  files: string[];
  /** Exact reads issued, in order (slices carry offset/limit). */
  fileSlices: FileSlice[];
  omitted: string[];
  /** Oversize unsliced files read as a header only. */
  downgraded: string[];
  /** Closing turn carries a primer (diagnosis / decisions / edit plan). */
  hasPrimer: boolean;
  /** Non-fatal shaping hazards (e.g. thinkingless prefix on a plaintext-thinking dialect). */
  warnings: string[];
  readBytes: number;
  approxTokens: number;
  messageCount: number;
  gitRepo: boolean;
  promptStyle: PromptStyle;
  turn1Chars: number;
  turn1Sha256: string;
  payloadSha256: string;
  /** Spliced tail messages that survived preparation (0 without a tail). */
  tailMessages: number;
  tailReport?: TailReport;
  /** Planned files skipped because the tail edits them. */
  tailEdited: string[];
  prelude: PreludeMode;
  prefixThinking: ThinkingLevel;
  prefixProvider: string;
  prefixModel: string;
  /** First live user message for the fork (notes a thinking/model switch at the boundary). */
  continuePrompt: string;
}

/** Live prompt; a one-line bracketed note when the prefix ran under a different model or thinking level. */
export function continuePromptFor(o: {
  provider: string; model: string; thinking: ThinkingLevel;
  prefixProvider: string; prefixModel: string; prefixThinking: ThinkingLevel;
}): string {
  const notes: string[] = [];
  if (o.prefixProvider !== o.provider || o.prefixModel !== o.model) notes.push(`model is now ${o.model}`);
  if (o.prefixThinking !== o.thinking) {
    notes.push(o.prefixThinking === "off" ? `reasoning is now on (${o.thinking})` : `thinking is now ${o.thinking}`);
  }
  if (!notes.length) return CONTINUE_PROMPT;
  const ran = o.prefixThinking === "off" ? "Earlier turns ran without reasoning" : `Earlier turns ran at thinking ${o.prefixThinking}`;
  return `${CONTINUE_PROMPT}\n\n[${ran}; ${notes.join(", ")}.]`;
}

/** Recall prelude: append what this compile actually confirmed on disk to the closing turn. */
function appendLedger(turns: ExecutedTurn[], baselineCmd: string | undefined, packetRows: number): ExecutedTurn[] {
  const calls = turns.flatMap((t) => ("calls" in t ? t.calls : []));
  const read = calls.filter((c) => c.tool === "read" && !c.result.isError).map((c) => (c.args as { path: string }).path);
  const base = baselineCmd ? calls.find((c) => c.tool === "bash" && (c.args as { command: string }).command === baselineCmd) : undefined;
  const parts = [`read ${read.length ? read.join(", ") : "nothing"}`];
  if (base) parts.push(`baseline ${base.result.isError ? "failed" : "ok"}`);
  const ledger = `Confirmed on disk this session: ${parts.join("; ")}. Packet items not re-checkable here: ${packetRows}.`;
  const out = [...turns];
  for (let i = out.length - 1; i >= 0; i--) {
    const t = out[i];
    if ("user" in t) break;
    out[i] = { ...t, say: t.say ? `${t.say}\n\n${ledger}` : ledger };
    break;
  }
  return out;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function compileSession(req: CompileRequest): Promise<CompileResult> {
  const t = req.target ?? {};
  const provider = t.provider ?? DEFAULT_PROVIDER;
  const model = t.model ?? DEFAULT_MODEL;
  const format = req.format ?? "file";
  let cp = validateCheckpoint(req.checkpoint);
  const thinking = t.thinking ?? cp.recommended_thinking ?? DEFAULT_THINKING;
  const prefixThinking = t.prefixThinking ?? thinking;
  const prefixProvider = t.prefixProvider ?? provider;
  const prefixModel = t.prefixModel ?? model;
  const prelude: PreludeMode = req.prelude ?? "none";
  // Dialect follows the live target; the prefix is shaped with the prefix thinking level (off → no thinking).
  const dialect = resolveDialect({ dialect: t.dialect, provider, model, thinking });
  const ctx: PluginContext = { cwd: req.cwd, provider, model, thinking, dialect: dialect.kind };
  if (req.plugins?.length) cp = validateCheckpoint(await runHook(req.plugins, "checkpoint", cp, ctx));

  const warnings: string[] = [];
  // momentum-s0: a thinkingless prefix + "[Earlier turns ran without reasoning…]" note stalled DeepSeek (0 edits in 30 min).
  if (prefixThinking === "off" && thinking !== "off" && dialect.kind === "plaintext_inject") {
    warnings.push("prefixThinking=off on a plaintext_inject dialect: known to cause post-fork over-deliberation; prefer the live thinking level");
  }

  // 0. Tail: prepared first so the prefix can skip files the tail itself changes.
  const tail = req.tail?.length
    ? prepareTail(req.tail, {
        dialect: prefixThinking === "off" ? "none" : dialect.kind,
        prune: req.tailPrune,
        maxTailTokens: req.maxTailTokens,
        closingIdentity: { api: apiFor(provider, model), provider, model },
      })
    : undefined;
  const tailEdited = tail ? editedPaths(tail.messages) : [];
  const planned = cp.files.filter((f) => !tailEdited.includes(filePath(f).replace(/^\.\//, "")));

  // 1. Plan
  const { selected, omitted, downgraded, bytes } = selectFiles(
    req.cwd,
    planned,
    cp.options?.maxReadBytes ?? DEFAULT_MAX_READ_BYTES,
    cp.options?.maxSingleFileBytes ?? DEFAULT_MAX_SINGLE_FILE_BYTES,
  );
  const effective: CuratedCheckpoint = { ...cp, files: selected };
  const turn1 = turn1For(effective, prelude);
  const repo = gitState(req.cwd);
  const startMs = Date.now() - 3600e3;
  const steps = await runHook(
    req.plugins,
    "steps",
    compileSteps(effective, repo, prefixThinking, { includeGitDiff: req.includeGitDiff, excludeDiffPaths: tailEdited, prelude, downgraded }),
    ctx,
  );

  // 2. Execute
  const runner = req.runner ?? piRunner(req.cwd);
  const executed = await executeSteps(steps, runner);
  const turns = prelude === "recall" ? appendLedger(executed, effective.baseline_cmd, renderRecallPacket(effective).rows) : executed;
  const tailMessages =
    tail && req.refreshTailReads && tail.messages.length
      ? (await refreshTailReads(tail.messages, { cwd: req.cwd, runner })).messages
      : (tail?.messages ?? []);

  // 3. Dialect (+ splice)
  const prefix = dialect.shape(turns, {
    provider: prefixProvider, model: prefixModel, thinking: prefixThinking, api: apiFor(prefixProvider, prefixModel), startMs,
  });
  const spliced = tailMessages.length ? rebaseMessages(tailMessages, prefix.at(-1)?.timestamp ?? startMs) : [];
  const messages = await runHook(req.plugins, "messages", [...prefix, ...spliced], ctx);
  const integ = pairIntegrity(messages);
  if (integ.orphanedResults.length || integ.danglingCalls.length) {
    throw new Error(
      `pair integrity: orphaned results [${integ.orphanedResults.join(",")}], dangling calls [${integ.danglingCalls.join(",")}]`,
    );
  }

  // 4. Emit
  const emitter = resolveEmitter(t.harness);
  const temp = !req.outDir;
  const outDir = req.outDir ?? mkdtempSync(join(tmpdir(), "retcon-"));
  const emitted = emitter.emit(messages, {
    cwd: req.cwd, outDir, provider, model, thinking, prefixProvider, prefixModel, prefixThinking,
    startMs, parentSession: req.parentSession,
  });
  const dropFiles = temp && format === "jsonl";
  if (dropFiles) rmSync(outDir, { recursive: true, force: true });

  // Stable across styles/efforts/dialects: only the real tool payload, never ids, timestamps or details.
  const payloadSha256 = sha256(
    messages
      .filter((m) => m.role === "toolResult")
      .map((m) => JSON.stringify(m.content))
      .join("\n"),
  );

  return {
    harness: emitter.harness,
    dialect: dialect.kind,
    ...(dropFiles ? {} : { path: emitted.path, fork: emitted.fork, source: emitted.source }),
    ...(format === "jsonl" ? { jsonl: emitted.jsonl } : {}),
    thinking,
    files: [...new Set(selected.map((f) => f.path))],
    fileSlices: selected,
    omitted,
    downgraded,
    hasPrimer: Boolean(effective.primer),
    warnings,
    readBytes: bytes,
    approxTokens: approxTokens(messages),
    messageCount: messages.length,
    gitRepo: repo.repo,
    promptStyle: effective.options?.prompt_style ?? "plain",
    turn1Chars: turn1.length,
    turn1Sha256: sha256(turn1),
    payloadSha256,
    tailMessages: spliced.length,
    ...(tail ? { tailReport: tail.report } : {}),
    tailEdited,
    prelude,
    prefixThinking,
    prefixProvider,
    prefixModel,
    continuePrompt: continuePromptFor({ provider, model, thinking, prefixProvider, prefixModel, prefixThinking }),
  };
}
