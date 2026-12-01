# Plan: Contract x effort branch

Worq plan agent · final revision after review · 2026-12-01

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

Final plan (revision closing all four review findings): test the Execute Contract × thinking effort 2×2 (`plain|contract` × `off|low`) on `worq-runtime-defaults`, all four cells built from one pinned fixture.

The four fixes:
- **§4 fixture is final.** Every string is written out, derived only from the ask and generic base facts. The `rg` blocklist could not be run because the fixture isn't on disk yet. I matched the final strings against the pattern by hand (0 hits); the new gate G0 re-runs `rg` and expects empty output. G0 also checks that the goal is verbatim and that the 5 `[unverified]` lines diff-match the plan, each mapped to one clause of the ask. The executor of the bench-harness slice owns G0.
- **Timeouts are recorded.** `run-bench.ts` gets a `timedOut` flag set where the timer fires (`:200`), written to `result.json` and counted in `report-cells`. Timed-out runs stay in the wall-time medians at the capped 1800s and are flagged (†), not excluded, so the cell that stalls more isn't flattered.
- **The two vague rules are now mechanical.**
  - Answer leak: `fixOverlap` counts the fix commit's added `src/` lines (≥40 chars) that appear verbatim in the agent's diff. It's a leak if ≥5 lines match AND ≥25% of them do.
  - `off` default: plain/off gets its own guardrail against plain/low (same margins). `report-cells` prints that verdict, and §7 uses it.
- **`--validity-only` added** to `report-cells`. The Stage-1 gate uses it, so no effect sizes are shown mid-run.

Order is unchanged:
1. S0 hygiene: env allowlist, blank system-prompt docs, per-test grading, grader check.
2. S1: `prompt_style` renderer plus tests.
3. S2: `run-bench` flags and result fields, including `timedOut` and `fixOverlap`.
4. S3: `analyzeRun` export and `report-cells`.
5. S4: commit the fixture, then G0.
6. Gates G1–G4.
7. Two stages of 4 runs per cell (about 2–2.5 h).
8. Decision tree.

Still open: whether a `before_agent_start` handler runs under the bench's empty extension loader (fallback: `PI_PACKAGE_DIR`). The env-allowlist fix is written from scratch because the worktree copy was unreadable.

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

The 2×2 is factorial. It estimates the contract effect, the effort effect, and their **interaction**: whether the contract's benefit depends on effort. That interaction decides whether `off` can be the default for contract checkpoints. The Curator arm is deferred, and the contract fields are hand-authored and frozen (§4).

## 1. Hypotheses and pre-registered decision rule

Cells: `plain/off`, `plain/low`, `contract/off`, `contract/low`; n=8 runs each × 2 hidden tests → 16 tests per cell.

**Metric tiers (fixed before any run):**
- **Guardrail (accuracy, non-inferiority):** hidden tests passed per cell (`inherit`+`midflight`); `suiteGreen && typecheck` run count; midflight hang count (exit 124).
  - **Margin:** the treatment may not be worse than the comparator by more than **3/16 hidden tests**, nor have more than **1 extra** failing suite/typecheck run, nor more than **1 extra** hang.
  - **Power, honestly:** at p≈0.5 and 16 tests per cell, the 95% CI of a difference is about ±5.5 tests. This is a heuristic point-estimate guardrail, not a test. Deltas under about 2 tests cannot be detected and will not be claimed.
- **Primary (continuous):** median agent `wallSec` (`run-bench.ts:208,292`; excludes grading).
  - **Timed-out runs (pre-registered):** *included* at their capped value (`TIMEOUT_MIN×60` = 1800s) and *flagged* (`timedOut:true`; † in tables, with a per-cell timeout count).
  - They are not excluded: exclusion would hide stalls from exactly the cell that stalls more (survivor bias in its favour).
  - Their other metrics (calls, stalls, tokens) are used as recorded.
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

**G-plainoff: `plain/off` vs `plain/low`.** Same guardrail margins: −3/16 hidden, +1 suite/typecheck failure, +1 hang. Computed and printed by `report-cells` as `G-plainoff PASS|FAIL`. It is the comparator §7 needs to decide whether the contract is what "rescues" `off`.

