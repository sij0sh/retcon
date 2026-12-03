// Ledger → CuratedCheckpoint (plain style), with dormant-item reactivation against the working set.
import { execFileSync } from "node:child_process";
import type { CuratedCheckpoint, Msg, ThinkingLevel } from "../../index.ts";
import { pairs } from "../../index.ts";
import { activeItems, type LedgerItem, type LedgerState } from "./ledger.ts";

export interface WorkingSet {
  /** Dirty first, then recently touched, then rolling-state mentions. */
  paths: string[];
  topics: string[];
  dirty: string[];
}

const norm = (p: string) => p.replace(/^\.\//, "");
const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean).map(norm))];

export function dirtyFiles(cwd: string): string[] {
  try {
    const out = execFileSync("git", ["status", "--porcelain", "-uall"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out
      .split("\n")
      .filter((l) => l.length > 3 && !l.startsWith(" D") && !l.startsWith("D "))
      .map((l) => l.slice(3).split(" -> ").at(-1)!.replace(/^"|"$/g, ""));
  } catch {
    return [];
  }
}

/** Paths touched by tool calls in `recent` (read/edit/write/ls/grep/find). */
export function touchedPaths(recent: Msg[]): string[] {
  return uniq(pairs(recent).filter((p) => typeof p.args?.path === "string").map((p) => p.args.path));
}

export function workingSet(cwd: string, state: LedgerState, recent: Msg[]): WorkingSet {
  const dirty = uniq(dirtyFiles(cwd));
  const rs = Object.values(state.rolling_state).join(" ");
  const known = uniq([...state.key_files, ...state.items.flatMap((i) => i.paths)]);
  const mentioned = known.filter((p) => rs.includes(p));
  return { paths: uniq([...dirty, ...touchedPaths(recent), ...mentioned]), topics: state.topics, dirty };
}

const overlaps = (i: LedgerItem, ws: WorkingSet) =>
  i.paths.some((p) => ws.paths.includes(norm(p))) || i.topics.some((t) => ws.topics.includes(t));

/** Resolved (not superseded/rejected) pitfalls, dead ends and decisions that touch the working set again. */
export function reactivate(state: LedgerState, ws: WorkingSet): LedgerItem[] {
  return state.items.filter(
    (i) => i.status === "resolved" && ["pitfall", "dead_end", "decision"].includes(i.kind) && overlaps(i, ws),
  );
}

export interface BuildOptions {
  ws: WorkingSet;
  reactivated: LedgerItem[];
  /** Extra file providers (e.g. remember 1-hop tests/consumers), appended after ledger files. */
  extraFiles?: string[];
  fallbackGoal?: string;
  thinking?: ThinkingLevel;
  think?: string;
  baselineCmd?: string;
  maxReadBytes?: number;
}

export function buildCheckpoint(state: LedgerState, o: BuildOptions): CuratedCheckpoint {
  const rs = state.rolling_state;
  const goalLines = [rs.goal || o.fallbackGoal || "Continue the current task."];
  if (rs.in_progress) goalLines.push(`In progress: ${rs.in_progress}`);
  if (rs.blockers) goalLines.push(`Blockers: ${rs.blockers}`);
  if (rs.next_step) goalLines.push(`Next: ${rs.next_step}`);

  const tag = (prefix: string, xs: LedgerItem[]) => xs.map((i) => `${prefix}${i.text}`);
  const notes = [
    ...tag("Decision: ", activeItems(state, "decision")),
    ...tag("", activeItems(state, "pitfall")),
    ...tag("Dead end: ", activeItems(state, "dead_end")),
    ...tag("Open: ", activeItems(state, "open_issue")),
    ...tag("In progress: ", activeItems(state, "note")),
    ...o.reactivated.map((i) => `Earlier (${i.kind.replace("_", " ")}, resolved): ${i.text}`),
  ];

  const files = uniq([...o.ws.dirty, ...state.key_files, ...o.ws.paths, ...(o.extraFiles ?? [])]);
  const invariants = activeItems(state, "invariant").map((i) => i.text);
  return {
    schema_version: 2,
    task: { goal: goalLines.join("\n") },
    recommended_thinking: o.thinking ?? "low",
    files,
    ...(o.baselineCmd ? { baseline_cmd: o.baselineCmd } : {}),
    ...(invariants.length ? { verified_invariants: invariants } : {}),
    ...(notes.length ? { verified_pitfalls: notes } : {}),
    ...(rs.goal && rs.next_step
      ? { continuation: { goal: rs.goal, approach: rs.in_progress ?? "", next: rs.next_step } }
      : {}),
    closing_anchor: {
      ...(o.think ? { think: o.think } : {}),
      say: rs.next_step ? `Context loaded. Next: ${rs.next_step}` : "Context loaded. Continuing.",
    },
    options: { prompt_style: "plain", ...(o.maxReadBytes ? { maxReadBytes: o.maxReadBytes } : {}) },
  };
}
