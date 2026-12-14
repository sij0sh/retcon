# Changelog

All notable changes to `@retcon/core` are documented in this file.

## 0.1.33

- Package: add npm `keywords`; exports use `default` (not `import`) so `require(esm)` resolves on Node 22.12+; drop `declarationMap` (maps pointed at unshipped `src/`).
- CLI JSON input (`readJsonInput`): strip UTF-8 BOM, reject empty input and unreadable files with typed `INVALID_INPUT` (exit 2).
- CI: pin `actions/checkout`, `actions/setup-node`, `jdx/mise-action` to commit SHAs.
- README: text tagline, npm install, `--from-context -` pipe and library examples.

## 0.1.32

- Consolidate repo guardrails into a single generated `scripts/guardrails.py` (LoC budgets, CI/runner/boundary parity, secrets hygiene, `mise run check`, GitHub Actions status), replacing `scripts/check_convictions.py`, `scripts/check_guardrails.py`, `scripts/topology.py`, `.agents/foundation.json`, and `.github/scripts/ci-guard.mjs`; rewire `mise.toml` (`guardrails` task), CI workflows, and `AGENTS.md` accordingly, and bump `actions/checkout` to v6 / `jdx/mise-action` to v5 in `test.yml`.

## 0.1.31

- Auto-resolve Pi model `api` from `$PI_CODING_AGENT_DIR/{models.json,models-store.json}` (`lookupPiModelApi`, fail-open) with precedence explicit > tail/recording inference > Pi model registry > heuristic; expose `apiSource` on `CompileResult` and `HistoricCompileResult`.
- Emit an exact post-budget loaded/partial/omitted file manifest in the closing anchor, pruning whole-loaded paths from the symbol map; remove the stale pre-budget "Files read:" line from the context adapter.
- Promote sliced primary `task.targets` ≤ `maxSingleFileBytes` to whole-file reads via `SelectFilesOptions.wholeTargets`.
- Rename the plain-style invariants header from "Hard constraints:" to "Verified invariants:" and warn via `findGoalOverlappingInvariants()` when invariants restate `task.goal`.
- Split CLI command handling into `src/cli-commands.ts` and wire repo guardrail checks (`scripts/check_guardrails.py`, convictions, topology) into CI.

## 0.1.30

- Publish as `@retcon/core` with `"bin": { "retcon": "./dist/cli.js" }`, `prepack` builds, and `@earendil-works/pi-coding-agent` in `peerDependencies`.
- Add typed `RetconError` hierarchy (`src/errors.ts`) with stable error codes, CLI exit codes (`1`/`2`), and HTTP status codes.
- Enforce symlink-aware workspace path containment (`resolveContainedPath`) in `selectFiles()`, `piRunner()`, and `refreshReads()`.
- Wire `AbortSignal` cancellation and per-command timeouts (`commandTimeoutMs`) across `piRunner`, `gitSnapshotRunner`, `executeSteps`, `refreshTailReads`, `refreshReads`, `compileSession`, `compileHistoricSlice`, and `serve`.
- Add layered config resolution (`src/config.ts`: CLI flags > `RETCON_*` env > `$XDG_CONFIG_HOME/retcon/config.json` > `~/.pi/agent/settings.json` > defaults).
- Add `--from-context` retrieval packet adapter (`src/adapters/context.ts`).
- Upgrade `src/cli.ts` to strict `node:util` `parseArgs`, add `validate`, `inspect`, `--dry-run`, `--tail*`, `--version`, and harden `retcon serve` with loopback-by-default binding and bearer auth for `--allow-remote`.
- Re-export `isBinaryFile` and `resolveContainedPath` from the root package entrypoint.