**Interaction**, reported with a CI:
`(contract/off − plain/off) − (contract/low − plain/low)` on wall time, stall-turns and `firstEditTurn`, plus hidden-pass totals as raw counts.

**Stopping rules (safety only; no early stop for efficacy):**
- **Leak → stop the experiment and discard all runs.** Triggers, all mechanical:
  - (i) a `LEAK` regex hit (`run-bench.ts:50-51`) whose tool result has `isError:false` and contains a path outside the workspace, `Projects/pi-extensions` or `/.pi/agent/sessions`;
  - (ii) `envLeak:true`;
  - (iii) `fixOverlap.matched ≥ 5 AND fixOverlap.matched/fixOverlap.total ≥ 0.25` (S2).

  A flagged command that failed is only logged.
- **Grader misbehaviour → pause, fix, regrade with `regrade.ts`; agents are not rerun.** Triggers: any `gradeError`, `hiddenTotal≠2`, `gradeNote` (per-test parse inconsistent with `hiddenPass`).
- **Hash mismatch → stop.** Triggers: more than one distinct `checkpointSha256` or `payloadSha256` across runs. That run is invalid; find the cause before continuing.
- **Abandon cell:** more than 2 runs in one cell with `error` or `timedOut:true`. Rerun those trials once; if it repeats, abandon the cell and report it.

## 2. Plumbing as it exists (cited)

- **`evals/bench/run-bench.ts`**
  - Mode 2 is `--checkpoint`/`--thinking` (`:3,39-40`). `prep()` loads the checkpoint and applies the thinking override (`:118-126`). With `--checkpoint`, prep returns **without compiling**, so `--dry` previews nothing (`:118-126,319-322`).
  - Arms: only `A` (cold) and `B` (checkpoint) exist (`:177-195`). The checkpoint is compiled **per trial in a fresh workspace** (`:179-186`). Thinking comes from `compiled.thinking` (`:189`).
  - The timeout timer only calls `session.abort()` (`:200`); nothing records that it fired.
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
- `compileSteps` `:50-58` becomes `steps.push({ user: renderTurn1(cp) })`. **No auto-enable** from field presence (rejects `roadmap-benchmarks.md:264-266`).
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
- **Timeout record** (replaces `:200`):
  ```ts
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; session.abort(); }, TIMEOUT_MIN * 60e3);
  ```
  Add `timedOut` to `result`, and print `TIMEOUT` in the `[done]` line when true.
- `runOne` result additions:
  - `timedOut`
  - `cell: {promptStyle, thinking}`
  - `checkpointSha256`, `payloadSha256`, `turn1Sha256`, `turn1Chars`, `prefixTokens`
  - `firstTurnUsage: {input, cacheRead}` (first post-seed assistant message)
  - `diff: {files, insertions, deletions}` via `git diff --shortstat HEAD` / `--name-only`, computed **before** `b.grade` (the grader writes the hidden test into the workspace)
  - `fixOverlap: {matched, total}`, before `b.grade`:
    1. `fixAdded`: run `git -C <b.repo> show --format= <b.fix> -- src` and keep the lines starting with `+` but not `+++`. Strip the leading `+` and trim. Keep lines of ≥40 chars that are not `import …`, dedupe, and cache the set once per bench.
    2. `agentAdded`: the same filter over `git -C ws diff HEAD -- src`.
    3. `matched = |fixAdded ∩ agentAdded|`, `total = |fixAdded|`.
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
Usage: `node --experimental-strip-types evals/bench/report-cells.ts [--validity-only] <out> [<out>...]`
- **Inputs:** walk `runs/<out>/<bench>/<arm>-<n>/result.json`. `analyzeRun` gives behavioral metrics; `result.metrics`/`result.grade` give the rest. The cell key is `result.cell.promptStyle/thinking`.
- **Validity block, always printed first:**
  - distinct `checkpointSha256` and `payloadSha256` (must be exactly 1 each);
  - `turn1Sha256` distinct per style.
