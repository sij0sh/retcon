# Plan: Phase 3 strong seed

Worq plan agent · final revision after review · 2026-12-02

## Request

Plan Phase 3 strong seed: strip orient think / 0-think baseline, not a prime line. Context: AB1 Execute Contract negative (contract 11% slower at low, off ruled out +187%), AB2 terse prime H1 FAIL (think -1%, wall -11% CI incl 0, guardrail holds) on meta/muse-spark which barely thinks at low (~2.6k vs deepseek ~86k). Harness now on main at 0.1.6 (jsonl sessionCacheRatio, shared isFileWrite, write_paths+scopeBad, generic pair verdict, seededThinks preview). Design a pre-registered 2-cell low-effort test on worq-runtime-defaults (plain/low vs strong-seed/low, n=8/cell, payload-pinned, default plain, 1800s cap timedOut:true) with: exact seed text deltas vs baseline-checkpoint (no hidden-test leaks, no harness seams), G1 npm test / G2 validate-grader / G3 payload+turn1 pin with fail-and-abandon on Δprefix>15%, manipulation + wall + hidden guardrail decision tree with verdict helper, staging --validity-only + abort rules, package +0.0.1. Save plan, do not implement.

## Summary

Final revision closes all 5 findings mechanically: (1) pins --provider commandcode --model deepseek/deepseek-v4.1-flash identically with log headers, no escape hatch; (2) defines G0 rg gate with owner + fail-and-abandon; (3) hard-codes strong Turn4 think Ready. ignoring fixture, no ?? fallback; (4) fixes verdictStrongLow label/rows/cells.json H1 + missing-cell early return; (5) defines Δturn1/Δprefix from preview.json. Cells/payload/defaults unchanged; package 0.1.6→0.1.7.

# Plan: Phase 3 strong seed (strip orient think / 0-think baseline) × low effort on `worq-runtime-defaults` — final revision (closes 5 review findings)

Worq plan · 2026-12-02 · Follows AB1 (contract × effort, 32 runs, negative) and AB2 terse-prime H1 FAIL. Tests the stronger, attributable mechanism: demonstrated brevity in the seeded prefix, not an added prime line. Final revision makes only the 5 mechanical review fixes; cells/payload/defaults unchanged.

## 0. Rationale (checked against artifacts + main HEAD)

- AB1: `contract/low` +11% wall vs `plain/low` (422s vs 379s, Δ [−83,154]), hidden −2/16 inside −3 guardrail; `plain/off` +187% (1086s) — `off` must not become default. No cell beat `plain/low`.
- Follow-up (settled, not re-litigated): at `low`, wall tracks generation volume (rho 0.81–0.98) not hesitation (0.14); thinking ≈70% of tokens.
- AB2 (terse prime, briefed as FAIL): think −1%, wall −11% CI incl. 0, guardrail holds — on `meta/muse-spark` which barely thinks at `low` (~2.6k vs deepseek ~86k). Additive prime did not move the model. Expected risk realized: seeded saving is tens of chars vs thousands total.
- Harness on main at `0.1.6` already contains all AB2 S0 fixes — verify, do not re-implement: jsonl session-wide `sessionCacheRatio` (`report-cells.ts:111-123`), shared `isFileWrite` (`analyze-continuation.ts:24-33`, used in `run-bench.ts:447` + `analyzeRun:76`), `write_paths` in `result.json` (`run-bench.ts:359`) + `scopeBad` (`report-cells.ts:126-136,218`), generic pair `guardrail`/`contrast`/`verdictPair` (`report-cells.ts:294-323`), `seededThinks.txt` preview (`run-bench.ts:179-183`). `package.json:2` is `0.1.6`.
- Roadmap Phase 3 (`roadmap-benchmarks.md:46`) pre-registers the next mechanism: Telegraphic (1-line orient, 0-think baseline, terse anchor) matches/beats Verbose on accuracy with ≥25% fewer reasoning tokens. AB3 tests the strong-seed slice: **strip orient think, keep 0-think baseline, minimal anchor** — holding Turn 1 byte-identical so the only delta is seeded-think brevity.

## 0b. Review-findings closure (what changed in this final revision)

