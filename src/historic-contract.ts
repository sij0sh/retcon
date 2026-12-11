// Contract types and validator for `schemas/historic-slice-set.json`.
// Tolerant reader: validates only the fields compilation reads; unknown fields are ignored, so producers
// can add ranking/telemetry fields without breaking retcon.

import { RetconError } from "./errors.ts";

export type SliceEndKind = "compaction" | "clean_stop" | "tool_turn_end" | "aborted";
export type AsOfBasis = "witnessed_commit" | "timestamp_inferred" | "unavailable";

export interface HistoricPassage {
  source_kind?: string;
  text: string;
}

export interface HistoricSlice {
  /** Any non-empty id; also names the slice's output dir in set compiles. */
  slice_id: string;
  recording_file?: string | null;
  harness?: string | null;
  session?: string | null;
  end_entry_id?: string | null;
  /** Default "clean_stop". */
  end_kind?: SliceEndKind;
  start_timestamp?: string | null;
  end_timestamp?: string | null;
  /** Optional opt-out: `false` forces synthetic. Eligibility is inferred (Pi recording on disk + end_entry_id chains to a root in-file). */
  native_branch_eligible?: boolean;
  first_request?: string;
  /** Default `{ sha: null, basis: "unavailable", dirty_paths: [] }`. */
  as_of?: {
    sha?: string | null;
    basis?: AsOfBasis;
    dirty_paths?: string[];
  };
  /** Default []. */
  files_at_x?: string[];
  file_snapshots?: Record<string, string>;
  /** Condensed transcript (preferred over `card.skeleton`). */
  summary?: string;
  card?: { skeleton?: string };
  passages?: HistoricPassage[];
}

export interface HistoricSliceSet {
  query?: { goal?: string | null };
  slices: HistoricSlice[];
  /** `none_found: true` when the producer matched nothing (slices then empty). */
  coverage?: { none_found?: boolean };
}

/** A slice with every optional field the compiler reads filled with its default. */
export interface ResolvedSlice extends HistoricSlice {
  session: string | null;
  harness: string | null;
  end_kind: SliceEndKind;
  start_timestamp: string | null;
  end_timestamp: string | null;
  first_request: string;
  as_of: { sha: string | null; basis: AsOfBasis; dirty_paths: string[] };
  files_at_x: string[];
}

export function resolveSlice(s: HistoricSlice): ResolvedSlice {
  return {
    ...s,
    session: s.session ?? null,
    harness: s.harness ?? null,
    end_kind: s.end_kind ?? "clean_stop",
    start_timestamp: s.start_timestamp ?? null,
    end_timestamp: s.end_timestamp ?? null,
    first_request: s.first_request ?? "",
    as_of: { sha: s.as_of?.sha ?? null, basis: s.as_of?.basis ?? "unavailable", dirty_paths: s.as_of?.dirty_paths ?? [] },
    files_at_x: s.files_at_x ?? [],
  };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

const END_KINDS: SliceEndKind[] = ["compaction", "clean_stop", "tool_turn_end", "aborted"];
const BASES: AsOfBasis[] = ["witnessed_commit", "timestamp_inferred", "unavailable"];

/** Zero-dep runtime guard matching schemas/historic-slice-set.json (unknown fields ignored). */
export function validateHistoricSliceSet(raw: unknown): HistoricSliceSet {
  const errs: string[] = [];
  const optObj = (v: unknown, at: string): Obj | undefined => {
    if (v === undefined) return undefined;
    if (!isObj(v)) return void errs.push(`${at}: expected object`);
    return v;
  };
  const optStr = (v: unknown, at: string, nullable = true) => {
    if (v === undefined || (nullable && v === null)) return;
    if (typeof v !== "string") errs.push(`${at}: expected string${nullable ? " or null" : ""}`);
  };
  const optStrs = (v: unknown, at: string) => {
    if (v === undefined) return;
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) errs.push(`${at}: expected string[]`);
  };
  const optOneOf = (v: unknown, at: string, vals: readonly unknown[]) => {
    if (v !== undefined && !vals.includes(v)) errs.push(`${at}: expected one of ${vals.join("|")}`);
  };

  if (!isObj(raw)) throw new RetconError("INVALID_SLICE_SET", "Invalid HistoricSliceSet: HistoricSliceSet: expected object");
  const q = optObj(raw.query, "query");
  if (q) optStr(q.goal, "query.goal");
  const cov = optObj(raw.coverage, "coverage");
  if (cov && cov.none_found !== undefined && typeof cov.none_found !== "boolean") errs.push("coverage.none_found: expected boolean");
  if (!Array.isArray(raw.slices)) errs.push("slices: required array");
  else
    raw.slices.forEach((s, i) => {
      const at = `slices[${i}]`;
      if (!isObj(s)) {
        errs.push(`${at}: expected object`);
        return;
      }
      if (typeof s.slice_id !== "string" || !s.slice_id) errs.push(`${at}.slice_id: required non-empty string`);
      for (const k of ["recording_file", "harness", "session", "end_entry_id", "start_timestamp", "end_timestamp"]) optStr(s[k], `${at}.${k}`);
      for (const k of ["first_request", "summary"]) optStr(s[k], `${at}.${k}`, false);
      optOneOf(s.end_kind, `${at}.end_kind`, END_KINDS);
      if (s.native_branch_eligible !== undefined && typeof s.native_branch_eligible !== "boolean") {
        errs.push(`${at}.native_branch_eligible: expected boolean`);
      }
      optStrs(s.files_at_x, `${at}.files_at_x`);
      const a = optObj(s.as_of, `${at}.as_of`);
      if (a) {
        optStr(a.sha, `${at}.as_of.sha`);
        optOneOf(a.basis, `${at}.as_of.basis`, BASES);
        optStrs(a.dirty_paths, `${at}.as_of.dirty_paths`);
      }
      if (s.file_snapshots !== undefined && (!isObj(s.file_snapshots) || Object.values(s.file_snapshots).some((x) => typeof x !== "string"))) {
        errs.push(`${at}.file_snapshots: expected Record<string, string>`);
      }
      const c = optObj(s.card, `${at}.card`);
      if (c) optStr(c.skeleton, `${at}.card.skeleton`, false);
      if (s.passages !== undefined) {
        if (!Array.isArray(s.passages)) errs.push(`${at}.passages: expected array`);
        else
          s.passages.forEach((p, j) => {
            const pat = `${at}.passages[${j}]`;
            if (!isObj(p)) {
              errs.push(`${pat}: expected object`);
              return;
            }
            if (typeof p.text !== "string") errs.push(`${pat}.text: required string`);
            optStr(p.source_kind, `${pat}.source_kind`, false);
          });
      }
    });
  if (errs.length) throw new RetconError("INVALID_SLICE_SET", `Invalid HistoricSliceSet: ${errs.join("; ")}`);
  return raw as unknown as HistoricSliceSet;
}
