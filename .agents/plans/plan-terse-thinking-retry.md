# Plan: terse thinking retry

Worq plan agent · submission for independent review · 2026-12-02

## Request

Plan the NEXT A/B branch: terse-thinking prime on bench worq-runtime-defaults. Keep scope tight.

Context: AB1 contract x effort (32 runs) negative. Follow-up showed wall at low tracks gen volume (rho 0.81-0.98) not hesitation (0.14). Thinking ~70% of tokens. Cache scare refuted (98.4% cached; cacheRatio 0.00 was firstTurnUsage artifact).

To plan:
- Hypothesis: additive terse prime via --prompt-style cuts thinkChars >=30% -> wall >=15% at low, hidden within -3/16.
- Cells plain/low vs terse/low, pinned payload (payloadSha256 gate + deterministic baseline_cmd), default plain, no new deps.
- Conventions: node >=22.19, strip-types, npm test = node --test test/retcon.test.ts. Timeouts in medians at 1800s cap flagged timedOut:true. Accuracy guardrail only.
- Harness fixes: session-wide cacheRatio from jsonl, write_paths in result.json, heredoc edit counting, package.json +0.0.1.
- Define H1/gates/budget (n per cell, staging --validity-only, abort rules), validity (hashes, leaks, grader), verdict table.

Read roadmap-benchmarks.md, ab1 report, report-cells.ts, analyze-continuation.ts, run-bench.ts, src/compile.ts. Write plan under .agents/plans/.

## Summary

AB2 plan: additive terse prime (4th PromptStyle) plain/low vs terse/low on worq-runtime-defaults, H1 = thinkChars -30% + wall -15% CI<0 + hidden -3/16 guardrail; reuse AB1 fixture with payloadSha256 gate; n=8/cell 2-stage ~2h; harness fixes session cacheRatio, write_paths, heredoc edits, 0.1.6; validity + verdict table defined.

# Plan: Terse-thinking prime × low effort (AB2) on `worq-runtime-defaults`

Worq plan · 2026-12-02 · tight follow-up to AB1 (contract × effort, 32 runs, negative).

## 0. Rationale (checked against artifacts)

AB1 (`ab1-contract-x-effort-report.md:1-13`): `contract/low` +11% wall vs `plain/low` (422s vs 379s, Δ [-83,154]), hidden −2/16 inside −3 guardrail; `contract/off` 708s vs 379s +2 suite fails; `plain/off` +187% (1086s) — `off` must not become default. No cell beat `plain/low`.

Follow-up (task-settled prerequisites, not re-litigated here):
- At `low`, wall tracks generation volume (rho 0.81–0.98), not hesitation (0.14). Thinking ≈70% of tokens.
- Cache scare refuted: session-wide ≈98.4% cached; `cacheRatio 0.00` in every AB1 cell (`report:118`, `report-cells.ts:130`) was a `firstTurnUsage` artifact (`run-bench.ts:325`), not a wall confound.
- `firstEditTurn`/`callsBeforeFirstEdit` are `–` in `contract/low` (`report:46-47,105`) because edits go through `bash` heredocs, not `edit`/`write` tools.

Roadmap Phase 3 (`roadmap-benchmarks.md:46`) already pre-registers the next mechanism: Telegraphic (1-line orient, 0-think baseline, terse anchor) matches/beats Verbose on accuracy with ≥25% fewer reasoning tokens. AB2 tests the additive, attributable slice of that: a terse prime via `--prompt-style`, holding everything else byte-identical.

## 1. Hypothesis + pre-registered decision rule

Cells: `plain/low` vs `terse/low` on `worq-runtime-defaults` only. `n=8` each × 2 hidden tests = 16 tests/cell.

