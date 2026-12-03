import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

export type ThinkingLevel = "off" | "low" | "high" | "max";

/** Turn-1 renderer, selected by CuratedCheckpoint.options.prompt_style (default "plain"). */
export type PromptStyle = "plain" | "contract" | "prose";

/** One line of the Execute Contract's verification ledger. */
export interface VerificationItem {
  status: "verified" | "unverified";
  text: string;
}

/** Where the work stands, so a checkpointed run resumes instead of re-deriving. */
export interface ContinuationState {
  goal: string;
  approach: string;
  next: string;
}

/** Optional provenance of the repo the checkpoint was curated against. */
export interface RepoInfo {
  root?: string;
  head?: string;
  branch?: string;
  dirty?: boolean;
}

export interface CuratedCheckpoint {
  schema_version: 2;
  repo?: RepoInfo;
  task: {
    goal: string;
    targets?: string[];
    /** Paths the worker may edit (contract: `Write scope`). */
    write_paths?: string[];
  };
  recommended_thinking: ThinkingLevel;
  files: string[];
  baseline_cmd?: string;
  verified_invariants?: string[];
  verified_pitfalls?: string[];
  /** Contract only: what is proven vs still to prove. */
  verification_state?: VerificationItem[];
  /** Contract only: goal / approach / next step. */
  continuation?: ContinuationState;
  orient_think?: string;
  closing_anchor: {
    think?: string;
    say: string;
  };
  options?: {
    maxReadBytes?: number;
    prompt_style?: PromptStyle;
  };
}

const THINKING: ThinkingLevel[] = ["off", "low", "high", "max"];
const STYLES: PromptStyle[] = ["plain", "contract", "prose"];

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
    v.forEach((x, i) => str(x, `${at}[${i}]`, true));
  };
  const oneOf = (v: unknown, at: string, vals: readonly unknown[]) => {
    if (v !== undefined && !vals.includes(v)) errs.push(`${at}: expected one of ${vals.join("|")}`);
  };

  const cp = obj(
    raw,
    "checkpoint",
    [
      "schema_version", "repo", "task", "recommended_thinking", "files", "baseline_cmd",
      "verified_invariants", "verified_pitfalls", "verification_state", "continuation",
      "orient_think", "closing_anchor", "options",
    ],
    ["schema_version", "task", "recommended_thinking", "files", "closing_anchor"],
  );
  if (!cp) throw new Error(`Invalid checkpoint: ${errs.join("; ")}`);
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
  if (cp.files !== undefined) list(cp.files, "files");
  str(cp.baseline_cmd, "baseline_cmd", true);
  list(cp.verified_invariants, "verified_invariants");
  list(cp.verified_pitfalls, "verified_pitfalls");
  if (cp.verification_state !== undefined) {
    if (!Array.isArray(cp.verification_state)) errs.push("verification_state: expected array");
    else cp.verification_state.forEach((x, i) => {
      const v = obj(x, `verification_state[${i}]`, ["status", "text"], ["status", "text"]);
      if (v) {
        oneOf(v.status, `verification_state[${i}].status`, ["verified", "unverified"]);
        str(v.text, `verification_state[${i}].text`, true);
      }
    });
  }
  if (cp.continuation !== undefined) {
    const c = obj(cp.continuation, "continuation", ["goal", "approach", "next"], ["goal", "approach", "next"]);
    if (c) for (const k of ["goal", "approach", "next"]) str(c[k], `continuation.${k}`);
  }
  str(cp.orient_think, "orient_think");
  if (cp.closing_anchor !== undefined) {
    const a = obj(cp.closing_anchor, "closing_anchor", ["think", "say"], ["say"]);
    if (a) {
      str(a.think, "closing_anchor.think");
      str(a.say, "closing_anchor.say", true);
    }
  }
  if (cp.options !== undefined) {
    const o = obj(cp.options, "options", ["maxReadBytes", "prompt_style"]);
    if (o) {
      const m = o.maxReadBytes;
      if (m !== undefined && !(Number.isInteger(m) && (m as number) >= 1)) {
        errs.push("options.maxReadBytes: expected integer >= 1");
      }
      oneOf(o.prompt_style, "options.prompt_style", STYLES);
    }
  }
  if (errs.length) throw new Error(`Invalid checkpoint: ${errs.join("; ")}`);
  return raw as CuratedCheckpoint;
}

/** Enforce byte budget on curated files against live disk; preserves priority order. */
export function selectFiles(
  cwd: string,
  files: string[],
  maxBytes = 48_000,
): { selected: string[]; omitted: string[]; bytes: number } {
  const selected: string[] = [];
  const omitted: string[] = [];
  const seen = new Set<string>();
  let used = 0;

  for (const path of files) {
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const full = join(cwd, path);
    if (!existsSync(full)) {
      omitted.push(path);
      continue;
    }
    const size = statSync(full).size;
    const must = selected.length < 2;
    if (!must && (used + Math.min(size, 50_000) > maxBytes || size > 24_000)) {
      omitted.push(path);
      continue;
    }
    selected.push(path);
    used += Math.min(size, 50_000);
  }
  return { selected, omitted, bytes: used };
}
