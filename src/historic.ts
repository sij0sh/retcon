// Historic interrogation: `remember slices` HistoricSliceSet → a frozen session as of a slice's end,
// for one-shot Q&A (mount `tools: []`). Never reads the live worktree or runs live commands.
//  - native (Pi, native_branch_eligible): Pi's own model context at `end_entry_id` (compaction-aware).
//  - synthetic: Turn 1 framing (+ card skeleton), `files_at_x` read via git/snapshots as of `as_of.sha`,
//    then the Pi span (if a Pi recording exists) trimmed to `maxTokens`.
import { buildSessionContext, convertToLlm, migrateSessionEntries, parseSessionEntries } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_THINKING } from "./defaults.ts";
import { apiFor, resolveDialect, type DialectKind } from "./dialects/index.ts";
import { resolveEmitter, type Harness } from "./emitters/index.ts";
import { executeSteps, gitSnapshotRunner, historicText, repoPath, type GitSnapshotOptions } from "./executor.ts";
import type { Call, Step } from "./ir.ts";
import { DEFAULT_MAX_READ_BYTES, DEFAULT_MAX_SINGLE_FILE_BYTES, HEADER_LINES, type FileSlice, type ThinkingLevel } from "./manifest.ts";
import { runHook, type PluginContext, type RetconPlugin } from "./plugins.ts";
import { approxTokens, type Msg } from "./prune.ts";
import type { CompileTarget } from "./session.ts";
import { pairIntegrity, prepareTail, rebaseMessages, type TailReport } from "./splice.ts";

// ---------------------------------------------------------------- contract (schemas/historic-slice-set.json)

export type SliceStartKind = "root" | "compaction";
export type SliceEndKind = "compaction" | "clean_stop" | "tool_turn_end" | "aborted";
export type AsOfBasis = "witnessed_commit" | "timestamp_inferred" | "unavailable";
export type GateMode = "rerank" | "rerank-all" | "dense-z" | "lexical" | "none";
export type MlBackend = "subprocess" | "inprocess" | "unavailable";

export interface HistoricGate {
  mode: GateMode;
  threshold?: number | null;
  passages_per_slice?: number;
  probed: number;
  pairs_scored: number;
  admitted: number;
  stopped_early: boolean;
  ml_backend: MlBackend;
  ml_reason?: string | null;
}

export interface HistoricPassage {
  passage_idx: number;
  source_kind: string;
  text: string;
  score?: number;
}

export interface HistoricSlice {
  slice_id: string;
  recording_file: string;
  harness: string | null;
  session: string | null;
  independent_session: string | null;
  /** Leaf of the chain the span lies on; the span is start_entry_id..end_entry_id on root..leaf. */
  leaf_entry_id: string;
  /** Position of this span on its chain (0 = from root). */
  index: number;
  start_entry_id: string;
  end_entry_id: string;
  start_kind: SliceStartKind;
  end_kind: SliceEndKind;
  closed: boolean;
  start_timestamp: string | null;
  end_timestamp: string | null;
  est_tokens: number;
  native_branch_eligible: boolean;
  first_request: string;
  as_of: {
    sha: string | null;
    basis: AsOfBasis;
    object_resolved: boolean;
    reachable_from_head?: boolean;
    dirty_paths: string[];
    snapshot_missing?: string[];
  };
  files_at_x: string[];
  file_snapshots?: Record<string, string>;
  relevance: {
    score: number;
    rank: number;
    stage1_rank: number;
    gate_score?: number;
    channels: Record<string, number>;
    ranks: Record<string, number>;
    evidence: string[];
  };
  card?: {
    fields: { code: string; intent: string; rationale: string };
    priors: Record<string, number>;
    skeleton: string;
  };
  passages?: HistoricPassage[];
}