- **Manipulation check (must pass first):** median `thinkChars` (`run-bench.ts:465`, `report-cells.ts:113`) down ≥30% in `terse/low` vs `plain/low`.
- **H1 (primary):** median `wallSec` down ≥15% with bootstrap 95% CI of the median difference excluding 0. `wallSec` includes timed-out runs pinned at `TIMEOUT_MIN×60=1800s` and flagged (`timedOut:true`, †), never dropped (`report-cells.ts:14`, `run-bench.ts:310-311`).
- **Guardrail (accuracy, non-inferiority only):** hidden Δ ≥ −3/16, extra failing suite/typecheck runs ≤+1, extra hangs ≤+1 (`report-cells.ts:265-272`, `plan-contract §1`). Power honestly: at p≈0.5, 95% CI of a 16-test difference is ±5.5 — deltas <2 tests are noise and never claimed.
- **Secondary (descriptive, no decision):** `firstEditTurn`/`callsBeforeFirstEdit`, `stallTurns`/`stallCalls` (`analyze-continuation.ts:83-87`), `outTok`, `hesitPer10k` (low-only), `hesitateText`, `toolErrors`, `repeatedCalls`, `diffLoC`, `fallbackRefs`, session-wide `cacheRatio`.

**H1 PASS iff** guardrail holds AND manipulation holds AND wall −15% with CI excluding 0. Otherwise FAIL. No `prose` control (only required to attribute a *contract content* win; AB1 §7 — there was none). No `off` cells (`G-plainoff` already PASS-bad in AB1).

**Stopping (safety only, no early efficacy stop):** `STOP-LEAK` / `STOP-GRADER` / `STOP-HASH` TRIGGERED → stop and fix; `ABANDON-<cell>` if >2 `error`+`timedOut` in a cell → rerun once, then abandon (`report-cells.ts:252-262`).

## 2. Plumbing as it exists (cited)