- **F1 (provider/model left open):** §6 now pre-registers the exact strings `--provider commandcode --model deepseek/deepseek-v4.1-flash` (== `src/compile.ts:9-10` defaults) identically for both cells; the `unless pre-registered otherwise` escape hatch is deleted; the values are required in the `runs/ab3-*.log` header. Model is intentionally not open; muse-spark would need a new plan with recalibrated gates.
- **F2 (G0 referenced but undefined):** §5 now defines G0 with exact `rg` command, owner (bench-harness slice), and fail-and-abandon exit criteria. `npm` seam test is kept as well.
- **F3 (closing-think override vs fallback ambiguous):** S1 now states unconditionally that `strong` hard-codes Turn 4 think to `"Ready."` ignoring `cp.closing_anchor.think` (never `??`), omits the Turn 2 think key, leaves Turn 3 unchanged and `say` unchanged.
- **F4 (verdict label/rows/JSON/missing-cell underspecified):** S2 now specifies the exact print label, the two H1 contrast rows alongside generic rows, the `verdicts.H1` `cells.json` entry, and the missing-cell early-return (validity + stopping + `H1: skipped — missing cell` + `ABANDON-missing: TRIGGERED`, no medians/contrasts/verdicts).
- **F5 (Δprefix undefined):** G3 now defines `Δturn1` and `Δprefix` from `preview.json` `turn1Chars`/`prefixTokens` with the exact formulas and the |Δprefix|>15% fail-and-abandon rule.

## 1. Hypothesis + pre-registered decision rule

Cells: `plain/low` vs `strong/low` on `worq-runtime-defaults` only. `n=8` each × 2 hidden tests = 16 tests/cell. Expected cells are exactly `["plain/low","strong/low"]`.

- **Manipulation check (must pass first):** median `thinkChars` (`run-bench.ts:466`, `report-cells.ts:139-159`) down **≥20%** in `strong/low` vs `plain/low`. Aspiration 25% (roadmap); PASS is 20% (AB2 precedent, seeded-chars arithmetic). Fixed before any run; pilot data never recalibrates it (recalibration = peeking).
- **H1 (primary):** median `wallSec` down ≥15% with bootstrap 95% CI of the median difference excluding 0. `wallSec` includes timed-out runs pinned at `TIMEOUT_MIN×60=1800s` and flagged (`timedOut:true`, †), never dropped (`report-cells.ts:16,145`, `run-bench.ts:317-318`).
- **Guardrail (accuracy, non-inferiority only):** hidden Δ ≥ −3/16, extra failing suite/typecheck runs ≤+1, extra hangs ≤+1 (`report-cells.ts:19-21,294-301`). At 16 tests/cell the 95% CI of a difference is ±5.5 — deltas <2 tests are noise and never claimed.
- **Secondary (descriptive, no decision):** `firstEditTurn`/`callsBeforeFirstEdit`, `stallTurns`/`stallCalls` (`analyze-continuation.ts:95-100`), `outTok`, `hesitPer10k` (low-only), `hesitateText`, `toolErrors`, `repeatedCalls`, `diffLoC`, `fallbackRefs`, `scopeBad`, session-wide `cacheRatio`.

**H1 PASS iff** guardrail holds AND manipulation (≥20%) holds AND wall −15% with CI excluding 0. Otherwise FAIL. No `prose` control. No `off` cells — at `off` both cells strip all thinks by construction (`compile.ts:117,129-131,147-149`), so the seeds would be byte-identical and no manipulation is possible (degenerate control).

**Stopping (safety only, no early efficacy stop):** `STOP-LEAK` / `STOP-GRADER` / `STOP-HASH` TRIGGERED → stop and fix; `ABANDON-<cell>` if >2 `error`+`timedOut` in a cell → rerun once, then abandon (`report-cells.ts:281-291`). **Missing-cell rule:** if `runs/` does not yield exactly the 2 expected cells with `n>0`, the report prints validity + stopping lines plus `H1: skipped — missing cell`, sets `ABANDON-missing: TRIGGERED`, and computes no medians/contrasts/verdicts (early return before the full report; see S2).

## 2. Plumbing as it exists (cited, HEAD)

