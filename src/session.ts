// compileSession(): the single entry point. Planner → Executor → Dialect → Emitter.
// Stateless and concurrency-safe: no process.env / process.cwd mutation.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lookupPiModelApi, type ApiSource } from "./config.ts";
import { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_THINKING } from "./defaults.ts";
import { apiFor, modelHints, resolveDialect, type DialectKind } from "./dialects/index.ts";
import { resolveEmitter, type EmitContext, type Harness, type LaunchSpec } from "./emitters/index.ts";
import { RetconError } from "./errors.ts";
import { defaultReadRunner, executeSteps } from "./executor.ts";
import { compileSteps, findGoalOverlappingInvariants, gitState, renderTurn1 } from "./ir.ts";
import {
  DEFAULT_MAX_READ_BYTES,
  DEFAULT_MAX_SINGLE_FILE_BYTES,
  filePath,
  selectFiles,
  validateCheckpoint,
  type CuratedCheckpoint,
  type FileSlice,
  type FileSpec,
  type SelectFilesResult,
  type ThinkingLevel,
} from "./manifest.ts";
import { nodeRunner, type WorkspaceRunner } from "./node-runner.ts";
import { runHook, type PluginContext, type RetconPlugin } from "./plugins.ts";
import { approxTokens, type Msg } from "./prune.ts";
import { editedPaths, inferApiFor, pairIntegrity, prepareTail, rebaseMessages, refreshReads, signatureIntegrity, type TailReport } from "./splice.ts";

export interface CompileTarget {
  harness?: Harness;
  /** Pi API id (e.g. "openai-responses", "openai-completions", "anthropic-messages"). Inferred from the tail when omitted. */
  api?: string;
  provider?: string;
  model?: string;
  thinking?: ThinkingLevel;
  /** Dialect name/kind (plaintext|signed|instruct|plaintext_inject|signed_boundary|none; "deepseek" aliases plaintext); auto-resolved if omitted. */
  dialect?: string;
  /** Thinking level the synthetic prefix is shaped under ("off": no seeded thinking). Defaults to `thinking`. */
  prefixThinking?: ThinkingLevel;
  /** Pi API id stamped on the synthetic prefix; defaults to `api` when prefix provider/model match target. */
  prefixApi?: string;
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
  /** Write into the harness's canonical session store (Pi store / `~/.claude/projects/<slug>/`). */
  register?: boolean;
  /** Cancel tool execution early. */
  signal?: AbortSignal;
  /** Per-tool-call timeout in ms (default 60_000). */
  commandTimeoutMs?: number;
  plugins?: RetconPlugin[];
  /** Session display label; defaults to the first line of `checkpoint.task.goal`. `false` omits it. */
  title?: string | false;
}

/** First non-empty line, capped at 120 chars, for session labels (`session_info` / `custom-title`). */
function firstLineTitle(text: string): string | undefined {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return line ? line.slice(0, 120) : undefined;
}

export function resolveTitle(opt: string | false | undefined, fallback: string): string | undefined {
  if (opt === false) return undefined;
  return firstLineTitle(typeof opt === "string" ? opt : fallback);
}