- `src/manifest.ts:7` `PromptStyle = "plain"|"contract"|"prose"`; `:22-48` `CuratedCheckpoint` (schema 2, `options.prompt_style`); `src/cli.ts:25` + `run-bench.ts:45` `PROMPT_STYLES`.
- `src/compile.ts:43-53` `renderPlain` (goal + invariants + pitfalls); `:99-109` `renderTurn1` switch (default plain, no auto-enable); `:111-154` `compileSteps` (Turn 1 user, Turn 2 orient + reads, Turn 3 baseline **no thinking block** `:137-143`, Turn 4 anchor); `:130,148` seeded `orient_think` / `closing_anchor.think` (skipped when `off`); `:304-309` `payloadSha256` over `toolResult.content` only (stable across styles/efforts); `:272-326` `compileCheckpoint` returns `promptStyle/turn1Chars/turn1Sha256/payloadSha256`.
- `evals/bench/run-bench.ts`: Mode 2 `--checkpoint/--thinking` (`:3-7,208-224`); `PROMPT_STYLE` (`:46-53`) applied in `prep` (`:215-217`); `--trial-start` merge (`:515-526`); dry preview (`:161-201`); `runOne` (`:265-368`) writes `result.json` (`:339-362`) with `timedOut` (`:310-311`), `firstTurnUsage` (`:325`), `diff`+`fixOverlap` before grade (`:330-331`), `measure` (`:414-471`, usage sums `:443-451`, edit/re-read cats `:421-438`).
- `evals/bench/analyze-continuation.ts`: `MARK` (`:11-20`), `analyzeRun` (`:43-115`, edit cat `:59-71`, turn-based stalls `:83-87`), import-safe (`:142-143`).
- `evals/bench/report-cells.ts`: `--validity-only` (`:2-10`), `values()` (`:110-132`, `cacheRatio` currently `firstTurnUsage`), hashes (`:232-238`), stopping counts (`:245-262`), guardrail/H1 (`:265-288`), bootstrap B=10000 seed 1 (`:66-74,197-201`), verdict/`cells.json` (`:374-429`).
- `evals/bench/benchmarks.ts:68-89` `worq-runtime-defaults` grader (base 0/2 fix 2/2, per-test `inherit/midflight/hiddenHang`, `fallbackRefs`, `suiteGreen/typecheck` accepting ℹ/#); `:130-150` `makeWorkspace` + `neutralWorkspace` (`~/.cache/w/<hex>`).
- Conventions: `package.json:2` `0.1.5`, `:7-9` `node>=22.19`, `:20` `npm test = node --test test/retcon.test.ts`; TS via `node --experimental-strip-types`.

## 3. Code changes (file by file, minimal)

No new deps. Default `plain` everywhere.

### S1 Core: additive `terse` style

**`src/manifest.ts:7`**: `export type PromptStyle = "plain" | "contract" | "prose" | "terse";`

**`src/cli.ts:25`, `evals/bench/run-bench.ts:45`**: add `"terse"` to `PROMPT_STYLES` (error strings unchanged).

**`src/compile.ts`** (after `renderProse`):
```ts
/** Additive terse prime: identical facts to renderPlain + one prime line. */
export function renderTerse(cp: CuratedCheckpoint): string {
  const base = renderPlain(cp);
  return `${base}\n\nKeep thinking brief and act quickly.`;
}
```
`renderTurn1`: `case "terse": return renderTerse(cp)`. In `compileSteps`, when `promptStyle==="terse"` (pass through or read `cp.options?.prompt_style`), override seeded thinks regardless of fixture: `orient_think = "Check git, read files."`, `closing think = "Loaded. Implement next."` (fixture `ab1.json:30-32` is already near-terse; override makes it deterministic). Do NOT touch baseline no-think block (`:137-143`).

Effect: `turn1Sha256` differs by style, `payloadSha256` identical (tool payloads untouched) — the gate (§5) proves it.

**`test/retcon.test.ts`** (append, `node:test`):
1. `terse` vs `plain` from one fixture → equal `payloadSha256`, different `turn1Sha256`; terse text ends with the prime line; `plain` byte-identical to pre-change.
2. Terse seeded steps use the two override strings; baseline step has no `thinking` block.
3. Seam test (reuse AB1): rendered terse contains none of `retcon|checkpoint|benchmark|hidden test|synthetic|harness`.

Exit: `npm test` green.

### S0 Harness fixes (validity, not mechanism)

1. **Session-wide `cacheRatio`** — `evals/bench/report-cells.ts:115-130` `values()`: replace `firstTurnUsage`-derived ratio with session-wide `metrics.input/cacheRead` (summed in `measure():443-451`): `cacheRatio = cacheRead/(input+cacheRead)` from `m.input/m.cacheRead`, `undefined` if denominator 0. Keep `firstTurnUsage` in `result.json` for debug. Check: per-cell median `cacheRatio` ≈0.98, not 0.00.
2. **`write_paths` in `result.json`** — `evals/bench/run-bench.ts:339-362`: add `write_paths: checkpoint?.task.write_paths ?? []` and `targets: checkpoint?.task.targets ?? []`. `report-cells.ts:386` note removed; violations = runs with `fallbackRefs` above global base-min OR diff files outside `write_paths` (prefix match). Check: `jq .write_paths runs/ab2-*/**/result.json | sort -u` is the one pinned array.
3. **Heredoc edit counting** — identical regex in both `analyzeRun():59-71` and `measure():421-438` (plan text is source of truth):
```ts
const isHeredocEdit = (cmd: string, seeded: Set<string>) =>
  /<<\s*['"]?\w+/.test(cmd) || /\b(tee\s+(-a\s+)?|cat\s*>)/.test(cmd);
```
and a `bash` call counts as `edit` iff `isHeredocEdit(cmd)` AND (`[...seeded].some(s => cmd.includes(s))` OR `/\.(ts|js|json|md)\b/.test(cmd)`). `firstEdit`/`firstEditTurn` use this category. Validate against AB1 corpus before committing (executor runs `analyzeRun` over `~/.cache/ab1-runs` if available, else documents skip). Check: `firstEditTurn` non-null on AB1 `contract/low` heredoc runs.
4. **`package.json:2`**: `0.1.5` → `0.1.6` (harness/metric semantics changed).

`benchmarks.ts` grader, `sandbox.ts` `--clearenv`, docs neutralization unchanged from AB1 (`d108e72`).

### S2 Analysis updates

- `evals/bench/analyze-continuation.ts`: export `MARK/count/analyzeRun` (already), add heredoc rule above, accept `curated.json` (already `:38-41`).
- `evals/bench/report-cells.ts`: (a) session-wide `cacheRatio`; (b) `write_paths` violation count in stopping block + per-cell table; (c) heredoc-aware `firstEditTurn` flows through (no new metric names); (d) rename generic `contract/*` verdict helpers to style-parametric (`guardrail(a,b)`, `verdictTerseLow()`) but keep `H1/H2/G-plainoff` code paths intact for reruns; (e) keep `--validity-only`, B=10000 seed 1, `cells.json` write. No new deps.

## 4. Fixture: reuse, do not re-author

Reuse `evals/bench/checkpoints/worq-runtime-defaults.ab1.json` verbatim (goal `benchmarks.ts:61-65`, `baseline_cmd` `:10` already deterministic — awk strips `(Nms)`, sorts fails, prints `ℹ` counts). No new fixture, no `G0` clause map. Pin by hash:

```sh
sha256sum evals/bench/checkpoints/worq-runtime-defaults.ab1.json # record in runs/ab2-fixture.sha256
```

Payload gate (§5) enforces 1 distinct `payloadSha256` across both cells; any baseline nondeterminism TRIGGERS `STOP-HASH` instead of silently forking the prefix.

## 5. Gates before any spend

- **G1:** `npm test` green (incl. 3 new terse tests); `git diff --stat` shows only §3 files + `package.json`.
- **G2:** `node --experimental-strip-types evals/bench/validate-grader.ts worq-runtime-defaults` → base `{0/2, !inherit, !midflight}`, fix `{2/2, inherit && midflight, !hiddenHang}`, exit 0.
- **G3 dry (both styles, both run twice):**
```sh
CK=evals/bench/checkpoints/worq-runtime-defaults.ab1.json
for s in plain terse; do node --experimental-strip-types evals/bench/run-bench.ts --bench worq-runtime-defaults --arms B --checkpoint $CK --prompt-style $s --thinking low --out ab2-dry/$s --dry; done
jq -r .payloadSha256 runs/ab2-dry/*/worq-runtime-defaults/_preview/preview.json | sort -u | wc -l  # must be 1
diff <(jq .turn1Chars runs/ab2-dry/plain/worq-runtime-defaults/_preview/preview.json) <(jq .turn1Chars runs/ab2-dry/terse/worq-runtime-defaults/_preview/preview.json) # expect small +1-line delta
```
Exit: 1 distinct `payloadSha256`; `turn1Sha256` distinct per style, stable across repeats; diff touches Turn 1 + seeded thinks only. Record `Δturn1/tokens` in `runs/ab2-dry/deltas.txt`; **if Δprefix >15% shorten is N/A** (terse adds one line ≈ +0.5% — if exceeded, fail G3, do not run).
- **G4 smoke (1× terse/low):**
```sh
node --experimental-strip-types evals/bench/run-bench.ts --bench worq-runtime-defaults --arms B --checkpoint $CK --prompt-style terse --thinking low --trials 1 --concurrency 1 --timeout 30 --out ab2-smoke
```
Exit: `result.json` has `timedOut:boolean`, `fixOverlap.total>0`, `write_paths==["src/","test/","docs/","README.md"]`, `payloadSha256` == G3, per-test `inherit/midflight/hiddenHang` present, no `gradeError`; both `report-cells` modes render.

## 6. Run matrix, budget, abort

Layout: `runs/ab2-{plain,terse}-low/worq-runtime-defaults/B-<n>/` (arm B = checkpoint, `run-bench.ts:177`).

Stage 1 (trials 1–4, two processes sharing the time window):
```sh
CK=evals/bench/checkpoints/worq-runtime-defaults.ab1.json
for s in plain terse; do
node --experimental-strip-types evals/bench/run-bench.ts --bench worq-runtime-defaults --arms B --checkpoint $CK --prompt-style $s --thinking low --trials 4 --trial-start 1 --concurrency 1 --timeout 30 --out ab2-$s-low >> runs/ab2-$s-low.log 2>&1 &
done; wait
node --experimental-strip-types evals/bench/report-cells.ts --validity-only ab2-plain-low ab2-terse-low > runs/ab2-stage1-validity.md
```
Stage gate: act only on validity + stopping lines. Any `TRIGGERED` → §1. Do NOT run full mode until Stage 2 done.
Stage 2: same with `--trial-start 5`; then `report-cells.ts ab2-plain-low ab2-terse-low > runs/ab2-report.md` (+ `cells.json`).

**Why n=8/cell:** AB1 `low` medians 379/422s + ~2–3 min grading ≈13–15 min/run. 4 serial × 2 parallel ≈50–60 min/stage → **≈1.7–2 h total**, 16 runs. n=8 gives 16 tests/cell and 8 bootstrap samples; n=6 cannot separate ~20% effects; >8 doubles cost for small CI gain. Matches AB1 power precedent.

**Abort (budget):** Stage 1 >2 h, or `timedOut` >25% of any cell, or any `STOP-*` TRIGGERED.

## 7. Verdict table (mechanical, `report-cells` prints it)

| outcome | meaning | ship decision |
|---|---|---|
| H1 PASS (manipulation + wall −15% CI<0 + guardrail) | terse prime cuts thinking and wall without accuracy loss | Ship `terse` as Execute default at `low`; next: Phase 3 telegraphic-seed ablation or second bench |
| Manipulation FAIL (thinkChars <30%) regardless of wall | prime did not change model behavior | Kill prime; keep `plain`; move to Phase 3 (stronger seed: strip orient think / 0-think baseline) |
| Manipulation PASS + wall FAIL + guardrail ok | thinking cut but wall did not follow (volume≠wall here) | Kill wall claim; report as mechanism-only; do not ship; consider output-token follow-up |
| Guardrail FAIL (hidden <−3, +suite/hang) | accuracy loss | Kill unconditionally, even if wall wins |
| CI includes 0 but point −15% | underpowered, directionally consistent | One repeat (8 more/cell) max, then decide; precedent: AB1 interaction `[-1244,780]` |

## 8. Risks + mitigations

| Risk | Mitigation |
|---|---|
| Seeded chars (~30) ≪ `thinkChars` (86k); model may ignore prime (lens top risk) | Manipulation gate first; no wall claim without thinkChars cut; budget capped at 16 runs |
| Over-compression drops invariants/scope | Additive only (plain + 1 line); `write_paths` + `fallbackRefs` violations counted; `diffLoC` guardrail ≤1.5× reported |
| Heredoc regex false +/− | Single regex in plan; validated on AB1 corpus; both `measure` + `analyzeRun` use it verbatim; `firstEdit*` descriptive if still `–` |
| Baseline nondeterminism forks payload | Deterministic `baseline_cmd` reused; `payloadSha256==1` gate; `STOP-HASH` on drift |
| Cache misread repeats AB1 scare | Session-wide ratio; expect ≈0.98 both cells; if cell medians differ >10pp flag `wallSec` and use `firstEditTurn` + output tokens |
| Peeking at Stage 1 effects | `--validity-only` at gate; full report only after Stage 2 |
| Provider-load drift | Concurrent time-matched cells; turn-based proxies |

## Decisions

- **`terse` as 4th `PromptStyle`, default `plain`, no auto-enable.** Basis: reuses `--prompt-style`/`payloadSha256` gate plumbing; additive +1 line preserves semantics. Alternative (dedicated flag or full telegraphic rewrite) rejected: flag duplicates switch; rewrite confounds content vs prime.
- **Reuse AB1 fixture verbatim.** Basis: variable under test is prompt shape, not contract text; new fixture risks leak and breaks comparability. Alternative (re-author) rejected.
- **Session-wide `cacheRatio`, `write_paths` in JSON, heredoc edits, `+0.0.1` bump.** Basis: AB1 limitations made cache/scope/first-edit uninterpretable; lens consensus. Alternative (skip) rejected: verdict void.
- **H1 = manipulation + wall + guardrail; accuracy guardrail-only.** Basis: 16 tests/cell ±5.5 power limit; wall rho 0.81–0.98 vs hesitation 0.14.
- **n=8 in 2 stages, `--validity-only` gate, pinned-timeout medians.** Basis: AB1 timing/power precedent. Alternative (n=6 one-shot) rejected: wider CIs, no early harness check.
- **Do not touch baseline no-think block.** Basis: Phase 3 already isolates it; changing it here confounds prime with prefix length.

## Assumptions

- `low`/`terse-low` runs take ≤ AB1 `low` wall (unmeasured for terse; abort covers overrun).
- `makeWorkspace` yields clean `git status` (`benchmarks.ts:129-141`); `neutralWorkspace` hides bench/arm names.
- Node TAP/`✔` dual parse (`benchmarks.ts:79-87`) holds on this host; G2 proves it.
- AB1 rerun worktree (`d108e72`, fixture `81ce8d68`, payload `41e4fbf2`) is the baseline comparator; exact rerun not required.
- Follow-up rhos (0.81–0.98 vs 0.14), ~70% thinking share, 98.4% session cache are as briefed; S0 fix makes them observable.

## Criteria

- `npm test` green incl. terse payload-equality test; `package.json` `0.1.6`, no new deps.
- G3: 1 `payloadSha256`, per-style-stable `turn1Sha256`; G4 smoke has per-test grade + `write_paths` + `timedOut` + `fixOverlap.total>0`.
- 16 runs share 1 `checkpointSha256` (= `ab2-fixture.sha256`) + 1 `payloadSha256`; Stage-1 `--validity-only` clean.
- Full report prints per-cell medians + B=10000 CIs, session `cacheRatio` ≈0.98, non-null `firstEditTurn`, H1 PASS/FAIL mechanically from §1.

```json
{
  "requirements": [
    {"id": "R1", "statement": "Hypothesis: additive terse prime via --prompt-style cuts thinkChars >=30% -> wall >=15% at low, hidden within -3/16", "observableTest": "report-cells prints manipulation (thinkChars -30%) and H1 PASS only if wall -15% CI excludes 0 plus guardrail hidden Δ>=-3/16"},
    {"id": "R2", "statement": "Cells plain/low vs terse/low, pinned payload (payloadSha256 gate + deterministic baseline_cmd), default plain, no new deps", "observableTest": "G3 shows 1 payloadSha256 across styles, turn1Sha256 distinct per style; default renders plain; package.json deps unchanged"},
    {"id": "R3", "statement": "Conventions: node >=22.19, strip-types, npm test = node --test test/retcon.test.ts, timeouts in medians at 1800s cap flagged timedOut:true, accuracy guardrail only", "observableTest": "engines>=22.19, npm test green, timed-out runs pinned at 1800s with † and counted"},
    {"id": "R4", "statement": "Harness fixes: session-wide cacheRatio from jsonl, write_paths in result.json, heredoc edit counting, package.json +0.0.1", "observableTest": "cacheRatio median ~0.98, result.json has write_paths, firstEditTurn non-null on heredoc runs, version 0.1.6"},
    {"id": "R5", "statement": "Define H1/gates/budget (n per cell, staging --validity-only, abort rules), validity (hashes, leaks, grader), verdict table", "observableTest": "G1-G4 + Stage-1 validity-only gate pass, n=8/cell ~2h budget with abort thresholds, report prints STOP-*/ABANDON + §7 verdict mapping"},
    {"id": "R6", "statement": "Ground in roadmap-benchmarks.md, ab1 report, report-cells.ts, analyze-continuation.ts, run-bench.ts, src/compile.ts; write plan under .agents/plans/", "observableTest": "Plan cites file:line for each flip and is saved under .agents/plans/"}
  ],
  "slices": {
    "sharedContracts": ["src/manifest.ts"],
    "slices": [
      {"name": "core-terse", "writePaths": ["src/manifest.ts", "src/compile.ts", "src/cli.ts", "test/retcon.test.ts"], "task": "S1: PromptStyle terse, renderTerse additive prime + terse seeded-think override, --prompt-style plumbing, 3 new tests (payload equality, think override, seam)"},
      {"name": "bench-harness", "writePaths": ["evals/bench/run-bench.ts", "package.json"], "task": "S0: PROMPT_STYLES terse, write_paths+targets in result.json, heredoc regex in measure() verbatim from plan, version 0.1.6"},
      {"name": "analysis", "writePaths": ["evals/bench/analyze-continuation.ts", "evals/bench/report-cells.ts"], "task": "S2: heredoc regex in analyzeRun() verbatim, session-wide cacheRatio, write_paths violations, style-parametric verdicts, --validity-only + cells.json"}
    ]
  }
}
```
