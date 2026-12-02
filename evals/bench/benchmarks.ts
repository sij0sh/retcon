// Real-repo benchmarks mined from sessions where the `remember` skill was used (src/bench/mine-remember.ts).
// Each: original repo + task message verbatim + cutoff (task message time) + base commit (last commit before
// cutoff) + the commit that actually landed the fix (source of hidden tests / checks).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

const P = "/home/joshsimon/Projects";
const HIDDEN = new URL("./hidden/", import.meta.url).pathname;
export interface Grade { [k: string]: boolean | number | string }
export interface Bench {
  id: string; title: string; repo: string; session: string;
  /** cutoff: events/commits at or after this are invisible to the checkpoint engine */
  before: string; base: string; fix: string;
  goal: string;
  /** why history should matter */
  angle: string;
  /** untracked deps to link from the original repo into the workspace */
  link?: string[];
  env?: Record<string, string>;
  /** override the engine's detected baseline command */
  baseline?: string;
  /** warm-up command run once per bench in a prep workspace (e.g. cargo build) */
  warm?: string;
  grade: (ws: string, b: Bench) => Grade;
}

const sh = (cwd: string, cmd: string, timeout = 900_000, env?: Record<string, string>) => {
  try { return { ok: true, out: execFileSync("bash", ["-lc", cmd], { cwd, encoding: "utf8", stdio: "pipe", timeout, maxBuffer: 64e6, env: { ...process.env, ...env } }) }; }
  catch (e: any) { return { ok: false, out: `${e.stdout ?? ""}${e.stderr ?? ""}` }; }
};
/** Overlay files from the fix commit into the workspace (hidden tests). */
export function overlay(ws: string, b: Bench, paths: string[]) {
  for (const p of paths) {
    const src = execFileSync("git", ["-C", b.repo, "show", `${b.fix}:${p}`], { encoding: "utf8", maxBuffer: 64e6 });
    mkdirSync(dirname(join(ws, p)), { recursive: true });
    writeFileSync(join(ws, p), src);
  }
}
const nodeCounts = (out: string) => ({ pass: Number(/ℹ pass (\d+)/.exec(out)?.[1] ?? 0), total: Number(/ℹ tests (\d+)/.exec(out)?.[1] ?? 0) });
const absent = (ws: string, rx: string, where: string) => !sh(ws, `grep -rEq '${rx}' ${where}`).ok;