- `src/manifest.ts:7` `PromptStyle = "plain"|"contract"|"prose"`; `:22-48` `CuratedCheckpoint` (schema 2, `options.prompt_style`); `src/cli.ts:25` + `run-bench.ts:46` `PROMPT_STYLES`.
- `src/compile.ts:9-10` `DEFAULT_PROVIDER="commandcode"`, `DEFAULT_MODEL="deepseek/deepseek-v4.1-flash"`; `:43-53` `renderPlain`; `:99-109` `renderTurn1` (default plain); `:111-154` `compileSteps` (Turn 1 user, Turn 2 orient + reads with think `:129-131`, Turn 3 baseline **no thinking block** `:137-143`, Turn 4 anchor `:146-151` with `useThink` gate `:147-149`); `:179,185` `buildHistory` emits think only if `thinking!=="off"` AND `step.think` exists; `:303-309` `payloadSha256` over `toolResult.content` only; `:272-326` `compileCheckpoint` returns `promptStyle/turn1Chars/turn1Sha256/payloadSha256`.
- `run-bench.ts`: Mode 2 `--checkpoint/--thinking` (`:3-7,215-231`); `PROMPT_STYLE` (`:47-54`) in `prep` (`:222-224`); `--trial-start` merge (`:529-540`); dry preview (`:162-208`, writes `turn1.txt` + `preview.json:184-200` with `turn1Chars/turn1Tokens/prefixTokens` + `seededThinks.txt` `:179-183`); `runOne` (`:272-377`) writes `result.json` (`:346-371`) with `timedOut` (`:317-318`), `cell` (`:352`), `write_paths`/`targets` (`:359-360`), `diff`+`fixOverlap` before grade (`:337-338`), `measure` (`:423-485`, thinkChars `:466`).
- `analyze-continuation.ts`: shared `isFileWrite` (`:24-33`), `loadMessages` (`:35-37`), `readSeeding` (`:40-53`), `analyzeRun` (`:55-128`, turn-based `firstEditTurn`/`stallTurns` `:95-100`).
- `report-cells.ts`: generic `guardrail` (`:294-302`) + `pairTerms`/`contrast` (`:235-242,306-312`) + `verdictPair` (`:313-323`); `--validity-only` (validity + stopping only); B=10000 seed 1 (`:14,67-75`); `cells.json` write with `verdicts:{guardrail}` (`:404-427`).
- Fixture `evals/bench/checkpoints/worq-runtime-defaults.ab1.json:30-34`: `orient_think "Check git state, read agent + session."`, closing `think "Files and baseline loaded."`, closing `say` (ending shape, must keep).
- Conventions: `node >=22.19`, strip-types, `npm test` = `node --test test/retcon.test.ts`. `validate-grader.ts` base 0/2 fix 2/2.

## 3. Code changes (file by file, minimal)

No new deps. Default `plain` everywhere. Harness S0 already on main — touch only style plumbing + named verdict + bump.

### S1 Core: additive `strong` seed style (Turn 1 identical, thinks stripped)

**`src/manifest.ts:7`:** `export type PromptStyle = "plain" | "contract" | "prose" | "strong";`

**`src/cli.ts:25`, `evals/bench/run-bench.ts:46`:** add `"strong"` to `PROMPT_STYLES`.

**`src/compile.ts`** — in `renderTurn1` (`:100-109`): `case "strong": return renderPlain(cp);` with comment `// strong seed: Turn 1 byte-identical to plain; the delta is seeded thinks only`. In `compileSteps` (`:111-154`), when `cp.options?.prompt_style === "strong"` the following apply **unconditionally** (F3):
- Turn 2 orient: push `{ calls: orientCalls, expectError: true }` with **no `think` key**, even when `thinking !== "off"`. Never `cp.orient_think ?? <fallback>` — the fixture value `Check git state, read agent + session.` is ignored (specified closing delta would otherwise vanish as in the `??` bug).
- Turn 3 baseline: unchanged — no thinking block (`:137-143`). Do not add one.
- Turn 4 closing: push `{ think: "Ready.", say: cp.closing_anchor.say }` when `thinking !== "off"` — the think string is **hard-coded `"Ready."`, ignoring `cp.closing_anchor.think`** (never `cp.closing_anchor.think ?? "Ready."`). `say` is unchanged.

Effect: `turn1Sha256` identical across cells, `payloadSha256` identical (toolResults untouched), `prefixTokens` smaller by ~55 chars (<1%). The isolation is stronger than AB2 (where Turn 1 differed).

**MUST NOT change:** default-plain fallback (`compile.ts:101,287`); `renderPlain`; fixture `ab1.json`; `buildHistory` thinking gates (`:179,185`); payload/turn1 hashing; `baseline_cmd`; harness metrics, `sessionCacheRatio`, `isFileWrite`, `write_paths`/`scopeBad`, `seededThinks` preview.

**`test/retcon.test.ts`** (append, `node:test`):
1. `strong` vs `plain` from one fixture → equal `payloadSha256` AND equal `turn1Sha256` (differs from AB2 contract/terse tests); `renderTurn1` strong byte-identical to plain.
2. Strong seeded steps at `low`: orient step has no `thinking` block, baseline step has none, closing step think is exactly `"Ready."` even when the fixture sets `orient_think`/`closing_anchor.think` to other strings (regression test for the F3 `??` bug); `say` identical to plain. At `off`: plain and strong forks have zero thinking blocks (degeneracy documented).
3. Seam test: `renderTurn1` strong contains none of `retcon|checkpoint|benchmark|hidden test|synthetic|harness`; literal `"Ready."` plus added code comments contain none either; closing `say` unchanged.

