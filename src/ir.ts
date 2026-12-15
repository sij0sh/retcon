// Stage 1 — Planner: CuratedCheckpoint + git state → Step[] (turn-plan IR). Pure; no tool execution.
import { execFileSync } from "node:child_process";
import { normalizeFileSpec, type CuratedCheckpoint, type FileSlice, type ThinkingLevel } from "./manifest.ts";

export type LiveCall =
  | { tool: "read"; args: { path: string; offset?: number; limit?: number } }
  | { tool: "bash"; args: { command: string; timeout?: number } };

/** Pre-recorded tool pair replayed verbatim (e.g. via RetconPlugin.steps); never executed on disk. */
export type RecordedCall = {
  tool: string;
  args: Record<string, unknown>;
  recorded: { content: string; isError?: boolean };
};

export type Call = LiveCall | RecordedCall;

/** One planned turn: a user message, or an assistant turn with optional thinking/text/tool calls. */
export type Step =
  | { user: string }
  | { think?: string; say?: string; calls?: Call[]; expectError?: boolean };

export type TurnPlan = Step[];

export interface GitState {
  repo: boolean;
  head: string;
  branch: string;
  dirty: boolean;
}

export function gitState(cwd: string): GitState {
  const run = (...a: string[]) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).trim();
  try {
    run("rev-parse", "--git-dir");
  } catch {
    return { repo: false, head: "", branch: "", dirty: false };
  }
  const head = (() => { try { return run("rev-parse", "HEAD"); } catch { return ""; } })();
  const branch = (() => { try { return run("rev-parse", "--abbrev-ref", "HEAD"); } catch { return ""; } })();
  const dirty = run("status", "--porcelain").length > 0;
  return { repo: true, head, branch, dirty };
}

const STOP_WORDS = new Set([
  "about", "after", "again", "before", "being", "below", "between", "could", "current", "does",
  "each", "from", "have", "here", "into", "just", "keep", "more", "most", "must", "need", "only",
  "other", "over", "same", "should", "some", "still", "such", "than", "that", "their", "them",
  "then", "there", "these", "they", "this", "those", "through", "under", "very", "want", "what",
  "when", "where", "which", "while", "will", "with", "would", "your",
]);

const contentWords = (s: string): Set<string> =>
  new Set(
    (s.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).filter((w) => !STOP_WORDS.has(w)),
  );

/**
 * Invariants whose content words largely restate `task.goal` risk duplicating prompt prose into
 * an over-rigid constraint block. Returns any invariant with >=3 content words and >=60% overlap.
 */
export function findGoalOverlappingInvariants(goal: string, invariants: readonly string[]): string[] {
  const goalWords = contentWords(goal);
  if (goalWords.size === 0) return [];
  const overlapping: string[] = [];
  for (const inv of invariants) {
    const words = contentWords(inv);
    if (words.size < 3) continue;
    let hits = 0;
    for (const w of words) if (goalWords.has(w)) hits++;
    if (hits / words.size >= 0.6) overlapping.push(inv);
  }
  return overlapping;
}

/** Turn-1 text before `prompt_style` existed: goal + verified invariants/pitfalls. Ignores the contract-only fields. */
function renderPlain(cp: CuratedCheckpoint): string {
  const sections = [cp.task.goal];
  if (cp.verified_invariants?.length) {
    sections.push(`Verified invariants:\n${cp.verified_invariants.map((x) => `- ${x}`).join("\n")}`);
  }
  if (cp.verified_pitfalls?.length) {
    sections.push(`Verified notes:\n${cp.verified_pitfalls.map((x) => `- ${x}`).join("\n")}`);
  }
  return sections.join("\n\n");
}

/** Execute Contract: roadmap section order, empty sections omitted. */
export function renderExecuteContract(cp: CuratedCheckpoint): string {
  const sections: string[] = ["# Execution Contract", `## Objective\n${cp.task.goal}`];
  const constraints = (cp.verified_invariants ?? []).map((x) => `- ${x}`);
  if (cp.task.write_paths?.length) {
    constraints.push(`Write scope: restrict edits to ${cp.task.write_paths.join(", ")}.`);
  }
  if (constraints.length) sections.push(`## Constraints\n${constraints.join("\n")}`);
  if (cp.verified_pitfalls?.length) {
    sections.push(`## Verified Pitfalls\n${cp.verified_pitfalls.map((x) => `- ${x}`).join("\n")}`);
  }
  if (cp.verification_state?.length) {
    sections.push(
      `## Verification State\n${cp.verification_state.map((x) => `- [${x.status}] ${x.text}`).join("\n")}`,
    );
  }
  if (cp.continuation) {
    const c = cp.continuation;
    sections.push(`## Continuation\n- Goal: ${c.goal}\n- Approach: ${c.approach}\n- Next: ${c.next}`);
  }
  return sections.join("\n\n");
}