export const BENCHES: Bench[] = [
  {
    id: "worq-tool-gating", title: "pi-worq: management tools active at session start (regression of a prior request)",
    repo: `${P}/pi-extensions/pi-worq`, session: "01a213ab", before: "2026-11-25T17:07:43Z", base: "3401f7d", fix: "3791825",
    goal: "tools are still showing as active: worq_cancel, worq_send, and worq_list. These should only be active while a spawned agent exists, this means by default not at the start of a session until worq_spawn is used or the user invokes woth /worq.",
    angle: "'still' refers to an earlier session's request (worq_spawn the only always-visible tool) and a later commit that enabled agent tools by default; history explains the regression.",
    link: ["node_modules"],
    grade: (ws, b) => {
      const suite = sh(ws, "npm test 2>&1 | tail -n 15");
      const tsc = sh(ws, "npx tsc --noEmit 2>&1 | tail -n 5");
      overlay(ws, b, ["test/tool-loadout.test.ts"]);
      const h = nodeCounts(sh(ws, "node --experimental-strip-types --test test/tool-loadout.test.ts 2>&1").out);
      return { hiddenPass: h.pass, hiddenTotal: h.total, suiteGreen: suite.ok && /ℹ fail 0/.test(suite.out), typecheck: tsc.ok };
    },
  },
  {
    id: "worq-runtime-defaults", title: "pi-worq: simplify default model selection + queued midflight change never fires",
    repo: `${P}/pi-extensions/pi-worq`, session: "01a20f3d", before: "2026-11-24T20:30:32Z", base: "337ab04", fix: "e824d5d",
    goal: `I need two issues fixed:
1. I want to simplify the default model selection. This extension should just use whatever is the current model/ thinking in Pi session when spawning an agent (current picker pop up behavior should remain the same, just have the current session model/thinking as default). Configurable settings for SDK type should remain the same. I only want to configure custom harness/model/thinking for Plan, Execute, and Review. Configured options would replace the Pi session model/thinking as default. Simplify everything else.
2. The midflight model/thinking level change doesn't appear to be working. When using the feature it queues the change but the queued change never triggers.`,
    angle: "Model-selection feature was built and debugged across several prior sessions (launch failures, queued changes); history names the failure modes.",
    link: ["node_modules"],
    grade: (ws, b) => {
      const suite = sh(ws, "npm test 2>&1 | tail -n 15");
      const tsc = sh(ws, "npx tsc --noEmit 2>&1 | tail -n 5");
      // behavioral, API-agnostic (src/bench/hidden/worq-runtime.test.ts): base 0/2, real fix 2/2
      writeFileSync(join(ws, "test/zz-hidden-runtime.test.ts"), readFileSync(join(HIDDEN, "worq-runtime.test.ts"), "utf8"));
      // Per-test identity, and a hang (process outliving the tests) is its own signal rather than a silent 1/2.
      const raw = sh(ws, "timeout 120 node --experimental-strip-types --test test/zz-hidden-runtime.test.ts 2>&1; echo __exit=$?").out;
      const inherit = /^\s*(✔|ok \d+ -) hidden: unconfigured spawn/m.test(raw);
      const midflight = /^\s*(✔|ok \d+ -) hidden: a queued midflight/m.test(raw);
      const hiddenHang = /__exit=124/.test(raw);
      const hiddenPass = Number(inherit) + Number(midflight);
      // The reporter's own pass count: a mismatch means the per-test parse drifted. Node prints the
      // spec form (ℹ) on a TTY and TAP (#) through a pipe, so accept both or the count is always 0.
      const summaryPass = Number(/(ℹ|#) pass (\d+)/.exec(raw)?.[2] ?? 0);
      const legacy = Number(sh(ws, "grep -rEo 'fallbackModel|fallback\\(' src | wc -l").out.trim());
      return {
        hiddenPass, hiddenTotal: 2, inherit, midflight, hiddenHang,
        ...(hiddenPass !== summaryPass ? { gradeNote: `per-test parse ${hiddenPass} != reported pass ${summaryPass}` } : {}),
        // Same reporter drift: the grading shell is a pipe, so the suite summary is usually TAP.
        fallbackRefs: legacy, suiteGreen: suite.ok && /(ℹ|#) fail 0/.test(suite.out), typecheck: tsc.ok,
      };
    },
  },
  {
    id: "worq-workflow-label", title: "pi-worq: hardcoded `Workflow : ` dock label, like the earlier plan/execute labels",
    repo: `${P}/pi-extensions/pi-worq`, session: "01a20e9a", before: "2026-11-24T17:30:10Z", base: "dd76af6", fix: "9186323",
    goal: "I want a very small change to the TUI dashboard. For SDK agents when a plan or execute is running it shows `plan : ` or `execute : ` and then the title. Id like to have a similar hardcode label for workflows. Show `Workflow : ` and then the name of the workflow as it shows now.",
    angle: "'similar hardcode label' refers to 505a4f8 (restore plan/execute labels, earlier session); workflows were just made skill packages (dd76af6) so the dock must learn a run is a workflow.",
    link: ["node_modules"],
    grade: (ws, b) => {
      const suite = sh(ws, "npm test 2>&1 | tail -n 15");
      const tsc = sh(ws, "npx tsc --noEmit 2>&1 | tail -n 5");
      overlay(ws, b, ["test/workflow.test.ts"]);  // base 11/12, real fix 12/12 (dock renders `Workflow : documentation`)
      const strict = nodeCounts(sh(ws, "node --experimental-strip-types --test test/workflow.test.ts 2>&1").out);
      // user wrote `plan : ` but code renders `plan: `; spacing is ambiguous → grade the label itself leniently
      sh(ws, "sed -i 's/Workflow : documentation/Workflow ?: documentation/g' test/workflow.test.ts");
      const h = nodeCounts(sh(ws, "node --experimental-strip-types --test test/workflow.test.ts 2>&1").out);
      return { hiddenPass: h.pass, hiddenTotal: h.total, exactSpacing: strict.pass === strict.total && strict.total > 0, suiteGreen: suite.ok && /ℹ fail 0/.test(suite.out), typecheck: tsc.ok };
    },
  },
  {
    id: "shadow-retire-env", title: "pi-shadow-compact: retire benchmark-only env surface + prune (approved in-session plan)",
    repo: `${P}/pi-extensions/pi-shadow-compact`, session: "01a1c7ac", before: "2026-11-11T00:25:35Z", base: "f9c5b03", fix: "ec81c92",
    goal: "Retire benchmark-only env surface (MODE=observe, ROLLING, absolute threshold, env model overrides)\nbulk-reformat src/test\nPrune unused deep imports (ShadowCheckpoint, summary-trace helpers).\nDrop dead checkpoint fields (sourceStartEntryId, generatedAt)\n\nApproved",
    angle: "Terse approval of a plan proposed earlier in the same session (simple-by-design analysis); specifics live only in history.",
    link: ["node_modules"],
    grade: (ws) => {
      const suite = sh(ws, "npm test 2>&1 | tail -n 15");
      const tsc = sh(ws, "npx tsc --noEmit 2>&1 | tail -n 5");
      // MANUAL_MODE also went in the real fix but was not in the user's list → not graded
      const removed = ["SHADOW_COMPACT_MODE\\b", "SHADOW_COMPACT_SOFT_THRESHOLD_ABS", "SHADOW_COMPACT_SUMMARIZER_", "SHADOW_COMPACT_VERIFIER_", "ROLLING"];
      const kept = ["SHADOW_COMPACT_SOFT_THRESHOLD_PERCENT", "SHADOW_COMPACT_NATIVE_THRESHOLD_PERCENT", "SHADOW_COMPACT_TRACE"];
      const gone = removed.filter((r) => absent(ws, r, "src")).length;
      const stay = kept.filter((r) => !absent(ws, r, "src")).length;
      const deadFields = Number(sh(ws, "grep -rEo 'sourceStartEntryId|generatedAt' src | wc -l").out.trim());
      const fmt = sh(ws, "npx prettier --check src test 2>&1 | tail -n 2");
      return { envRemoved: `${gone}/${removed.length}`, envRemovedAll: gone === removed.length, keptPercentAndTrace: stay === kept.length, deadFieldRefs: deadFields, deadFieldsPruned: deadFields <= 2, formatted: fmt.ok, suiteGreen: suite.ok && /ℹ fail 0/.test(suite.out), typecheck: tsc.ok };
    },
  },
];

/** Workspace at the base commit with history only up to base (no future refs → no answer leakage via git). */
export function makeWorkspace(b: Bench, ws: string) {
  mkdirSync(ws, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", a, { cwd: ws, stdio: "pipe", maxBuffer: 64e6 });
  git("init", "-q", "-b", "main");
  const full = execFileSync("git", ["-C", b.repo, "rev-parse", `${b.base}^{commit}`], { encoding: "utf8" }).trim();
  git("fetch", "-q", "--no-tags", b.repo, full);
  git("checkout", "-q", "-B", "main", "FETCH_HEAD");
  git("config", "user.name", "dev"); git("config", "user.email", "dev@example.com");
  // reflink copy (btrfs: cheap); a symlink exposes the original repo path to the agent
  for (const l of b.link ?? []) if (existsSync(join(b.repo, l)) && !existsSync(join(ws, l))) execFileSync("cp", ["-a", "--reflink=auto", join(b.repo, l), join(ws, l)]);
  // keep copies out of `git status`
  writeFileSync(join(ws, ".git/info/exclude"), (b.link ?? []).map((l) => `/${l}`).join("\n") + "\n");
}

/** Neutral workspace location (no "bench"/arm/run names in the agent's cwd): ~/.cache/w/<hex>/<repo>, linked from `link`. */
export function neutralWorkspace(b: Bench, link: string): string {
  const ws = join(homedir(), ".cache", "w", randomBytes(4).toString("hex"), basename(b.repo));
  makeWorkspace(b, ws);
  execFileSync("ln", ["-sfn", ws, link]);
  return ws;
}
