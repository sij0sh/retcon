// Manifest → synthetic checkpoint Steps (executed for real by lib.buildHistory) + prose variant.
// Only observations are synthesized; thinking/status text is fixed templates filled from the manifest.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Call, Step } from "../lib.ts";
import type { CheckpointManifest } from "./manifest.ts";
import { renderCites, renderShow } from "./manifest.ts";

export const RETCON_BIN = new URL("../../bin/retcon", import.meta.url).pathname;

/** Pre-render cites/show output + a tiny `retcon` shim that only cats it. Mounted in place of the engine so the
 *  checkpoint's tool calls stay real and re-runnable without exposing engine source or the manifest. */
export function bakeCheckpoint(m: CheckpointManifest, dir: string, rewrite: [string, string][] = []) {
  const rw = (t: string) => rewrite.reduce((a, [from, to]) => a.split(from).join(to), t);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "show"), { recursive: true }); mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "cites.txt"), rw(renderCites(m)) + "\n");
  for (const c of m.cites) writeFileSync(join(dir, "show", `${c.id}.txt`), rw(renderShow(m, c.id)) + "\n");
  writeFileSync(join(dir, "bin", "retcon"), `#!/bin/sh
d=$(dirname "$(dirname "$(readlink -f "$0")")")
case "$1" in
  cites) cat "$d/cites.txt" ;;
  show) if [ -f "$d/show/$2.txt" ]; then cat "$d/show/$2.txt"; else echo "unknown cite $2" >&2; exit 1; fi ;;
  *) echo "usage: retcon cites | retcon show <CITE_ID>" >&2; exit 2 ;;
esac
`);
  chmodSync(join(dir, "bin", "retcon"), 0o755);
}
const q = (s: string) => (/^[\w./:@=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** bin: how the checkpoint invokes retcon (default `retcon` on PATH, i.e. a baked shim). manifestFile: use the real CLI instead. */
export interface CompileOpts { manifestFile?: string; bin?: string; invariantsInUser?: boolean; baseline?: boolean; showTop?: number;
  /** remember's "worked handoff": after opening leads, check each against current state (git log since cite date + symbol search). */
  checkLeads?: boolean }

const ENV_FAIL = /ENOENT|command not found|not found|permission denied|EACCES|timed? ?out|Working directory|auth\.json|network|ECONN|rate limit/i;
const NARROW_ORDER = ["invariant", "correction", "task", "pitfall", "decision", "failure", "outcome", "prior_work"];
/** Arm N (remember's "narrow, then verify"): ≤k leads by score × human (1.25) × recent-48h-before-cutoff (1.5);
 *  drops env/harness failures and short generic lines. Ordered invariant > correction > task > pitfall > … for display. */
export function narrowManifest(m: CheckpointManifest, k = 6): CheckpointManifest {
  const cutoff = m.history.before ? Date.parse(m.history.before) : Math.max(...m.cites.map((c) => c.ts));
  const adj = (c: CheckpointManifest["cites"][number]) => c.score * (c.evidence === "human" ? 1.25 : 1) * (cutoff - c.ts < 48 * 3600e3 ? 1.5 : 1);
  const keep = m.cites
    .filter((c) => c.text.replace(/\s+/g, " ").trim().length >= 50 && !(c.kind === "failure" && ENV_FAIL.test(c.text)))
    .sort((a, b) => adj(b) - adj(a)).slice(0, k)
    .sort((a, b) => NARROW_ORDER.indexOf(a.kind) - NARROW_ORDER.indexOf(b.kind) || b.score - a.score);
  return { ...m, cites: keep, views: Object.fromEntries(Object.keys(m.views).map((kk) => [kk, `leads_found(${keep.filter((c) => c.kind === kk).length})`])) as any };
}
/** Arm F: same reads/git/baseline, no history leads at all. */
export const filesOnlyManifest = (m: CheckpointManifest): CheckpointManifest => ({ ...m, cites: [], views: {} as any });

/** First code-like symbol in a cite (backticked, camelCase, snake_case, dotted) — used for the current-state check. */
const symbolOf = (t: string) => /`([A-Za-z_][\w.]{3,})`/.exec(t)?.[1] ?? /\b([a-z]+[A-Z]\w{2,}|[a-z]+_[a-z0-9_]{3,}|[A-Z][a-z]+[A-Z]\w+)\b/.exec(t)?.[1];

export function compileSteps(m: CheckpointManifest, o: CompileOpts): Step[] {
  const steps: Step[] = [];
  const bin = o.bin ?? (o.manifestFile ? q(RETCON_BIN) : "retcon");
  const mf = o.manifestFile ? ` --manifest ${q(o.manifestFile)}` : "";
  const inv = m.cites.filter((c) => c.kind === "invariant");
  steps.push({ user: m.task.goal + (o.invariantsInUser && inv.length ? `\n\nHard constraints from past sessions:\n${inv.map((c) => `- ${c.text}`).join("\n")}` : "") });

  const reads: Call[] = m.files_to_read.map((f) => ({ tool: "read", args: { path: f.path } }));
  steps.push({
    think: `Start by checking git state, then read the files this task touches (${m.task.targets.join(", ") || "none identified"}) plus their tests and direct neighbours.`,
    calls: [{ tool: "bash", args: { command: "git status -sb && git log -n 5 --oneline" } }, ...reads],
    expectError: true,
  });

  const hasLeads = m.cites.some((c) => c.kind !== "task");
  if (hasLeads) {
    const shows = m.cites.filter((c) => c.context).slice(0, o.showTop ?? 3);
    const commits = m.cites.filter((c) => c.kind === "prior_work").slice(0, 2);
    steps.push({
      think: "Check past sessions and commits for pitfalls, constraints and earlier decisions on these files.",
      calls: [{ tool: "bash", args: { command: `${bin} cites${mf}` } }],
    });
    if (shows.length || commits.length) steps.push({
      think: "Open the most relevant leads in context.",
      calls: [
        ...shows.map((c): Call => ({ tool: "bash", args: { command: `${bin} show ${c.id}${mf}` } })),
        ...commits.map((c): Call => ({ tool: "bash", args: { command: `git show --stat --format='%H %ad%n%s%n%n%b' --date=short ${c.ref} | head -n 40` } })),
      ],
      expectError: true,
    });
    if (o.checkLeads) {
      const checks = m.cites.filter((c) => c.kind !== "prior_work" && c.paths.length).slice(0, 4).flatMap((c): Call[] => {
        const paths = c.paths.slice(0, 3).map(q).join(" ");
        const sym = symbolOf(c.text);
        const since = new Date(c.ts).toISOString().slice(0, 16).replace("T", " ") + " +0000"; // explicit UTC (bare ISO = local time)
        return [{ tool: "bash", args: { command: `git log --oneline --since='${since}' -- ${paths} | head -n 10; echo "(${c.id}: commits on these paths since ${since.slice(0, 16)} UTC: $(git log --oneline --since='${since}' -- ${paths} | wc -l))"` } },
          ...(sym ? [{ tool: "bash", args: { command: `rg -n -m 5 ${q(sym)} ${paths} || echo "(${c.id}: ${sym} not found in current source)"` } } as Call] : [])];
      });
      if (checks.length) steps.push({ think: "Leads are claims from the past; check each against the current source: what changed on those paths since, and whether the cited symbols still exist.", calls: checks, expectError: true });
    }
  }
  if ((o.baseline ?? true) && m.baseline_cmd) steps.push({ think: "Baseline check before changing anything.", calls: [{ tool: "bash", args: { command: m.baseline_cmd } }], expectError: true });

  const line = (k: string) => m.cites.filter((c) => c.kind === k).map((c) => `  - ${c.id} ${c.text.replace(/\s+/g, " ").slice(0, 220)}`).join("\n");
  const sect = (title: string, k: string) => (m.cites.some((c) => c.kind === k) ? `\n- ${title}:\n${line(k)}` : "");
  steps.push({
    think: m.cites.length ? `Git state, ${m.files_to_read.length} files and history leads (${Object.entries(m.views).filter(([, v]) => v.startsWith("leads")).map(([k, v]) => `${k}=${v}`).join(", ") || "none"}) are loaded. Ready to proceed.` : `Git state, ${m.files_to_read.length} files and the baseline are loaded. Ready to proceed.`,
    say: `Context loaded.\n- Branch ${m.repo.branch || "?"} @ ${m.repo.head.slice(0, 10) || "?"}${m.repo.dirty ? " (dirty)" : ""}\n- Files read: ${m.files_to_read.map((f) => f.path).join(", ")}`
      + sect("Constraints stated by the user in past sessions", "invariant") + sect("Past corrections", "correction")
      + sect("Known pitfalls", "pitfall") + sect("Past failures", "failure") + sect("Earlier decisions", "decision") + sect("Outcome claims from earlier sessions (claims, not current state)", "outcome")
      + (m.cites.length ? `\n- History scope: ${m.history.sessions} sessions, ${m.history.commits} commits; ${Object.entries(m.views).map(([k, v]) => `${k}=${v}`).join(", ")}` : "")
      + (o.checkLeads && m.cites.length ? "\n- Each lead above was checked against current source (commits since + symbol search); treat leads as hypotheses." : "")
      // restate the ask: without it, "Proceed with the task." was sometimes read as "the task in the history"
      + `\n\nTask (your request above): ${m.task.goal.replace(/\s+/g, " ").slice(0, 600)}`
      + `\nNext: make the change${m.task.targets.length ? ` (starting from ${m.task.targets.slice(0, 2).join(", ")})` : ""}, then verify${m.baseline_cmd ? " with the baseline tests" : ""}.`,
  });
  return steps;
}

/** Arm C: same evidence as prose in one user message (no file contents). */
export function compileProse(m: CheckpointManifest): string {
  const shows = m.cites.filter((c) => c.context).slice(0, 4).map((c) => `### ${c.id}\n${renderShow(m, c.id)}`).join("\n\n");
  return `${m.task.goal}\n\n<repo-history-notes>\nRelevant files: ${m.files_to_read.map((f) => f.path).join(", ")}\n\n${renderCites(m)}\n\n${shows}\n</repo-history-notes>`;
}
