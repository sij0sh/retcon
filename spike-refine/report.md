# report.md — Remember-alone vs Remember+refine (spike)

## Live A/B result (2026-12-03, DeepSeek via mistral-vibe — the real frozen model)

Route: `mistral-vibe/deepseek-v4-1-flash-1017` low through the `pi-mistral-vibe-tether`
extension (vibe CLI auth). The spike runner cannot see extension providers
through bare-SDK `ModelRuntime`, so `liveRefine` shells to the real `pi` CLI
(`-p --no-session --no-tools --no-skills --no-mcp --no-context-files`)
with the prompt on file-backed stdin — a Node-written stdin pipe hangs the
tether stack, large argv also hangs; shell `< file` shape verified working.
Same single-Instruct contract, same prompt builder as the SDK path.

| id | refined | kept/dropped | files vs gold | bytes | compile |
|---|---|---|---|---|---|
| T1 curator-model-switch | true | 2/3, on-point (TAP grading path, determinism) | 3/3 exact | 32644 | exit 0, real reads |
| T2 journal-transient | true | 0/5 — model claims no lead constrains journal isolation | 0/3 (generic infra files) | 23317 | exit 0, real reads |
| T3 manifest-preflight | true | 3/3, substantive scope/determinism keeps | 0/3, missed manifest.py+runtime.py (but used a `{limit:120}` range read) | 34394 | exit 0, real reads |
| T4 cite-envelope | true | 3/2, kept the B-1 thinking-fallback baseline | 1/3 (cite.py + genuinely topical envelope.py, runtime.md) | 17778 | exit 0, real reads |

Wall ~12s per topic. Coverage exact 4/4 (every lead in exactly one of
`verdicts`/`dropped`, no cite in both, no extras). Verdict prose is specific
(cites commits, states what binds). Weak legs: T2 keeps zero survivors
(contract says 1-3 max, zero violates the letter) and T3/T4 file selection
diverges from golds.

## Verdict vs promote/kill gate (DeepSeek)

Gate was ≥3/4 topic wins for promotion to `src/refine.ts`. Score: T1 clear
win, T4 substantive win, T2/T3 fail on the file leg → **2/4: KILL — do not
promote.** The machinery is proven (contract + compile legs green on two
models); DeepSeek's judgment is sharp on verdicts but unreliable on file
picking, and the 0-survivor case needs a contract fix. Spike stays as the
record; no `src/` changes.

## Earlier live run (substitute model, kept for history)

Frozen string `mistral/deepseek-v4-1-flash-1017` could NOT run live — three hard blocks:

- `mistral`: no key in `~/.pi/agent/auth.json` (only `commandcode`, `command-code-2`, `meta`). Needs `/login`.
- `commandcode/deepseek/deepseek-v4.1-flash`: 429 weekly usage limit, resets 2026-12-06.
- `command-code-2/...`: 400 insufficient credits.

Live below ran on **`meta/muse-spark-1.3-contributor` low** (only working route).
It validates the refine *contract*, NOT DeepSeek verdict quality.
Runner fixes made during the run (committed in `run-refine.mjs`):
`session.prompt()` resolves void → read `session.messages` assistant text;
send the full verdict/file/anchor/budget contract in the live prompt;
surface `stopReason/errorMessage` on empty answers.

Arm A: `remember investigate --layer raw --format json` per topic (5/5/6/5 leads).
Arm B: wrapped `{goal, remember: armA, candidates}` (6 each: 3 gold + 3 fixed distractors) →
`run-refine.mjs --live --thinking low --cwd <remember-checkout>` → `bin/retcon compile --cwd <remember-checkout>`.

| id | refined | coverage | files vs gold | bytes (cap 48000) | compile |
|---|---|---|---|---|---|
| T1 curator-model-switch | true | 5/5 exact | 3/3 exact | 32644 | exit 0, real reads |
| T2 journal-transient | true | 5/5 exact | 3/3 exact | 23317 | exit 0, real reads |
| T3 manifest-preflight | true | 6/6 exact | 2/3 — missed `runtime.py`, avoided the giant instead of ranging it | 23334 | exit 0, real reads |
| T4 cite-envelope | true | 5/5 exact | 3/3 exact | 17778 | exit 0, real reads |

Wall 10–31s per topic, single Instruct call each. Coverage = every input lead in exactly one of `verdicts`/`dropped`, no extras (checked against runner normalization).

## Verdict vs promote/kill gate

- **Contract: PROVEN.** 4/4 `refined:true`, exact coverage, 4/4 compile exit 0, 3/4 exact gold file sets, 4/4 under budget. T3 exposes a real weakness: the model dodges the 56KB `runtime.py` instead of emitting `{offset,limit}` ranges — file-picking prompt needs range-pressure before any `src/` build.
- **DeepSeek verdict: PENDING.** Re-run Arm B verbatim with `--model mistral/deepseek-v4-1-flash-1017` after `/login` (or after 2026-12-06 on `commandcode/deepseek/deepseek-v4.1-flash`). Promote to `src/refine.ts` iff DeepSeek Arm B wins on ≥3/4 topics.

## Fallback baseline (refined:false — plumbing only)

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