export interface CompileResult {
  harness: Harness;
  dialect: DialectKind;
  api: string;
  /** How `api` was resolved (explicit flag/target > tail inference > Pi models registry > regex heuristic). */
  apiSource: ApiSource;
  /** Primary session file (absent when format "jsonl" used a temp dir). */
  path?: string;
  fork?: string;
  source?: string;
  jsonl?: string;
  /** Native session id (Pi fork header id; Claude session UUID). */
  sessionId?: string;
  /** True when the session was written into the harness's canonical store. */
  registered?: boolean;
  /** Exact argv to resume the compiled session (absent for `messages`). */
  launch?: LaunchSpec;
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
  turn1Chars: number;
  turn1Sha256: string;
  payloadSha256: string;
  /** Spliced tail messages that survived preparation (0 without a tail). */
  tailMessages: number;
  tailReport?: TailReport;
  /** Planned files skipped because the tail edits them. */
  tailEdited: string[];
  prefixThinking: ThinkingLevel;
  prefixApi: string;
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

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Target `api` shared with historic compiles. Precedence: explicit > inferred from the recorded
 * conversation (`tail` / `recording`) > harness default > Pi models registry > provider/model heuristic.
 */
export function resolveTargetApi(
  t: CompileTarget,
  o: { harness: Harness; provider: string; model: string; recorded?: Msg[]; recordedSource: "tail" | "recording" },
  warnings: string[],
): { api: string; apiSource: ApiSource } {
  const { harness, provider, model } = o;
  const inferredApi = !t.api && o.recorded?.length ? inferApiFor(o.recorded, provider, model) : undefined;
  // Claude Code transcripts are Anthropic-shaped regardless of provider/model defaults.
  const harnessApi = !t.api && !inferredApi && harness === "claude-code" ? "anthropic-messages" : undefined;
  const piModelApi = !t.api && !inferredApi && !harnessApi && harness === "pi" ? lookupPiModelApi(provider, model) : undefined;
  const heuristicApi = apiFor(provider, model);
  const api = t.api?.trim() || inferredApi || harnessApi || piModelApi || heuristicApi;
  const apiSource: ApiSource = t.api?.trim()
    ? "explicit"
    : inferredApi
      ? o.recordedSource
      : harnessApi
        ? "harness-default"
        : piModelApi
          ? "pi-models"
          : "heuristic";
  if (inferredApi && inferredApi !== heuristicApi) {
    warnings.push(`target.api omitted; inferred api=${inferredApi} from ${o.recordedSource} for ${provider}/${model} (heuristic was ${heuristicApi})`);
  }
  return { api, apiSource };
}

/** Identity hazards shared with historic compiles (always-on reasoning; unsigned Gemini tool calls). */
export function identityWarnings(o: { provider: string; model: string; thinking: ThinkingLevel; shapeKind: DialectKind; shapeApi: string }): string[] {
  const out: string[] = [];
  if (o.thinking === "off" && modelHints(o.provider, o.model).alwaysOnThinking) {
    out.push(`thinking=off requested for ${o.provider}/${o.model}, which requires reasoning enabled; the provider may reject or coerce it`);
  }
  if (o.shapeKind === "signed_boundary" && /^google-/i.test(o.shapeApi)) {
    out.push("synthetic tool calls carry no Gemini thoughtSignature; first live turn may fail on Gemini 3+");
  }
  return out;
}

/** Final gate before emit: whole tool pairs and api-compatible thinking signatures. */
export function assertIntegrity(messages: Msg[]): void {
  const integ = pairIntegrity(messages);
  if (integ.orphanedResults.length || integ.danglingCalls.length) {
    throw new RetconError(
      "INTEGRITY_ERROR",
      `pair integrity: orphaned results [${integ.orphanedResults.join(",")}], dangling calls [${integ.danglingCalls.join(",")}]`,
    );
  }
  const sigIssues = signatureIntegrity(messages, { requireSignature: true });
  if (sigIssues.length) {
    throw new RetconError(
      "INTEGRITY_ERROR",
      `signature integrity: ${sigIssues.map((x) => `msg[${x.index}] ${x.api}: ${x.reason}`).join("; ")}`,
    );
  }
}

/** Emit through the harness emitter; a temp `outDir` is removed again for unregistered "jsonl" output. */
export async function emitSession(
  harness: string | undefined,
  messages: Msg[],
  o: { outDir?: string; format: "file" | "jsonl"; tmpPrefix: string; ctx: Omit<EmitContext, "outDir"> },
) {
  const emitter = resolveEmitter(harness);
  const temp = !o.outDir;
  const outDir = o.outDir ?? mkdtempSync(join(tmpdir(), o.tmpPrefix));
  const emitted = await emitter.emit(messages, { ...o.ctx, outDir });
  const dropFiles = temp && o.format === "jsonl" && !emitted.registered;
  if (dropFiles) rmSync(outDir, { recursive: true, force: true });
  return {
    harness: emitter.harness,
    fields: {
      ...(dropFiles ? {} : { path: emitted.path, fork: emitted.fork, source: emitted.source }),
      ...(o.format === "jsonl" ? { jsonl: emitted.jsonl } : {}),
      ...(emitted.sessionId ? { sessionId: emitted.sessionId } : {}),
      ...(emitted.registered !== undefined ? { registered: emitted.registered } : {}),
      ...(emitted.launch ? { launch: emitted.launch } : {}),
    },
    // Stable across efforts/dialects: only the real tool payload, never ids, timestamps or details.
    payloadSha256: sha256(messages.filter((m) => m.role === "toolResult").map((m) => JSON.stringify(m.content)).join("\n")),
  };
}

/** File planning shared by `compileSession` and the CLI `--dry-run` preview, so the two cannot drift. */
export function planCompileFiles(
  cwd: string,
  cp: Pick<CuratedCheckpoint, "files" | "options" | "task">,
  planned?: FileSpec[],
): SelectFilesResult {
  return selectFiles(
    cwd,
    planned ?? cp.files,
    cp.options?.maxReadBytes ?? DEFAULT_MAX_READ_BYTES,
    cp.options?.maxSingleFileBytes ?? DEFAULT_MAX_SINGLE_FILE_BYTES,
    { wholeTargets: cp.task.targets },
  );
}

/** Thinking resolution shared by `compileSession` and the CLI `--dry-run` preview (prefix defaults to live). */
export function resolvePrefixThinking(
  target: { thinking?: ThinkingLevel; prefixThinking?: ThinkingLevel },
  recommended?: ThinkingLevel,
): { thinking: ThinkingLevel; prefixThinking: ThinkingLevel } {
  const thinking = target.thinking ?? recommended ?? DEFAULT_THINKING;
  return { thinking, prefixThinking: target.prefixThinking ?? thinking };
}

export async function compileSession(req: CompileRequest): Promise<CompileResult> {
  const t = req.target ?? {};
  const provider = t.provider ?? DEFAULT_PROVIDER;
  const model = t.model ?? DEFAULT_MODEL;
  const format = req.format ?? "file";
  let cp = validateCheckpoint(req.checkpoint);
  const { thinking, prefixThinking } = resolvePrefixThinking(t, cp.recommended_thinking);
  const prefixProvider = t.prefixProvider ?? provider;
  const prefixModel = t.prefixModel ?? model;

  const warnings: string[] = [];
  const harness = t.harness ?? "pi";
  const { api, apiSource } = resolveTargetApi(t, { harness, provider, model, recorded: req.tail, recordedSource: "tail" }, warnings);
  const samePrefixIdentity = prefixProvider === provider && prefixModel === model;
  const prefixPiApi =
    !t.prefixApi && !samePrefixIdentity && harness === "pi" ? lookupPiModelApi(prefixProvider, prefixModel) : undefined;
  const prefixApi = t.prefixApi?.trim() || (samePrefixIdentity ? api : prefixPiApi || apiFor(prefixProvider, prefixModel));

  // Live dialect governs tail prep and reporting; the prefix is shaped under its own
  // identity's dialect (a signed prefix under a plaintext live target, or vice versa,
  // must not inherit the live policy — see prefixDialect below).
  const dialect = resolveDialect({ dialect: t.dialect, api, provider, model, thinking });
  const inheritDialect = samePrefixIdentity && prefixApi === api ? t.dialect : undefined;
  const prefixDialect = resolveDialect({
    dialect: inheritDialect, api: prefixApi, provider: prefixProvider, model: prefixModel, thinking: prefixThinking,
  });
  if (t.dialect && !inheritDialect) {
    warnings.push(`explicit dialect ${t.dialect} not applied to differing prefix identity (${prefixProvider}/${prefixModel} via ${prefixApi}); prefix dialect auto-resolved`);
  }
  const ctx: PluginContext = { cwd: req.cwd, api, provider, model, thinking, dialect: dialect.kind };
  if (req.plugins?.length) cp = validateCheckpoint(await runHook(req.plugins, "checkpoint", cp, ctx));

  warnings.push(...identityWarnings({ provider, model, thinking, shapeKind: prefixDialect.kind, shapeApi: prefixApi }));
  // momentum-s0: a thinkingless prefix + "[Earlier turns ran without reasoning…]" note stalled DeepSeek (0 edits in 30 min).
  if (prefixThinking === "off" && thinking !== "off" && dialect.kind === "plaintext_inject" && modelHints(provider, model).warnThinkinglessPrefix) {
    warnings.push("prefixThinking=off on a plaintext_inject dialect: known to cause post-fork over-deliberation; prefer the live thinking level");
  }

  // 0. Tail: prepared first so the prefix can skip files the tail itself changes.
  const tail = req.tail?.length
    ? prepareTail(req.tail, {
        dialect: dialect.kind,
        prune: req.tailPrune,
        maxTailTokens: req.maxTailTokens,
        closingIdentity: { api, provider, model },
      })
    : undefined;
  if (tail?.report.strippedSignedThinking) {
    warnings.push(`stripped thinking from ${tail.report.strippedSignedThinking} signed-api tail turn(s) under ${dialect.kind} dialect`);
  }
  const tailEdited = tail ? editedPaths(tail.messages) : [];
  const planned = cp.files.filter((f) => !tailEdited.includes(filePath(f).replace(/^\.\//, "")));

  // Warn when verified_invariants merely restates task.goal (risks over-constraining seeded runs vs cold).
  if (cp.verified_invariants?.length) {
    const overlap = findGoalOverlappingInvariants(cp.task.goal, cp.verified_invariants);
    if (overlap.length > 0) {
      warnings.push(
        `verified_invariants overlaps task.goal (${overlap.length} item(s)): keep verified_invariants for out-of-band facts not already stated in the prompt`,
      );
    }
  }

  // 1. Plan
  const { selected, omitted, rejected, downgraded, bytes } = planCompileFiles(req.cwd, cp, planned);
  if (rejected.length > 0) {
    warnings.push(`blocked path(s) escaping cwd: ${rejected.join(", ")}`);
  }
  const effective: CuratedCheckpoint = { ...cp, files: selected };
  const turn1 = renderTurn1(effective);
  const repo = gitState(req.cwd);
  const startMs = Date.now() - 3600e3;
  const steps = await runHook(
    req.plugins,
    "steps",
    compileSteps(effective, repo, prefixThinking, { includeGitDiff: req.includeGitDiff, excludeDiffPaths: tailEdited, downgraded, omitted }),
    ctx,
  );

  // 2. Execute
  const runner =
    req.runner ??
    (harness === "pi"
      ? defaultReadRunner(req.cwd, { commandTimeoutMs: req.commandTimeoutMs })
      : nodeRunner(req.cwd, {
          commandTimeoutMs: req.commandTimeoutMs,
          readStyle: harness === "claude-code" ? "numbered" : "raw",
        }));
  const turns = await executeSteps(steps, runner, { signal: req.signal });
  const tailMessages =
    tail && req.refreshTailReads && tail.messages.length
      ? (await refreshReads(tail.messages, { cwd: req.cwd, runner, signal: req.signal, commandTimeoutMs: req.commandTimeoutMs })).messages
      : (tail?.messages ?? []);

  // 3. Dialect (+ splice)
  const prefix = prefixDialect.shape(turns, {
    provider: prefixProvider, model: prefixModel, thinking: prefixThinking, api: prefixApi, startMs,
  });
  const spliced = tailMessages.length ? rebaseMessages(tailMessages, prefix.at(-1)?.timestamp ?? startMs) : [];
  const messages = await runHook(req.plugins, "messages", [...prefix, ...spliced], ctx);
  assertIntegrity(messages);

  // 4. Emit
  const emitted = await emitSession(t.harness, messages, {
    outDir: req.outDir, format, tmpPrefix: "retcon-",
    ctx: {
      cwd: req.cwd, provider, model, thinking, prefixProvider, prefixModel, prefixThinking,
      startMs, parentSession: req.parentSession, register: req.register,
      title: resolveTitle(req.title, cp.task.goal), gitBranch: repo.branch || undefined,
    },
  });

  return {
    harness: emitted.harness,
    dialect: dialect.kind,
    api,
    apiSource,
    ...emitted.fields,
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
    turn1Chars: turn1.length,
    turn1Sha256: sha256(turn1),
    payloadSha256: emitted.payloadSha256,
    tailMessages: spliced.length,
    ...(tail ? { tailReport: tail.report } : {}),
    tailEdited,
    prefixThinking,
    prefixApi,
    prefixProvider,
    prefixModel,
    continuePrompt: continuePromptFor({ provider, model, thinking, prefixProvider, prefixModel, prefixThinking }),
  };
}