Exit: `npm test` green.

### S2 Analysis: named verdict on top of generic helpers (exact edits, F4)

Keep all generic helpers (`guardrail`, `pairTerms`, `contrast`, `verdictPair`) untouched. Minimal exact edits to `evals/bench/report-cells.ts` only:

1. Add `verdictStrongLow()` (same body as planned) next to `verdictPair`:
```ts
function verdictStrongLow() { // printed as H1
  const g = guardrail("strong/low", "plain/low"); if (!g) return undefined;
  const wall = contrast("wallSec", [[1,"strong/low"],[-1,"plain/low"]]);
  const think = contrast("thinkChars", [[1,"strong/low"],[-1,"plain/low"]]);
  const wallBase = cellMed("plain/low","wallSec"), thinkBase = cellMed("plain/low","thinkChars");
  const wallGain = wall && wallBase>0 ? -wall.d/wallBase : NaN;
  const thinkCut = think && thinkBase>0 ? -think.d/thinkBase : NaN;
  const manip = Number.isFinite(thinkCut) && thinkCut >= 0.20;
  const wallWin = Number.isFinite(wallGain) && wallGain >= 0.15 && !!wall && wall.hi < 0;
  return { pass: g.ok && manip && wallWin, why: g.why + `; think -${(thinkCut*100).toFixed(1)}%${manip?"≥20%":"<20%"}; wall -${(wallGain*100).toFixed(1)}% Δ[${f(wall?.lo)}, ${f(wall?.hi)}]` };
}
```
2. Print site: in `verdictTable()`, after the generic `verdictPair` line, print exactly `H1 strong/low vs plain/low: PASS|FAIL — …` from `verdictStrongLow()` (if undefined, print `H1: skipped — missing cell`).
3. Contrast rows: in `contrastTable()`, keep the generic pair rows and additionally print two H1 rows: `H1 thinkChars strong/low−plain/low` and `H1 wallSec strong/low−plain/low` (same `contrast()` + `% of plain/low base` formatting).
4. JSON: in the `cells.json` payload (`:404-427`), add `verdicts.H1 = verdictStrongLow() ?? null` alongside `guardrail` (key name `H1`).
5. Missing-cell early return: after the stopping-rules block and before any medians/contrasts/verdicts, if `cellsSorted` (sorted) is not exactly `["plain/low","strong/low"]` with each `n>0`, print validity + stopping lines plus `H1: skipped — missing cell` and `ABANDON-missing: TRIGGERED`, write no medians/contrasts/verdicts, and still write `cells.json` validity with `abandoned` including `missing`. This early return is distinct from `--validity-only` (which is a CLI flag for the Stage-1 gate); the missing-cell rule fires in both modes.

`evals/bench/analyze-continuation.ts`: no change.

- `package.json:2`: `0.1.6` → `0.1.7`.

## 4. Fixture + exact seed text deltas (reuse, do not re-author)

Reuse `worq-runtime-defaults.ab1.json` verbatim. Pin: `sha256sum … → runs/ab3-fixture.sha256`. `payloadSha256` gate (§5 G3) enforces 1 distinct payload across both cells; drift TRIGGERS `STOP-HASH`.

| seed element | `plain/low` (baseline) | `strong/low` (treatment) | chars Δ |
|---|---|---|---|
| Turn 1 user | `renderPlain` (goal + invariants + pitfalls) | byte-identical `renderPlain` | 0 |
| Turn 2 orient think | `Check git state, read agent + session.` (fixture `:30`) | absent (no thinking block, F3) | −36 |
| Turn 3 baseline think | absent (0-think, `:137-143`) | absent (unchanged) | 0 |
| Turn 4 closing think | `Files and baseline loaded.` (fixture `:32`) | hard-coded `Ready.` (F3, ignores fixture) | −19 |
| Turn 4 closing say | `Context loaded: src/agent.ts, src/session.ts; baseline run above.\nNext: implement both fixes and verify.` | identical | 0 |
| ToolResults (git/reads/baseline) | live execution | live execution, same cmds | 0 (payload pin proves it) |

