// Historic interrogation: HistoricSliceSet → a frozen session as of a slice's end,
// for one-shot Q&A (mount `tools: []`). Never reads the live worktree or runs live commands.
//  - native (Pi recording present + end_entry_id): Pi's own model context at `end_entry_id` (compaction-aware).
//  - synthetic: Turn 1 framing (+ summary/skeleton/passages), `files_at_x` read via git/snapshots as of
//    `as_of.sha`, then the Pi span (if a Pi recording exists) trimmed to `maxTokens`.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lookupPiModelApi, type ApiSource } from "./config.ts";
import { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_THINKING } from "./defaults.ts";
import { apiFor, modelHints, resolveDialect, type DialectKind } from "./dialects/index.ts";
import { resolveEmitter, type Harness, type LaunchSpec } from "./emitters/index.ts";
import { RetconError } from "./errors.ts";
import { executeSteps, gitSnapshotRunner, historicText, repoPath, type GitSnapshotOptions } from "./executor.ts";
import type { Call, Step } from "./ir.ts";
import { DEFAULT_MAX_READ_BYTES, DEFAULT_MAX_SINGLE_FILE_BYTES, HEADER_LINES, type FileSlice, type ThinkingLevel } from "./manifest.ts";
import { runHook, type PluginContext, type RetconPlugin } from "./plugins.ts";
import { loadPiContext, piAncestryComplete } from "./pi-loader.ts";
import { approxTokens, type Msg } from "./prune.ts";
import type { CompileTarget } from "./session.ts";
import { inferApiFor, pairIntegrity, prepareTail, rebaseMessages, signatureIntegrity, type TailReport } from "./splice.ts";
import {
  type AsOfBasis,
  type HistoricPassage,
  type HistoricSlice,
  type HistoricSliceSet,
  resolveSlice,
  type SliceEndKind,
  validateHistoricSliceSet,
} from "./historic-contract.ts";

export { type AsOfBasis, type HistoricPassage, type HistoricSlice, type HistoricSliceSet, type SliceEndKind, validateHistoricSliceSet };

// ---------------------------------------------------------------- loaders

/** Pi's model context exactly as it stood at `entryId` (see `loadPiContext`). */
export const loadPiContextAt = (sessionFile: string, entryId: string): Msg[] => loadPiContext(sessionFile, entryId);

export interface SelectHistoricFilesResult {
  selected: FileSlice[];
  omitted: string[];
  downgraded: string[];
  bytes: number;
}

/** `selectFiles()` against the frozen tree (snapshots, then `git show <sha>:<path>`), never live disk. */
export function selectHistoricFiles(
  o: GitSnapshotOptions,
  files: string[],
  maxBytes = DEFAULT_MAX_READ_BYTES,
  maxSingleFileBytes = DEFAULT_MAX_SINGLE_FILE_BYTES,
): SelectHistoricFilesResult {
  const selected: FileSlice[] = [];
  const omitted: string[] = [];
  const downgraded: string[] = [];
  const seen = new Set<string>();
  let used = 0;
  for (const raw of files) {
    let path: string;
    try {
      path = repoPath(raw);
    } catch {
      omitted.push(raw);
      continue;
    }
    if (seen.has(path)) continue;
    seen.add(path);
    const text = historicText(o, path);
    if (text === undefined) {
      omitted.push(path);
      continue;
    }
    const size = Buffer.byteLength(text, "utf8");
    const header = size > maxSingleFileBytes;
    const cost = header ? Buffer.byteLength(text.split("\n").slice(0, HEADER_LINES).join("\n"), "utf8") : size;
    if (cost > maxSingleFileBytes || (selected.length >= 2 && used + cost > maxBytes)) {
      omitted.push(path);
      continue;
    }
    if (header) downgraded.push(path);
    selected.push(header ? { path, offset: 1, limit: HEADER_LINES } : { path });
    used += cost;
  }
  return { selected, omitted, downgraded, bytes: used };
}

// ---------------------------------------------------------------- rendering

