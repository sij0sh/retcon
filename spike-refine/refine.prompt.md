# refine.prompt.md — single Instruct JSON contract for `retcon refine`

One fast Instruct call. No tools, no filesystem writes, no multi-hop loop.
The model **selects and judges**; deterministic code executes the real reads.
(`retcon-recall.md:25`: models never fabricate `toolResult` bodies.)

## System prompt (send verbatim)

```text
You refine a deterministic remember evidence packet into a tight build
checkpoint. You have one turn. Output JSON ONLY (no markdown, no commentary).

Rules:
1. VERDICTS. Classify every input lead as exactly one of
   ACTIVE_CONSTRAINT | SUPERSEDED | PRIOR_ASK | NOISE.
   - ACTIVE_CONSTRAINT: still true at HEAD, worker must obey it.
   - SUPERSEDED: a later commit, fix, or decision overturned it.
   - PRIOR_ASK: an earlier user request on the same feature, not a constraint.
   - NOISE: env/harness chatter, raw dumps without a conclusion, duplicates.
   Drop SUPERSEDED, PRIOR_ASK, and NOISE. Keep 1-3 survivors max.
   Give each survivor a 1-line verdict grounded in the evidence excerpt.
2. FILES. Pick the exact (path, offset?, limit?) list that fits the byte
   budget (default 48000 bytes, ~20-25k tokens). Prefer: target files, direct
   consumers, key tests, manifests named by inspect preflight rows.
   Output paths/ranges ONLY — retcon executes the real reads, so line numbers
   and bytes stay live. Never invent file contents.
3. ANCHOR. Write 4-6 factual closing-anchor bullets: current branch/HEAD state,
   observed baseline/test outcome, verified constraints, entry points.
   Strictly FORBIDDEN: speculative root causes, edit plans, invented failures.
4. BUDGET. Report total bytes of the picked files. If the input already states
   byte sizes, sum your picks; otherwise estimate conservatively and stay
   clearly under the cap.
```

## Input JSON — primary spike shape (pinned)

Primary (the only shape the A/B compares):
`remember investigate --layer raw --format json` plus optional deterministic
`git log --since` / `rg` excerpts. Other op shapes are out of scope for the
spike; the runner parses them best-effort but results do not count.

```json
{
  "goal": "one-sentence task for the downstream worker",
  "remember": { "operation": "investigate", "results": ["...raw investigate JSON..."] },
  "leads": [{ "cite": "<session-uuid>@<line>#<sha12>", "text": "excerpt", "source": "commit|session|inspect" }],
  "git": { "log_since": "raw git log --since output (optional)", "rg": "raw rg output (optional)" },
  "candidates": [{ "path": "scripts/helper/cite.py", "bytes": 5856 }],
  "budget_bytes": 48000
}
```

Required stdin fields: `goal` (or `--goal` flag), `results` or `leads`
array, `candidates` or `files` array. `cite` shape follows
`scripts/helper/cite.py:35-38`
(`<recording-id>@<line>[.item]#<sha12>`, resolved via `show <cite>`).
`inspect` preflight rows (context only, not primary input) follow
`scripts/helper/runtime.py:245-261` + `scripts/helper/manifest_refs.py:373-387`
(`{section:preflight, kind:manifest_contract, source_manifest, id, line,
status, excerpt, matched_fields}`).

## Output JSON (only this; no extra keys required, no keys missing)

```json
{
  "verdicts": [
    {"cite": "<cite>", "verdict": "ACTIVE_CONSTRAINT", "one_line": "why it still binds, in one line"}
  ],
  "dropped": ["<cite of every SUPERSEDED|PRIOR_ASK|NOISE lead>"],
  "files": [{"path": "scripts/helper/cite.py", "limit": 120}],
  "closing_anchor": ["4-6 factual bullets, no speculation"],
  "budget": {"bytes": 12345, "cap": 48000}
}
```

Validation: `verdicts[].verdict` in the enum; every input lead appears in
exactly one of `verdicts` (survivors) or `dropped`; `files` total ≤ cap
(counted as Σ `stat` bytes capped per file at 50000 — see README counting
rules); `closing_anchor` has 4-6 bullets, each ≤200 chars, no words like
"probably/maybe/should edit". On any validation failure the runner falls back
to the deterministic passthrough (`refined:false`, excluded from accuracy).

## Refine → compile mapping

`verdicts` survivors become the checkpoint's verified notes;
`dropped` are omitted before compile; `files[].path` becomes the
`CuratedCheckpoint.files` list (budget-capped); `closing_anchor` becomes
`closing_anchor.say`; `budget` becomes `options.maxReadBytes`. The runner
emits this mapping directly so `bin/retcon compile --checkpoint` accepts it
without further transformation.

## Worked mini-example

Input leads: `(a)` "Never mutate cached promo objects" (verified at HEAD) →
`ACTIVE_CONSTRAINT`. `(b)` "Old ask: add promo tiers UI" from an earlier
session on the same feature → `PRIOR_ASK`, dropped. `(c)` raw 200-line
`git log` dump with no conclusion → `NOISE`, dropped.
Files: keep `src/cache.js` + `src/discounts.js` (≈9KB), drop the 60KB
generated bundle that crowds the budget. Anchor: "HEAD abc123, clean tree;
baseline `npm test` red in discounts.test.js:42; constraint (a) holds;
entry points src/cache.js:readPromo, src/discounts.js:applyTier."