Total seeded-think saving ≈55 chars (<1% of prefix; prefix is dominated by file reads + baseline output). The hypothesis is behavioral mimicry (demonstrated brevity → model generates less thinking), not token saving. Closing `say` is retained and closing think is minimized (not omitted) because stripping entirely causes confabulated intent (+46–83% reasoning) and ending on a raw `toolResult` triggers 6–31k re-diagnosis vs 0.9–4k with a status turn (`remember-engine.md:46`). New strings (`Ready.`, code comments) contain no fix symbols, hidden-test names, or harness paths; G0 (below) plus the `npm` seam test prove it.

## 5. Gates before any spend

- **G0 (fixture + seed-string leak gate; F2): owner bench-harness slice. Runs right after S1 is written and before G1. Fail-and-abandon on any hit (do not run, do not edit the fixture to work around a hit — fix the strings):**
```sh
F=evals/bench/checkpoints/worq-runtime-defaults.ab1.json
# (a) fixture blocklist: must print nothing and exit 1 (no match)
rg -n 'beforeRequest|flush|prepareRequest|boundary|fallbackModel|defaultThinking|thinkingLevel|hidden|test/zz' "$F"; test $? -eq 1
# (b) new seed strings + added code comments blocklist: must print nothing and exit 1
printf '%s\n' 'Ready.' '// strong seed: Turn 1 byte-identical to plain; the delta is seeded thinks only' | rg -n 'retcon|checkpoint|benchmark|bench|eval|hidden test|synthetic|harness|beforeRequest|flush|prepareRequest|boundary|fallbackModel|defaultThinking|thinkingLevel|test/zz'; test $? -eq 1
```
**Pass criteria:** both commands exit 1 with empty output. The `npm` seam test (S1.3) is kept as well and must also be green; either failing fails G0.
- **G1:** `npm test` green (incl. new strong tests + F3 `??`-regression test). `git diff --stat` shows only §3 files + `package.json`. Requires no harness S0 drift (verify `sessionCacheRatio`/`isFileWrite`/`write_paths`/`seededThinks` still present). Requires G0 present with pass recorded.
- **G2:** `validate-grader.ts worq-runtime-defaults` → base `{0/2}`, fix `{2/2, !hiddenHang}`, exit 0.
- **G3 dry — each style twice + seeded-think diff (F5):**
```sh
CK=evals/bench/checkpoints/worq-runtime-defaults.ab1.json
PROV=commandcode; MODEL=deepseek/deepseek-v4.1-flash
for s in plain strong; do for r in 1 2; do
node --experimental-strip-types evals/bench/run-bench.ts --bench worq-runtime-defaults --arms B --checkpoint $CK --prompt-style $s --thinking low --provider $PROV --model $MODEL --out ab3-dry/$s-$r --dry; done; done
jq -r .payloadSha256 runs/ab3-dry/*/worq-runtime-defaults/_preview/preview.json | sort -u | wc -l  # must be 1
jq -r .turn1Sha256 runs/ab3-dry/*/worq-runtime-defaults/_preview/preview.json | sort -u | wc -l   # must be 1 (strong Turn1 identical)
for s in plain strong; do diff runs/ab3-dry/$s-1/worq-runtime-defaults/_preview/turn1.txt runs/ab3-dry/$s-2/worq-runtime-defaults/_preview/turn1.txt; diff runs/ab3-dry/$s-1/worq-runtime-defaults/_preview/seededThinks.txt runs/ab3-dry/$s-2/worq-runtime-defaults/_preview/seededThinks.txt; done # must be empty
diff runs/ab3-dry/plain-1/worq-runtime-defaults/_preview/turn1.txt runs/ab3-dry/strong-1/worq-runtime-defaults/_preview/turn1.txt # must be EMPTY (isolation)
diff runs/ab3-dry/plain-1/worq-runtime-defaults/_preview/seededThinks.txt runs/ab3-dry/strong-1/worq-runtime-defaults/_preview/seededThinks.txt # must differ only by §4 rows
```
Definitions (F5): from the 4 G3 `preview.json` files, let `plainPrefix`/`strongPrefix` be the mean `prefixTokens` per style and `plainTurn1`/`strongTurn1` the mean `turn1Chars` per style. Then `Δturn1 = (strongTurn1 − plainTurn1)/plainTurn1` (= 0 expected) and `Δprefix = (strongPrefix − plainPrefix)/plainPrefix` (small negative, ≈−1%, expected). Record `Δturn1`/`Δprefix` + session `cacheRatio` medians in `runs/ab3-dry/deltas.txt`. **If |Δprefix| > 15% → FAIL G3 and abandon the branch** (payload drift or nondeterministic baseline; do not edit the fixture, do not run).
- **G4 pilot — 1 run per cell (calibration, not recalibration):**
```sh
PROV=commandcode; MODEL=deepseek/deepseek-v4.1-flash
for s in plain strong; do node --experimental-strip-types evals/bench/run-bench.ts --bench worq-runtime-defaults --arms B --checkpoint $CK --prompt-style $s --thinking low --provider $PROV --model $MODEL --trials 1 --concurrency 1 --timeout 30 --out ab3-pilot-$s; done
node --experimental-strip-types evals/bench/report-cells.ts --validity-only ab3-pilot-plain ab3-pilot-strong
node --experimental-strip-types evals/bench/report-cells.ts ab3-pilot-plain ab3-pilot-strong # pilot thinkChars delta
```
Exit: both `result.json` have `timedOut:boolean`, `fixOverlap.total>0`, pinned `write_paths`, `payloadSha256` == G3, per-test `inherit/midflight/hiddenHang`, no `gradeError`; both report modes render; `firstEditTurn` non-null; session `cacheRatio` defined and in 0.85–0.99. **Pilot rule:** if pilot `thinkChars` cut <10% → abort before Stage 1 (seed does not move this model; do not burn 2h). If 10–20% → proceed to Stage 1 but H1 still requires ≥20% on full n=8. If pilot thinkChars *rises* (confabulation backfire) → abort.

