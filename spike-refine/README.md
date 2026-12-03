# spike-refine — isolated `retcon refine` experiment

Goal: prove or kill Priority 1 in `.agents/artifacts/retcon-recall.md:119-121`
(`retcon refine`: verdict-stamp cites, drop `SUPERSEDED`/`PRIOR_ASK`/`NOISE`,
pick the 48KB file subset, write a factual closing anchor) with the smallest
possible spike before any real `src/refine.ts` is built.

Pipe under test:

```text
remember investigate --layer raw --format json -- <topic>
  | node spike-refine/run-refine.mjs --model mistral/deepseek-v4-1-flash-1017 --thinking low
  | bin/retcon compile --cwd <repo>   # retcon side, after copy
```

Primary input shape (pinned for comparability): `remember investigate --layer
raw --format json` plus optional `git log --since` / `rg` excerpts. The runner
tolerates other op JSON best-effort, but the A/B uses only this shape; other
ops (`inspect --intent change` preflight rows, `map`, `trace`) are out of scope
for the spike. Required stdin fields: `goal` (string), `results` or `leads`
array, `candidates` or `files` array; optional `git.log_since`, `git.rg`.

## Isolation rule (binding)

- This directory is the **only** thing this spike may create or change.
- Never touch the `remember` engine: `scripts/remember.py`, `scripts/helper/*`,
  `references/*.md`, `settings.json`, `tests/`. `remember` has exactly 10
  deterministic ops and **no** `manifest` verb (`scripts/helper/operations.py:33-53`);
  refine consumes their JSON, it does not add a verb.
- Never edit `retcon src/` in the spike phase (`src/cli.ts`, `src/manifest.ts`,
  `src/compile.ts`, `src/curate.ts`). Promotion to a real `src/refine.ts`
  happens only if the A/B below wins.
- Fallback is **self-contained**: the runner reimplements byte-budget
  truncation locally (sorted input order, `stat` bytes, `min(size,50000)`,
  first-2-must-keep, cap 48000) and imports nothing from `retcon src/`
  (no `selectFiles` import — standalone/discardable per llm-spike pattern).
- Experimental status: `.agents/artifacts/retcon-recall.md` is untracked via
  `.gitignore:6` (`.agents/*`). Do not import it into engine code.
- Portable: this directory was authored to be copied verbatim to
  `/home/joshsimon/Projects/retcon/spike-refine/` (`cp -r spike-refine <retcon>/`).
  In this worktree it lives at `./spike-refine/` because the executor is
  scoped to `spike-refine/**`; the move is a pure copy, no edits.

## Model string (resolved, not guessed)

- Live scan of `~/.pi/agent/models.json` (`providers` dict, 40 providers):
  only provider `mistral` contains `deepseek-v4-1-flash-1017`
  (as `modelOverrides`, `contextWindow: 300000`). No `mistral-vibe` provider
  exists. Frozen Pi string: **`mistral/deepseek-v4-1-flash-1017`**, thinking `low`.
- Selection rule (precedence, applied once and frozen here): read
  `models.json` provider blocks; prefer `mistral-vibe/<id>` if present, else
  the first provider block where `ModelRuntime.getModel(provider, id)`
  succeeds for `deepseek-v4-1-flash-1017`. On this host that resolves to
  `mistral/deepseek-v4-1-flash-1017`. Do not silently substitute
  `commandcode/...` — providers differ in latency/quality/auth.
- Probe gate (required before A/B): `node spike-refine/run-refine.mjs --probe
  --model mistral/deepseek-v4-1-flash-1017` must exit 0 (SDK import +
  `getModel` succeeds). If no provider resolves, the spike FAILS verify —
  fallback runs (`refined:false`) are excluded from verdict-accuracy claims
  and count only toward plumbing, never toward promote/kill.
- Call shape mirrors the existing curator contract
  (`scripts/curate.mjs:367-371,396-401`): split on the first `/` into
  `ModelRuntime.getModel(provider, id)`, `thinkingLevel: low`,
  `allowModelNetwork: false`, creds from `<agentDir>/auth.json`.
- Retcon defaults for comparison: `DEFAULT_PROVIDER=commandcode`,
  `DEFAULT_MODEL=deepseek/deepseek-v4.1-flash`, `DEFAULT_THINKING=low`
  (`retcon/src/compile.ts:12-14`); curator model `commandcode/deepseek/...`
  retired to `meta/muse-spark@high` after usage limits.

## Refine → compile mapping (so the pipe is actually proven)

