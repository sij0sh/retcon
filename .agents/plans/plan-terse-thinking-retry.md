# Plan: terse thinking retry

Worq plan agent · final revision after review · 2026-12-02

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

Final AB2 revision closes all 5 findings: (1) verdictTerseLow as H1 with old helpers deleted + missing-cell rule, (2) jsonl session-wide cacheRatio with 0.85-0.99 range, (3) manipulation gate 20% + 2-cell pilot with Phase-3 fallback, (4) shared isFileWrite with required AB1 validation, (5) twice-per-style G3 with seededThinks diff and fail-and-abandon on Δprefix>15%.

# Plan: Terse-thinking prime × low effort (AB2) on `worq-runtime-defaults` — final revision (closes 5 review findings)

Worq plan · 2026-12-02 · tight follow-up to AB1 (contract × effort, 32 runs, negative). Final revision addresses all 5 review findings with minimal mechanical edits; cells / payload / defaults unchanged.

## 0. Rationale (checked against artifacts)

AB1 (`ab1-contract-x-effort-report.md:1-13`): `contract/low` +11% wall vs `plain/low` (422s vs 379s, Δ [-83,154]), hidden −2/16 inside −3 guardrail; `contract/off` 708s vs 379s +2 suite fails; `plain/off` +187% (1086s) — `off` must not become default. No cell beat `plain/low`.

Follow-up (task-settled prerequisites, not re-litigated here):
- At `low`, wall tracks generation volume (rho 0.81–0.98), not hesitation (0.14). Thinking ≈70% of tokens.
- Cache scare refuted: session-wide ≈98.4% cached; `cacheRatio 0.00` in every AB1 cell (`report:118`, `report-cells.ts:130`) was a `firstTurnUsage` artifact (`run-bench.ts:325`), not a wall confound.
- `firstEditTurn`/`callsBeforeFirstEdit` are `–` in `contract/low` (`report:46-47,105`) because edits go through `bash` heredocs, not `edit`/`write` tools.

Roadmap Phase 3 (`roadmap-benchmarks.md:46`) pre-registers the next mechanism: Telegraphic (1-line orient, 0-think baseline, terse anchor) matches/beats Verbose on accuracy with ≥25% fewer reasoning tokens. AB2 tests the additive, attributable slice: a terse prime via `--prompt-style`, holding everything else byte-identical.

## 0b. Review-findings closure (what changed in this final revision)

- **F1 (verdict helpers undefined with 2 cells):** S2 now specifies exact replacements — generic `guardrail(a,b)`, `contrast terse/low−plain/low` for `thinkChars`/`wallSec`, `verdictTerseLow()` printed as `H1`; old `verdictH1/H2/G-plainoff` **deleted** (not kept behind a flag). Missing-cell handling defined (§1/§5).
- **F2 (cacheRatio from metrics excludes prefix):** S0 now computes `cacheRatio` from jsonl via `loadMessages(sessionFile)` summing **all** assistant `usage.input/cacheRead` (incl. seeded prefix, `compile.ts:198-206` seeds 92% `cacheRead`), not from `measure()` post-task sums (`run-bench.ts:320,443-451`). Denominator-0 → `undefined`. Expected range recalibrated (§3/§5).
- **F3 (30% gate unachievable for additive prime):** manipulation gate lowered **≥30% → ≥20%** (roadmap `:46` promises ≥25% for the *stronger full-telegraphic rewrite*; seeded saving is tens of chars vs 86k total per plan Risks). Added 2-cell pilot in G4 with abort/fallback to Phase 3.
- **F4 (heredoc regex misses `printf >/>>`, false-positives `/tmp`):** dual regex replaced by one exported `isFileWrite(cmd,seeded)` covering heredoc **plus** `>`/`>>` redirection, shared from one module; AB1-corpus validation **required (no skip)** with false +/− counts recorded.
- **F5 (G3 ran once, preview has no seeded thinks, N/A fix path):** G3 runs each style **twice**, diffs `turn1.txt` **plus** fork-jsonl seeded thinks explicitly (new `seededThinks.txt` from `preview()`); `Δprefix>15%` → **fail-and-abandon** (fixture stays verbatim, no shortening).

