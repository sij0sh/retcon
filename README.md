![retcon: synthetic memory for coding agents](docs/assets/readme/hero.svg)

<p align="center">

[Key terms](#key-terms) - [How it works](#how-it-works) - [The parts](#the-parts) - [What a compile returns](#what-a-compile-returns) - [Quick reference](#quick-reference) - [Design principles](#design-principles) - [Install](#install) - [Getting started](#getting-started)

</p>

## Key terms

![Key terms](docs/assets/readme/terms.svg)

## How it works

![Pipeline: validate -> plan -> execute -> shape -> emit](docs/assets/readme/how.svg)

## The parts

![Part 1: CLI](docs/assets/readme/part-1.svg)

![Part 2: Checkpoint contract](docs/assets/readme/part-2.svg)

![Part 3: Planner](docs/assets/readme/part-3.svg)

![Part 4: Executor](docs/assets/readme/part-4.svg)

![Part 5: Dialects](docs/assets/readme/part-5.svg)

![Part 6: Emitters](docs/assets/readme/part-6.svg)

![Part 7: Splice tail](docs/assets/readme/part-7.svg)

![Part 8: Prune](docs/assets/readme/part-8.svg)

![Part 9: Historic](docs/assets/readme/part-9.svg)

![Part 10: HTTP bridge](docs/assets/readme/part-10.svg)

![Part 11: Plugins](docs/assets/readme/part-11.svg)

## What a compile returns

![What a compile returns](docs/assets/readme/output.svg)

## Quick reference

![Commands](docs/assets/readme/reference-1.svg)

## Design principles

![Design principles](docs/assets/readme/principles.svg)

## Install

Untested here. Requires Node >= 22.19 (pinned 24.22.3 via mise). `pi` on PATH only for `retcon start`.

```bash
git clone git@github.com:sij0sh/retcon.git && cd retcon && mise run setup   # or: npm ci (node >=22.19)
```

## Getting started

```bash
./bin/retcon compile --cwd test/fixtures/repo --checkpoint schemas/fixtures/valid-minimal.json --harness messages --stdout
```

```text
5 JSONL chat messages: user goal; assistant toolCalls bash(git status/log)+read(src/money.js); 2 real tool results; closing assistant 'Context loaded. Next: implement.'
```

The minimal checkpoint was planned, executed for real in the fixture repo, shaped by the auto-resolved dialect, and emitted by the `messages` harness. Drop `--harness messages --stdout` to get a forked Pi session path instead.

<sub>Derived from src/*.ts, schemas/, package.json, mise.toml and a fixture run of `retcon compile`.</sub>