/** Length-matched control for the contract: same facts, plain sentences, no headers or bracket tags. */
export function renderProse(cp: CuratedCheckpoint): string {
  const items = cp.verification_state ?? [];
  const sentences: string[] = [];
  const confirmed = [
    ...items.filter((x) => x.status === "verified").map((x) => x.text),
    ...(cp.verified_pitfalls ?? []),
  ];
  if (confirmed.length) sentences.push(`Already confirmed: ${confirmed.join(" ")}`);
  const open = items.filter((x) => x.status === "unverified").map((x) => x.text);
  if (open.length) sentences.push(`Still to prove with tests: ${open.join(" ")}`);
  sentences.push(`Goal: ${cp.task.goal}`);
  for (const inv of cp.verified_invariants ?? []) sentences.push(inv);
  if (cp.continuation) {
    sentences.push(`Approach: ${cp.continuation.approach}`);
    sentences.push(`Start with: ${cp.continuation.next}`);
  }
  if (cp.task.write_paths?.length) sentences.push(`Only edit ${cp.task.write_paths.join(", ")}.`);
  return sentences.join(" ");
}

/** Turn-1 renderer selected by `options.prompt_style` (default "plain"). No auto-enable from field presence. */
export function renderTurn1(cp: CuratedCheckpoint): string {
  switch (cp.options?.prompt_style ?? "plain") {
    case "contract":
      return renderExecuteContract(cp);
    case "prose":
      return renderProse(cp);
    default:
      return renderPlain(cp);
  }
}

export interface CompileStepsOptions {
  /** Include a bounded `git diff` call in Turn 2 when `repo.dirty` is true. */
  includeGitDiff?: boolean | { maxBytes?: number };
  /** Repo-relative paths to exclude from the Turn 2 git diff (e.g. paths edited in a spliced tail). */
  excludeDiffPaths?: string[];
  /** Unsliced oversize files that `selectFiles` downgraded to header reads (noted in the closing turn). */
  downgraded?: string[];
  /** Planned files omitted by `selectFiles` (missing, binary, budget cap, or blocked). */
  omitted?: string[];
}

const toReadCall = (f: FileSlice): Call => ({
  tool: "read",
  args: {
    path: f.path,
    ...(f.offset !== undefined ? { offset: f.offset } : {}),
    ...(f.limit !== undefined ? { limit: f.limit } : {}),
  },
});

const bullets = (xs: string[]) => xs.map((x) => `- ${x}`).join("\n");

const formatSliceRange = (f: FileSlice): string => {
  const start = f.offset ?? 1;
  return f.limit !== undefined ? `L${start}-${start + f.limit - 1}` : `L${start}+`;
};

const symbolLinePath = (line: string): string => line.split(":")[0]?.trim() ?? "";

/**
 * Closing assistant turn. Verbatim `closing_anchor` unless the checkpoint carries a repo_map,
 * a primer, partial slices, omitted files, or downgraded header reads — then an exact post-budget
 * read manifest and any remaining symbol-map/primer sections are appended in own voice.
 */
