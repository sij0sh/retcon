// Merge several ContextPackets (e.g. one per graph node) into one before `contextToCheckpoint`.
// Structural union only: item filtering (unverified pitfalls, non-human invariants, bad ranges)
// stays in the adapter so merged and unmerged packets filter identically.
import { posix } from "node:path";
import type { BaselineRecorded, RepoInfo } from "../manifest.ts";
import { RetconError } from "../errors.ts";
import type { ContextFileItem, ContextPacket, ContextRange } from "./context.ts";

export interface MergeContextOptions {
  /** Coalesce line intervals separated by at most this many lines (default 5). */
  rangeGap?: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && Boolean(v.trim());
/** Lexical normalize only (`./a\\b/../c` → `a/c`); containment is enforced later by checkpoint validation. */
const normPath = (p: string) => posix.normalize(p.trim().replace(/\\/g, "/"));

type Interval = [start: number, end: number];
type Pitfall = NonNullable<ContextPacket["pitfalls"]>[number];
type Invariant = NonNullable<ContextPacket["invariants"]>[number];

function intervalsOf(item: Record<string, unknown>): Interval[] | "whole" {
  if (Array.isArray(item.ranges) && item.ranges.length > 0) {
    const out: Interval[] = [];
    for (const r of item.ranges) {
      const [s, e] = Array.isArray(r) ? [Number(r[0]), Number(r[1])] : isObj(r) ? [Number(r.start), Number(r.end)] : [NaN, NaN];
      if (Number.isInteger(s) && s >= 1 && Number.isInteger(e) && e >= s) out.push([s, e]);
    }
    return out;
  }
  const off = typeof item.offset === "number" ? item.offset : undefined;
  const lim = typeof item.limit === "number" ? item.limit : undefined;
  if (off === undefined && lim === undefined) return "whole";
  const start = off ?? 1;
  if (!Number.isInteger(start) || start < 1 || (lim !== undefined && (!Number.isInteger(lim) || lim < 1))) return [];
  return [[start, lim === undefined ? Number.POSITIVE_INFINITY : start + lim - 1]];
}

function coalesce(intervals: Interval[], gap: number): Interval[] {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Interval[] = [];
  for (const [s, e] of sorted) {
    const last = out.at(-1);
    if (last && s - last[1] - 1 <= gap) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/** Append trimmed (optionally path-normalized) non-empty strings not seen before. */
function pushUnique(into: string[], items: unknown, norm: (s: string) => string = (s) => s.trim()) {
  if (!Array.isArray(items)) return;
  for (const x of items) {
    if (!nonEmpty(x)) continue;
    const v = norm(x);
    if (!into.includes(v)) into.push(v);
  }
}

/**
 * Union packets in order: files (first-seen order; a whole read subsumes slices; ranges/offset/limit
 * coalesced when overlapping or within `rangeGap` lines; symbols unioned), targets, write_paths,
 * repo_map, and pitfalls/invariants (exact duplicates dropped). goal/repo: last non-empty.
 * Baseline: last `baseline_recorded`, else last `baseline_cmd` (never both).
 */
export function mergeContextPackets(packets: unknown[], opts: MergeContextOptions = {}): ContextPacket {
  const gap = opts.rangeGap ?? 5;
  if (!Number.isInteger(gap) || gap < 0) throw new RetconError("INVALID_INPUT", "mergeContextPackets: rangeGap must be a non-negative integer");
  const files = new Map<string, { whole: boolean; intervals: Interval[]; symbols: string[] }>();
  const targets: string[] = [];
  const writePaths: string[] = [];
  const symbols: string[] = [];
  const tree: string[] = [];
  const pitfalls = new Map<string, Pitfall>();
  const invariants = new Map<string, Invariant>();
  let goal: string | undefined, repo: RepoInfo | undefined;
  let recorded: BaselineRecorded | undefined, cmd: string | undefined;

  packets.forEach((p, i) => {
    if (!isObj(p)) throw new RetconError("INVALID_CONTEXT", `context packet ${i} must be a JSON object`);
    if (nonEmpty(p.goal)) goal = p.goal.trim();
    if (isObj(p.repo)) repo = p.repo as RepoInfo;
    for (const item of Array.isArray(p.files) ? p.files : []) {
      const raw = nonEmpty(item) ? { path: item } : isObj(item) && nonEmpty(item.path) ? item : undefined;
      if (!raw) continue;
      const path = normPath(raw.path as string);
      const entry = files.get(path) ?? { whole: false, intervals: [], symbols: [] };
      files.set(path, entry);
      const iv = intervalsOf(raw);
      if (iv === "whole") entry.whole = true;
      else entry.intervals.push(...iv);
      pushUnique(entry.symbols, raw.symbols);
    }
    pushUnique(targets, p.targets, normPath);
    pushUnique(writePaths, p.write_paths, normPath);
    if (isObj(p.repo_map)) {
      pushUnique(symbols, p.repo_map.symbols);
      pushUnique(tree, p.repo_map.tree_paths, normPath);
    }
    for (const x of Array.isArray(p.pitfalls) ? p.pitfalls : []) {
      // Key parity with the adapter: a plain string counts as verified.
      const key = nonEmpty(x) ? `${x.trim()}\0false` : isObj(x) && nonEmpty(x.text) ? `${x.text.trim()}\0${x.verified === false}` : undefined;
      if (key && !pitfalls.has(key)) pitfalls.set(key, x as Pitfall);
    }
    for (const x of Array.isArray(p.invariants) ? p.invariants : []) {
      // Key parity with the adapter: a plain string or missing authority counts as human.
      const key = nonEmpty(x)
        ? `${x.trim()}\0human`
        : isObj(x) && nonEmpty(x.text)
          ? `${x.text.trim()}\0${String(x.authority ?? "human")}`
          : undefined;
      if (key && !invariants.has(key)) invariants.set(key, x as Invariant);
    }
    const rec = p.baseline_recorded;
    if (isObj(rec) && nonEmpty(rec.command) && typeof rec.content === "string") recorded = rec as unknown as BaselineRecorded;
    if (nonEmpty(p.baseline_cmd)) cmd = p.baseline_cmd.trim();
  });

  const outFiles: ContextFileItem[] = [];
  for (const [path, f] of files) {
    if (f.whole || !f.intervals.length) {
      if (f.whole) outFiles.push(path);
      continue;
    }
    const merged = coalesce(f.intervals, gap);
    const ranges: ContextRange[] = merged.filter(([, e]) => Number.isFinite(e)).map(([start, end]) => ({ start, end }));
    const sym = f.symbols.length ? { symbols: f.symbols } : {};
    if (ranges.length) outFiles.push({ path, ranges, ...sym });
    for (const [start] of merged.filter(([, e]) => !Number.isFinite(e))) outFiles.push({ path, offset: start, ...(ranges.length ? {} : sym) });
  }

  return {
    ...(goal ? { goal } : {}),
    ...(repo ? { repo } : {}),
    ...(outFiles.length ? { files: outFiles } : {}),
    ...(targets.length ? { targets } : {}),
    ...(writePaths.length ? { write_paths: writePaths } : {}),
    ...(symbols.length || tree.length
      ? { repo_map: { ...(symbols.length ? { symbols } : {}), ...(tree.length ? { tree_paths: tree } : {}) } }
      : {}),
    ...(pitfalls.size ? { pitfalls: [...pitfalls.values()] } : {}),
    ...(invariants.size ? { invariants: [...invariants.values()] } : {}),
    ...(recorded ? { baseline_recorded: recorded } : cmd ? { baseline_cmd: cmd } : {}),
  };
}