## 6. Run matrix, budget, abort (F1: model pinned, no escape hatch)

Provider/model are pre-registered identically for both cells: `--provider commandcode --model deepseek/deepseek-v4.1-flash` (== `src/compile.ts:9-10` defaults). There is no `unless pre-registered otherwise` option — a run with any other provider/model string is out of scope for this plan and may not be substituted silently; testing `meta/muse-spark` (~2.6k-think regime) instead would make the ≥20% gate unachievable by construction and requires a new plan with recalibrated gates. Every bench invocation below includes the pinned flags verbatim, and each `runs/ab3-*.log` must start with a header line `provider=commandcode model=deepseek/deepseek-v4.1-flash` (executor writes it before launching; missing header fails the Stage-1 validity gate).

Layout: `runs/ab3-{plain,strong}-low/worq-runtime-defaults/B-<n>/`.

Stage 1 (trials 1–4, two concurrent processes):
```sh
CK=evals/bench/checkpoints/worq-runtime-defaults.ab1.json
PROV=commandcode; MODEL=deepseek/deepseek-v4.1-flash
for s in plain strong; do
{ echo "provider=$PROV model=$MODEL"; node --experimental-strip-types evals/bench/run-bench.ts --bench worq-runtime-defaults --arms B --checkpoint $CK --prompt-style $s --thinking low --provider $PROV --model $MODEL --trials 4 --trial-start 1 --concurrency 1 --timeout 30 --out ab3-$s-low; } >> runs/ab3-$s-low.log 2>&1 &
done; wait
node --experimental-strip-types evals/bench/report-cells.ts --validity-only ab3-plain-low ab3-strong-low > runs/ab3-stage1-validity.md
```
Stage gate: validity + stopping lines only (header lines checked by eye: both logs start with the pinned provider/model). Any `TRIGGERED` (incl. `ABANDON-missing`) → §1. No full mode until Stage 2 done. Stage 2: same with `--trial-start 5`; then full `report-cells.ts ab3-plain-low ab3-strong-low > runs/ab3-report.md` (+ `cells.json` with `verdicts.H1`, F4).

