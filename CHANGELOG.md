# Changelog

All notable changes to `@retcon/core` are documented in this file.

## 0.2.4

- `compileSession` (`harness: "pi"`) defaults to `defaultReadRunner`: Pi tools when the optional `@earendil-works/pi-coding-agent` peer resolves, else `nodeRunner`. Fixes `EXECUTION_FAILED` on peer-absent installs (e.g. Pi `git:` extensions installed `--omit=dev`).
- `PiRunnerOptions.createCodingTools`: inject host-loaded Pi tools; bypasses native dynamic `import()`.

## 0.2.3

Edge-case cleanup (from `.agents/artifacts/edge-case-tweaks.md`).

- Session title (`session_info` / `custom-title`): first non-empty line of `task.goal` (historic: `goal` else slice id), not a flattened multi-line brief. New `CompileRequest.title` / `HistoricCompileRequest.title` (`string | false`; `false` omits); `serve` forwards `body.title`.
- `mergeContextPackets`: backslash paths normalized to `/`; plain-string pitfalls/invariants dedup against equivalent objects (`verified: true` / `authority: "human"`); invalid `baseline_recorded` (e.g. `{}`) no longer clobbers an earlier valid one.
- `trimBaselineTail`: result never exceeds `maxBytes` (cap below banner size → raw tail, no banner).
- CLI: `--baseline` on `--checkpoint` replaces its `baseline_recorded`; non-object `--baseline-recorded` JSON → `INVALID_CHECKPOINT`; `prune --timeout <ms>` (default config `commandTimeoutMs`) forwarded to `--refresh`.
- `refreshReads` default runner: Pi tools when the optional SDK is installed, else `nodeRunner` (`prune --refresh` works without Pi again).

## 0.2.2

Graph-kernel primitives (from `.agents/artifacts/tweaks.md`).

- `baseline_recorded: { command, content, isError?, exitCode? }` (checkpoint + ContextPacket): captured baseline run replayed verbatim as the Turn-3 bash call (a `RecordedCall`; runner never sees it). `isError` defaults to `exitCode !== 0`. Turn 3 keeps its brief thinking line. Exclusive with `baseline_cmd`; content capped at `MAX_BASELINE_RECORDED_BYTES` (64000 UTF-8 bytes). Schema + fixtures updated.
- `trimBaselineTail(content, maxBytes = 16_000)`: keeps the log tail behind a `[… N earlier bytes omitted]` line, UTF-8 safe. `contextToCheckpoint` applies it to recorded content (`maxBaselineBytes` option); new `baselineRecorded` option. Precedence: explicit option > packet; recorded > cmd; never both.
- `mergeContextPackets(packets, { rangeGap = 5 })`: one packet from many (per graph node). Files in first-seen order, whole read subsumes slices, ranges/offset/limit coalesced within `rangeGap` lines, symbols/targets/write_paths/repo_map unioned, exact duplicate notes dropped (filtering stays in the adapter), last goal/repo, last `baseline_recorded` else last `baseline_cmd`.
- CLI `--baseline-recorded <file>` on `compile`/`start`/`validate`: attaches to `--goal`/`--from-context` input, or replaces the baseline of a `--checkpoint`; with `--baseline` → `INVALID_INPUT`.
- `serve`: body `{ cwd, context, contextOptions?, … }` runs `contextToCheckpoint` server-side; exactly one of `checkpoint`/`context` (else 400).
- Exports: `mergeContextPackets`, `MergeContextOptions`, `trimBaselineTail`, `BaselineRecorded`, `MAX_BASELINE_RECORDED_BYTES`.

## 0.2.1