export interface HistoricSliceSet {
  query: {
    goal: string | null;
    paths: string[];
    historical_aliases: string[];
    symbols?: string[];
    symbol_shas?: string[];
    errors?: string[];
  };
  gate: HistoricGate;
  slices: HistoricSlice[];
  /** Funnel/scan stats; `none_found: true` when nothing matched (slices is then empty). */
  coverage: Record<string, unknown> & { none_found?: boolean };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

const SLICE_KEYS = [
  "slice_id", "recording_file", "harness", "session", "independent_session", "leaf_entry_id", "index",
  "start_entry_id", "end_entry_id", "start_kind", "end_kind", "closed", "start_timestamp", "end_timestamp",
  "est_tokens", "native_branch_eligible", "first_request", "as_of", "files_at_x", "relevance",
];
const START_KINDS: SliceStartKind[] = ["root", "compaction"];
const END_KINDS: SliceEndKind[] = ["compaction", "clean_stop", "tool_turn_end", "aborted"];
const BASES: AsOfBasis[] = ["witnessed_commit", "timestamp_inferred", "unavailable"];
const GATE_MODES: GateMode[] = ["rerank", "rerank-all", "dense-z", "lexical", "none"];
const ML_BACKENDS: MlBackend[] = ["subprocess", "inprocess", "unavailable"];

/** Zero-dep runtime guard matching schemas/historic-slice-set.json (unknown fields rejected). */
export function validateHistoricSliceSet(raw: unknown): HistoricSliceSet {
  const errs: string[] = [];
  const obj = (v: unknown, at: string, allowed: string[], required: string[]): Obj | undefined => {
    if (!isObj(v)) return void errs.push(`${at}: expected object`);
    for (const k of Object.keys(v)) if (!allowed.includes(k)) errs.push(`${at}.${k}: unknown field`);
    for (const k of required) if (!(k in v)) errs.push(`${at}.${k}: required`);
    return v;
  };
  const str = (v: unknown, at: string, nullable = false) => {
    if (!(typeof v === "string" && v) && !(nullable && v === null)) errs.push(`${at}: expected ${nullable ? "string or null" : "non-empty string"}`);
  };
  const strs = (v: unknown, at: string) => {
    if (v === undefined) return;
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) errs.push(`${at}: expected string[]`);
  };
  const oneOf = (v: unknown, at: string, vals: readonly unknown[]) => {
    if (!vals.includes(v)) errs.push(`${at}: expected one of ${vals.join("|")}`);
  };
  const int = (v: unknown, at: string, min: number) => {
    if (!(Number.isInteger(v) && (v as number) >= min)) errs.push(`${at}: expected integer >= ${min}`);
  };
  const bool = (v: unknown, at: string) => {
    if (typeof v !== "boolean") errs.push(`${at}: expected boolean`);
  };