**Why n=8/cell:** AB1 `low` 379/422s + 2–3 min grading ≈13–15 min/run on the deepseek path. 4 serial × 2 parallel ≈50–60 min/stage → **≈1.7–2 h total** (+≈30 min G4 pilot), 16 runs, 16 tests/cell. n=6 cannot separate ~20% effects. CI width at n=8 on the pinned model is confirmed by the pilot + full run (AB2's muse-spark variance does not transfer).

**Abort (budget):** Stage 1 >2 h, `timedOut` >25%/cell, any `STOP-*`/`ABANDON-*` TRIGGERED, pilot <10% (or thinkChars rises), or |Δprefix|>15%.

## 7. Verdict table (mechanical, printed as H1 `strong/low vs plain/low`)

| outcome | meaning | ship decision |
|---|---|---|
| H1 PASS (manip ≥20% + wall −15% CI<0 + guardrail) | stripped seed cuts thinking and wall without accuracy loss | Ship `strong` seed as Execute default at `low`; next: second bench or Curator-arm ablation |
| Manipulation FAIL (<20%) regardless of wall | seed did not move model (floor effect; AB2 precedent −1%) | Kill seed; keep `plain`; do not ship; next hypothesis must change Turn 1 or effort, not seed brevity |
| Manipulation PASS + wall FAIL + guardrail ok | thinking cut but wall did not follow | Kill wall claim; mechanism-only; do not ship |
| Guardrail FAIL | accuracy loss (incl. confabulation backfire) | Kill unconditionally, even if wall wins |
| CI includes 0 but point −15% and manip PASS | underpowered | One repeat (8 more/cell) max, then decide |

## 8. Risks + mitigations

| Risk | Mitigation |
|---|---|
| Seeded saving (~55 chars) can't move the model; floor effect on terse models | Fixed ≥20% gate + 2-cell pilot with <10% abort (F1: pinned deepseek path, not muse-spark); abort on thinkChars rise |
| Stripping causes confabulation / re-diagnosis | Keep closing `say` verbatim + hard-coded minimal `Ready.` anchor (F3); never end seed on raw `toolResult`; pilot watches direction |
| `off` degeneracy (both cells identical) | Low-only by design; documented, no `off` cells |
| Cache confound across styles | Session-wide jsonl `cacheRatio` both cells (expect 0.85–0.99); >10pp inter-cell delta flags `wallSec` |
| Scope over-compression | `write_paths` violations + `scopeBad`, `fallbackRefs`, `diffLoC` reported; guardrail kills on accuracy loss |
| Payload/prefix drift, peeking | `payloadSha256`+`turn1Sha256` pins + defined Δprefix (F5), `--validity-only` gate, concurrent time-matched cells, turn-based proxies |
| Report ambiguity with 2 cells | Generic helpers kept; single named `verdictStrongLow()` with exact label/rows/JSON (F4); missing-cell TRIGGERED |
| Leak/seam divergence between implementers | G0 exact `rg` gate with owner + fail-and-abandon (F2) plus `npm` seam test |

## Decisions

- **`strong` as 4th `PromptStyle`, default `plain`, no auto-enable.** Reuses `--prompt-style`/`payloadSha256`/`cell` plumbing. Alternative `lean` rejected only for naming (task pre-registers "strong seed"); alternative separate `--seed-style` flag rejected (two flags confound one mechanism).
- **Turn 1 byte-identical across cells (`strong → renderPlain`).** Strongest attribution: any think/wall delta can only come from seeded thinks. Alternative (distinct Turn 1) rejected — that was AB2's confound.
- **Orient think stripped (absent), baseline untouched (0-think), closing think hard-coded `"Ready."` ignoring the fixture (F3).** `??`-fallback rejected (silently keeps the 25-char fixture think). Omitting the closing think too was considered and rejected (confabulation + re-diagnosis evidence). Exact strings in §4 are the contract.
- **Provider/model pinned to `commandcode` + `deepseek/deepseek-v4.1-flash` with no escape hatch (F1).** Leaving the model open was considered and rejected: the same 55-char cut is a different experiment on a ~2.6k-think model vs an ~86k-think model. muse-spark needs its own plan + gates.
- **G0 defined with exact commands + owner + fail-and-abandon (F2).** Referencing an undefined gate rejected (implementers diverge).
- **Fixed ≥20% manipulation PASS; pilot aborts, never recalibrates.** Pilot-calibrated PASS rejected: recalibrating on pilot data is peeking and breaks AB2→AB3 comparability and the roadmap-25% precedent.
- **Verdict wiring exactly specified: label + rows + `verdicts.H1` + missing-cell early return (F4).** Vague "verdict helper" rejected (incomparable H1 reports).
- **Δprefix defined from `preview.json` with formulas (F5).** Undefined-denominator gate rejected (abandon/proceed divergence).
- **Low-only; H1 = manip + wall (−15% CI<0) + guardrail; accuracy guardrail-only.** 16 tests/cell ±5.5; wall rho 0.81–0.98.
- **n=8 in 2 stages + 1-run/cell pilot, `--validity-only` gate, pinned-timeout medians.** Pilot costs ~30 min and is the load-bearing guard against a blind 2 h spend.
- **package `0.1.6` → `0.1.7`.** No new deps.

## Assumptions

- Pinned `commandcode`/`deepseek/deepseek-v4.1-flash` path behaves near AB1 `low` wall (379/422s); abort covers overrun. muse-spark figures (~2.6k) do not transfer and are not assumed.
- `makeWorkspace` clean `git status`; `neutralWorkspace` hides names; provider/model identical across cells per §6 header check.
- Node TAP/`✔` dual parse holds; G2 proves it.
- Node ≥22.19, strip-types, `npm test` entry point unchanged.
- Follow-up rhos, ~70% thinking share hold as briefed; pilot re-observes them on the pinned model.

## Criteria

- G0 passes (both `rg` commands exit 1 empty, owner recorded) and `npm test` green incl. strong payload+turn1-equality, F3 `??`-regression, and seam tests; `package.json` `0.1.7`, no new deps.
- G3: 1 `payloadSha256` AND 1 `turn1Sha256` across 4 previews; per-style-stable `turn1` + `seededThinks`; cross-style `turn1` diff empty; cross-style `seededThinks` diff exactly §4 rows; `Δturn1`=0 and `|Δprefix| ≤15%` by the F5 formulas.
- G4 pilot both cells with pinned provider/model in log headers, defined session `cacheRatio` (0.85–0.99), non-null `firstEditTurn`, no `gradeError`.
- 16 runs share 1 `checkpointSha256` + 1 `payloadSha256` with pinned provider/model; Stage-1 `--validity-only` clean (incl. `ABANDON-missing: ok`).
- Full report prints `H1 strong/low vs plain/low: PASS|FAIL — …` (`verdictStrongLow`) from manip ≥20% + wall −15% CI<0 + guardrail, with the two H1 contrast rows and `verdicts.H1` in `cells.json`; per-cell medians + B=10000 CIs.

```json
{
  "requirements": [
    {"id": "R1", "statement": "Pre-registered 2-cell low-effort test on worq-runtime-defaults (plain/low vs strong-seed/low, n=8/cell)", "observableTest": "report-cells prints H1 strong/low vs plain/low (verdictStrongLow) over exactly cells plain/low + strong/low with n=8 each"},
    {"id": "R2", "statement": "Payload-pinned, default plain, 1800s cap timedOut:true", "observableTest": "1 payloadSha256 + 1 checkpointSha256 across 16 runs, default promptStyle plain, timed-out runs pinned 1800s and flagged"},
    {"id": "R3", "statement": "Exact seed text deltas vs baseline-checkpoint (no hidden-test leaks, no harness seams)", "observableTest": "G0 both rg commands exit 1 empty plus npm seam green; G3 cross-style turn1 diff empty, seededThinks diff exactly §4 rows"},
    {"id": "R4", "statement": "G1 npm test / G2 validate-grader / G3 payload+turn1 pin with fail-and-abandon on Δprefix>15%", "observableTest": "G0/G1 green, G2 base 0/2 fix 2/2, G3 1 payload + 1 turn1 hash with |Δprefix|<=15% by F5 formulas else abandon"},
    {"id": "R5", "statement": "Manipulation + wall + hidden guardrail decision tree with verdict helper", "observableTest": "verdictStrongLow PASS iff think -20% plus wall -15% CI<0 plus guardrail -3/16/+1/+1 with exact label/rows/verdicts.H1; §7 table followed"},
    {"id": "R6", "statement": "Staging --validity-only + abort rules", "observableTest": "Stage-1 validity-only clean incl. ABANDON-missing ok with pinned provider/model headers; pilot <10% or >25% timedOut or any TRIGGERED aborts"},
    {"id": "R7", "statement": "Package +0.0.1", "observableTest": "package.json version 0.1.7, no new deps"},
    {"id": "R8", "statement": "Save plan, do not implement", "observableTest": "Plan saved under .agents/plans/; no source edits in git status"}
  ],
  "slices": {
    "sharedContracts": ["src/manifest.ts"],
    "slices": [
      {"name": "core-strong", "writePaths": ["src/manifest.ts", "src/compile.ts", "src/cli.ts", "test/retcon.test.ts"], "task": "S1: PromptStyle strong, renderTurn1 strong->plain, compileSteps hard-codes Turn4 think Ready. ignoring fixture (no ??), omits Turn2 think, baseline unchanged, say unchanged, 3 strong tests incl. ??-regression + seam cases"},
      {"name": "bench-harness", "writePaths": ["evals/bench/run-bench.ts", "package.json"], "task": "PROMPT_STYLES strong, version 0.1.7, owns G0 rg gate; verify (no change) write_paths, sessionCacheRatio path, seededThinks preview"},
      {"name": "analysis", "writePaths": ["evals/bench/analyze-continuation.ts", "evals/bench/report-cells.ts"], "task": "Add verdictStrongLow with exact H1 label, two H1 contrast rows alongside generic rows, verdicts.H1 in cells.json, missing-cell early return (H1 skipped + ABANDON-missing TRIGGERED, no medians/contrasts/verdicts)"}
    ]
  }
}
```