## 1. Hypothesis + pre-registered decision rule

Cells: `plain/low` vs `terse/low` on `worq-runtime-defaults` only. `n=8` each × 2 hidden tests = 16 tests/cell. Expected cells are exactly `["plain/low","terse/low"]`.

- **Manipulation check (must pass first, F3):** median `thinkChars` (`run-bench.ts:465`, `report-cells.ts:113`) down **≥20%** in `terse/low` vs `plain/low`. (Hypothesis aspires to 30%; pre-registered PASS is ≥20% per roadmap-25% precedent and seeded-chars arithmetic.)
- **H1 (primary):** median `wallSec` down ≥15% with bootstrap 95% CI of the median difference excluding 0. `wallSec` includes timed-out runs pinned at `TIMEOUT_MIN×60=1800s` and flagged (`timedOut:true`, †), never dropped (`report-cells.ts:14`, `run-bench.ts:310-311`).
- **Guardrail (accuracy, non-inferiority only):** hidden Δ ≥ −3/16, extra failing suite/typecheck runs ≤+1, extra hangs ≤+1. Power honestly: at p≈0.5, 95% CI of a 16-test difference is ±5.5 — deltas <2 tests are noise and never claimed.
- **Secondary (descriptive, no decision):** `firstEditTurn`/`callsBeforeFirstEdit`, `stallTurns`/`stallCalls` (`analyze-continuation.ts:83-87`), `outTok`, `hesitPer10k` (low-only), `hesitateText`, `toolErrors`, `repeatedCalls`, `diffLoC`, `fallbackRefs`, session-wide `cacheRatio` (F2).

**H1 PASS iff** guardrail holds AND manipulation (≥20%) holds AND wall −15% with CI excluding 0. Otherwise FAIL. No `prose` control. No `off` cells.

**Stopping (safety only, no early efficacy stop):** `STOP-LEAK` / `STOP-GRADER` / `STOP-HASH` TRIGGERED → stop and fix; `ABANDON-<cell>` if >2 `error`+`timedOut` in a cell → rerun once, then abandon (`report-cells.ts:252-262`). **Missing-cell rule (F1):** if `runs/` does not yield exactly the 2 expected cells with `n>0`, `report-cells` prints `H1: skipped — missing cell`, sets `ABANDON-missing: TRIGGERED`, and computes no medians/contrasts/verdicts (validity block + stopping lines only).

## 2. Plumbing as it exists (cited)