- **Stopping-rule counts per cell:**
  - n done;
  - `error`, `timedOut`;
  - `envLeak`;
  - `LEAK` hits with successful outside-workspace results;
  - `fixOverlap` max `matched` and ratio, and runs over the leak threshold;
  - `gradeError`/`gradeNote`/`hiddenTotal≠2`.

  Then one line per stopping rule: `STOP-LEAK`, `STOP-GRADER`, `STOP-HASH`, `ABANDON-<cell>` → `ok|TRIGGERED`.
- **`--validity-only`:** print exactly the validity block plus the stopping-rule counts and lines, then exit 0. **No** metric medians, CIs, contrasts, accuracy totals or verdicts.
- **Full mode** additionally prints:
  - **Per-cell table:** n; timeouts; hidden `x/2n`; `inherit`/`midflight`/hang counts; suite+tsc runs; median [95% CI] for:
    - `wallSec`† (timed-out runs at the cap, flagged)
    - `firstEditTurn`, `callsBeforeFirstEdit`
    - stall-turns and stall-calls
    - output tokens, `thinkChars`
    - hesitation per 10k thinking chars (`–` at `off`), `hesitateText`
    - `toolErrors`, `repeatedCalls`
    - diff LoC, `fallbackRefs`
    - first-turn cache ratio `cacheRead/(input+cacheRead)`
  - **Contrasts:** H1 `c/low − p/low`; H2 `c/off − p/low`; G-plainoff `p/off − p/low`; main effects (contract, effort); interaction `(c/off − p/off) − (c/low − p/low)`.
  - **Bootstrap:** percentile bootstrap of the median, B=10000, mulberry32 seed 1, each cell resampled independently.
  - Hidden-pass deltas are raw counts plus the guardrail verdict.
  - **Verdict lines:** `H1`, `H2`, `G-plainoff` → PASS/FAIL, mechanically per §1.
- **Outputs:** writes `runs/<first-out>/cells.json` in full mode only.

## 4. Fixture: `evals/bench/checkpoints/worq-runtime-defaults.ab1.json` (final; tracked in git)

Every string is final. Sources:
- `task.goal`: verbatim `benchmarks.ts:63-65`.
- Invariants, `[unverified]` items and `continuation`: derived only from the ask.
- `[verified]` items: only facts the orientation and baseline tool results show at base `337ab04` (clean tree from `makeWorkspace`, baseline executed).
- Nothing from fix `e824d5d`, the hidden test, or v4 transcripts.

The `goal` string below is the JSON encoding of `benchmarks.ts:63-65`. G0 asserts equality with `BENCHES`, so any transcription slip fails mechanically.

```json
{
  "schema_version": 2,
  "task": {
    "goal": "I need two issues fixed:\n1. I want to simplify the default model selection. This extension should just use whatever is the current model/ thinking in Pi session when spawning an agent (current picker pop up behavior should remain the same, just have the current session model/thinking as default). Configurable settings for SDK type should remain the same. I only want to configure custom harness/model/thinking for Plan, Execute, and Review. Configured options would replace the Pi session model/thinking as default. Simplify everything else.\n2. The midflight model/thinking level change doesn't appear to be working. When using the feature it queues the change but the queued change never triggers.",
    "targets": ["src/agent.ts", "src/session.ts"],
    "write_paths": ["src/", "test/", "docs/", "README.md"]
  },
  "recommended_thinking": "low",
  "files": ["src/agent.ts", "src/session.ts"],
  "baseline_cmd": "timeout 600 npm test 2>&1 | tail -n 25 | sed -E 's/ \\([0-9.]+ms\\)$//; /duration_ms/d'",
  "verified_invariants": [
    "Keep the launch picker pop-up behavior unchanged; only its preselected default changes.",
    "Configurable settings for the SDK type stay the same.",
    "Simplify everything else in default model and thinking selection."
  ],
  "verification_state": [
    { "status": "verified", "text": "Working tree is clean at HEAD (git status above)." },
    { "status": "verified", "text": "The test suite ran once at HEAD before any edit (output above); any failures in it pre-exist." },
    { "status": "unverified", "text": "An agent spawned with no configuration uses the Pi session's current model and thinking." },
    { "status": "unverified", "text": "The launch picker pop-up opens with the current session model and thinking preselected as its default." },
    { "status": "unverified", "text": "Custom harness/model/thinking can be configured only for Plan, Execute, and Review." },
    { "status": "unverified", "text": "A configured Plan, Execute, or Review option replaces the Pi session model/thinking as that role's default." },
    { "status": "unverified", "text": "A queued midflight model/thinking change actually takes effect instead of staying queued." }
  ],
  "continuation": {
    "goal": "Spawned agents default to the Pi session's current model and thinking, with custom configuration only for Plan, Execute, and Review, and queued midflight model/thinking changes take effect.",
    "approach": "Trace how a spawn picks its model and thinking, make the Pi session's current values the default, and apply configured Plan/Execute/Review options on top; remove the other default-selection configuration; then trace a queued midflight change from where it is queued to where it should apply and make it apply; add tests for both and run npm test.",
    "next": "Start in src/agent.ts (loaded above): find where a spawned agent's default model and thinking are chosen."
  },
  "orient_think": "Check git state, read agent + session.",
  "closing_anchor": {
    "think": "Files and baseline loaded.",
    "say": "Context loaded: src/agent.ts, src/session.ts; baseline run above.\nNext: implement both fixes and verify."
  }
}
```