  const set = obj(raw, "HistoricSliceSet", ["query", "gate", "slices", "coverage"], ["query", "gate", "slices", "coverage"]);
  if (!set) throw new Error(`Invalid HistoricSliceSet: ${errs.join("; ")}`);
  const q = obj(set.query, "query", ["goal", "paths", "historical_aliases", "symbols", "symbol_shas", "errors"], ["goal", "paths", "historical_aliases"]);
  if (q) {
    if (q.goal !== null && typeof q.goal !== "string") errs.push("query.goal: expected string or null");
    for (const k of ["paths", "historical_aliases", "symbols", "symbol_shas", "errors"]) strs(q[k], `query.${k}`);
  }
  const g = obj(
    set.gate,
    "gate",
    ["mode", "threshold", "passages_per_slice", "probed", "pairs_scored", "admitted", "stopped_early", "ml_backend", "ml_reason"],
    ["mode", "probed", "pairs_scored", "admitted", "stopped_early", "ml_backend"],
  );
  if (g) {
    oneOf(g.mode, "gate.mode", GATE_MODES);
    if (g.threshold !== undefined && g.threshold !== null && typeof g.threshold !== "number") {
      errs.push("gate.threshold: expected number or null");
    }
    if (g.passages_per_slice !== undefined) int(g.passages_per_slice, "gate.passages_per_slice", 0);
    for (const k of ["probed", "pairs_scored", "admitted"]) int(g[k], `gate.${k}`, 0);
    bool(g.stopped_early, "gate.stopped_early");
    oneOf(g.ml_backend, "gate.ml_backend", ML_BACKENDS);
    if (g.ml_reason !== undefined && g.ml_reason !== null && typeof g.ml_reason !== "string") {
      errs.push("gate.ml_reason: expected string or null");
    }
  }
  if (set.coverage !== undefined && !isObj(set.coverage)) errs.push("coverage: expected object");
  if (!Array.isArray(set.slices)) errs.push("slices: expected array");
  else
    set.slices.forEach((s, i) => {
      const at = `slices[${i}]`;
      const sl = obj(s, at, [...SLICE_KEYS, "file_snapshots", "card", "passages"], SLICE_KEYS);
      if (!sl) return;
      if (typeof sl.slice_id !== "string" || !/^slice:[0-9a-f]{12}$/.test(sl.slice_id)) errs.push(`${at}.slice_id: expected slice:<12 hex>`);
      for (const k of ["recording_file", "leaf_entry_id", "start_entry_id", "end_entry_id"]) str(sl[k], `${at}.${k}`);
      for (const k of ["harness", "session", "independent_session", "start_timestamp", "end_timestamp"]) str(sl[k], `${at}.${k}`, true);
      int(sl.index, `${at}.index`, 0);
      int(sl.est_tokens, `${at}.est_tokens`, 0);
      oneOf(sl.start_kind, `${at}.start_kind`, START_KINDS);
      oneOf(sl.end_kind, `${at}.end_kind`, END_KINDS);
      bool(sl.closed, `${at}.closed`);
      bool(sl.native_branch_eligible, `${at}.native_branch_eligible`);
      if (typeof sl.first_request !== "string") errs.push(`${at}.first_request: expected string`);
      strs(sl.files_at_x, `${at}.files_at_x`);
      if (!Array.isArray(sl.files_at_x)) errs.push(`${at}.files_at_x: expected string[]`);
      const a = obj(sl.as_of, `${at}.as_of`, ["sha", "basis", "object_resolved", "reachable_from_head", "dirty_paths", "snapshot_missing"], ["sha", "basis", "object_resolved", "dirty_paths"]);
      if (a) {
        str(a.sha, `${at}.as_of.sha`, true);
        oneOf(a.basis, `${at}.as_of.basis`, BASES);
        bool(a.object_resolved, `${at}.as_of.object_resolved`);
        if (a.reachable_from_head !== undefined) bool(a.reachable_from_head, `${at}.as_of.reachable_from_head`);
        strs(a.dirty_paths, `${at}.as_of.dirty_paths`);
        strs(a.snapshot_missing, `${at}.as_of.snapshot_missing`);
      }
      if (sl.file_snapshots !== undefined && (!isObj(sl.file_snapshots) || Object.values(sl.file_snapshots).some((x) => typeof x !== "string"))) {
        errs.push(`${at}.file_snapshots: expected Record<string, string>`);
      }
      const r = obj(
        sl.relevance,
        `${at}.relevance`,
        ["score", "rank", "stage1_rank", "gate_score", "channels", "ranks", "evidence"],
        ["score", "rank", "stage1_rank", "channels", "ranks", "evidence"],
      );
      if (r) {
        if (typeof r.score !== "number") errs.push(`${at}.relevance.score: expected number`);
        int(r.rank, `${at}.relevance.rank`, 1);
        int(r.stage1_rank, `${at}.relevance.stage1_rank`, 1);
        if (r.gate_score !== undefined && typeof r.gate_score !== "number") errs.push(`${at}.relevance.gate_score: expected number`);
        if (!isObj(r.channels)) errs.push(`${at}.relevance.channels: expected object`);
        if (!isObj(r.ranks)) errs.push(`${at}.relevance.ranks: expected object`);
        strs(r.evidence, `${at}.relevance.evidence`);
      }
      if (sl.card !== undefined) {
        const c = obj(sl.card, `${at}.card`, ["fields", "priors", "skeleton"], ["fields", "priors", "skeleton"]);
        if (c) {
          const f = obj(c.fields, `${at}.card.fields`, ["code", "intent", "rationale"], ["code", "intent", "rationale"]);
          if (f) for (const k of ["code", "intent", "rationale"]) if (typeof f[k] !== "string") errs.push(`${at}.card.fields.${k}: expected string`);
          if (!isObj(c.priors)) errs.push(`${at}.card.priors: expected object`);
          if (typeof c.skeleton !== "string") errs.push(`${at}.card.skeleton: expected string`);
        }
      }
      if (sl.passages !== undefined) {
        if (!Array.isArray(sl.passages)) errs.push(`${at}.passages: expected array`);
        else sl.passages.forEach((p, j) => {
          const ps = obj(p, `${at}.passages[${j}]`, ["passage_idx", "source_kind", "text", "score"], ["passage_idx", "source_kind", "text"]);
          if (ps) {
            int(ps.passage_idx, `${at}.passages[${j}].passage_idx`, 0);
            if (typeof ps.source_kind !== "string") errs.push(`${at}.passages[${j}].source_kind: expected string`);
            if (typeof ps.text !== "string") errs.push(`${at}.passages[${j}].text: expected string`);
            if (ps.score !== undefined && typeof ps.score !== "number") errs.push(`${at}.passages[${j}].score: expected number`);
          }
        });
      }
    });
  if (errs.length) throw new Error(`Invalid HistoricSliceSet: ${errs.join("; ")}`);
  return raw as HistoricSliceSet;
}

// ---------------------------------------------------------------- loaders