export function renderClosingAnchor(
  cp: CuratedCheckpoint,
  opts?: { selected?: FileSlice[]; omitted?: string[]; downgraded?: string[] },
): { think?: string; say: string } {
  const symbols = cp.repo_map?.symbols ?? [];
  const treePaths = cp.repo_map?.tree_paths ?? [];
  const selected = opts?.selected ?? cp.files.map(normalizeFileSpec);
  const downgraded = opts?.downgraded ?? [];
  const omitted = opts?.omitted ?? [];
  const downgradedSet = new Set(downgraded);
  const wholePaths: string[] = [];
  const slicesByPath = new Map<string, string[]>();
  for (const f of selected) {
    if (f.offset === undefined && f.limit === undefined) {
      if (!wholePaths.includes(f.path)) wholePaths.push(f.path);
    } else if (!downgradedSet.has(f.path)) {
      const ranges = slicesByPath.get(f.path) ?? [];
      ranges.push(formatSliceRange(f));
      slicesByPath.set(f.path, ranges);
    }
  }
  const hasMap = symbols.length > 0 || treePaths.length > 0;
  const hasSlices = slicesByPath.size > 0;
  const hasManifest = hasMap || hasSlices || omitted.length > 0;
  const p = cp.primer;
  if (!p && !hasManifest && !downgraded.length) return { ...cp.closing_anchor };

  const sections = [cp.closing_anchor.say.trimEnd()];
  if (hasManifest) {
    const manifestLines: string[] = [];
    if (wholePaths.length) {
      manifestLines.push(`Already read in full above (no need to re-read unless modified): ${wholePaths.join(", ")}.`);
    }
    if (slicesByPath.size) {
      const parts = [...slicesByPath.entries()].map(([path, rs]) => `${path} (${rs.join(", ")})`);
      manifestLines.push(`Already read as partial slices above: ${parts.join("; ")}.`);
    }
    if (omitted.length) {
      manifestLines.push(`Not loaded above (read if needed): ${omitted.join(", ")}.`);
    }
    if (manifestLines.length) sections.push(manifestLines.join("\n"));
  }
  if (downgraded.length) {
    sections.push(`Only the first lines of ${downgraded.join(", ")} are loaded (large files); read with offset/limit for more.`);
  }
  const wholeSet = new Set(wholePaths);
  const remainingSymbols = symbols.filter((line) => !wholeSet.has(symbolLinePath(line)));
  if (remainingSymbols.length) sections.push(`Symbol map (line ranges):\n${bullets(remainingSymbols)}`);
  if (p) {
    if (p.diagnosis.length) sections.push(`Diagnosis:\n${bullets(p.diagnosis)}`);
    if (p.hypotheses?.length) sections.push(`Hypotheses (not yet confirmed by a run check; confirm before building on them):\n${bullets(p.hypotheses)}`);
    if (p.decisions?.length) sections.push(`Settled choices:\n${bullets(p.decisions)}`);
    if (p.dead_ends?.length) sections.push(`Ruled out:\n${bullets(p.dead_ends)}`);
    if (p.edit_plan.length) {
      sections.push(`Edit sequence:\n${p.edit_plan.map((e, i) => `${i + 1}. \`${e.path}\`: ${e.change}`).join("\n")}`);
    }
  }
  const think =
    cp.closing_anchor.think ??
    (p
      ? `${p.hypotheses?.length ? "Some causes are still hypotheses; confirming those first." : "Causes and locations are confirmed on disk."} Starting edits: ${[...new Set(p.edit_plan.map((e) => e.path))].slice(0, 3).join(", ") || "per plan"}.`
      : undefined);
  return { ...(think !== undefined ? { think } : {}), say: sections.join("\n\n") };
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function compileSteps(
  cp: CuratedCheckpoint,
  repo: GitState,
  thinking: ThinkingLevel,
  opts?: CompileStepsOptions,
): TurnPlan {
  const steps: Step[] = [];
  const useThink = thinking !== "off";

  // Turn 1: User task + verified human invariants (no raw cites, no past asks).
  steps.push({ user: renderTurn1(cp) });

  // Turn 2: Real git state + optional bounded diff + real file reads.
  const diffCalls: Call[] = [];
  if (repo.repo && repo.dirty && opts?.includeGitDiff) {
    const maxBytes =
      typeof opts.includeGitDiff === "object" &&
      typeof opts.includeGitDiff.maxBytes === "number" &&
      opts.includeGitDiff.maxBytes > 0
        ? Math.floor(opts.includeGitDiff.maxBytes)
        : 12_000;
    const excludes = (opts.excludeDiffPaths ?? [])
      .map((p) => p.replace(/^\.\//, "").trim())
      .filter(Boolean);
    const pathspec = excludes.length
      ? ` -- . ${excludes.map((p) => shellQuote(`:(exclude)${p}`)).join(" ")}`
      : "";
    diffCalls.push({
      tool: "bash",
      args: { command: `git diff --stat${pathspec} && git diff --no-color${pathspec} | head -c ${maxBytes}` },
    });
  }
  const treePaths = (cp.repo_map?.tree_paths ?? []).map((p) => p.trim()).filter(Boolean);
  const gitCmd =
    "git status -sb && git log -n 5 --oneline" +
    (treePaths.length ? ` && git ls-files -- ${treePaths.map(shellQuote).join(" ")} | head -n 120` : "");
  const files = cp.files.map(normalizeFileSpec);
  const orientCalls: Call[] = [
    ...(repo.repo ? [{ tool: "bash" as const, args: { command: gitCmd } }] : []),
    ...diffCalls,
    ...files.map(toReadCall),
  ];
  if (orientCalls.length) {
    steps.push({
      ...(useThink
        ? { think: cp.orient_think ?? "Let me check git status and read the relevant files." }
        : {}),
      calls: orientCalls,
      expectError: true,
    });
  }

  // Turn 3 (optional): Real baseline test run. Carries brief thinking like Turns 2/4:
  // official DeepSeek/Kimi thinking mode 400s on tool-call turns without `reasoning_content`.
  if (cp.baseline_cmd) {
    steps.push({
      ...(useThink ? { think: "Running the baseline verification command." } : {}),
      calls: [{ tool: "bash", args: { command: cp.baseline_cmd } }],
      expectError: true,
    });
  }

  // Turn 4: Closing status anchor (+ post-budget read manifest / symbol map / primer). Always a completed assistant turn (stop).
  const closing = renderClosingAnchor(cp, { selected: files, omitted: opts?.omitted, downgraded: opts?.downgraded });
  steps.push({
    ...(useThink ? { think: closing.think ?? "Files and baseline loaded. Ready to implement." } : {}),
    say: closing.say,
  });

  return steps;
}