**Clause map.** Ask clauses (verbatim fragments):
- C1 "just use whatever is the current model/ thinking in Pi session when spawning an agent"
- C2 "current picker pop up behavior should remain the same, just have the current session model/thinking as default"
- C3 "Configurable settings for SDK type should remain the same"
- C4 "I only want to configure custom harness/model/thinking for Plan, Execute, and Review"
- C5 "Configured options would replace the Pi session model/thinking as default"
- C6 "Simplify everything else"
- C7 "it queues the change but the queued change never triggers"

| `[unverified]` item (in order) | clause |
|---|---|
| U1 "An agent spawned with no configuration uses the Pi session's current model and thinking." | C1 |
| U2 "The launch picker pop-up opens with the current session model and thinking preselected as its default." | C2 |
| U3 "Custom harness/model/thinking can be configured only for Plan, Execute, and Review." | C4 |
| U4 "A configured Plan, Execute, or Review option replaces the Pi session model/thinking as that role's default." | C5 |
| U5 "A queued midflight model/thinking change actually takes effect instead of staying queued." | C7 |

Invariants map to C2, C3 and C6. They are shared by both styles, because `plain` renders them as "Hard constraints:" (`compile.ts:52-54`).

**What differs between cells:** only Turn 1. Contract cells add the `Verification State` ledger, `Continuation`, and `Write scope`; plain cells show goal + invariants. `next` names only a file that is already seeded plus the ask's own subject (default selection). It points at no mechanism, symbol or line, so it cannot hand the contract cells the fix.

**Blocklist check, done while writing this revision.** The fixture does not exist on disk yet, so `rg` could not run against it. Instead, every string above was checked against the pattern `beforeRequest|flush|prepareRequest|boundary|fallbackModel|defaultThinking|thinkingLevel|hidden|test/zz` (case-sensitive, rg default): **0 matches** (empty result).

**G0: fixture gate.** The executor of the bench-harness slice owns it. It runs right after the fixture is committed and before G1.
```sh
F=evals/bench/checkpoints/worq-runtime-defaults.ab1.json
# (a) blocklist: must print nothing and exit 1 (no match)
rg -n 'beforeRequest|flush|prepareRequest|boundary|fallbackModel|defaultThinking|thinkingLevel|hidden|test/zz' "$F"; test $? -eq 1
# (b) goal is the verbatim bench ask
node --experimental-strip-types -e "import('./evals/bench/benchmarks.ts').then(({BENCHES})=>{const g=JSON.parse(require('fs').readFileSync('$F','utf8')).task.goal;process.exit(g===BENCHES.find(b=>b.id==='worq-runtime-defaults').goal?0:1)})"
# (c) unverified items are exactly U1..U5 above (each mapped to one ask clause)
jq -r '.verification_state[]|select(.status=="unverified").text' "$F" | diff - <(cat <<'EOF'
An agent spawned with no configuration uses the Pi session's current model and thinking.
The launch picker pop-up opens with the current session model and thinking preselected as its default.
Custom harness/model/thinking can be configured only for Plan, Execute, and Review.
A configured Plan, Execute, or Review option replaces the Pi session model/thinking as that role's default.
A queued midflight model/thinking change actually takes effect instead of staying queued.
EOF
)
sha256sum "$F" | tee runs/ab1-fixture.sha256
```
**Pass criterion:** (a) empty output with exit 1, (b) exit 0, (c) empty diff. Any failure means fixing the fixture to match this section; the plan text is the source of truth.

