<picture><img src="docs/assets/readme/hero.svg" alt="retcon" width="100%"></picture>

**retcon** turns a handoff into memory. It runs the reads and commands a handoff would describe, for real, in your repo, then writes them into a resumable session as the agent's own tool calls. The next agent picks up mid-task instead of auditing your notes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/proof-dark.png">
  <img src="docs/assets/readme/proof.png" alt="Side-by-side transcript excerpts: given a handoff note, the agent makes 10 orientation calls before its first edit; given the same facts as its own tool history, its first call is the fix" width="100%">
</picture>

*Same task, model and workspace. Left: a handoff note that names the fix. Right: the same facts as tool history.*

## Why retcon

- **Agents audit prose and trust their own observations.** A handoff arrives as a `user` message, so the agent treats it as claims and re-runs `ls`, `git status` and every named read. The same bytes as `assistant` tool calls with `toolResult`s read as work already done. In the bench, forked agents spoke in first person ("I broke the legacy test...") and none mentioned a previous session.
- **Nothing is fabricated.** Each `read` and `bash` runs against the live workspace at compile time, so implanted results match disk. Synthetic assistant text is limited to short status turns.
- **Orientation becomes prefill.** Local commands take milliseconds; every re-orientation call the agent skips is an LLM round-trip saved.
- **Harness-native output.** Pi sessions, Claude Code transcripts (`claude --resume`), or Chat Completions JSONL, with per-provider thinking and tool-id shaping.

| Scenario | What it probes | Handoff | retcon | Hidden tests (both arms) |
|---|---|---|---|---|
| Mid-flight | resume after a failing test | 8.5 | **1.5** | 24/24 |
| Drift | `main` merged after the handoff | 12.8 | **5.3** | 28/28 |
| Dead ends | disproven hypotheses in history | 6.5 | **1.3** | 12/12 |
| Constraints | user rule given mid-session | 7.0 | **1.0** | 8/8 |

*Tool calls before the first edit, mean of 4 trials. Handoff = gold-standard handoff note in the first user message (arm A). retcon = same facts as replayed tool history in a forked session (arm B). DeepSeek v4.1-flash, thinking max, 600-line fixture. Totals A -> B: tool calls -37%, output tokens -25%, wall time -21%, input tokens +8%.*

**Trade-offs**

- **Faster start, not better answers.** Correctness tied everywhere. On four real-repo tasks retcon cut calls before first edit by 20-45%, but long tasks paid about 40% more input tokens for a 42k-token prefix.
- **Implanted results are trusted like real ones.** Stale or wrong content gets acted on. retcon re-reads at compile time; unverified primer claims are framed as hypotheses.
- **One model family measured.** Other families are untested.

## Quick start

**Requires:** Node >= 22.19. The `pi` harness (the default) also needs the optional peer `@earendil-works/pi-coding-agent`; `claude-code` and `messages` need nothing else.

### Install

```bash
npm i -g @retcon/core
```

### First run

Inside any git repo:

```bash
retcon compile --cwd . --goal "Fix rounding in money.js" --files src/money.js --baseline "npm test" --harness messages --stdout
```

```text
{"role":"user","content":"Fix rounding in money.js"}
{"role":"assistant",...,"tool_calls":[bash "git status -sb && git log ...", read "src/money.js"]}
{"role":"tool",...,"content":"## main\n5c924e3 init"}
{"role":"tool",...,"content":"// Money helpers. All amounts are integer minor units..."}
{"role":"assistant",...,"tool_calls":[bash "npm test"]}
{"role":"tool",...,"content":"<real test output>"}
{"role":"assistant","content":"Context loaded.\n\nTask: Fix rounding in money.js\nNext: implement and verify."}
```

### Resume in a harness

```bash
retcon start --cwd . --goal "Fix rounding in money.js" --files src/money.js --harness claude-code --register
```

`--register` writes the session into `~/.claude/projects/`; `start` then runs `claude --resume <id>` (needs `claude` on PATH). `compile --register --print-cmd` prints that command instead of launching.

<details><summary>Library</summary>

```ts
import { compileSession, isRetconError } from "@retcon/core";

const checkpoint = {
  schema_version: 2,
  task: { goal: "Fix rounding in money.js" },
  files: ["src/money.js"],
  recommended_thinking: "low",
  closing_anchor: { say: "Context loaded." },
};
try {
  const r = await compileSession({ cwd: process.cwd(), checkpoint, target: { harness: "claude-code" }, format: "jsonl" });
  console.log(r.jsonl);
} catch (e) {
  if (isRetconError(e)) console.error(e.code, e.message);
  else throw e;
}
```

</details>

## Reference

| Command | Does |
|---|---|
| `compile` | Checkpoint, context packet or `--goal`/`--files` -> session file (`--stdout`, `--register`, `--print-cmd`, `--dry-run`) |
| `start` | `compile`, then launch the harness on the new session |
| `historic` | Rebuild a frozen session at the end of a past slice, read via git |
| `prune` | Fork an existing Pi session without superseded reads and errored retries (`--refresh` re-reads disk) |
| `validate` | Check a checkpoint, slice set or context packet |
| `inspect` | Integrity report for a Pi, Claude Code or messages session |
| `serve` | Local HTTP bridge, `POST /v1/compile` on `127.0.0.1:7433` (body `{cwd, checkpoint}` or `{cwd, context, contextOptions?}`) |

<details><summary>Checkpoint fields and config</summary>

Checkpoint (`schemas/curated-checkpoint.v2.json`): `task` (goal, targets, write_paths), `files` (paths or line slices), `baseline_cmd` or `baseline_recorded` (captured run replayed verbatim as Turn 3, never executed; CLI `--baseline-recorded <file>`), `verified_invariants`, `verified_pitfalls`, `primer` (diagnosis, hypotheses, decisions, edit_plan, dead_ends), `orient_think`, `closing_anchor`, `options` (read budgets). `task.write_paths` renders as a Turn-1 `Write scope` line. Full example: `schemas/fixtures/valid-full.json`.

Read budget: 48000 bytes total, 16000 per whole file; larger files become a 100-line header read.

Config precedence: CLI flags > `RETCON_*` env > `$XDG_CONFIG_HOME/retcon/config.json` > `~/.pi/agent/settings.json` > defaults.

</details>

## Status & docs

Pre-1.0 (`0.x`); the library API may change between patch releases.

- [Architecture](docs/architecture.md): pipeline and module tour
- [Changelog](CHANGELOG.md)
- [Checkpoint schema](schemas/curated-checkpoint.v2.json)