const short = (sha: string | null | undefined) => (sha ? sha.slice(0, 12) : null);

/** Files dirty at X whose exact text is not in `file_snapshots` (reads show the anchor commit instead). */
export function unsnapshotted(slice: HistoricSlice): string[] {
  const snaps = slice.file_snapshots ?? {};
  return (slice.as_of?.dirty_paths ?? []).filter((p) => snaps[p] === undefined);
}

/** Closing assistant text: what point in time is loaded, and how trustworthy the file state is. */
export function historicClosing(raw: HistoricSlice): string {
  const slice = resolveSlice(raw);
  const when = slice.end_timestamp ?? "an unknown time";
  const anchor = slice.as_of.sha
    ? `commit ${short(slice.as_of.sha)}${slice.as_of.basis === "timestamp_inferred" ? " (inferred from time)" : ""}`
    : "no git commit";
  const lines = [`Session state as of ${when} (${anchor}) is loaded${slice.end_kind === "aborted" ? "; the session was cut off here" : ""}.`];
  const missing = unsnapshotted(slice);
  if (missing.length) lines.push(`Uncommitted at that point, shown as of the commit instead: ${missing.join(", ")}.`);
  lines.push("Ready to answer from this historical context only.");
  return lines.join(" ");
}

/** The one-shot question to send after the frozen history (separates evidenced rationale from inference). */
export function historicPrompt(slice: HistoricSlice, question: string): string {
  return [
    `Answer from this session as it stood at ${slice.end_timestamp ?? "this point"}; do not use tools.`,
    "Separate (a) decisions and tradeoffs the session states explicitly from (b) changes whose rationale it does not state. Do not invent rationale for (b).",
    "",
    `Question: ${question}`,
  ].join("\n");
}

/** Condensed transcript: `summary`, else legacy `card.skeleton`. */
const summaryText = (slice: HistoricSlice) => slice.summary || slice.card?.skeleton || undefined;

function turn1(slice: ReturnType<typeof resolveSlice>, goal: string, reads: boolean): string {
  const span = `${slice.start_timestamp ?? "?"} → ${slice.end_timestamp ?? "?"}`;
  const head = [
    `Historical session ${slice.session ?? slice.slice_id} (${slice.harness ?? "unknown harness"}), ${span}${slice.end_kind === "aborted" ? ", aborted" : ""}.`,
    `Topic: ${goal}`,
  ];
  if (slice.first_request) head.push(`Original request: ${slice.first_request}`);
  const parts = [head.join("\n")];
  const summary = summaryText(slice);
  if (summary) parts.push(`Recorded session (condensed transcript):\n${summary}`);
  else if (slice.passages?.length) {
    parts.push(
      `Recorded session (relevant excerpts):\n${slice.passages.map((p) => (p.source_kind ? `[${p.source_kind}] ${p.text}` : p.text)).join("\n\n")}`,
    );
  }
  if (reads) parts.push(`Read the repository as of ${slice.as_of.sha ? `commit ${short(slice.as_of.sha)}` : "that point"}.`);
  return parts.join("\n\n");
}

// ---------------------------------------------------------------- compile

export type HistoricMode = "auto" | "native" | "synthetic";

export interface HistoricCompileRequest {
  cwd: string;
  slice: HistoricSlice;
  /** Topic for synthetic Turn 1 (HistoricSliceSet.query.goal). */
  goal?: string | null;
  target?: CompileTarget;
  /** auto (default): native when a Pi recording's end_entry_id chains to a root in-file (and `native_branch_eligible` is not false); else synthetic. */
  mode?: HistoricMode;
  /** Cap on recorded conversation tokens (native context, or the Pi span in synthetic mode; default 40k there). */
  maxTokens?: number;
  maxReadBytes?: number;
  maxSingleFileBytes?: number;
  outDir?: string;
  format?: "file" | "jsonl";
  /** Write into the harness's canonical session store (see CompileRequest.register). */
  register?: boolean;
  signal?: AbortSignal;
  commandTimeoutMs?: number;
  plugins?: RetconPlugin[];
}