/**
 * Pi's model context exactly as it stood at `entryId` (walks parentId to root; latest compaction on the
 * path becomes its summary + kept entries), converted to LLM roles (summaries → user text).
 */
export function loadPiContextAt(sessionFile: string, entryId: string): Msg[] {
  const entries = parseSessionEntries(readFileSync(sessionFile, "utf8")) as any[];
  migrateSessionEntries(entries);
  const body = entries.filter((e) => e.type !== "session" && e.id);
  // buildSessionContext silently falls back to the file's last entry for an unknown id.
  if (!body.some((e) => e.id === entryId)) throw new Error(`entry ${entryId} not found in ${sessionFile}`);
  const { messages } = buildSessionContext(body, entryId);
  return (convertToLlm(messages as any) as Msg[]).map((m) =>
    typeof m.timestamp === "number" || m.timestamp === undefined ? m : { ...m, timestamp: Date.parse(String(m.timestamp)) },
  );
}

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
  return slice.as_of.dirty_paths.filter((p) => snaps[p] === undefined);
}

/** Closing assistant text: what point in time is loaded, and how trustworthy the file state is. */
export function historicClosing(slice: HistoricSlice): string {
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

function turn1(slice: HistoricSlice, goal: string, reads: boolean): string {
  const span = `${slice.start_timestamp ?? "?"} → ${slice.end_timestamp ?? "?"}`;
  const head = [
    `Historical session ${slice.session ?? slice.slice_id} (${slice.harness ?? "unknown harness"}), ${span}${slice.end_kind === "aborted" ? ", aborted" : ""}.`,
    `Topic: ${goal}`,
  ];
  if (slice.first_request) head.push(`Original request: ${slice.first_request}`);
  const parts = [head.join("\n")];
  if (slice.card?.skeleton) parts.push(`Recorded session (condensed transcript):\n${slice.card.skeleton}`);
  else if (slice.passages?.length) {
    parts.push(
      `Recorded session (relevant excerpts):\n${slice.passages.map((p) => `[${p.source_kind}] ${p.text}`).join("\n\n")}`,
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
  /** auto (default): native when Pi + native_branch_eligible + recording present; else synthetic. */
  mode?: HistoricMode;
  /** Cap on recorded conversation tokens (native context, or the Pi span in synthetic mode; default 40k there). */
  maxTokens?: number;
  maxReadBytes?: number;
  maxSingleFileBytes?: number;
  outDir?: string;
  format?: "file" | "jsonl";
  plugins?: RetconPlugin[];
}

export interface HistoricCompileResult {
  sliceId: string;
  mode: "native" | "synthetic";
  harness: Harness;
  dialect: DialectKind;
  path?: string;
  fork?: string;
  source?: string;
  jsonl?: string;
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

export async function compileHistoricSlice(req: HistoricCompileRequest): Promise<HistoricCompileResult> {
  const slice = req.slice;
  const t = req.target ?? {};
  const provider = t.provider ?? DEFAULT_PROVIDER;
  const model = t.model ?? DEFAULT_MODEL;
  const thinking = t.thinking ?? DEFAULT_THINKING;
  const format = req.format ?? "file";
  const dialect = resolveDialect({ dialect: t.dialect, provider, model, thinking });
  const api = apiFor(provider, model);
  const ctx: PluginContext = { cwd: req.cwd, provider, model, thinking, dialect: dialect.kind };
  const tailDialect = thinking === "off" ? "none" : dialect.kind;
  const closing = historicClosing(slice);
  const warnings: string[] = [];

  const piFile = slice.harness === "pi" && existsSync(slice.recording_file);
  const canNative = piFile && slice.native_branch_eligible;
  const requested = req.mode ?? "auto";
  if (requested === "native" && !canNative) {
    throw new Error(`${slice.slice_id}: not native-eligible (harness ${slice.harness}, eligible ${slice.native_branch_eligible}, recording ${piFile ? "present" : "missing"})`);
  }
  const mode: "native" | "synthetic" = requested === "synthetic" || !canNative ? "synthetic" : "native";

  let messages: Msg[];
  let tailReport: TailReport | undefined;
  let recorded = 0;
  let picked: SelectHistoricFilesResult = { selected: [], omitted: [], downgraded: [], bytes: 0 };
  let startMs = Date.parse(slice.start_timestamp ?? "") - 600_000;
  if (!Number.isFinite(startMs)) startMs = Date.now() - 3600e3;

  if (mode === "native") {
    const prepared = prepareTail(loadPiContextAt(slice.recording_file, slice.end_entry_id), {
      dialect: tailDialect, prune: "historic", maxTailTokens: req.maxTokens, closingText: closing,
      closingIdentity: { api, provider, model },
    });
    tailReport = prepared.report;
    messages = prepared.messages;
    if (!messages.length) throw new Error(`${slice.slice_id}: no complete turn survives up to ${slice.end_entry_id}`);
    recorded = messages.length;
    if (typeof messages[0].timestamp === "number") startMs = messages[0].timestamp;
  } else {
    const frozen: GitSnapshotOptions = { cwd: req.cwd, sha: slice.as_of.sha, snapshots: slice.file_snapshots };
    picked = selectHistoricFiles(frozen, slice.files_at_x, req.maxReadBytes, req.maxSingleFileBytes);
    const sha = slice.as_of.sha;
    const calls: Call[] = [
      ...(sha && /^[0-9a-f]{7,40}$/i.test(sha) ? [{ tool: "bash" as const, args: { command: `git log -n 5 --oneline ${sha}` } }] : []),
      ...picked.selected.map((f): Call => ({ tool: "read", args: f.offset === undefined ? { path: f.path } : { path: f.path, offset: f.offset, limit: f.limit } })),
    ];
    // Recorded Pi span first: the prefix's closing turn depends on whether one follows.
    let span: Msg[] = [];
    if (piFile) {
      const prepared = prepareTail(loadPiContextAt(slice.recording_file, slice.end_entry_id), {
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
    const executed = await executeSteps(await runHook(req.plugins, "steps", steps, ctx), gitSnapshotRunner(frozen));
    const prefix = dialect.shape(executed, { provider, model, thinking, api, startMs });
    span = rebaseMessages(span, prefix.at(-1)?.timestamp ?? startMs);
    if (!span.length && !slice.card && !slice.passages?.length) {
      warnings.push("no recorded conversation in the slice (non-Pi harness, no --cards): rationale is not evidenced; rerun `remember slices --cards`");
    }
    messages = [...prefix, ...span];
  }
  if (unsnapshotted(slice).length) warnings.push(`dirty at X without snapshot (rerun with --export-snapshots): ${unsnapshotted(slice).join(", ")}`);

  messages = await runHook(req.plugins, "messages", messages, ctx);
  const integ = pairIntegrity(messages);
  if (integ.orphanedResults.length || integ.danglingCalls.length) {
    throw new Error(`pair integrity: orphaned results [${integ.orphanedResults.join(",")}], dangling calls [${integ.danglingCalls.join(",")}]`);
  }

  const emitter = resolveEmitter(t.harness);
  const temp = !req.outDir;
  const outDir = req.outDir ?? mkdtempSync(join(tmpdir(), "retcon-historic-"));
  const emitted = emitter.emit(messages, {
    cwd: req.cwd, outDir, provider, model, thinking, startMs,
    parentSession: piFile ? slice.recording_file : undefined,
  });
  const dropFiles = temp && format === "jsonl";
  if (dropFiles) rmSync(outDir, { recursive: true, force: true });

  return {
    sliceId: slice.slice_id,
    mode,
    harness: emitter.harness,
    dialect: dialect.kind,
    ...(dropFiles ? {} : { path: emitted.path, fork: emitted.fork, source: emitted.source }),
    ...(format === "jsonl" ? { jsonl: emitted.jsonl } : {}),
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
  query: HistoricSliceSet["query"];
  gate: HistoricSliceSet["gate"];
  /** remember found nothing relevant (`coverage.none_found` or no slices): no sessions compiled. */
  noneFound: boolean;
  /** Oldest → newest by end_timestamp, for a chronological reduce. */
  results: HistoricCompileResult[];
}

/** Compile every slice of a set, oldest first. Per-slice files go to `<outDir>/<slice id>/`. */
export async function compileHistoricSliceSet(
  raw: unknown,
  opts: Omit<HistoricCompileRequest, "slice" | "goal">,
): Promise<HistoricSetResult> {
  const set = validateHistoricSliceSet(raw);
  const noneFound = set.coverage.none_found === true || !set.slices.length;
  const ordered = [...set.slices].sort((a, b) => (a.end_timestamp ?? "").localeCompare(b.end_timestamp ?? "") || a.slice_id.localeCompare(b.slice_id));
  const results: HistoricCompileResult[] = [];
  for (const slice of noneFound ? [] : ordered) {
    results.push(await compileHistoricSlice({
      ...opts, slice, goal: set.query.goal,
      outDir: opts.outDir ? join(opts.outDir, slice.slice_id.replace(":", "_")) : undefined,
    }));
  }
  return { query: set.query, gate: set.gate, noneFound, results };
}
