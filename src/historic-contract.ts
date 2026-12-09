// Contract types and validator for `schemas/historic-slice-set.json`.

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