- One read refresher: `refreshReads(msgs, { cwd, runner?, signal?, commandTimeoutMs? })` (runner-backed, default Pi tools; skips reads before a later edit/write) replaces both `prune.ts:refreshReads(cwd, msgs)` and `splice.ts:refreshTailReads`. `CompileRequest.refreshTailReads` is unchanged. `retcon prune --refresh` now needs the Pi SDK (local fallback dropped).
- `session.ts`/`historic.ts` share `resolveTargetApi`, `identityWarnings`, `assertIntegrity`, `emitSession` (no output change; with both thinking-off-on-always-on and Gemini warnings, the Gemini warning now precedes the thinkingless-prefix one).
- CLI: `validate` resolves the checkpoint exactly like `compile` (shared `resolveCheckpointInput`, `planCompileFiles`: whole-target promotion, same budgets/config); `prune` stamps the parent's last assistant provider/model (else config) instead of hardcoded defaults; shared `targetFrom`/`outDirFrom`.
- Errors: plugin hook failures (`EXECUTION_FAILED`, or the plugin's own `RetconError` code), missing Pi entry (`INVALID_INPUT`), non-native-eligible slice (`INVALID_INPUT`), empty native slice (`INVALID_SLICE_SET`), unpersisted Pi source (`EXECUTION_FAILED`) are now typed `RetconError`s (HTTP 4xx instead of 500); messages unchanged.
- `serve`: JSON envelope only (`{ cwd, checkpoint, target?, … }`); the raw-checkpoint body with `x-retcon-*` headers is removed.
- Public surface narrowed to the library API plus names used by known consumers (pi-graft, skill-lab, WoT bench). Dropped from `@retcon/core`: `compileSteps`, `renderTurn1`, `renderClosingAnchor`, `findGoalOverlappingInvariants`, `runHook`, `defaultCallId`, `historicText`, `formatReadWindow`, `repoPath`, `filePath`, `normalizeFileSpec`, `HEADER_LINES`, `DEFAULT_COMMAND_TIMEOUT_MS`, `DEFAULT_GIT_TIMEOUT_MS`, `configPath`, `lookupPiModelApi`, `DIALECTS`, `isPlaintextApi`, `isSignedApi`, `EMITTERS`, `resolveEmitter`, `buildLaunchSpec`, `toChatMessages`, `toClaudeEntries`, `claudeProjectSlug`, `claudeStoreDir`, `piStoreDir`, `editedPaths`, `lastThought`, `rebaseMessages`, `rounds`, `piAncestryComplete`, `detectSessionFormat`, `historicClosing`, `unsnapshotted`, `selectHistoricFiles`, and types `CompileStepsOptions`, `DialectContext`, `ThinkingPolicy`, `EmitContext`, `EmitResult`, `SessionEmitter`, `SelectHistoricFilesResult`. Unused module exports made private.

## 0.2.0

Breaking cleanup (pre-1.0). pi-graft ≤0.3.1 pins `^0.1.39` and is unaffected; to upgrade it, drop `options.prompt_style: "plain"` from its checkpoint (output is otherwise byte-identical).

- Remove the disproved A/B prompt styles: `options.prompt_style`, `verification_state`, `continuation` (checkpoint + JSON schema), `PromptStyle`/`VerificationItem`/`ContinuationState` types, `renderExecuteContract`/`renderProse`, `--prompt-style`, `RETCON_PROMPT_STYLE`, config `promptStyle`, `CompileResult.promptStyle`. Checkpoints carrying them now fail validation as unknown fields.
- Fix: `task.write_paths` was only rendered by the removed contract/prose styles; Turn 1 now carries `Write scope: restrict edits to …` when set.
- Remove back-compat shims: `compileCheckpoint` (`src/compile.ts`; use `compileSession`), `loadPiContextAt` (use `loadPiContext`), `hasOrphanedToolResult` (use `pairIntegrity`), `executeSteps`' positional `newId` overload (pass `{ newId }`), and re-exports of `pi-loader` from `prune.ts`/`@retcon/core/prune` and of `node-runner`/`repoPath` from `executor.ts`. `DEFAULT_COMMAND_TIMEOUT_MS` now has one definition (`node-runner.ts`).

## 0.1.40

- Docs: rewrite README around handoff-to-memory framing with benchmark table, trade-offs, quick start, command/checkpoint reference, and proof images; move architecture diagram SVGs into `docs/assets/architecture/` and add `docs/architecture.md` module tour. No runtime changes.

## 0.1.39

- Split `Call` into `LiveCall` (`read`/`bash`, executed via `WorkspaceRunner`, whose `execute` now takes `LiveCall` only) and generic `RecordedCall` (any `tool`, arbitrary `args`, pre-recorded `content`/`isError`); both exported from the package index. Recorded calls from plugin `steps` now replay verbatim for any tool (previously only `bash` could carry `recorded`), never touch the workspace runner, and a failing recording (`isError: true`) no longer aborts compilation.

## 0.1.38

- Test suite Tier 1 consolidation (80/20 audit): 110 → 69 test blocks. Duplicate layers merged with asserts preserved — `prepareTail` table in `splice.test.ts` (absorbing api-signatures signed/omit-api/redacted cases and historic prune mode), api-source loop (explicit/tail/pi-models), `selectFiles` group (monolith/binary/slicing/whole-target/tiny-budget in one repo build), contract + prune + splice helper/usage/budget groups, CLI validation table, primer merged. Pure deletions limited to fully duplicated asserts: `--version` (reads the same `package.json` it compares against), contradictory-dialect `compileSession` reject (unit + serve 400 cover it), ir baseline-think unit (CLI dry-run parity covers it), serve/historic register-launch re-proofs, retcon thinking-off, splice usage integration, timeout slow-bash (504 assert folded into `node-runner.test.ts`). New shared `test/helpers.ts` (`withTempDir`/`withEnv`/`parseJsonl`/`minimalCheckpoint`); `timeout.test.ts` deleted. Coverage 96.22% → 96.05% lines (inspect pi/messages and `--goal` flags cases restored after ablation showed sole in-process coverage). No `src/` changes; `mise run check` green.

## 0.1.37

- Dependencies (`npm update`, lockfile only): `@earendil-works/pi-coding-agent` 1.7.0 → 1.10.0 (dev/peer range unchanged at `^1.7.0`), `@biomejs/biome` 2.6.10 → 2.6.11, `knip` 6.55.0 → 6.56.0, `@types/node` 22.20.7 → 22.20.8. Verified against Pi 1.10: session format is still v3 with the same v1→v3 migrations the zero-dep `pi-loader`/Pi emitter mirror, `createCodingTools`/`createReadTool`/`SessionManager` surfaces are unchanged, and a Pi 1.10-written session loads identically through `loadPiMessages` (cross-checked both directions). Out-of-range majors (`@types/node` 26, `typescript` 7) intentionally not taken.

## 0.1.36

- Fix `compile --dry-run` divergence from real `compile`: dry-run now shares file planning with `compileSession` via `planCompileFiles` (sliced primary `task.targets` ≤ cap are promoted to whole reads, as in real compile) and thinking resolution via `resolvePrefixThinking` (`--prefix-thinking` is now honoured in dry-run instead of the live `--thinking` level being passed as the prefix level), and passes `omitted` to `compileSteps` so the closing manifest includes the `Not loaded above (read if needed): …` line. For `--checkpoint`/stdin input, `RETCON_MAX_READ_BYTES`/`RETCON_MAX_SINGLE_FILE_BYTES`/config-file budgets and `RETCON_THINKING` no longer affect `--dry-run`, matching real compile (which never honoured them on that path); `--budget`/`--max-single-file-bytes` flags and `--goal`/`--from-context` behaviour (where config values are baked into the checkpoint) are unchanged. Also sync the stale `package-lock.json` root version.

## 0.1.35

- Universal launch contract: every emitter returns `LaunchSpec { cmd, args, cwd, shell }` plus `sessionId`/`registered` on `EmitResult`/`CompileResult`/`HistoricCompileResult`; `SessionEmitter.emit` may return a promise. CLI gains `--register` (write into the harness's canonical session store: Pi sessions dir / `~/.claude/projects/<slug>/`) and `--print-cmd` (print `launch.shell` for clean `exec $(retcon compile --print-cmd ...)` handoff; `INVALID_HARNESS` for `messages`). `retcon start` is generalized to spawn `result.launch` for any launchable harness instead of hardcoding `pi --session`. `retcon serve` forwards `register` (body or `x-retcon-register` header) and returns `sessionId`/`registered`/`launch`.
- New `claude-code` harness (`src/emitters/claude.ts`, config harness `claude-code`): native Claude Code JSONL with `toolu_<hex>` id remapping, batched `tool_result` user entries, `Read`/`Bash` tool translation, signed-boundary defenses, optional `custom-title` from the checkpoint goal, and `claude --resume` launch specs. `compileSession` defaults `api` to `anthropic-messages` (`apiSource: "harness-default"`) for this harness.
- Pi SDK decoupling: new pure-Node `nodeRunner`/`formatReadWindow` (`src/node-runner.ts`) is the default runner for `claude-code`/`messages`; `piRunner`/`gitSnapshotRunner` lazy-load `@earendil-works/pi-coding-agent` (with a formatter fallback for frozen reads) and the Pi peer dependency is now optional. Pi session loading moved to zero-dep `src/pi-loader.ts` (`loadPiContext`/`loadPiMessages`/`piAncestryComplete`, also re-exported from `prune.ts` and available as `@retcon/core/pi-loader`); the Pi emitter's session writer is likewise zero-dep and byte-compatible with Pi 1.7. `refreshReads` lazy-loads Pi's read tool with a local fallback.
- Multi-harness `retcon inspect`: new `inspectSession`/`detectSessionFormat` (`pi` | `claude-code` | `messages`) in `src/inspect.ts`, preserving the Pi report shape and adding Claude integrity checks (parentUuid chain, strict alternation, tool-id pairing, unsigned-thinking, ends-on-stop).

## 0.1.34

- Dialects: replace the duplicated `SIGNED` regex + `apiFor()` regex chain with one ordered provider/model → `api` table (bedrock before Claude; `meta`/`muse` and `openai`/`gpt-5`/`gpt-6`/`codex`/`o1`–`o4` now heuristic-resolve to `openai-responses`). The heuristic is last resort and fails closed: unknown reasoning models resolve signed instead of being poisoned with plaintext `reasoning_content`. Explicit `--api`, tail/recording inference, and Pi `models.json` lookup still win.
- Rename the `deepseek` dialect policy/file to `plaintext` (mechanism name); `deepseek` remains a registry/dialect-string alias.
- `defaultCallId()`: emit `call_<24hex>` (29 chars, no `|`) instead of the 73-char `call_…|fc_…` pipe form that leaked onto every api (breaks Chat-Completions-shaped `messages` output). Observable in persisted session tool-call ids; Pi accepts both forms on replay.
- Baseline (Turn 3) step now carries brief thinking when thinking is on (official DeepSeek/Kimi endpoints 400 on tool turns without `reasoning_content`); `compileSession` shapes the synthetic prefix under the *prefix* identity's dialect (explicit `--dialect` is inherited only for a matching prefix identity, with a warning when dropped) and prepares the tail under the live dialect regardless of `prefixThinking`.
- Warnings: `thinking=off` on always-on models (Meta Muse, Gemini 3/4); thinkingless-prefix warning narrowed to DeepSeek; signed Google compiles warn that synthetic tool calls carry no Gemini `thoughtSignature`.
- `signatureIntegrity()` gains opt-in `requireSignature` (used by compile paths: flags unsigned thinking on signed apis; also flags `reasoning`/`reasoning_text` plaintext literals). Default semantics unchanged for `inspect`. `prepareTail` strips Pi-format `redacted:true` thinking blocks under `plaintext_inject`.
- Response-id/raw-stop stamps now key off anthropic/bedrock apis in all dialects (covers Bedrock Claude and instruct-on-Claude, previously `chatcmpl-`/`tool_calls`).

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