export interface HistoricCompileResult {
  sliceId: string;
  mode: "native" | "synthetic";
  harness: Harness;
  dialect: DialectKind;
  api: string;
  /** How `api` was resolved (explicit flag/target > Pi recording > Pi models registry > regex heuristic). */
  apiSource: ApiSource;
  path?: string;
  fork?: string;
  source?: string;
  jsonl?: string;
  sessionId?: string;
  registered?: boolean;
  launch?: LaunchSpec;
  thinking: ThinkingLevel;
  asOf: { sha: string | null; basis: AsOfBasis };
  endTimestamp: string | null;
  endKind: SliceEndKind;
  /** Frozen files read in the synthetic prefix. */
  files: string[];
  omitted: string[];
  downgraded: string[];
  /** Recorded conversation messages kept (native context or spliced Pi span). */
  recordedMessages: number;
  tailReport?: TailReport;
  approxTokens: number;
  messageCount: number;
  payloadSha256: string;
  warnings: string[];
}

const DEFAULT_SPAN_TOKENS = 40_000;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Pi recording on disk for this slice (the precondition for native mode and span splicing). */
function piRecording(slice: HistoricSlice): string | undefined {
  const f = slice.recording_file;
  return slice.harness === "pi" && typeof f === "string" && f && slice.end_entry_id && existsSync(f) ? f : undefined;
}