- `src/manifest.ts:7` `PromptStyle = "plain"|"contract"|"prose"`; `:22-48` `CuratedCheckpoint` (schema 2, `options.prompt_style`); `src/cli.ts:25` + `run-bench.ts:45` `PROMPT_STYLES`.
- `src/compile.ts:43-53` `renderPlain`; `:99-109` `renderTurn1` (default plain, no auto-enable); `:111-154` `compileSteps` (Turn 1 user, Turn 2 orient + reads, Turn 3 baseline **no thinking block** `:137-143`, Turn 4 anchor); `:130,148` seeded `orient_think` / `closing_anchor.think`; `:198-206` seeded history carries `cacheRead ≈92%` (F2: prefix is cached by construction); `:304-309` `payloadSha256` over `toolResult.content` only; `:272-326` `compileCheckpoint` returns `promptStyle/turn1Chars/turn1Sha256/payloadSha256`.
- `evals/bench/run-bench.ts`: Mode 2 `--checkpoint/--thinking` (`:3-7,208-224`); `PROMPT_STYLE` (`:46-53`) in `prep` (`:215-217`); `--trial-start` merge (`:515-526`); dry preview (`:161-201`, writes only `turn1.txt+preview.json` — extended by S0/F5); `runOne` (`:265-368`) writes `result.json` (`:339-362`) with `timedOut` (`:310-311`), `firstTurnUsage` (`:325`), `diff`+`fixOverlap` before grade (`:330-331`), `measure` (`:414-471`, post-task sums `:320,443-451`, edit cats `:421-438`).
- `evals/bench/analyze-continuation.ts`: `MARK` (`:11-20`), `analyzeRun` (`:43-115`, edit cat `:59-71`, stalls `:83-87`), import-safe (`:142-143`).
- `evals/bench/report-cells.ts:276-307` hardcodes `contract/low vs plain/low` (replaced per F1); `--validity-only` (`:2-10`), `values()` (`:110-132`, `cacheRatio` currently `firstTurnUsage`), hashes (`:232-238`), stopping (`:245-262`), bootstrap B=10000 seed 1 (`:66-74,197-201`), `cells.json` (`:374-429`). `run-bench.ts:345` `cell.promptStyle` drives grouping.
- `evals/bench/benchmarks.ts:68-89` grader (base 0/2 fix 2/2, `inherit/midflight/hiddenHang`, `fallbackRefs`, `suiteGreen/typecheck` ℹ/#); `:130-150` `makeWorkspace` + `neutralWorkspace`.
- Conventions: `package.json:2` `0.1.5`, `:7-9` `node>=22.19`, `:20` `npm test`; TS via `node --experimental-strip-types`.

## 3. Code changes (file by file, minimal)

No new deps. Default `plain` everywhere. Cells/payload/defaults unchanged.

### S1 Core: additive `terse` style

**`src/manifest.ts:7`**: `export type PromptStyle = "plain" | "contract" | "prose" | "terse";`

**`src/cli.ts:25`, `evals/bench/run-bench.ts:45`**: add `"terse"` to `PROMPT_STYLES`.

**`src/compile.ts`** (after `renderProse`):
```ts
/** Additive terse prime: identical facts to renderPlain + one prime line. */
export function renderTerse(cp: CuratedCheckpoint): string {
  const base = renderPlain(cp);
  return `${base}\n\nKeep thinking brief and act quickly.`;
}
```
`renderTurn1`: `case "terse": return renderTerse(cp)`. In `compileSteps`, when `cp.options?.prompt_style==="terse"`, override seeded thinks deterministically: `orient_think = "Check git, read files."`, closing `think = "Loaded. Implement next."` (fixture `ab1.json:30-32` already near-terse; override fixes it). Do NOT touch baseline no-think block (`:137-143`).

Effect: `turn1Sha256` differs by style, `payloadSha256` identical — gate (§5) proves it.

**`test/retcon.test.ts`** (append, `node:test`):
1. `terse` vs `plain` from one fixture → equal `payloadSha256`, different `turn1Sha256`; terse ends with prime line; `plain` byte-identical to pre-change.
2. Terse seeded steps use the two override strings; baseline step has no `thinking` block.
3. Seam test: rendered terse contains none of `retcon|checkpoint|benchmark|hidden test|synthetic|harness`.

Exit: `npm test` green.

### S0 Harness fixes (F2/F4/F5 + write_paths + bump)

1. **Session-wide `cacheRatio` from jsonl (F2)** — `evals/bench/report-cells.ts:110-132` `values()`: **do not** use `firstTurnUsage` or `metrics.input/cacheRead`. Add:
```ts
import { loadMessages } from "./analyze-continuation.ts";
export function sessionCacheRatio(sessionFile: string): number | undefined {
  if (!sessionFile || !existsSync(sessionFile)) return undefined;
  let inp = 0, hit = 0;
  for (const m of loadMessages(sessionFile))
    if (m.role === "assistant" && m.usage) { inp += m.usage.input ?? 0; hit += m.usage.cacheRead ?? 0; }
  return inp + hit > 0 ? hit / (inp + hit) : undefined; // denominator-0 → undefined
}
```
`values().cacheRatio = sessionCacheRatio(String(run.r.sessionFile ?? ""))`. Keep `firstTurnUsage` in `result.json` for debug only. Expected (recalibrated): session-wide incl. seeded 92%-cached prefix (`compile.ts:198-206`) → per-cell median **≈0.85–0.99** both cells (executor records AB1-rerun medians in `runs/ab2-deltas.txt`; absolute value does **not** gate the verdict). Rationale: post-task-only sums under random-workspace cold prefill would be ≈0.0–0.2, so the old `≈0.98` check could never hold for `measure()` sums — hence jsonl.
2. **`write_paths` in `result.json`** — `evals/bench/run-bench.ts:339-362`: add `write_paths: checkpoint?.task.write_paths ?? []`, `targets: checkpoint?.task.targets ?? []`. Remove `report-cells.ts:386` unmeasurable note; violations = `fallbackRefs` above global base-min OR diff files outside `write_paths` (prefix match). Check: `jq .write_paths` is one pinned array.
3. **Single shared `isFileWrite` (F4)** — define once in `evals/bench/analyze-continuation.ts`, export, import in `run-bench.ts:measure()`; **delete** the dual inline regexes:
```ts
/** Bash counts as a file-write iff it redirects/heredocs/tees into a seeded or code file. /tmp and /dev/null never count. */
export function isFileWrite(cmd: string, seeded: Set<string>): boolean {
  if (/\/tmp\/|\/dev\/null/.test(cmd)) return false;
  const seededHit = [...seeded].some((s) => s && cmd.includes(s));
  const codePath = /[A-Za-z0-9_./-]+\.(ts|js|json|md)\b/.test(cmd);
  if (!seededHit && !codePath) return false;
  if (/<<\s*['"]?\w+/.test(cmd)) return true;                       // heredoc: cat <<EOF > src/x.ts
  if (/>\s*>?\s*["']?[^\s;|&'"]+/.test(cmd)) return true;            // > and >> : printf/echo/cat > src/x.ts
  if (/\btee\b(\s+-[a-zA-Z]+)*\s+[^\s-]/.test(cmd)) return true;     // tee src/x.ts / tee -a src/x.ts
  return false;
}
```
`analyzeRun():59-71` and `measure():421-438`: `bash` call is `edit` iff `isFileWrite(cmd, seeded)` (in addition to `edit`/`write` tools). Covers `printf 'x' > src/agent.ts` (previously missed: has `>` + seeded hit) and excludes `cat > /tmp/x.ts` (early `/tmp` false). **Validation required, no skip:** executor runs helper over the AB1 rerun corpus (`~/.cache/ab1-runs` or equivalent pinned runs dir) and writes `runs/ab2-heredoc-validation.md` with (a) #runs where `firstEditTurn` flips null→non-null, (b) #bash calls newly counted, (c) manual audit of 20 flagged + 20 unflagged with false+/false− counts (require 0 false+ on `/tmp|/dev/null`, 0 false− on `<<heredoc`+seeded). Missing corpus or missing file **fails the gate** (do not proceed, do not document-and-skip).
4. **Preview seeded thinks (F5)** — `run-bench.ts:161-201` `preview()`: after compiling, also write `_preview/seededThinks.txt` containing the first two assistant `thinking` blocks from the compiled fork (via `loadPiMessages(compiled.fork)`), plus keep `turn1.txt`/`preview.json`. Enables G3 to diff seeded thinks explicitly.
5. **`package.json:2`**: `0.1.5` → `0.1.6`.

`benchmarks.ts` grader, `sandbox.ts` `--clearenv`, docs neutralization unchanged from AB1 (`d108e72`).

### S2 Analysis updates (F1)

- `evals/bench/analyze-continuation.ts`: add/export `isFileWrite` (above), use in `analyzeRun`; keep `MARK/count/analyzeRun` exports, `curated.json` support.
- `evals/bench/report-cells.ts` — **exact replacements (F1), old helpers deleted (no `--legacy` dual path):**
  - Delete `verdictH1/verdictH2/verdictPlainOff` (`:276-307`); add generic `function guardrail(a: string, b: string)` (same margins: hidden `3/16·min(tests)`, `+1` suite/tsc, `+1` hang) and:
```ts
function verdictTerseLow() { // printed as H1
  const g = guardrail("terse/low", "plain/low"); if (!g) return undefined;
  const wall = contrast("wallSec", [[1,"terse/low"],[-1,"plain/low"]]);
  const think = contrast("thinkChars", [[1,"terse/low"],[-1,"plain/low"]]);
  const wallBase = cellMed("plain/low","wallSec"), thinkBase = cellMed("plain/low","thinkChars");
  const wallGain = wall && wallBase>0 ? -wall.d/wallBase : NaN;
  const thinkCut = think && thinkBase>0 ? -think.d/thinkBase : NaN;
  const manip = Number.isFinite(thinkCut) && thinkCut >= 0.20;                    // F3: ≥20%
  const wallWin = Number.isFinite(wallGain) && wallGain >= 0.15 && !!wall && wall.hi < 0;
  return { pass: g.ok && manip && wallWin, why: g.why + `; think -${(thinkCut*100).toFixed(1)}%${manip?"≥20%":"<20%"}; wall -${(wallGain*100).toFixed(1)}% Δ[${f(wall?.lo)}, ${f(wall?.hi)}]` };
}
```
  - Contrasts table: `H1 thinkChars terse/low−plain/low`, `H1 wallSec terse/low−plain/low` (replacing `contract/low` rows); `cells.json` + verdict table print `H1 terse/low vs plain/low: PASS|FAIL — …`.
  - Keep `--validity-only`, B=10000 seed 1, `cells.json` write. (a) session-wide `cacheRatio` (F2); (b) `write_paths` violations in stopping block + per-cell table; (c) heredoc-aware `firstEditTurn` flows through, no new metric names.

## 4. Fixture: reuse, do not re-author

Reuse `evals/bench/checkpoints/worq-runtime-defaults.ab1.json` verbatim (goal `benchmarks.ts:61-65`, `baseline_cmd` `:10` deterministic awk). No new fixture. Pin:
```sh
sha256sum evals/bench/checkpoints/worq-runtime-defaults.ab1.json # → runs/ab2-fixture.sha256
```
Payload gate (§5) enforces 1 distinct `payloadSha256` across both cells; drift TRIGGERS `STOP-HASH`.

## 5. Gates before any spend

- **G1:** `npm test` green (incl. 3 new terse tests + `isFileWrite` unit cases: heredoc+seeded→true, `printf > seeded`→true, `>>` append→true, `tee`→true, `/tmp`+`/dev/null`→false); `git diff --stat` shows only §3 files + `package.json`. Requires `runs/ab2-heredoc-validation.md` present with false +/− counts (F4, no skip).
- **G2:** `validate-grader.ts worq-runtime-defaults` → base `{0/2}`, fix `{2/2, !hiddenHang}`, exit 0.
- **G3 dry — each style twice + seeded-think diff (F5):**
```sh
CK=evals/bench/checkpoints/worq-runtime-defaults.ab1.json
for s in plain terse; do for r in 1 2; do
node --experimental-strip-types evals/bench/run-bench.ts --bench worq-runtime-defaults --arms B --checkpoint $CK --prompt-style $s --thinking low --out ab2-dry/$s-$r --dry; done; done
jq -r .payloadSha256 runs/ab2-dry/*/worq-runtime-defaults/_preview/preview.json | sort -u | wc -l  # must be 1
for s in plain terse; do diff runs/ab2-dry/$s-1/worq-runtime-defaults/_preview/turn1.txt runs/ab2-dry/$s-2/worq-runtime-defaults/_preview/turn1.txt; diff runs/ab2-dry/$s-1/worq-runtime-defaults/_preview/seededThinks.txt runs/ab2-dry/$s-2/worq-runtime-defaults/_preview/seededThinks.txt; done # must be empty
diff runs/ab2-dry/plain-1/worq-runtime-defaults/_preview/turn1.txt runs/ab2-dry/terse-1/worq-runtime-defaults/_preview/turn1.txt # must differ by prime line only
diff runs/ab2-dry/plain-1/worq-runtime-defaults/_preview/seededThinks.txt runs/ab2-dry/terse-1/worq-runtime-defaults/_preview/seededThinks.txt # must differ only by the two override strings
```
Exit: 1 `payloadSha256` across all 4; `turn1Sha256` stable within style, distinct across styles; seeded thinks stable within style. Record `Δturn1/Δprefix` + AB1-rerun session `cacheRatio` medians in `runs/ab2-dry/deltas.txt`. **If Δprefix >15% → FAIL G3 and abandon the branch** (do not edit the fixture, do not run; fallback to Phase 3). No shortening is permitted — fixture stays verbatim.
- **G4 pilot — 1 run per cell (F3 calibration):**
```sh
for s in plain terse; do node --experimental-strip-types evals/bench/run-bench.ts --bench worq-runtime-defaults --arms B --checkpoint $CK --prompt-style $s --thinking low --trials 1 --concurrency 1 --timeout 30 --out ab2-pilot-$s; done
node --experimental-strip-types evals/bench/report-cells.ts --validity-only ab2-pilot-plain ab2-pilot-terse
node --experimental-strip-types evals/bench/report-cells.ts ab2-pilot-plain ab2-pilot-terse # pilot thinkChars delta
```
Exit: both `result.json` have `timedOut:boolean`, `fixOverlap.total>0`, pinned `write_paths`, `payloadSha256` == G3, per-test `inherit/midflight/hiddenHang`, no `gradeError`; both report modes render; `firstEditTurn` non-null (F4 working); session `cacheRatio` defined and in 0.85–0.99. **Pilot rule:** if pilot `thinkChars` cut <10% → abort before Stage 1 (prime not moving the model; go to Phase 3 stronger seed). If 10–20% → proceed to Stage 1 but H1 still requires ≥20% on full n=8.

## 6. Run matrix, budget, abort

Layout: `runs/ab2-{plain,terse}-low/worq-runtime-defaults/B-<n>/`.

Stage 1 (trials 1–4, two concurrent processes):
```sh
CK=evals/bench/checkpoints/worq-runtime-defaults.ab1.json
for s in plain terse; do
node --experimental-strip-types evals/bench/run-bench.ts --bench worq-runtime-defaults --arms B --checkpoint $CK --prompt-style $s --thinking low --trials 4 --trial-start 1 --concurrency 1 --timeout 30 --out ab2-$s-low >> runs/ab2-$s-low.log 2>&1 &
done; wait
node --experimental-strip-types evals/bench/report-cells.ts --validity-only ab2-plain-low ab2-terse-low > runs/ab2-stage1-validity.md
```
Stage gate: validity + stopping lines only. Any `TRIGGERED` (incl. `ABANDON-missing`) → §1. No full mode until Stage 2 done. Stage 2: same with `--trial-start 5`; then full `report-cells.ts ab2-plain-low ab2-terse-low > runs/ab2-report.md` (+ `cells.json`).

**Why n=8/cell:** AB1 `low` 379/422s + 2–3 min grading ≈13–15 min/run. 4 serial × 2 parallel ≈50–60 min/stage → **≈1.7–2 h total** (+≈30 min G4 pilot), 16 runs. n=8 gives 16 tests/cell; n=6 cannot separate ~20% effects.

**Abort (budget):** Stage 1 >2 h, `timedOut` >25%/cell, any `STOP-*`/`ABANDON-*` TRIGGERED (incl. missing-cell), or pilot <10% (F3).

## 7. Verdict table (mechanical, printed as H1)

| outcome | meaning | ship decision |
|---|---|---|
| H1 PASS (manip ≥20% + wall −15% CI<0 + guardrail) | terse prime cuts thinking and wall without accuracy loss | Ship `terse` as Execute default at `low`; next Phase 3 ablation or second bench |
| Manipulation FAIL (<20%) regardless of wall | prime did not move model (expected risk: seeded tens chars vs 86k) | Kill prime; keep `plain`; move to Phase 3 (strip orient think / stronger seed) |
| Manipulation PASS + wall FAIL + guardrail ok | thinking cut but wall did not follow | Kill wall claim; mechanism-only; do not ship |
| Guardrail FAIL | accuracy loss | Kill unconditionally, even if wall wins |
| CI includes 0 but point −15% and manip PASS | underpowered | One repeat (8 more/cell) max, then decide |

## 8. Risks + mitigations

| Risk | Mitigation |
|---|---|
| Seeded chars ≪ 86k; model ignores prime | F3: gate ≥20% (not 30%), 2-cell pilot with <10% abort, budget capped at 16+2 runs |
| `contract/low` helpers break 2-cell report (F1) | F1: old helpers deleted, `guardrail(a,b)`+`verdictTerseLow()` as H1, missing-cell TRIGGERED |
| Post-task cache sums fake a miss (F2) | F2: jsonl session-wide incl. prefix; expect 0.85–0.99; >10pp inter-cell delta flags `wallSec` |
| Heredoc false +/− (F4) | F4: single `isFileWrite`, `/tmp|/dev/null` excluded, corpus validation with counts, no skip |
| Preview cannot prove seeded-think stability (F5) | F5: each style ×2, `seededThinks.txt` diff; Δprefix>15% → abandon, no fixture edit |
| Over-compression drops scope | Additive +1 line; `write_paths`+`fallbackRefs` violations; `diffLoC` reported |
| Peeking / drift | `--validity-only` gate; concurrent time-matched cells; turn-based proxies |

## Decisions

- **`terse` as 4th `PromptStyle`, default `plain`, no auto-enable.** Reuses `--prompt-style`/`payloadSha256` gate; additive +1 line preserves semantics.
- **Reuse AB1 fixture verbatim; Δprefix>15% → abandon, never shorten.** Fixture is the pinned comparator; seeded-think-only shortening also forbidden (would fork `turn1Sha256` semantics without review).
- **Old contract verdict helpers deleted (not dual-kept).** Two helpers computing different H1s would let implementers pick the passing one; single `verdictTerseLow()` printed as H1 is unambiguous.
- **Session-wide `cacheRatio` from jsonl (F2).** `measure()` sums exclude the seeded prefix by construction (`run-bench.ts:320` slices seeded messages); only jsonl sees the 92%-cached prefix.
- **Single shared `isFileWrite` (F4).** Dual regexes drift; one exporter + one importer + recorded corpus counts is testable.
- **H1 = manip (≥20%) + wall (−15% CI<0) + guardrail; accuracy guardrail-only.** 16 tests/cell ±5.5; wall rho 0.81–0.98 vs hesitation 0.14. 30% retained as aspiration, 20% as PASS (roadmap-25% precedent for the stronger rewrite).
- **n=8 in 2 stages + 2-run pilot, `--validity-only` gate, pinned-timeout medians.** Pilot costs ~30 min and prevents a blind 2 h spend if the prime does not move the model.
- **Do not touch baseline no-think block.** Phase 3 isolates it.

## Assumptions

- `low`/`terse-low` ≤ AB1 `low` wall; abort covers overrun.
- `makeWorkspace` clean `git status` (`benchmarks.ts:129-141`); `neutralWorkspace` hides names.
- Node TAP/`✔` dual parse holds; G2 proves it.
- AB1 rerun corpus is available for F4 validation and cache recalibration; if absent, G1 fails (no skip).
- Follow-up rhos (0.81–0.98 vs 0.14), ~70% thinking share, 98.4% session cache as briefed; F2 makes cache observable.

## Criteria

- `npm test` green incl. terse payload-equality + `isFileWrite` unit cases; `package.json` `0.1.6`, no new deps.
- G1 has `runs/ab2-heredoc-validation.md` with false +/− counts (no skip); G3: 1 `payloadSha256` across 4 previews, per-style-stable `turn1` + `seededThinks`; G4 pilot both cells with defined session `cacheRatio` and non-null `firstEditTurn`.
- 16 runs share 1 `checkpointSha256` + 1 `payloadSha256`; Stage-1 `--validity-only` clean (incl. `ABANDON-missing: ok`).
- Full report prints H1 (`verdictTerseLow`) PASS/FAIL from manip ≥20% + wall −15% CI<0 + guardrail; per-cell medians + B=10000 CIs.

```json
{
  "requirements": [
    {"id": "R1", "statement": "Hypothesis: additive terse prime via --prompt-style cuts thinkChars >=30% -> wall >=15% at low, hidden within -3/16", "observableTest": "report-cells prints H1 (verdictTerseLow) PASS only if thinkChars cut >=20% (F3-calibrated from 30% aspiration) plus wall -15% CI excludes 0 plus guardrail hidden Δ>=-3/16"},
    {"id": "R2", "statement": "Cells plain/low vs terse/low, pinned payload (payloadSha256 gate + deterministic baseline_cmd), default plain, no new deps", "observableTest": "G3 4-preview gate: 1 payloadSha256, per-style-stable turn1Sha256 + seededThinks.txt; default plain; deps unchanged"},
    {"id": "R3", "statement": "Conventions: node >=22.19, strip-types, npm test = node --test test/retcon.test.ts, timeouts in medians at 1800s cap flagged timedOut:true, accuracy guardrail only", "observableTest": "engines>=22.19, npm test green, timeouts pinned 1800s † and counted, accuracy only guardrail"},
    {"id": "R4", "statement": "Harness fixes: session-wide cacheRatio from jsonl, write_paths in result.json, heredoc edit counting, package.json +0.0.1", "observableTest": "cacheRatio via loadMessages(sessionFile) in 0.85-0.99, result.json has write_paths, isFileWrite shared helper with recorded AB1 validation (no skip), version 0.1.6"},
    {"id": "R5", "statement": "Define H1/gates/budget (n per cell, staging --validity-only, abort rules), validity (hashes, leaks, grader), verdict table", "observableTest": "G1-G4 (incl. 2-cell pilot + twice-per-style G3) + Stage-1 validity-only pass, n=8/cell ~2h with abort/pilot rules, report prints STOP-*/ABANDON-missing + §7 verdicts"},
    {"id": "R6", "statement": "Ground in roadmap-benchmarks.md, ab1 report, report-cells.ts, analyze-continuation.ts, run-bench.ts, src/compile.ts; write plan under .agents/plans/", "observableTest": "Plan cites file:line per flip, saved under .agents/plans/, closes 5 review findings with minimal edits"}
  ],
  "slices": {
    "sharedContracts": ["src/manifest.ts"],
    "slices": [
      {"name": "core-terse", "writePaths": ["src/manifest.ts", "src/compile.ts", "src/cli.ts", "test/retcon.test.ts"], "task": "S1: PromptStyle terse, renderTerse additive prime + terse seeded-think override, --prompt-style plumbing, 3 terse tests + isFileWrite unit cases"},
      {"name": "bench-harness", "writePaths": ["evals/bench/run-bench.ts", "package.json"], "task": "S0: PROMPT_STYLES terse, write_paths+targets in result.json, import isFileWrite in measure(), preview() writes seededThinks.txt, version 0.1.6"},
      {"name": "analysis", "writePaths": ["evals/bench/analyze-continuation.ts", "evals/bench/report-cells.ts"], "task": "S2: export+use isFileWrite in analyzeRun(), sessionCacheRatio from jsonl in values(), guardrail(a,b)+verdictTerseLow as H1 (old helpers deleted), missing-cell handling, --validity-only + cells.json"}
    ]
  }
}
```
