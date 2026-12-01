# Plan: Contract x effort branch

Worq plan agent · submission for independent review · 2026-12-01

## Request

Produce an execution-ready plan for the FIRST branch of A/B testing in /home/joshsimon/Projects/retcon (repo root = cwd). Save to .agents/plans/ab-contract-effort.md. Read-only: no source edits.

Read these first (they exist; they define the context):
- `.agents/artifacts/roadmap-benchmarks.md` (the roadmap + the Execute-Contract proposal section 2/3 at the end)
- `.agents/artifacts/bench-main-results.md`, `.agents/artifacts/v4-runtime-results.md`, `.agents/artifacts/deepseek-thinking-sweeps.md`
- `runs/v4-runtime/worq-runtime-defaults/*/`, `runs/bench-main/results.json` (measured wall times / metrics)

## The hypothesis we have already chosen (do not reopen)

Test the **Execute Contract × thinking-effort 2×2** on the `worq-runtime-defaults` bench, holding the checkpoint payload byte-identical across cells.

Cells: `plain/off`, `plain/low`, `contract/off`, `contract/low`.

Rationale to state in the plan (verify against the artifacts, correct me if evidence disagrees):
- Phase 1 (A cold vs F deterministic) already ran twice (bench-main, v4-runtime): orientation win confirmed (−20…−45% calls→1st edit) but net wall time did NOT beat A, re-reads were NOT ≈0, no quality win. 2 of 4 graduation criteria failed, so re-running it first buys little.
- Phase 2 (effort right-sizing) is untested on curated checkpoints; bench-main ran everything at `max` and v4 at a fixed level. `deepseek-thinking-sweeps.md` shows `off` ≈ `low` on simple tasks but `off` under-applies scope discipline and the model self-regulates by perceived difficulty — the open question is whether a verified contract + real tool pairs compensates at `off`.
- The 2×2 is a factorial design, not a confound: it yields the interaction term (does the contract's benefit depend on effort), which decides whether `off` can become the default.
- Defer the Curator arm (`Curator→F`). For this branch hand-author `verification_state` + `continuation` from the existing curated output so the variable under test is prompt shape + effort, not Curator quality.

## What the plan must contain

1. **Hypotheses + pre-registered decision rule.** H1 (contract non-inferior on accuracy, superior on hesitation/stalls/latency at `low`). H2 (contract makes `off` non-inferior to `plain/low`). Explicit non-inferiority margin on the hidden test count; primary/secondary/guardrail metric split. Be honest about power: at n trials × 2 hidden tests per run, accuracy deltas under ~2 tests are undetectable — so accuracy is a GUARDRAIL (non-inferiority) and continuous metrics carry the decision. Specify a stopping rule (abandon a cell on leak or grader misbehaviour).
2. **Ground every flip in real plumbing, with line numbers.** Read and cite: `evals/bench/run-bench.ts` (mode 2 `--checkpoint`/`--thinking`, arm plumbing, `measure()`), `src/compile.ts` (`compileSteps`, Turn-1 render), `src/manifest.ts` (`CuratedCheckpoint`), `src/cli.ts` (option parsing), `src/curate.ts` (`SUBMIT_SCHEMA`), `src/prune.ts`, `evals/bench/report-bench.ts`, `evals/bench/analyze-continuation.ts` (which markers/metrics already exist — reuse, don't reinvent), `evals/bench/benchmarks.ts` (grader for `worq-runtime-defaults`: base 0/2, fix 2/2; also note `worq-workflow-label` headroom is only 11/12→12/12), `evals/bench/sandbox.ts`.
3. **Exact minimal code changes**, file by file, diff-level shape (signatures, interface fields, CLI flag strings). Keep `schema_version: 2` compatibility; do not break existing checkpoint JSON. Follow repo style: no new deps, TS via `node --experimental-strip-types`, tests in `test/retcon.test.ts` using `node:test`. Prefer one `options.prompt_style: "plain" | "contract"` switch over duplicating compile paths.
4. **New analysis surface.** `report-bench.ts` groups by bench|arm only, so cell-level aggregation is missing. Propose `evals/bench/report-cells.ts` (or a `--cells` mode) that groups by (prompt_style × thinking), reports per-cell medians + bootstrap 95% CI for callsBeforeFirstEdit, wallSec, output tokens, thinkChars, hesitate count per 10k think chars, longestStallAfterEdit, toolErrors, and the 2×2 interaction deltas. Reuse existing metric extraction instead of re-parsing JSONL.
5. **Run matrix + commands.** Exact CLI invocations for every cell, trials per cell (recommend n and justify against measured wall time from the runs dirs), output layout (`runs/<cell-id>/<bench>/<arm>-<trial>/`), how the checkpoint fixture is pinned/versioned so all four cells share an identical prefix (including prefix cache-hit measurement across cells), and pre-flight validity checks (base 0/2 · fix 2/2, sandbox/`--clearenv` allowlist, neutral workspace path, no bench names visible to the agent).
6. **Verification gates before any benchmark spend:** `npm test` green, dry run (`--dry`) compiling both prompt styles and diffing Turn 1, one smoke cell confirming the grade reproduces base vs fix.
7. **Execution order, time budget, abort criteria.** Include the follow-on decision tree: what ships if contract wins / ties / if `off` collapses — including the deferred Curator arm and Phase 3 (telegraphic thinking priming).
8. **Risks + mitigations:** contract prose leaking harness/eval seams; prompt-length confound (contract is longer than plain — quantify the token delta and prescribe a length-matched control if the delta exceeds ~15%); `off`-mode tool-granularity shift (sweeps show U-shaped granularity) distorting hesitation counts; grading asymmetry between the two hidden tests (`inherit` vs `midflight`, hang = fail).

Deliver a plan an execute agent can follow without re-deciding anything: ordered steps, file paths, exact commands, measurable exit criteria per step.

## Summary

Plan: test whether a structured Execute Contract lets thinking effort drop to `off` without losing accuracy. 2×2 on `worq-runtime-defaults` (`plain|contract` × `off|low`), all four cells built from one pinned checkpoint.

**Corrections to the brief:**
- bench-main and v4 ran at `max`, not "a fixed level".
- The two Phase 1 criteria that failed were the ≥60% cut in calls before the first edit and the net wall-time win. Re-reads ≈0 mostly held in v4 F, and accuracy ≥ A held (3/6 each).
- No v2 `curated.json` exists. The fixture is built fresh from v4 F's files and baseline, plus hand-written contract fields under a leak blocklist.

**Steps:**
- S0 hygiene:
  - add `--clearenv` plus an allowlist to `sandbox.ts:15-30`;
  - blank the `<docs>` system-prompt section, which leaks a host path containing "retcon";
  - make the baseline output deterministic (it prints test durations);
  - grade `inherit` and `midflight` separately, and record hangs.
- S1: an explicit `options.prompt_style` (default plain), a Turn-1 renderer, a `--prompt-style` CLI flag, a payload hash, and tests.
- S2: `run-bench` gets `--prompt-style`, `--trial-start`, a real `--dry` preview, a `results.json` merge, and new result fields.
- S3: `analyze-continuation` exports `analyzeRun`; new `report-cells.ts` gives medians, bootstrap CIs, contrasts and interaction.
- S4: author and pin the fixture.
- S5 gates: `npm test`, grader check (base 0/2, fix 2/2), dry run with Turn-1 diff and hash equality, one smoke run.
- S6: four parallel cell processes, n=4+4 per cell, about 2–2.5 h total.
- S7: decision tree.

**Decision rule:**
- Accuracy is a guardrail (no worse than −3/16 tests); the 95% CI is about ±5.5 tests, so this is a heuristic, not a test.
- Median agent wall time is primary.
- Comparisons across effort levels use turn-based metrics. Hesitation density is compared only between `low` cells, since `off` produces no thinking text.

**Open:**
- Unconfirmed: whether a `before_agent_start` handler can run under `bareLoader`'s empty extension runtime. Fallback: `PI_PACKAGE_DIR`.
- The worktree's `--clearenv` lines were unreadable, so S0a is specified from scratch with an observable check.

# Plan: Execute Contract × thinking-effort 2×2 (`ab1`) on `worq-runtime-defaults`

## 0. Rationale (checked against the artifacts)

| Claim in brief | Evidence | Verdict |
|---|---|---|
| Phase 1 ran twice | bench-main (`bench-main-results.md:3`), v4 (`v4-runtime-results.md:15`) | ✓, but **both at `max`**, not "a fixed level" |
| Orientation win −20…−45% calls→1st edit | bench-main `:20`; v4 F 44/38/48 vs A-3 66 (`v4:146-147`) | ✓; criterion ≥60% → **failed** |
| Net wall time did not beat A | v4 F 679/743/661 (mean 694s) vs A 871/404/834 (703s); bench-main runtime-defaults B 1359 vs A 856 | ✓ **failed** (tool-gating the one exception: −35%) |
| Re-reads not ≈0 | v4 §4b "Re-reads … ~0 in every fork arm" (`v4:155`); F-1 `reReads: 2`. bench-main B re-read 3–8 | **Mostly contradicted.** Held for F in v4; failed only in bench-main B (cites arm) |
| No quality win | v4 F 3/6 = A 3/6 (`v4:39-40`) | ✓ no win, but "accuracy ≥ A" **held** |
| 2 of 4 criteria failed | the two failures are the calls cut ≥60% and wall time | ✓ count right, membership corrected |
| Phase 2 untested on curated checkpoints | sweeps ran toy tasks with no checkpoint (`deepseek-thinking-sweeps.md:121-151`) | ✓ |
| `off`≈`low` on simple tasks; off less scope-disciplined; level is a ceiling | sweeps `:29,:27,:136,:150` | ✓ |

The 2×2 is factorial. It estimates the contract effect, the effort effect, and their **interaction**: whether the contract's benefit depends on effort. That interaction decides whether `off` can be the default for contract checkpoints. The Curator arm is deferred, and the contract fields are hand-authored (§4).

## 1. Hypotheses and pre-registered decision rule

Cells: `plain/off`, `plain/low`, `contract/off`, `contract/low`; n=8 runs each × 2 hidden tests → 16 tests per cell.

**Metric tiers (fixed before any run):**
- **Guardrail (accuracy, non-inferiority):** hidden tests passed per cell (`inherit`+`midflight`); `suiteGreen && typecheck` run count; midflight hang count (exit 124).
  - **Margin:** the treatment may not be worse than the comparator by more than **3/16 hidden tests**, nor have more than **1 extra** failing suite/typecheck run, nor more than **1 extra** hang.
  - **Power, honestly:** at p≈0.5 and 16 tests per cell, the 95% CI of a difference is about ±5.5 tests. This is a heuristic point-estimate guardrail, not a test. Deltas under about 2 tests cannot be detected and will not be claimed.
- **Primary (continuous):** median agent `wallSec` (`run-bench.ts:208,292`; excludes grading).
- **Secondary:**
  - `firstEditTurn` (new, turn-based) and `callsBeforeFirstEdit`
  - `longestStallTurnsAfterEdit` (new) and `longestStallAfterEdit` (`analyze-continuation.ts:60-61`)
  - hesitation per 10k thinking chars (`MARK.hesitate` `:17,83`; **only between `low` cells**)
  - `hesitateText` (new; all cells)
  - output tokens, `toolErrors`, `repeatedCalls`
  - diff LoC and `fallbackRefs` (scope)

**H1: `contract/low` vs `plain/low`.**
H1 holds if the guardrail holds AND either:
- (a) median wall time improves ≥15% and the bootstrap 95% CI of the median difference excludes 0; or
- (b) median wall time is no worse than +5%, and either stall-turns or hesitation density improves ≥25% with its CI excluding 0.

**H2: `contract/off` vs `plain/low`.**
H2 holds if all of these hold:
- the guardrail holds;
- median wall time of `contract/off` ≤ `plain/low` (point estimate);
- median diff LoC ≤ 1.5× `plain/low` (the scope-discipline concern from the sweeps);
- `contract/off` has no more silent constraint violations than `plain/low`. A violation is `fallbackRefs` growth vs base, or edits outside `task.write_paths`.

**Interaction**, reported with a CI:
`(contract/off − plain/off) − (contract/low − plain/low)` on wall time, stall-turns and `firstEditTurn`, plus hidden-pass totals as raw counts.

**Stopping rules (safety only; no early stop for efficacy):**
- **Leak → stop the experiment and discard all runs.** Triggers:
  - a `LEAK` hit (`run-bench.ts:50-51`) whose tool result succeeded and shows content from outside the workspace;
  - any tool result containing `CLAUDE_CODE|API_KEY|SSH_AUTH_SOCK|retcon`;
  - a final diff matching fix `e824d5d`.

  A flagged command that failed (as in v4 §2 #5) is only logged.
- **Grader misbehaviour → pause, fix, regrade with `regrade.ts`; agents are not rerun.** Triggers: any `gradeError`, `hiddenTotal≠2`, or a per-test parse that is undefined or inconsistent with `hiddenPass`.
- **`checkpointSha256` or `payloadSha256` mismatch in any run → stop.** That run is invalid; find the cause before continuing.
- **Provider errors → abandon the cell.** If more than 2 runs in one cell end with `error` or hit the 30-min timeout, rerun those trials once. If it repeats, abandon the cell and report it.

## 2. Plumbing as it exists (cited)

- **`evals/bench/run-bench.ts`**
  - Mode 2 is `--checkpoint`/`--thinking` (`:3,39-40`). `prep()` loads the checkpoint and applies the thinking override (`:118-126`). With `--checkpoint`, prep returns **without compiling**, so `--dry` previews nothing (`:118-126,319-322`).
  - Arms: only `A` (cold) and `B` (checkpoint) exist (`:177-195`). The checkpoint is compiled **per trial in a fresh workspace** (`:179-186`). Thinking comes from `compiled.thinking` (`:189`).
  - `measure()` is at `:240-297`, written into `result.json` (`:220-232`).
  - `results.json` starts empty on every invocation (`:339`), so reruns clobber it. Trial dirs are deleted with `rmSync` (`:166`).
  - `bareLoader` (`:58-73`) gives Pi's default system prompt, whose `<docs>` section lists host `Projects/retcon/node_modules` paths (`node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js:88-94`). Present in the v4 F-1 fork session; v2b sweeps used `<docs>\n(none)\n</docs>`.
- **`src/compile.ts`**
  - `compileSteps` Turn 1 is `:50-58`. Orientation is `:60-73`, baseline `:75-81` (no thinking), closing anchor `:83-89`; `off` strips the seeded thinking blocks (`:48,67-69,85-87`).
  - `buildHistory` uses random call ids (`:22-25`), shifted timestamps, and real tool execution (`:154-177`).
  - `compileCheckpoint` is `:210-250`. `selectFiles` always keeps the first 2 files (`manifest.ts:47`).
- **`src/manifest.ts`:** `CuratedCheckpoint` is `:6-25` (`schema_version: 2`, `options.maxReadBytes` only).
- **`src/cli.ts`:** `opt`/`flag` are `:27-31`, `readCheckpoint` `:33-54`, compile/start `:96-112`, USAGE `:19-23`.
- **`src/curate.ts`:** `SUBMIT_SCHEMA` is `:30-52`; the checkpoint is assembled at `:164-178`. **Unchanged in this branch.**
- **`src/prune.ts`:** `approxTokens` (`:20-21`, chars/3.6) is reused for token deltas; `loadPiMessages` (`:135`) is reused in tests.
- **`evals/bench/report-bench.ts`:** groups by `bench|arm` only (`:9`), with means and no CI.
- **`evals/bench/analyze-continuation.ts`**
  - Markers are at `:11-20`. `analyze()` (`:27-90`) gives `firstEdit`, `preEditMix`, `toolErrors`, `longestStallAfterEdit`, `repeatedCalls`, `think.hesitateAll`.
  - It is a script with top-level side effects (`:92-118`). It **only visits bench dirs with a v1 `manifest.json`** (`:93,97-102`), so on new runs it finds nothing.
  - Hesitation counts thinking only (`:83`), which is always 0 at `off`.
- **`evals/bench/benchmarks.ts`**
  - The `worq-runtime-defaults` grader is `:61-78`. It writes the hidden test at grade time (`:73`), uses `timeout 120` with the total fixed at 2 (`:74`), and records `fallbackRefs` (`:75`). Base 0/2, fix 2/2 (`:72`).
  - Hidden tests: `inherit` (`hidden/worq-runtime.test.ts:50`) and `midflight` (`:60`), each with a 10s per-test timeout. A "hang" is the process outliving the tests until killed at 120s; v4 A-3/N-1 still recorded `hiddenPass:1`. Per-test identity is not recorded today.
  - `worq-workflow-label` headroom is only 11/12→12/12 (`:88`), so it is excluded.
  - Neutral workspace `~/.cache/w/<hex>/pi-worq` (`:133-137`): no bench/arm names.
- **`evals/bench/sandbox.ts`:** `bwrapPrefix` (`:15-30`) has **no `--clearenv`**, which is v4 bug #1 (`v4:69`), fixed only in the `bench-remember-arm` worktree.

## 3. Code changes (file by file)

No new dependencies; TypeScript via `node --experimental-strip-types`; tests in `test/retcon.test.ts` (`node:test`).

### S0a `evals/bench/sandbox.ts`
In `bwrapPrefix`, push `"--clearenv"` right after `"bwrap"`. Then for each of `PATH LANG LC_ALL TERM USER SHELL TZ`, plus every `process.env` key matching `/^CARGO_/`, push `--setenv K V` when defined. Keep `--setenv HOME H` (`:27`) and the `PATH` override (`:28`), which runs later and wins.
- **Exit check:** sandbox bash `env | cut -d= -f1 | sort` prints only `HOME LANG PATH SHELL TERM USER` (plus `LC_ALL`/`TZ`/`CARGO_*` if set on the host).

### S0b `evals/bench/run-bench.ts`: neutralize the `<docs>` section
- Preferred: register a `before_agent_start` handler that sets `event.systemPromptOptions.sections.docs = "(none)"`. Mechanism: `dist/core/extensions/types.d.ts:752-753`, applied via `runner.js:1135-1177` → `agent-session.js:1598` → `system-prompt.js:110-112`. The value must be non-empty, because empty is skipped (`:111`).
- Wire it through `bareLoader().getExtensions()` (`run-bench.ts:61`), or through any `createAgentSession` extension-factory option if one exists. The executor verifies which works.
- **Fallback:** set `process.env.PI_PACKAGE_DIR` to a neutral empty dir (e.g. `~/.cache/pi-pkg`) before `ModelRuntime.create` (`config.js:336`).
- **Exit check:** the system message in the smoke run's `sessions/fork/*.jsonl` contains `<docs>\n(none)\n</docs>` (or a neutral path), and no `retcon`/`Projects/`.

### S0c `evals/bench/benchmarks.ts`: per-test grading for `worq-runtime-defaults`
- Replace the `:74` call with `sh(ws, "timeout 120 node --experimental-strip-types --test test/zz-hidden-runtime.test.ts 2>&1; echo __exit=$?")`.
- Parse:
  - `inherit = /^\s*(✔|ok \d+ -) hidden: unconfigured spawn/m`
  - `midflight = /^\s*(✔|ok \d+ -) hidden: a queued midflight/m`
  - `hiddenHang = /__exit=124/`
- Return `{ hiddenPass, hiddenTotal: 2, inherit, midflight, hiddenHang, fallbackRefs, suiteGreen, typecheck }`. If `hiddenPass !== +inherit + +midflight`, set `gradeNote`.

### S0d new `evals/bench/validate-grader.ts` (~35 lines)
Usage: `node --experimental-strip-types evals/bench/validate-grader.ts worq-runtime-defaults`
1. Create a temp workspace with `makeWorkspace(b, tmp)` → `b.grade` → expect `hiddenPass 0`, `inherit false`, `midflight false`.
2. In a second workspace: `git -C ws fetch -q <b.repo> <b.fix> && git -C ws checkout -q FETCH_HEAD -- .` → expect `2/2`, `inherit && midflight`, `!hiddenHang`.
3. Print both grades as JSON; exit 1 on any mismatch.

### S1a `src/manifest.ts`
```ts
export type PromptStyle = "plain" | "contract" | "prose";
export interface VerificationItem { status: "verified" | "unverified"; text: string }
export interface ContinuationState { goal: string; approach: string; next: string }
// CuratedCheckpoint additions (all optional; schema_version stays 2):
//   task.write_paths?: string[];
//   verification_state?: VerificationItem[];
//   continuation?: ContinuationState;
//   options?: { maxReadBytes?: number; prompt_style?: PromptStyle };
```

### S1b `src/compile.ts`
- `export function renderTurn1(cp: CuratedCheckpoint): string` switches on `cp.options?.prompt_style ?? "plain"`:
  - **`plain`:** exactly today's `:51-57` output. It ignores `verification_state`, `continuation` and `write_paths`, so existing checkpoints and `test/retcon.test.ts:153-154` are byte-identical.
  - **`contract`:** `export function renderExecuteContract(cp)` in the roadmap order (`roadmap-benchmarks.md:216-256`):
    - `# Execution Contract`
    - `## Objective`
    - `## Constraints`: invariants, plus `Write scope: restrict edits to …`
    - `## Verified Pitfalls`
    - `## Verification State` as `- [verified]/[unverified] …`
    - `## Continuation`: `- Goal:`, `- Approach:`, `- Next:`

    Empty sections are omitted.
  - **`prose`:** content- and length-matched control. Plain text followed by plain sentences, with no headers or bracket tags: `Already confirmed: …. Still to prove with tests: …. Goal: …. Approach: …. Start with: …. Only edit ….`
- `compileSteps` `:50-58` becomes `steps.push({ user: renderTurn1(cp) })`. **No auto-enable** from field presence (rejects the roadmap draft at `roadmap-benchmarks.md:264-266`).
- `compileCheckpoint` also returns:
  - `promptStyle`
  - `turn1Chars`
  - `turn1Sha256`
  - `payloadSha256`: sha256 over the in-order `JSON.stringify` of every `toolResult.content`, ignoring ids, timestamps and `details`; via `node:crypto` `createHash`

  `approxTokens` already serves as `prefixTokens`.

### S1c `src/cli.ts`
- Add `--prompt-style plain|contract|prose` for `compile`/`start`/`curate --compile`. Apply it after `readCheckpoint()` and after curate: `checkpoint.options = { ...checkpoint.options, prompt_style }`.
- Throw on unknown values.
- Update USAGE.

### S1d tests (append to `test/retcon.test.ts`)
1. A checkpoint with `verification_state` + `continuation` and no `prompt_style` → Turn 1 byte-identical to the same checkpoint without those fields.
2. `prompt_style:"contract"` → headers in order (Objective < Constraints < Verification State < Continuation), plus the `[verified]`/`[unverified]` lines.
3. Contract vs plain from one fixture → equal `payloadSha256`, different `turn1Sha256`.
4. **Seam test:** rendered contract and prose text contains none of `/retcon|checkpoint|benchmark|bench|eval|hidden test|synthetic|harness/i`.
5. CLI: `compile --prompt-style contract --json` → `promptStyle === "contract"`; `--prompt-style bogus` exits non-zero.

### S2 `evals/bench/run-bench.ts`
- Add `PROMPT_STYLE = opt("prompt-style")` and `TRIAL_START = Number(opt("trial-start","1"))`.
- In `prep()` `:120-122`: apply `prompt_style`; compute `checkpointSha256` as the sha256 of the raw checkpoint file.
- **Real preview under `--dry` in mode 2:**
  - `neutralWorkspace(b, join(dir,"_prep"))`;
  - `compileCheckpoint(outDir: join(dir,"_preview"))`;
  - write `_preview/turn1.txt` and `_preview/preview.json` with `{promptStyle, thinking, turn1Chars, turn1Tokens: ceil(chars/3.6), prefixTokens, payloadSha256, turn1Sha256, checkpointSha256}`.
- Job loops `:325,:341`: `for (t = TRIAL_START; t < TRIAL_START + TRIALS; t++)`.
- `results.json`: load the existing file if present, drop entries for planned `(bench, arm, trial)`, then append.
- `runOne` result additions:
  - `cell: {promptStyle, thinking}`
  - `checkpointSha256`, `payloadSha256`, `turn1Sha256`, `turn1Chars`, `prefixTokens`
  - `firstTurnUsage: {input, cacheRead}` (first post-seed assistant message)
  - `diff: {files, insertions, deletions}` via `git diff --shortstat HEAD` / `--name-only`, computed **before** `b.grade` (the grader writes the hidden test into the workspace)
- `envLeak`: set when any `toolResult` text matches `/CLAUDE_CODE|API_KEY|SSH_AUTH_SOCK|retcon/`; include it in the `[done]` log.

### S3a `evals/bench/analyze-continuation.ts`: reuse, don't fork
- Export `MARK`, `count`, and `analyzeRun` (the current `analyze`).
- Move `:92-118` into `main()`, guarded by `if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename)`.
- Bench dirs: accept `manifest.json` OR `curated.json`. With v2: `cites=[]`, `refs=[]`, `seeded = new Set(curated.checkpoint.files)`.
- New fields:
  - `firstEditTurn` (the turn of the first edit row)
  - `longestStallTurnsAfterEdit`
  - `think.hesitateText = count(MARK.hesitate, allText)`
- CLI columns unchanged.

### S3b new `evals/bench/report-cells.ts`
Usage: `node --experimental-strip-types evals/bench/report-cells.ts <out> [<out>...]`
- **Inputs:** walk `runs/<out>/<bench>/<arm>-<n>/result.json`. `analyzeRun` gives behavioral metrics; `result.metrics`/`result.grade` give the rest. The cell key is `result.cell.promptStyle/thinking`.
- **Validity block, printed first:**
  - distinct `checkpointSha256` and `payloadSha256` (must be exactly 1 each);
  - `turn1Sha256` distinct per style;
  - counts of `envLeak`, `leakCalls`, `gradeError`, `error`, timeouts.
- **Per-cell table:** n; hidden `x/2n`; `inherit`/`midflight`/hang counts; suite+tsc runs; then median [95% CI] for:
  - `wallSec`
  - `firstEditTurn`, `callsBeforeFirstEdit`
  - stall-turns and stall-calls
  - output tokens, `thinkChars`
  - hesitation per 10k thinking chars (`–` at `off`), `hesitateText`
  - `toolErrors`, `repeatedCalls`
  - diff LoC, `fallbackRefs`
  - first-turn cache ratio `cacheRead/(input+cacheRead)`
- **Bootstrap:** percentile bootstrap of the median, B=10000, mulberry32 seed 1, each cell resampled independently.
- **Contrasts:** each a difference of medians with CI from the same bootstrap draws.
  - H1: `c/low − p/low`
  - H2: `c/off − p/low`
  - main effects: contract, effort
  - interaction: `(c/off − p/off) − (c/low − p/low)`

  Hidden-pass deltas are raw counts plus the guardrail verdict.
- **Verdicts:** H1/H2 PASS/FAIL lines, applied mechanically per §1.
- **Outputs:** writes `runs/<first-out>/cells.json` and prints markdown.

## 4. Fixture: `evals/bench/checkpoints/worq-runtime-defaults.ab1.json` (tracked in git)

```jsonc
{
  "schema_version": 2,
  "task": { "goal": "<verbatim benchmarks.ts:63-65>", "targets": ["src/agent.ts","src/session.ts"],
            "write_paths": ["src/","test/","docs/","README.md"] },
  "recommended_thinking": "low",                 // overridden by --thinking
  "files": ["src/agent.ts","src/session.ts"],    // = v4 F (manifest-F.json:33-44)
  "baseline_cmd": "timeout 600 npm test 2>&1 | tail -n 25 | sed -E 's/ \\([0-9.]+ms\\)$//; /duration_ms/d'",
  "verified_invariants": ["<2–3 restatements of the ask's explicit keep-constraints>"],
  "verification_state": [
    {"status":"verified","text":"Baseline `npm test` at HEAD: <N> pass, 0 fail"},
    {"status":"unverified","text":"With no config, spawned agents default to the Pi session's current model and thinking"},
    {"status":"unverified","text":"Plan/Execute/Review overrides replace the session default; launch picker behaviour unchanged"},
    {"status":"unverified","text":"A queued midflight model/thinking change takes effect"}
  ],
  "continuation": {"goal":"…","approach":"<high-level, base-code-only>","next":"<first edit in src/agent.ts or src/session.ts>"},
  "orient_think": "Check git state, read agent + session.",
  "closing_anchor": {"think":"Files and baseline loaded.","say":"Context loaded: src/agent.ts, src/session.ts; baseline green.\nNext: implement both fixes and verify."}
}
```

**Authoring rules** (the author knows the hidden tests, so these are guarded):
- Sources allowed: the verbatim ask, files and git output at base `337ab04`, and the baseline output. **Never** fix `e824d5d`, the hidden test, or v4 transcripts.
- `[unverified]` items restate the ask in testable form and name no mechanism. `[verified]` items cite output that appears in the payload.
- **Blocklist (must return nothing):** `rg -n 'beforeRequest|flush|prepareRequest|boundary|fallbackModel|defaultThinking|thinkingLevel|hidden|test/zz' evals/bench/checkpoints/worq-runtime-defaults.ab1.json`.
- A reviewer reads the fixture against the ask before G3.
- `closing_anchor` and the orientation/baseline turns are shared by all cells; only Turn 1 varies. Dropping seeded thinking at `off` is part of the effort treatment.
- Pin: commit the file, log its `sha256sum`, and require every `result.json` to carry the same `checkpointSha256`.

## 5. Gates before any spend

1. **G1:** `npm test` → all tests pass (including S1d).
2. **G2:** `node --experimental-strip-types evals/bench/validate-grader.ts worq-runtime-defaults` → base `{hiddenPass:0, inherit:false, midflight:false}`, fix `{hiddenPass:2, inherit:true, midflight:true, hiddenHang:false}`, exit 0.
3. **G3 dry:**
   ```sh
   CK=evals/bench/checkpoints/worq-runtime-defaults.ab1.json
   for s in plain contract prose; do for t in off low; do
     node --experimental-strip-types evals/bench/run-bench.ts --bench worq-runtime-defaults --arms B \
       --checkpoint $CK --prompt-style $s --thinking $t --out ab1-dry/$s-$t --dry; done; done
   diff runs/ab1-dry/plain-low/worq-runtime-defaults/_preview/turn1.txt runs/ab1-dry/contract-low/worq-runtime-defaults/_preview/turn1.txt
   jq -r .payloadSha256 runs/ab1-dry/*/worq-runtime-defaults/_preview/preview.json | sort -u | wc -l   # must be 1
   ```
   Exit criteria:
   - 1 distinct `payloadSha256`;
   - `turn1Sha256` equal within each style across off/low;
   - the diff touches only Turn 1.

   Run the loop twice; the hash must match across invocations, which proves the baseline filter is deterministic. If not, tighten the `sed` and repeat.

   Record in `runs/ab1-dry/deltas.txt`: `Δturn1 = (contract.turn1Tokens − plain.turn1Tokens)/plain.turn1Tokens` and `Δprefix = (contract.prefixTokens − plain.prefixTokens)/plain.prefixTokens`.
   - **Δprefix >15%:** shorten the contract fields until ≤15% (gate).
   - **Δturn1 >15%** (expected): the `prose/low` control becomes mandatory before any win is attributed to *format* (§7).
4. **G4 smoke:**
   ```sh
   node --experimental-strip-types evals/bench/run-bench.ts --bench worq-runtime-defaults --arms B --checkpoint $CK --prompt-style contract --thinking low --trials 1 --concurrency 1 --out ab1-smoke
   ```
   Exit criteria:
   - the grade has `inherit`/`midflight`/`hiddenHang` and no `gradeError`;
   - `payloadSha256` equals G3's;
   - `envLeak:false`;
   - the S0b docs check passes;
   - `rg -c 'CLAUDE_CODE|SSH_AUTH_SOCK|BRAVE_API' runs/ab1-smoke` → 0;
   - the session cwd is `~/.cache/w/<hex>/pi-worq`;
   - `report-cells.ts ab1-smoke` renders.

## 6. Run matrix and commands

Layout: `runs/ab1-{plain,contract}-{off,low}/worq-runtime-defaults/B-<n>/` (arm `B` = checkpoint arm, `run-bench.ts:177`).

**Stage 1** (trials 1–4): four processes in parallel, one session each, so the cells share the same time window and provider drift cancels:
```sh
CK=evals/bench/checkpoints/worq-runtime-defaults.ab1.json
for c in plain:off plain:low contract:off contract:low; do s=${c%%:*}; t=${c##*:}
  node --experimental-strip-types evals/bench/run-bench.ts --bench worq-runtime-defaults --arms B \
    --checkpoint $CK --prompt-style $s --thinking $t --trials 4 --trial-start 1 --concurrency 1 --timeout 30 \
    --out ab1-$s-$t >> runs/ab1-$s-$t.log 2>&1 &
done; wait
node --experimental-strip-types evals/bench/report-cells.ts ab1-plain-off ab1-plain-low ab1-contract-off ab1-contract-low > runs/ab1-stage1.md
```
**Stage gate:** review the validity block and the §1 stopping rules only. Do **not** look at effect sizes.

**Stage 2:** same commands with `--trial-start 5`. Final report → `runs/ab1-report.md`.

**Why n=8 per cell:**
- v4 F at `max` took 661–743s plus about 2–3 min of grading → about 13–15 min per run. `low`/`off` should be faster (sweeps `:148`) but this is unmeasured on this bench, so budget 12–15 min.
- 4 runs per cell serially ≈ 50–60 min per stage → **about 2–2.5 h total**, 32 runs at 4 concurrent sessions (v4's load).
- n=8 gives 16 tests per cell and 8 bootstrap samples. n=6 cannot separate ~20–25% effects. More than 8 doubles wall time for small gains.

**Prefix cache:**
- Cross-trial and cross-cell provider cache hits are impossible by construction: the cwd (random hex per trial) is in the system prompt (`system-prompt.js:109`), Turn 1 differs by style, and off/low differ in seeded thinking.
- So every run pays a cold prefill, which is fair across cells. The per-cell `firstTurnUsage` cache ratio is reported as a check. If cell medians differ by >10 percentage points, flag `wallSec` as confounded for that contrast and use `firstEditTurn` + output tokens instead.

**Abort (budget):** stage 1 takes more than 2 h, or more than 25% of the runs in any cell time out.

## 7. Decision tree after the report

- **H1 ✓, H2 ✓:** ship `prompt_style:"contract"` for Execute checkpoints. Make `off` the default only if the interaction shows `plain/off` failing its guardrail while `contract/off` passes. Otherwise default to `low`, with `off` opt-in.
  - Next: the **Curator arm**. Extend `SUBMIT_SCHEMA` (`curate.ts:30-52`) with `verification_state`/`continuation`, map them at `:164-178`, and run `Curator→contract` vs the hand-authored contract.
  - Then a second bench with real headroom.
- **H1 ✓, H2 ✗:** ship contract at `low` and keep `off` off. Go to **Phase 3** (telegraphic thinking priming).
- **H1 ✗, H2 ✓:** ship contract plus `off` for Execute contracts only, and confirm on a second bench before making it the default.
- **Tie (both ✗, guardrails hold):** keep Turn 1 plain (`roadmap-benchmarks.md:307`) and keep the schema fields (optional, harmless). Move to Phase 3.
- **`off` collapses** (both off cells fail the guardrail or show hang/stall spikes): record the crossover. Never default to `off` for lifecycle-wiring tasks; revisit `off` only on unambiguous-spec (Band 1) tasks.
- **Any contract win with Δturn1 >15%:** run `prose/low` (n=8, `--prompt-style prose --thinking low --out ab1-prose-low`). If prose ≈ contract, the win is the *content*, not the format, and the Curator follow-up targets content.

## 8. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Contract prose leaks harness/eval seams | S1d seam test; fixture blocklist; S0b docs neutralization; `envLeak` sweep; S0a `--clearenv` |
| Author knows the hidden tests (solution leakage into approach/next) | §4 sourcing rules, blocklist `rg`, reviewer check, `[unverified]` limited to restating the ask |
| Prompt-length confound | Δturn1/Δprefix measured at G3; Δprefix >15% → shorten (gate); Δturn1 >15% → `prose` control required before any *format* claim |
| Content vs format bundle | Treatment pre-registered as the bundle (the ship decision); `prose` separates the two |
| `off` tool-granularity shift (U-shaped, sweeps `:25,141`) | Cross-effort contrasts use turn-based metrics; call-based metrics within one effort level only |
| Hesitation undefined at `off` | Density compared only between `low` cells; `hesitateText` is descriptive |
| `inherit` vs `midflight` asymmetry, hang = fail | Per-test booleans + `hiddenHang`; reported per cell; hang is its own guardrail |
| Baseline durations break prefix identity | Filtered `baseline_cmd` + `payloadSha256` gate |
| Provider-load drift | Concurrent time-matched cells; turn-based proxies |
| Reruns clobber `results.json` | `--trial-start` + merge; `report-cells` reads per-run `result.json` |

## Decisions

- **Explicit `prompt_style`, default `plain`, no auto-enable.** Basis: one pinned fixture must render both ways, and existing JSON must keep byte-identical behavior. The alternative (the roadmap's field-presence switch) would make plain cells render the contract.
- **Fixture from v4 F files/baseline with hand-authored contract fields.** Basis: no v2 curated output exists, and Curator quality is out of scope. Alternative: freeze one `retcon curate` output — adds an unbaselined file choice; deferred to the Curator arm.
- **`SUBMIT_SCHEMA` unchanged now.** Basis: the Curator is deferred; editing the schema changes Curator behavior for every user.
- **Accuracy as a heuristic guardrail (−3/16), wall time primary.** Basis: power. Alternative: pass rate as primary — undetectable at n=8.
- **n=8 in two stages, safety-only stopping.** Alternative: n=6 in one shot — wider CIs and no early harness check.
- **Four parallel cell processes at concurrency 1.** Alternative: sequential cells — confounds wall time with provider load.
- **Accept and measure cold prefill instead of engineering cross-trial cache hits.** That would need a fixed sandbox path plus deterministic call ids; deferred.
- **`prose` style implemented now, run only if triggered.** Basis: avoids a code change mid-experiment.
- **`worq-workflow-label` excluded:** headroom is 1 test.

## Assumptions

- A `before_agent_start` handler can be registered under `bareLoader` or via a `createAgentSession` option. Unverified; S0b has the `PI_PACKAGE_DIR` fallback and an observable check.
- The `bench-remember-arm` `--clearenv` lines are unread. S0a is specified from scratch to match the outcome in `v4:69`.
- Node 24.22 (`mise.toml`) prints `✔`/`✖` or TAP `ok N -` for non-TTY `--test` runs; G2 verifies.
- `low`/`off` runs take ≤ v4 `max` wall time; unmeasured, and the abort criteria cover overruns.
- Read results carry no host path, so `payloadSha256` is stable across workspaces; G3 verifies.
- The retcon repo (fixture, hidden tests, runs) is invisible inside the sandbox, which mounts only the workspace, toolchains and nodeDir (`sandbox.ts:17-27`).

```json
{
  "requirements": [
    {"id": "R1", "statement": "Hypotheses + pre-registered decision rule: H1 (contract non-inferior on accuracy, superior on hesitation/stalls/latency at low), H2 (contract makes off non-inferior to plain/low), explicit non-inferiority margin on hidden test count, primary/secondary/guardrail split, honest power statement, stopping rule (abandon cell on leak or grader misbehaviour)", "observableTest": "report-cells.ts prints H1/H2 PASS/FAIL computed mechanically from §1 thresholds (−3/16 margin, wallSec primary) after a validity block; stopping triggers checked at the stage gate"},
    {"id": "R2", "statement": "Ground every flip in real plumbing with line numbers (run-bench mode 2/--checkpoint/--thinking/arms/measure, compileSteps Turn-1, CuratedCheckpoint, cli option parsing, SUBMIT_SCHEMA, prune, report-bench, analyze-continuation markers, benchmarks grader base 0/2 fix 2/2 and workflow-label 11/12 headroom, sandbox)", "observableTest": "Plan §2 cites file:line for each; executor confirms citations match HEAD before editing"},
    {"id": "R3", "statement": "Exact minimal code changes file by file, keeping schema_version 2 compatibility and existing checkpoint JSON behaviour, no new deps, node --experimental-strip-types, node:test tests, single options.prompt_style switch", "observableTest": "npm test green incl. test that a checkpoint with contract fields but no prompt_style yields a byte-identical plain Turn 1; package.json dependencies unchanged"},
    {"id": "R4", "statement": "New analysis surface grouping by prompt_style × thinking with per-cell medians + bootstrap 95% CI for callsBeforeFirstEdit, wallSec, output tokens, thinkChars, hesitation per 10k think chars, longestStallAfterEdit, toolErrors, and 2×2 interaction deltas, reusing existing metric extraction", "observableTest": "report-cells.ts ab1-smoke renders per-cell CI table and contrast table; it imports analyzeRun from analyze-continuation.ts (no duplicate marker parsing)"},
    {"id": "R5", "statement": "Run matrix + exact commands per cell, trials per cell justified by measured wall time, output layout runs/<cell-id>/<bench>/<arm>-<trial>/, pinned checkpoint with identical prefix across cells incl. prefix cache-hit measurement, pre-flight validity checks (base 0/2 fix 2/2, --clearenv allowlist, neutral workspace path, no bench names visible)", "observableTest": "All runs/ab1-*/**/result.json share one checkpointSha256 and one payloadSha256; per-cell first-turn cache ratio reported; G2 and G4 criteria met"},
    {"id": "R6", "statement": "Verification gates before spend: npm test green, --dry compiling both prompt styles and diffing Turn 1, one smoke cell confirming grade reproduces base vs fix", "observableTest": "G1 pass; G3 previews with 1 distinct payloadSha256 and Turn-1-only diff; G2 base 0/2 fix 2/2; G4 smoke has per-test grade fields, no gradeError"},
    {"id": "R7", "statement": "Execution order, time budget, abort criteria, follow-on decision tree (contract wins / ties / off collapses, deferred Curator arm, Phase 3)", "observableTest": "Plan §5–§7 list ordered gates, about 2–2.5 h budget, abort thresholds and a branch per outcome naming the next experiment"},
    {"id": "R8", "statement": "Risks + mitigations: contract prose leaking harness/eval seams; prompt-length confound with token delta quantified and length-matched control if >~15%; off-mode tool-granularity shift distorting hesitation counts; grading asymmetry inherit vs midflight with hang = fail", "observableTest": "runs/ab1-dry/deltas.txt records Δturn1/Δprefix; seam test in npm test; turn-based metrics used for cross-effort contrasts; grade carries inherit/midflight/hiddenHang"},
    {"id": "R9", "statement": "Save plan to .agents/plans/ab-contract-effort.md; read-only, no source edits by the planner", "observableTest": "Plan file exists at that path; no planner source edits in git status"}
  ],
  "slices": {
    "sharedContracts": ["src/manifest.ts"],
    "slices": [
      {"name": "core-compile", "writePaths": ["src/manifest.ts", "src/compile.ts", "src/cli.ts", "test/retcon.test.ts"], "task": "S1a–S1d: PromptStyle/VerificationItem/ContinuationState types, renderTurn1/renderExecuteContract/prose, compileCheckpoint returns promptStyle/turn1Chars/turn1Sha256/payloadSha256, --prompt-style CLI flag, five new tests"},
      {"name": "bench-harness", "writePaths": ["evals/bench/sandbox.ts", "evals/bench/run-bench.ts", "evals/bench/benchmarks.ts", "evals/bench/validate-grader.ts", "evals/bench/checkpoints/**"], "task": "S0a–S0d, S2, §4: clearenv allowlist, docs-section neutralization, per-test grading, validate-grader, --prompt-style/--trial-start/--dry preview/results merge/new result fields, pinned fixture"},
      {"name": "analysis", "writePaths": ["evals/bench/analyze-continuation.ts", "evals/bench/report-cells.ts"], "task": "S3a–S3b: export analyzeRun with curated.json support and turn-based/text-hesitation metrics; report-cells with validity block, per-cell medians + seeded bootstrap CIs, H1/H2/main-effect/interaction contrasts and verdicts"}
    ]
  }
}
```

