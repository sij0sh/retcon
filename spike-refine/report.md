# report.md — Remember-alone vs Remember+refine (spike baseline)

Status: **plumbing proven, accuracy pending live model run.** All fallback
numbers below are `refined:false` (deterministic, excluded from accuracy per
README probe gate). The live A/B (`--live`, `refined:true`) must be run after
copying this directory to `/home/joshsimon/Projects/retcon/spike-refine/`
where `node_modules/@earendil-works/pi-coding-agent` resolves.

## What was proven in this worktree

- `node --check spike-refine/run-refine.mjs` → exit 0.
- `eval-candidates.jsonl` → 4 rows parse (`T1..T4`, each with gold notes,
  gold verdicts, gold files, ground-truth source).
- Fallback pipe (primary shape `investigate --layer raw` + candidates):
  exit 0 on all 4 topics; stderr carries `{model,thinking,live,wallMs,tok_s,
  bytes,reason}` for the tok/s + wall metric.
- Probe gate: `run-refine.mjs --probe` exits 1 in this worktree (no
  `node_modules` here — expected) and the equivalent inline SDK check from
  `/home/joshsimon/Projects/retcon` prints `getModel true` for
  `mistral/deepseek-v4-1-flash-1017`. After copy, `--probe` must exit 0
  before any A/B counts.
- Compile mapping (review finding 2): `/tmp/refined-t1.json` (runner stdout)
  piped via `bin/retcon compile --cwd fixture --checkpoint /tmp/refined-t1.json
  --out-dir /tmp/retcon-out --json` → exit 0, valid fork/source pair.
  (Files show as `omitted` there because candidate paths are remember-repo
  paths while `--cwd` was the retcon fixture — mapping exercised, cwd scoping
  confirmed. Run compile with `--cwd` = remember checkout for real reads.)
- `node --experimental-strip-types --test test/retcon.test.ts` (retcon
  checkout) → 14 pass / 0 fail.

## Fallback plumbing table (refined:false — NOT accuracy)

Counting rules: budget bytes = Σ `min(stat bytes,50000)` of selected files,
cap 48000; hesitation = reconciliation markers per 10k chars of the downstream
forked session text (not the refine call); tok/s = `(stdout chars/3.6) /
(wallMs/1000)` from runner stderr.

| id | bytes (cap 48000) | files kept | verdicts emitted | dropped | wallMs | tok/s | note |
|---|---|---|---|---|---|---|---|
| T1 curator-model-switch | 32644 | 3/3 | 2×ACTIVE (unverified) | 0 | 4 | 117916.7 | under cap; live must drop `curator-old-default` → SUPERSEDED |
| T2 journal-transient | 23317 | 3/3 | 2×ACTIVE (unverified) | 0 | 3 | 162129.6 | under cap; live must drop `journal-visible-discovery` → NOISE |
| T3 manifest-preflight | 68616 | 2/3 | 2×ACTIVE (unverified) | 0 (graph.md omitted by budget) | 3 | 150648.1 | **over cap via first-2-must-keep** (runtime.py 56580→50000 + manifest_refs 18616); reproduces the crowding failure — live must fix with `offset/limit` ranges |
| T4 cite-envelope | 17778 | 3/3 | 2×ACTIVE (unverified) | 0 | 3 | 154722.2 | under cap; live must drop `raw-log-dump` → NOISE |

Fallback verdict accuracy: 0/4 topics (by design — fallback keeps all leads,
emits no SUPERSEDED/PRIOR_ASK/NOISE). File-budget precision: 3/4 within cap;
T3 exceeds cap exactly like `selectFiles` does with two giant first files.
Hesitation proxy: 0 markers in fallback manifests (no reconciliation text yet —
measured on the forked session after compile in the live run).

## Remember-alone (Arm A) — how to capture

Per topic, run the pinned command in `eval-candidates.jsonl`:

```sh
python3 scripts/remember.py investigate --layer raw --format json -- <topic-words>
```

Save raw JSON per topic (`/tmp/armA-<id>.json`). This is the A baseline:
full-recall leads, no verdicts, no budget enforcement.

## Remember+refine (Arm B) — live run (required for verdict)

```sh
cp -r spike-refine /home/joshsimon/Projects/retcon/spike-refine
cd /home/joshsimon/Projects/retcon
node spike-refine/run-refine.mjs --probe --model mistral/deepseek-v4-1-flash-1017  # must exit 0
python3 <remember-checkout>/scripts/remember.py investigate --layer raw --format json -- <topic> \
  | node spike-refine/run-refine.mjs --live --model mistral/deepseek-v4-1-flash-1017 --thinking low --timeout 60 \
  > /tmp/armB-<id>.json
bin/retcon compile --cwd <remember-checkout> --checkpoint /tmp/armB-<id>.json --out-dir /tmp/retcon-<id> --json
```

Live metrics per topic: verdict accuracy (gold SUPERSEDED/PRIOR_ASK/NOISE
dropped? survivors match gold?); file-budget precision (bytes ≤48000 via
counting rule above, gold key files kept — T3 must use ranges);
hesitation proxy on the forked session (markers/10k chars vs Arm-A-derived
compile); tok/s + wallMs from runner stderr + model usage.

## Promote / kill recommendation (conditional)

- **Promote to real `src/refine.ts`** iff live Arm B on ≥3/4 topics: drops
  all gold SUPERSEDED/PRIOR_ASK/NOISE, keeps bytes ≤48000 with gold key files
  (T3 via ranges), and forked-session hesitation ≤ Arm-A baseline at ~2–6s
  refine wall time.
- **Kill / re-scope** iff live B matches fallback (no drops), exceeds budget
  without ranges, or hesitation does not improve — the single-call contract in
  `refine.prompt.md` is then insufficient and needs splitting (verdicts vs
  file-picking) before any `src/` work.
- Current state: **neither** — fallback proves the pipe, live run is the
  missing evidence. Do not build `src/refine.ts` on fallback numbers.
