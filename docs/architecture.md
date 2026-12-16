# retcon architecture

Module tour of the compile pipeline. Cards are a snapshot from 0.1.3x; source and `CHANGELOG.md` win on conflict. Known drift since the cards were drawn:

- Harnesses: `claude-code` joined `pi` and `messages` (0.1.35); `retcon start` launches any harness via its launch spec.
- Runners: `nodeRunner` (no Pi dependency) is the default for `claude-code`/`messages`; Pi is an optional peer.
- Dialects: `deepseek` was renamed `plaintext` (alias kept, 0.1.34).
- Recorded calls replay for any tool, not only `bash` (0.1.39).

## Key terms

<picture><img src="assets/architecture/terms.svg" alt="Key terms" width="100%"></picture>

## Pipeline

<picture><img src="assets/architecture/how.svg" alt="Pipeline: validate -> plan -> execute -> shape -> emit" width="100%"></picture>

## Modules

<picture><img src="assets/architecture/part-1.svg" alt="Part 1: CLI" width="100%"></picture>

<picture><img src="assets/architecture/part-2.svg" alt="Part 2: Checkpoint contract" width="100%"></picture>

<picture><img src="assets/architecture/part-3.svg" alt="Part 3: Planner" width="100%"></picture>

<picture><img src="assets/architecture/part-4.svg" alt="Part 4: Executor" width="100%"></picture>

<picture><img src="assets/architecture/part-5.svg" alt="Part 5: Dialects" width="100%"></picture>

<picture><img src="assets/architecture/part-6.svg" alt="Part 6: Emitters" width="100%"></picture>

<picture><img src="assets/architecture/part-7.svg" alt="Part 7: Splice tail" width="100%"></picture>

<picture><img src="assets/architecture/part-8.svg" alt="Part 8: Prune" width="100%"></picture>

<picture><img src="assets/architecture/part-9.svg" alt="Part 9: Historic" width="100%"></picture>

<picture><img src="assets/architecture/part-10.svg" alt="Part 10: HTTP bridge" width="100%"></picture>

<picture><img src="assets/architecture/part-11.svg" alt="Part 11: Plugins" width="100%"></picture>

## What a compile returns

<picture><img src="assets/architecture/output.svg" alt="What a compile returns" width="100%"></picture>

## Commands

<picture><img src="assets/architecture/reference-1.svg" alt="Commands" width="100%"></picture>

## Design principles

<picture><img src="assets/architecture/principles.svg" alt="Design principles" width="100%"></picture>