export async function compileHistoricSlice(req: HistoricCompileRequest): Promise<HistoricCompileResult> {
  const slice = resolveSlice(req.slice);
  const t = req.target ?? {};
  const provider = t.provider ?? DEFAULT_PROVIDER;
  const model = t.model ?? DEFAULT_MODEL;
  const thinking = t.thinking ?? DEFAULT_THINKING;
  const format = req.format ?? "file";
  const closing = historicClosing(slice);
  const warnings: string[] = [];

  const endId = slice.end_entry_id as string;
  const recording = piRecording(slice);
  // Inferred, not trusted from the producer: end_entry_id must chain to a root inside the recording.
  const piFile = recording && piAncestryComplete(recording, endId) ? recording : undefined;
  if (recording && !piFile) warnings.push(`end_entry_id ${endId} has incomplete ancestry in ${recording}: recorded span skipped`);
  const canNative = Boolean(piFile) && slice.native_branch_eligible !== false;
  const requested = req.mode ?? "auto";
  if (requested === "native" && !canNative) {
    const why = !recording
      ? "no Pi recording with end_entry_id on disk"
      : !piFile
        ? "end_entry_id ancestry incomplete in recording"
        : "native_branch_eligible is false";
    throw new Error(`${slice.slice_id}: not native-eligible (harness ${slice.harness}; ${why})`);
  }
  const mode: "native" | "synthetic" = requested === "synthetic" || !canNative ? "synthetic" : "native";

  const harness = t.harness ?? "pi";
  const recordedContext = piFile ? loadPiContext(piFile, endId) : undefined;
  const inferredApi = !t.api && recordedContext?.length ? inferApiFor(recordedContext, provider, model) : undefined;
  const harnessApi = !t.api && !inferredApi && harness === "claude-code" ? "anthropic-messages" : undefined;
  const piModelApi = !t.api && !inferredApi && !harnessApi && harness === "pi" ? lookupPiModelApi(provider, model) : undefined;
  const heuristicApi = apiFor(provider, model);
  const api = t.api?.trim() || inferredApi || harnessApi || piModelApi || heuristicApi;
  const apiSource: ApiSource = t.api?.trim()
    ? "explicit"
    : inferredApi
      ? "recording"
      : harnessApi
        ? "harness-default"
        : piModelApi
          ? "pi-models"
          : "heuristic";
  if (inferredApi && inferredApi !== heuristicApi) {
    warnings.push(`target.api omitted; inferred api=${inferredApi} from recording for ${provider}/${model} (heuristic was ${heuristicApi})`);
  }
  const dialect = resolveDialect({ dialect: t.dialect, api, provider, model, thinking });
  if (thinking === "off" && modelHints(provider, model).alwaysOnThinking) {
    warnings.push(`thinking=off requested for ${provider}/${model}, which requires reasoning enabled; the provider may reject or coerce it`);
  }
  if (dialect.kind === "signed_boundary" && /^google-/i.test(api)) {
    warnings.push("synthetic tool calls carry no Gemini thoughtSignature; first live turn may fail on Gemini 3+");
  }
  const ctx: PluginContext = { cwd: req.cwd, api, provider, model, thinking, dialect: dialect.kind };
  const tailDialect = thinking === "off" ? "none" : dialect.kind;

  let messages: Msg[];
  let tailReport: TailReport | undefined;
  let recorded = 0;
  let picked: SelectHistoricFilesResult = { selected: [], omitted: [], downgraded: [], bytes: 0 };
  let startMs = Date.parse(slice.start_timestamp ?? "") - 600_000;
  if (!Number.isFinite(startMs)) startMs = Date.now() - 3600e3;

  if (mode === "native") {
    const prepared = prepareTail(recordedContext!, {
      dialect: tailDialect, prune: "historic", maxTailTokens: req.maxTokens, closingText: closing,
      closingIdentity: { api, provider, model },
    });
    tailReport = prepared.report;
    messages = prepared.messages;
    if (!messages.length) throw new Error(`${slice.slice_id}: no complete turn survives up to ${endId}`);
    recorded = messages.length;
    if (typeof messages[0].timestamp === "number") startMs = messages[0].timestamp;
  } else {
    const frozen: GitSnapshotOptions = {
      cwd: req.cwd,
      sha: slice.as_of.sha,
      snapshots: slice.file_snapshots,
      commandTimeoutMs: req.commandTimeoutMs,
    };
    picked = selectHistoricFiles(frozen, slice.files_at_x, req.maxReadBytes, req.maxSingleFileBytes);
    const sha = slice.as_of.sha;
    const calls: Call[] = [
      ...(sha && /^[0-9a-f]{7,40}$/i.test(sha) ? [{ tool: "bash" as const, args: { command: `git log -n 5 --oneline ${sha}` } }] : []),
      ...picked.selected.map((f): Call => ({ tool: "read", args: f.offset === undefined ? { path: f.path } : { path: f.path, offset: f.offset, limit: f.limit } })),
    ];
    // Recorded Pi span first: the prefix's closing turn depends on whether one follows.
    let span: Msg[] = [];
    if (recordedContext) {
      const prepared = prepareTail(recordedContext, {
        dialect: tailDialect, prune: "historic", maxTailTokens: req.maxTokens ?? DEFAULT_SPAN_TOKENS, closingText: closing,
        closingIdentity: { api, provider, model },
      });
      tailReport = prepared.report;
      span = prepared.messages;
      recorded = span.length;
    }
    const think = thinking !== "off";
    const loaded = `Repository files as of ${sha ? `commit ${short(sha)}` : "that point"} are loaded; the recorded session follows.`;
    const steps: Step[] = [
      { user: turn1(slice, req.goal ?? slice.first_request ?? "this session", calls.length > 0) },
      ...(calls.length ? [{ ...(think ? { think: `Loading the repository as it was at ${slice.end_timestamp ?? "that point"}.` } : {}), calls, expectError: true }] : []),
      { ...(think ? { think: "Historical state loaded." } : {}), say: span.length ? loaded : closing },
    ];
    const executed = await executeSteps(
      await runHook(req.plugins, "steps", steps, ctx),
      gitSnapshotRunner(frozen),
      { signal: req.signal },
    );
    const prefix = dialect.shape(executed, { provider, model, thinking, api, startMs });
    span = rebaseMessages(span, prefix.at(-1)?.timestamp ?? startMs);
    if (!span.length && !summaryText(slice) && !slice.passages?.length) {
      warnings.push("no recorded conversation in slice (supply summary, card.skeleton, or passages for non-Pi recordings): rationale is not evidenced");
    }
    messages = [...prefix, ...span];
  }
  if (tailReport?.strippedSignedThinking) {
    warnings.push(`stripped thinking from ${tailReport.strippedSignedThinking} signed-api recorded turn(s) under ${tailDialect} dialect`);
  }
  if (unsnapshotted(slice).length) warnings.push(`dirty paths at snapshot time have no file_snapshots entry: ${unsnapshotted(slice).join(", ")}`);

  messages = await runHook(req.plugins, "messages", messages, ctx);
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

  const emitter = resolveEmitter(t.harness);
  const temp = !req.outDir;
  const outDir = req.outDir ?? mkdtempSync(join(tmpdir(), "retcon-historic-"));
  const emitted = await emitter.emit(messages, {
    cwd: req.cwd, outDir, provider, model, thinking, startMs,
    parentSession: piFile, register: req.register,
    title: (req.goal ?? slice.slice_id).slice(0, 120),
  });
  const dropFiles = temp && format === "jsonl" && !emitted.registered;
  if (dropFiles) rmSync(outDir, { recursive: true, force: true });

  return {
    sliceId: slice.slice_id,
    mode,
    harness: emitter.harness,
    dialect: dialect.kind,
    api,
    apiSource,
    ...(dropFiles ? {} : { path: emitted.path, fork: emitted.fork, source: emitted.source }),
    ...(format === "jsonl" ? { jsonl: emitted.jsonl } : {}),
    ...(emitted.sessionId ? { sessionId: emitted.sessionId } : {}),
    ...(emitted.registered !== undefined ? { registered: emitted.registered } : {}),
    ...(emitted.launch ? { launch: emitted.launch } : {}),
    thinking,
    asOf: { sha: slice.as_of.sha, basis: slice.as_of.basis },
    endTimestamp: slice.end_timestamp,
    endKind: slice.end_kind,
    files: picked.selected.map((f) => f.path),
    omitted: picked.omitted,
    downgraded: picked.downgraded,
    recordedMessages: recorded,
    ...(tailReport ? { tailReport } : {}),
    approxTokens: approxTokens(messages),
    messageCount: messages.length,
    payloadSha256: sha256(messages.filter((m) => m.role === "toolResult").map((m) => JSON.stringify(m.content)).join("\n")),
    warnings,
  };
}

