# Changelog

All notable changes to `@retcon/core` are documented in this file.

## 0.1.30

- Publish as `@retcon/core` with `"bin": { "retcon": "./dist/cli.js" }`, `prepack` builds, and `@earendil-works/pi-coding-agent` in `peerDependencies`.
- Add typed `RetconError` hierarchy (`src/errors.ts`) with stable error codes, CLI exit codes (`1`/`2`), and HTTP status codes.
- Enforce symlink-aware workspace path containment (`resolveContainedPath`) in `selectFiles()`, `piRunner()`, and `refreshReads()`.
- Wire `AbortSignal` cancellation and per-command timeouts (`commandTimeoutMs`) across `piRunner`, `gitSnapshotRunner`, `executeSteps`, `refreshTailReads`, `refreshReads`, `compileSession`, `compileHistoricSlice`, and `serve`.
- Add layered config resolution (`src/config.ts`: CLI flags > `RETCON_*` env > `$XDG_CONFIG_HOME/retcon/config.json` > `~/.pi/agent/settings.json` > defaults).
- Add `--from-context` retrieval packet adapter (`src/adapters/context.ts`).
- Upgrade `src/cli.ts` to strict `node:util` `parseArgs`, add `validate`, `inspect`, `--dry-run`, `--tail*`, `--version`, and harden `retcon serve` with loopback-by-default binding and bearer auth for `--allow-remote`.
- Re-export `isBinaryFile` and `resolveContainedPath` from the root package entrypoint.