Runner stdout is a `CuratedCheckpoint` (`schema_version: 2`,
`retcon/src/manifest.ts`): `task.goal` ← input goal, `files` ← picked
`refine.files[].path` (budget-capped), `recommended_thinking` ← `--thinking`,
`closing_anchor.say` ← `refine.closing_anchor` bullets joined, `options`
← `{maxReadBytes: budget}`; the extra `refine` block is ignored by compile.
Verify the mapping by piping, not just `--help`:

```sh
# inside /home/joshsimon/Projects/retcon after copy:
bin/retcon compile --cwd fixture --checkpoint /tmp/refined.json --out-dir /tmp/retcon-out --json | head -c 800
```

`bin/retcon compile` also accepts the checkpoint on stdin
(`src/cli.ts readCheckpoint`: `--checkpoint <file>` or piped JSON or
`--goal/--files`), so `run-refine … | bin/retcon compile --cwd …` is the
end-to-end proof.

## Counting rules (reproducible metrics)

- 48KB precision: sum of `stat` bytes of selected files capped per file at
  50000 (`bytes = Σ min(size,50000)`), must be ≤ cap (default 48000); ranges
  (`offset/limit`) do not change the byte sum in the spike. Method and both
  numbers are printed in `refine.budget` and runner stderr.
- Hesitation proxy: count reconciliation-loop markers
  (`reconcile|re-check|recheck|still active|superseded\?|let me re-verify`,
  case-insensitive) per 10k chars of the **downstream coder session text**
  (the forked session `retcon compile` writes), not of the refine call itself;
  `retcon-recall.md:11` baseline is 6.6 markers / 10k thinking chars.
- tok/s + wall: `wallMs` measured around the refine step only; `tok_s`
  estimated as `(stdout chars / 3.6) / (wallMs/1000)` and printed on stderr
  alongside `usage` when `--live` succeeds.

## Files

| File | Purpose |
|---|---|
| `refine.prompt.md` | Single Instruct JSON contract: lead verdicts `ACTIVE_CONSTRAINT\|SUPERSEDED\|PRIOR_ASK\|NOISE`, budget-aware file/range picking under 48KB, factual closing anchor. |
| `run-refine.mjs` | Stateless pipe: remember JSON on stdin → ≤1 Instruct call (`--model`, `--thinking low`, `--timeout 60`) → `CheckpointManifest v1` (CuratedCheckpoint `schema_version: 2`) on stdout. Deterministic self-contained fallback on API failure (`refined:false`, exit 0). Zero dependencies, plain `node`. |
| `eval-candidates.jsonl` | 4 gold-first eval topics mined from Pi JSONL (`~/.pi/agent/sessions/--home-joshsimon-Projects-pi-skills-remember--`, 12 sessions; `settings.json:3`, `scripts/profiles/pi-v1.json:6-44`). |
| `report.md` | Remember-alone vs Remember+refine comparison, metrics, promote/kill recommendation. |

## Run

```sh
# 0. Sanity (no network, no Pi creds needed)
node --check spike-refine/run-refine.mjs
python3 -c "import json; [json.loads(l) for l in open('spike-refine/eval-candidates.jsonl')]; print('jsonl ok')"
node spike-refine/run-refine.mjs --probe --model mistral/deepseek-v4-1-flash-1017; echo "probe exit=$?"

# 1. Deterministic fallback (works everywhere; refined:false, excluded from accuracy)
python3 scripts/remember.py investigate --layer raw --format json -- goal 2>/dev/null \
  | node spike-refine/run-refine.mjs --model mistral/deepseek-v4-1-flash-1017 --thinking low \
  > /tmp/refined.json; echo "exit=$?"; head -c 1200 /tmp/refined.json

# 2. Live model (needs <agentDir>/auth.json + models.json entry; same flags)
python3 scripts/remember.py investigate --layer raw --format json -- goal \
  | node spike-refine/run-refine.mjs --live --model mistral/deepseek-v4-1-flash-1017 --thinking low --timeout 60 \
  > /tmp/refined-live.json

# 3. Retcon-side checks (run inside /home/joshsimon/Projects/retcon after copying this dir there)
node --experimental-strip-types --test test/retcon.test.ts
bin/retcon compile --help
bin/retcon compile --cwd fixture --checkpoint /tmp/refined.json --out-dir /tmp/retcon-out --json | head -c 800
```

`run-refine.mjs --help` documents all flags. Live-call failure is not fatal:
the runner emits the deterministic passthrough manifest and exits 0 so
`retcon compile` stays unbroken — but such runs never count toward accuracy.
