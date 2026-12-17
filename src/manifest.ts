import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, posix, relative, resolve } from "node:path";
import { RetconError } from "./errors.ts";

export type ThinkingLevel = "off" | "low" | "high" | "max";

/** Optional provenance of the repo the checkpoint was curated against. */
export interface RepoInfo {
  root?: string;
  head?: string;
  branch?: string;
  dirty?: boolean;
}

/** Targeted line-range read; mirrors Pi's `read` tool args (offset is 1-based). */
export interface FileSlice {
  path: string;
  offset?: number;
  limit?: number;
  /** Symbols this slice covers (informational; rendered nowhere by default). */
  symbols?: string[];
}

/** A plain path (whole-file read) or a line-range slice. */
export type FileSpec = string | FileSlice;

/** Deterministic structural map (symbols and tree paths). */
export interface RepoMap {
  /** Compact symbol outlines: `path: Sym(L1-L2), ...`. Rendered into the closing turn. */
  symbols?: string[];
  /** Repo-relative paths listed by a real `git ls-files` call in Turn 2. */
  tree_paths?: string[];
}

/** Settled own-voice primer rendered into the closing assistant turn. */
export interface CheckpointPrimer {
  /** Root causes / current-state facts backed by a check that was run (failing test, repro). */
  diagnosis: string[];
  /** Suspected causes not backed by a run check; rendered as hypotheses to confirm, never as fact. */
  hypotheses?: string[];
  /** Settled design choices closing open ambiguities. */
  decisions?: string[];
  /** Ordered edit sequence. */
  edit_plan: { path: string; change: string }[];
  /** Approaches already ruled out. */
  dead_ends?: string[];
}

/** Cap on `baseline_recorded.content` (UTF-8 bytes). */
export const MAX_BASELINE_RECORDED_BYTES = 64_000;

/**
 * A baseline run captured elsewhere (e.g. a gate's failing test output), replayed verbatim as the
 * Turn-3 bash call instead of re-running `baseline_cmd`. Never executed.
 */
export interface BaselineRecorded {
  /** Command stamped on the Turn-3 bash toolCall (e.g. "npm test"). */
  command: string;
  /** Captured stdout/stderr, stamped verbatim as the Turn-3 toolResult text (<= 64_000 UTF-8 bytes). */
  content: string;
  /** Tool error flag; defaults to `exitCode !== 0` when `exitCode` is set, else false. */
  isError?: boolean;
  /** Process exit code (drives the default `isError`). */
  exitCode?: number;
}

export interface CuratedCheckpoint {
  schema_version: 2;
  repo?: RepoInfo;
  task: {
    goal: string;
    targets?: string[];
    /** Paths the worker may edit (rendered as a Turn-1 `Write scope` line). */
    write_paths?: string[];
  };
  recommended_thinking: ThinkingLevel;
  files: FileSpec[];
  repo_map?: RepoMap;
  primer?: CheckpointPrimer;
  baseline_cmd?: string;
  /** Mutually exclusive with `baseline_cmd`. */
  baseline_recorded?: BaselineRecorded;
  verified_invariants?: string[];
  verified_pitfalls?: string[];
  orient_think?: string;
  closing_anchor: {
    think?: string;
    say: string;
  };
  options?: {
    maxReadBytes?: number;
    /** Whole-file read cap; larger unsliced files are downgraded to a header read (default 16_000). */
    maxSingleFileBytes?: number;
  };
}

const THINKING: ThinkingLevel[] = ["off", "low", "high", "max"];

export const DEFAULT_MAX_READ_BYTES = 48_000;

/** Non-text artifacts never worth a Turn-2 read slot. */
const BINARY_EXT =
  /\.(?:glb|gltf|png|jpe?g|webp|gif|bmp|ico|pdf|zip|gz|tar|bz2|xz|7z|wasm|bin|exe|dll|so|dylib|o|a|pyc|mp[34]|wav|ogg|mov|avi|ttf|otf|woff2?|sqlite3?|db)$/i;