export interface HistoricSetResult {
  query: { goal: string | null };
  /** Producer matched nothing (`coverage.none_found` or no slices): no sessions compiled. */
  noneFound: boolean;
  /** Oldest → newest by end_timestamp, for a chronological reduce. */
  results: HistoricCompileResult[];
}

/** Filesystem-safe dir name for an arbitrary slice id (`slice:abc` → `slice_abc`). */
const sliceDir = (id: string) => id.replace(/[^\w.-]/g, "_").replace(/^\.+/, "_") || "_";

/** Compile every slice of a set, oldest first. Per-slice files go to `<outDir>/<slice id>/`. */
export async function compileHistoricSliceSet(
  raw: unknown,
  opts: Omit<HistoricCompileRequest, "slice" | "goal">,
): Promise<HistoricSetResult> {
  const set = validateHistoricSliceSet(raw);
  const noneFound = set.coverage?.none_found === true || !set.slices.length;
  const goal = set.query?.goal ?? null;
  const ordered = [...set.slices].sort((a, b) => (a.end_timestamp ?? "").localeCompare(b.end_timestamp ?? "") || a.slice_id.localeCompare(b.slice_id));
  const results: HistoricCompileResult[] = [];
  for (const slice of noneFound ? [] : ordered) {
    results.push(await compileHistoricSlice({
      ...opts, slice, goal,
      outDir: opts.outDir ? join(opts.outDir, sliceDir(slice.slice_id)) : undefined,
    }));
  }
  return { query: { goal }, noneFound, results };
}