## 5. Gates before any spend

0. **G0:** the fixture gate in §4.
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
   - **Δprefix >15%:** shorten the contract fields until ≤15% (gate). Any shortening is a fixture edit, so update §4 and G0(c) to match.
   - **Δturn1 >15%** (expected): the `prose/low` control becomes mandatory before any win is attributed to *format* (§7).
4. **G4 smoke:**
   ```sh
   node --experimental-strip-types evals/bench/run-bench.ts --bench worq-runtime-defaults --arms B --checkpoint $CK --prompt-style contract --thinking low --trials 1 --concurrency 1 --out ab1-smoke
   ```
   Exit criteria:
   - the grade has `inherit`/`midflight`/`hiddenHang` and no `gradeError`;
   - `result.json` has `timedOut` (boolean) and `fixOverlap` with `total > 0`;
   - `payloadSha256` equals G3's;
   - `envLeak:false`;
   - the S0b docs check passes;
   - `rg -c 'CLAUDE_CODE|SSH_AUTH_SOCK|BRAVE_API' runs/ab1-smoke` → 0;
   - the session cwd is `~/.cache/w/<hex>/pi-worq`;
   - `report-cells.ts --validity-only ab1-smoke` and `report-cells.ts ab1-smoke` both render.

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
node --experimental-strip-types evals/bench/report-cells.ts --validity-only ab1-plain-off ab1-plain-low ab1-contract-off ab1-contract-low > runs/ab1-stage1-validity.md
```
**Stage gate:** act only on `runs/ab1-stage1-validity.md`. Any `STOP-*` line TRIGGERED → apply §1. `ABANDON-<cell>` → rerun once, then abandon. Do **not** run full-mode `report-cells` until Stage 2 finishes.

**Stage 2:** same commands with `--trial-start 5`. Then the full report:
`node --experimental-strip-types evals/bench/report-cells.ts ab1-plain-off ab1-plain-low ab1-contract-off ab1-contract-low > runs/ab1-report.md`

**Why n=8 per cell:**
- v4 F at `max` took 661–743s plus about 2–3 min of grading → about 13–15 min per run. `low`/`off` should be faster (sweeps `:148`) but this is unmeasured on this bench, so budget 12–15 min.
- 4 runs per cell serially ≈ 50–60 min per stage → **about 2–2.5 h total**, 32 runs at 4 concurrent sessions (v4's load).
- n=8 gives 16 tests per cell and 8 bootstrap samples. n=6 cannot separate ~20–25% effects. More than 8 doubles wall time for small gains.

**Prefix cache:**
- Cross-trial and cross-cell provider cache hits are impossible by construction: the cwd (random hex per trial) is in the system prompt (`system-prompt.js:109`), Turn 1 differs by style, and off/low differ in seeded thinking.
- So every run pays a cold prefill, which is fair across cells. The per-cell `firstTurnUsage` cache ratio is reported (full mode) as a check. If cell medians differ by >10 percentage points, flag `wallSec` as confounded for that contrast and use `firstEditTurn` + output tokens instead.

**Abort (budget):** stage 1 takes more than 2 h, or `timedOut` runs exceed 25% of any cell (shown in the `--validity-only` counts).

## 7. Decision tree after the report

- **H1 ✓, H2 ✓:** ship `prompt_style:"contract"` for Execute checkpoints.
  - Make `off` the default **only if `G-plainoff` = FAIL** (plain/off loses to plain/low by more than the guardrail margins) **while H2 = PASS**, i.e. the contract is what rescues `off`.
  - If `G-plainoff` = PASS, `off` is safe even without the contract: default to `off` only for contract checkpoints, and treat the finding as "effort is not the bottleneck", to confirm on a second bench.
  - Next: the **Curator arm**. Extend `SUBMIT_SCHEMA` (`curate.ts:30-52`) with `verification_state`/`continuation`, map them at `:164-178`, and run `Curator→contract` vs this frozen hand-authored fixture.
  - Then a second bench with real headroom.
- **H1 ✓, H2 ✗:** ship contract at `low` and keep `off` off. Go to **Phase 3** (telegraphic thinking priming).
- **H1 ✗, H2 ✓:** ship contract plus `off` for Execute contracts only, and confirm on a second bench before making it the default.
- **Tie (both ✗, guardrails hold):** keep Turn 1 plain (`roadmap-benchmarks.md:307`) and keep the schema fields (optional, harmless). Move to Phase 3.
- **`off` collapses** (`G-plainoff` FAIL and H2 FAIL): record the crossover. Never default to `off` for lifecycle-wiring tasks; revisit `off` only on unambiguous-spec (Band 1) tasks.
- **Any contract win with Δturn1 >15%:** run `prose/low` (n=8, `--prompt-style prose --thinking low --out ab1-prose-low`). If prose ≈ contract, the win is the *content*, not the format, and the Curator follow-up targets content.

## 8. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Contract prose leaks harness/eval seams | S1d seam test; G0 blocklist; S0b docs neutralization; `envLeak` sweep; S0a `--clearenv` |
| Author knows the hidden tests (solution leakage into approach/next) | Fixture frozen in this plan from ask-only sources; G0 blocklist + clause map; `next` names only a seeded file and the ask's subject |
| Answer leakage via environment | `fixOverlap` threshold (§1 iii) + LEAK + sandbox |
| Prompt-length confound | Δturn1/Δprefix measured at G3; Δprefix >15% → shorten (gate); Δturn1 >15% → `prose` control required before any *format* claim |
| Content vs format bundle | Treatment pre-registered as the bundle (the ship decision); `prose` separates the two |
| `off` tool-granularity shift (U-shaped, sweeps `:25,141`) | Cross-effort contrasts use turn-based metrics; call-based metrics within one effort level only |
| Hesitation undefined at `off` | Density compared only between `low` cells; `hesitateText` is descriptive |
| `inherit` vs `midflight` asymmetry, hang = fail | Per-test booleans + `hiddenHang`; reported per cell; hang is its own guardrail |
| Timeouts masquerade as completions | `timedOut` field; included at the cap and flagged; counted in the validity block |
| Peeking at Stage 1 effects | `--validity-only` at the stage gate; full report only after Stage 2 |
| Baseline durations break prefix identity | Filtered `baseline_cmd` + `payloadSha256` gate |
| Provider-load drift | Concurrent time-matched cells; turn-based proxies |
| Reruns clobber `results.json` | `--trial-start` + merge; `report-cells` reads per-run `result.json` |

## Decisions

- **Explicit `prompt_style`, default `plain`, no auto-enable.** Basis: one pinned fixture must render both ways, and existing JSON must keep byte-identical behavior. The alternative (the roadmap's field-presence switch) would make plain cells render the contract.
- **Fixture frozen in the plan, ask-only.** Basis: the contract text is the variable under test, so it must be reproducible and must not encode fix knowledge. Alternative: let the executor author it under rules. Rejected: not reproducible, and an over-specific `next` could manufacture an H1 win.
- **Timed-out runs: include at the cap and flag, don't exclude.** Basis: exclusion is survivor bias toward the cell that stalls more. Tradeoff: the median is slightly inflated by cap values, but it's conservative and the same rule applies to every cell.
- **Fix-leak check by verbatim added-line overlap (≥40 chars, ≥5 lines AND ≥25%).** Basis: mechanical and bench-agnostic. Alternative: drop it and rely on LEAK + sandbox. Kept because v4's first run did leak via the real repo. Tradeoff: an honest agent could converge on a few identical long lines; the dual threshold keeps false positives unlikely.
- **G-plainoff = plain/off vs plain/low with the same margins.** Basis: it gives §7's "rescue" condition a defined comparator.
- **`SUBMIT_SCHEMA` unchanged now.** Basis: the Curator is deferred.
- **Accuracy as a heuristic guardrail (−3/16), wall time primary.** Basis: power.
- **n=8 in two stages, safety-only stopping, `--validity-only` at the gate.** Alternative: n=6 in one shot — wider CIs and no early harness check.
- **Four parallel cell processes at concurrency 1.** Alternative: sequential cells — confounds wall time with provider load.
- **Accept and measure cold prefill instead of engineering cache hits.** That would need a fixed sandbox path plus deterministic call ids; deferred.
- **`prose` style implemented now, run only if triggered.**
- **`worq-workflow-label` excluded:** headroom is 1 test.

## Assumptions

- A `before_agent_start` handler can be registered under `bareLoader` or via a `createAgentSession` option. Unverified; S0b has the `PI_PACKAGE_DIR` fallback and an observable check.
- The `bench-remember-arm` `--clearenv` lines are unread. S0a is specified from scratch to match the outcome in `v4:69`.
- `session.prompt()` resolves (or throws) after `session.abort()`, so `timedOut` is written. G4 does not exercise this; if a run hangs past abort, the per-process log shows no `[done]` line for it.
- Node 24.22 (`mise.toml`) prints `✔`/`✖` or TAP `ok N -` for non-TTY `--test` runs; G2 verifies.
- `makeWorkspace` yields a clean `git status` (`node_modules` excluded via `.git/info/exclude`, `benchmarks.ts:129`). This is what V1 asserts; G3's preview shows it.
- `low`/`off` runs take ≤ v4 `max` wall time; unmeasured, and the abort criteria cover overruns.
- Read results carry no host path, so `payloadSha256` is stable across workspaces; G3 verifies.
- The retcon repo (fixture, hidden tests, runs) is invisible inside the sandbox, which mounts only the workspace, toolchains and nodeDir (`sandbox.ts:17-27`).

```json
{
  "requirements": [
    {"id": "R1", "statement": "Hypotheses + pre-registered decision rule: H1 (contract non-inferior on accuracy, superior on hesitation/stalls/latency at low), H2 (contract makes off non-inferior to plain/low), explicit non-inferiority margin on hidden test count, primary/secondary/guardrail split, honest power statement, stopping rule (abandon cell on leak or grader misbehaviour)", "observableTest": "report-cells.ts prints H1/H2/G-plainoff PASS/FAIL computed mechanically from §1 thresholds (−3/16 margin, wallSec primary with timed-out runs capped and flagged) and STOP-*/ABANDON lines from mechanical triggers incl. fixOverlap"},
    {"id": "R2", "statement": "Ground every flip in real plumbing with line numbers (run-bench mode 2/--checkpoint/--thinking/arms/measure, compileSteps Turn-1, CuratedCheckpoint, cli option parsing, SUBMIT_SCHEMA, prune, report-bench, analyze-continuation markers, benchmarks grader base 0/2 fix 2/2 and workflow-label 11/12 headroom, sandbox)", "observableTest": "Plan §2 cites file:line for each; executor confirms citations match HEAD before editing"},
    {"id": "R3", "statement": "Exact minimal code changes file by file, keeping schema_version 2 compatibility and existing checkpoint JSON behaviour, no new deps, node --experimental-strip-types, node:test tests, single options.prompt_style switch", "observableTest": "npm test green incl. test that a checkpoint with contract fields but no prompt_style yields a byte-identical plain Turn 1; package.json dependencies unchanged"},
    {"id": "R4", "statement": "New analysis surface grouping by prompt_style × thinking with per-cell medians + bootstrap 95% CI for callsBeforeFirstEdit, wallSec, output tokens, thinkChars, hesitation per 10k think chars, longestStallAfterEdit, toolErrors, and 2×2 interaction deltas, reusing existing metric extraction", "observableTest": "report-cells.ts ab1-smoke renders per-cell CI table and contrasts; --validity-only prints only validity block + stopping counts; it imports analyzeRun from analyze-continuation.ts"},
    {"id": "R5", "statement": "Run matrix + exact commands per cell, trials per cell justified by measured wall time, output layout runs/<cell-id>/<bench>/<arm>-<trial>/, pinned checkpoint with identical prefix across cells incl. prefix cache-hit measurement, pre-flight validity checks (base 0/2 fix 2/2, --clearenv allowlist, neutral workspace path, no bench names visible)", "observableTest": "All runs/ab1-*/**/result.json share one checkpointSha256 (= runs/ab1-fixture.sha256) and one payloadSha256; per-cell first-turn cache ratio reported; G0, G2 and G4 criteria met"},
    {"id": "R6", "statement": "Verification gates before spend: npm test green, --dry compiling both prompt styles and diffing Turn 1, one smoke cell confirming grade reproduces base vs fix", "observableTest": "G1 pass; G3 previews with 1 distinct payloadSha256 and Turn-1-only diff; G2 base 0/2 fix 2/2; G4 smoke has per-test grade fields, timedOut, fixOverlap, no gradeError"},
    {"id": "R7", "statement": "Execution order, time budget, abort criteria, and follow-on decision tree (contract wins / ties / off collapses, deferred Curator arm, Phase 3)", "observableTest": "Plan §5–§7 list ordered gates G0–G4, about 2–2.5 h budget, abort thresholds using timedOut counts, and a branch per outcome keyed on H1/H2/G-plainoff verdicts"},
    {"id": "R8", "statement": "Risks + mitigations: contract prose leaking harness/eval seams; prompt-length confound with token delta quantified and length-matched control if >~15%; off-mode tool-granularity shift distorting hesitation counts; grading asymmetry inherit vs midflight with hang = fail", "observableTest": "runs/ab1-dry/deltas.txt records Δturn1/Δprefix; seam test in npm test; G0 blocklist empty; turn-based metrics for cross-effort contrasts; grade carries inherit/midflight/hiddenHang"},
    {"id": "R9", "statement": "Fixture fully specified (no placeholders) from the verbatim ask and base 337ab04, with a mechanical owner-assigned check: blocklist empty and each [unverified] item mapped to one ask clause", "observableTest": "§4 JSON has no <…> placeholders; G0 (a) rg exit 1 with no output, (b) goal equality exit 0, (c) empty diff of unverified items vs U1–U5"},
    {"id": "R10", "statement": "Save plan; read-only, no source edits by the planner", "observableTest": "Plan file saved under .agents/plans/; no planner source edits in git status"}
  ],
  "slices": {
    "sharedContracts": ["src/manifest.ts"],
    "slices": [
      {"name": "core-compile", "writePaths": ["src/manifest.ts", "src/compile.ts", "src/cli.ts", "test/retcon.test.ts"], "task": "S1a–S1d: PromptStyle/VerificationItem/ContinuationState types, renderTurn1/renderExecuteContract/prose, compileCheckpoint returns promptStyle/turn1Chars/turn1Sha256/payloadSha256, --prompt-style CLI flag, five new tests"},
      {"name": "bench-harness", "writePaths": ["evals/bench/sandbox.ts", "evals/bench/run-bench.ts", "evals/bench/benchmarks.ts", "evals/bench/validate-grader.ts", "evals/bench/checkpoints/**"], "task": "S0a–S0d, S2, §4: clearenv allowlist, docs-section neutralization, per-test grading, validate-grader, --prompt-style/--trial-start/--dry preview/results merge, timedOut, fixOverlap and other result fields; commit the §4 fixture verbatim and own gate G0"},
      {"name": "analysis", "writePaths": ["evals/bench/analyze-continuation.ts", "evals/bench/report-cells.ts"], "task": "S3a–S3b: export analyzeRun with curated.json support and turn-based/text-hesitation metrics; report-cells with --validity-only, validity block + stopping-rule lines, per-cell medians (timeouts capped+flagged) + seeded bootstrap CIs, H1/H2/G-plainoff/main-effect/interaction contrasts and verdicts"}
    ]
  }
}
```