/** Extension check, then an 8 KB NUL-byte probe (mirrors executor historicText()). */
export function isBinaryFile(full: string): boolean {
  if (BINARY_EXT.test(full)) return true;
  let fd: number | undefined;
  try {
    fd = openSync(full, "r");
    const buf = Buffer.allocUnsafe(8192);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).includes(0);
  } catch {
    return true;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
export const DEFAULT_MAX_SINGLE_FILE_BYTES = 16_000;
/** Lines read from an oversized unsliced file. */
export const HEADER_LINES = 100;

export const filePath = (f: FileSpec): string => (typeof f === "string" ? f : f.path);
export const normalizeFileSpec = (f: FileSpec): FileSlice => (typeof f === "string" ? { path: f } : f);

/** Repo-relative POSIX path, or throws PATH_ESCAPE for absolute, NUL, drive, or escaping paths. */
export function repoPath(raw: string): string {
  const s = String(raw ?? "");
  if (s.includes("\0") || /^[A-Za-z]:/.test(s)) {
    throw new RetconError("PATH_ESCAPE", `invalid repo path: ${raw}`);
  }
  const p = posix.normalize(s.replace(/\\/g, "/")).replace(/^\.\//, "");
  if (!p || p === "." || p === ".." || p.startsWith("../") || p.startsWith("/")) {
    throw new RetconError("PATH_ESCAPE", `path escapes workspace root: ${raw}`);
  }
  return p;
}

/**
 * Resolves `raw` inside `cwd` and verifies that neither lexical resolution nor symlinks
 * escape `cwd`. Pass precomputed `cwdReal` inside loops to avoid repeated `realpathSync(cwd)`.
 */
export function resolveContainedPath(
  cwd: string,
  raw: string,
  cwdReal?: string,
): { rel: string; full: string } {
  const rel = repoPath(raw);
  const rootAbs = resolve(cwd);
  const full = resolve(rootAbs, rel);
  const lexicalRel = relative(rootAbs, full);
  if (!lexicalRel || lexicalRel.startsWith("..") || isAbsolute(lexicalRel)) {
    throw new RetconError("PATH_ESCAPE", `path escapes workspace root: ${raw}`);
  }
  if (existsSync(full)) {
    const rootReal = cwdReal ?? realpathSync(rootAbs);
    const targetReal = realpathSync(full);
    const realRel = relative(rootReal, targetReal);
    if (!realRel || realRel.startsWith("..") || isAbsolute(realRel)) {
      throw new RetconError("PATH_ESCAPE", `symlink escapes workspace root: ${raw}`);
    }
  }
  return { rel, full };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Zero-dep runtime guard matching schemas/curated-checkpoint.v2.json.
 * Keys whose value is `undefined` count as absent (CLI-built checkpoints).
 */
export function validateCheckpoint(raw: unknown): CuratedCheckpoint {
  const errs: string[] = [];
  const obj = (v: unknown, at: string, allowed: string[], required: string[] = []): Obj | undefined => {
    if (!isObj(v)) {
      errs.push(`${at}: expected object`);
      return undefined;
    }
    for (const [k, x] of Object.entries(v)) {
      if (x !== undefined && !allowed.includes(k)) errs.push(`${at}.${k}: unknown field`);
    }
    for (const k of required) if (v[k] === undefined) errs.push(`${at}.${k}: required`);
    return v;
  };
  const str = (v: unknown, at: string, nonEmpty = false) => {
    if (v === undefined) return;
    if (typeof v !== "string" || (nonEmpty && !v)) errs.push(`${at}: expected ${nonEmpty ? "non-empty " : ""}string`);
  };
  const list = (v: unknown, at: string) => {
    if (v === undefined) return;
    if (!Array.isArray(v)) return void errs.push(`${at}: expected array`);
    v.forEach((x, i) => {
      str(x, `${at}[${i}]`, true);
    });
  };
  const posInt = (v: unknown, at: string) => {
    if (v !== undefined && !(Number.isInteger(v) && (v as number) >= 1)) errs.push(`${at}: expected integer >= 1`);
  };
  const oneOf = (v: unknown, at: string, vals: readonly unknown[]) => {
    if (v !== undefined && !vals.includes(v)) errs.push(`${at}: expected one of ${vals.join("|")}`);
  };

  const cp = obj(
    raw,
    "checkpoint",
    [
      "schema_version", "repo", "task", "recommended_thinking", "files", "repo_map", "primer", "baseline_cmd",
      "baseline_recorded", "verified_invariants", "verified_pitfalls", "orient_think", "closing_anchor", "options",
    ],
    ["schema_version", "task", "recommended_thinking", "files", "closing_anchor"],
  );
  if (!cp) throw new RetconError("INVALID_CHECKPOINT", `Invalid checkpoint: ${errs.join("; ")}`);
  if (cp.schema_version !== 2) errs.push(`schema_version: expected 2, got ${JSON.stringify(cp.schema_version)}`);

  if (cp.repo !== undefined) {
    const r = obj(cp.repo, "repo", ["root", "head", "branch", "dirty"]);
    if (r) {
      str(r.root, "repo.root", true);
      str(r.branch, "repo.branch");
      if (r.head !== undefined && (typeof r.head !== "string" || !/^[0-9a-f]{7,40}$/.test(r.head))) {
        errs.push("repo.head: expected 7-40 hex chars");
      }
      if (r.dirty !== undefined && typeof r.dirty !== "boolean") errs.push("repo.dirty: expected boolean");
    }
  }
  const task = cp.task === undefined ? undefined : obj(cp.task, "task", ["goal", "targets", "write_paths"], ["goal"]);
  if (task) {
    str(task.goal, "task.goal", true);
    list(task.targets, "task.targets");
    list(task.write_paths, "task.write_paths");
  }
  oneOf(cp.recommended_thinking, "recommended_thinking", THINKING);
  if (cp.files !== undefined) {
    if (!Array.isArray(cp.files)) errs.push("files: expected array");
    else cp.files.forEach((f, i) => {
      if (typeof f === "string") {
        str(f, `files[${i}]`, true);
        return;
      }
      const s = obj(f, `files[${i}]`, ["path", "offset", "limit", "symbols"], ["path"]);
      if (s) {
        str(s.path, `files[${i}].path`, true);
        posInt(s.offset, `files[${i}].offset`);
        posInt(s.limit, `files[${i}].limit`);
        list(s.symbols, `files[${i}].symbols`);
      }
    });
  }
  if (cp.repo_map !== undefined) {
    const m = obj(cp.repo_map, "repo_map", ["symbols", "tree_paths"]);
    if (m) {
      list(m.symbols, "repo_map.symbols");
      list(m.tree_paths, "repo_map.tree_paths");
    }
  }
  if (cp.primer !== undefined) {
    const p = obj(cp.primer, "primer", ["diagnosis", "hypotheses", "decisions", "edit_plan", "dead_ends"], ["diagnosis", "edit_plan"]);
    if (p) {
      list(p.diagnosis, "primer.diagnosis");
      list(p.hypotheses, "primer.hypotheses");
      const n = (x: unknown) => (Array.isArray(x) ? x.length : 0);
      if (Array.isArray(p.diagnosis) && !n(p.diagnosis) && !n(p.hypotheses)) errs.push("primer.diagnosis: expected non-empty array (or primer.hypotheses)");
      list(p.decisions, "primer.decisions");
      list(p.dead_ends, "primer.dead_ends");
      if (p.edit_plan !== undefined) {
        if (!Array.isArray(p.edit_plan)) errs.push("primer.edit_plan: expected array");
        else p.edit_plan.forEach((x, i) => {
          const e = obj(x, `primer.edit_plan[${i}]`, ["path", "change"], ["path", "change"]);
          if (e) {
            str(e.path, `primer.edit_plan[${i}].path`, true);
            str(e.change, `primer.edit_plan[${i}].change`, true);
          }
        });
      }
    }
  }
  str(cp.baseline_cmd, "baseline_cmd", true);
  if (cp.baseline_recorded !== undefined) {
    const b = obj(cp.baseline_recorded, "baseline_recorded", ["command", "content", "isError", "exitCode"], ["command", "content"]);
    if (b) {
      str(b.command, "baseline_recorded.command", true);
      str(b.content, "baseline_recorded.content");
      if (typeof b.content === "string" && Buffer.byteLength(b.content, "utf8") > MAX_BASELINE_RECORDED_BYTES) {
        errs.push(`baseline_recorded.content: exceeds ${MAX_BASELINE_RECORDED_BYTES} bytes`);
      }
      if (b.isError !== undefined && typeof b.isError !== "boolean") errs.push("baseline_recorded.isError: expected boolean");
      if (b.exitCode !== undefined && !Number.isInteger(b.exitCode)) errs.push("baseline_recorded.exitCode: expected integer");
    }
    if (cp.baseline_cmd !== undefined) errs.push("baseline_recorded: specify either baseline_cmd or baseline_recorded, not both");
  }
  list(cp.verified_invariants, "verified_invariants");
  list(cp.verified_pitfalls, "verified_pitfalls");
  str(cp.orient_think, "orient_think");
  if (cp.closing_anchor !== undefined) {
    const a = obj(cp.closing_anchor, "closing_anchor", ["think", "say"], ["say"]);
    if (a) {
      str(a.think, "closing_anchor.think");
      str(a.say, "closing_anchor.say", true);
    }
  }
  if (cp.options !== undefined) {
    const o = obj(cp.options, "options", ["maxReadBytes", "maxSingleFileBytes"]);
    if (o) {
      posInt(o.maxReadBytes, "options.maxReadBytes");
      posInt(o.maxSingleFileBytes, "options.maxSingleFileBytes");
    }
  }
  if (errs.length) throw new RetconError("INVALID_CHECKPOINT", `Invalid checkpoint: ${errs.join("; ")}`);
  return raw as CuratedCheckpoint;
}

/** UTF-8 bytes of lines [offset, offset+limit) — the same window Pi's `read` returns. */
function sliceBytes(full: string, offset = 1, limit?: number): number {
  const lines = readFileSync(full, "utf8").split("\n");
  const start = offset - 1;
  return Buffer.byteLength(lines.slice(start, limit === undefined ? undefined : start + limit).join("\n"), "utf8");
}

export interface SelectFilesResult {
  selected: FileSlice[];
  omitted: string[];
  /** Paths blocked for escaping `cwd` (lexical traversal, absolute path, or external symlink). */
  rejected: string[];
  /** Unsliced files over the per-file cap, read as a `HEADER_LINES` header instead. */
  downgraded: string[];
  bytes: number;
}

export interface SelectFilesOptions {
  /** Primary target paths promoted from partial slices to whole reads when <= `maxSingleFileBytes`. */
  wholeTargets?: readonly string[];
}

/** Enforce total + per-file byte budgets against live disk, preserving priority order. */
export function selectFiles(
  cwd: string,
  files: FileSpec[],
  maxBytes = DEFAULT_MAX_READ_BYTES,
  maxSingleFileBytes = DEFAULT_MAX_SINGLE_FILE_BYTES,
  opts?: SelectFilesOptions,
): SelectFilesResult {
  const selected: FileSlice[] = [];
  const omitted: string[] = [];
  const rejected: string[] = [];
  const downgraded: string[] = [];
  const seen = new Set<string>();
  const whole = new Set<string>();
  const wholeTargetSet = new Set<string>();
  for (const p of opts?.wholeTargets ?? []) {
    try { wholeTargetSet.add(repoPath(p)); } catch { /* ignore */ }
  }
  const cap = maxSingleFileBytes;
  const cwdReal = existsSync(cwd) ? realpathSync(resolve(cwd)) : resolve(cwd);
  let used = 0;
  const omit = (p: string) => {
    if (!omitted.includes(p) && !selected.some((s) => s.path === p)) omitted.push(p);
  };

  for (const spec of files.map(normalizeFileSpec)) {
    const rawPath = spec.path?.trim();
    if (!rawPath) continue;
    let path: string;
    let full: string;
    try {
      const resolved = resolveContainedPath(cwd, rawPath, cwdReal);
      path = resolved.rel;
      full = resolved.full;
    } catch {
      if (!rejected.includes(rawPath)) rejected.push(rawPath);
      omit(rawPath);
      continue;
    }
    if (whole.has(path)) continue;
    const sliced = spec.offset !== undefined || spec.limit !== undefined;
    const key = `${path}:${spec.offset ?? ""}:${spec.limit ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!existsSync(full) || !statSync(full).isFile() || isBinaryFile(full)) {
      omit(path);
      continue;
    }
    const size = statSync(full).size;
    const promoteWhole = sliced && wholeTargetSet.has(path) && size <= cap;
    let entry: FileSlice;
    let cost: number;
    if (sliced && !promoteWhole) {
      entry = {
        path,
        ...(spec.offset !== undefined ? { offset: spec.offset } : {}),
        ...(spec.limit !== undefined ? { limit: spec.limit } : {}),
        ...(spec.symbols?.length ? { symbols: spec.symbols } : {}),
      };
      cost = sliceBytes(full, spec.offset, spec.limit);
    } else if (size <= cap) {
      entry = { path };
      cost = size;
    } else {
      entry = { path, offset: 1, limit: HEADER_LINES };
      cost = sliceBytes(full, 1, HEADER_LINES);
    }
    const must = selected.length < 2;
    if (cost > cap || (!must && used + cost > maxBytes)) {
      omit(path);
      continue;
    }
    if (!sliced && size > cap) downgraded.push(path);
    if ((!sliced || promoteWhole) && size <= cap) whole.add(path);
    selected.push(entry);
    used += cost;
  }
  return { selected, omitted, rejected, downgraded, bytes: used };
}
