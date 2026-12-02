#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compileCheckpoint, writeForkedSession } from "./compile.ts";
import { curateCheckpoint } from "./curate.ts";
import type { CuratedCheckpoint, PromptStyle, ThinkingLevel } from "./manifest.ts";
import {
  approxTokens,
  dropPairs,
  errorRetryIds,
  loadPiMessages,
  refreshReads,
  supersededIds,
  uncitedIds,
} from "./prune.ts";

const USAGE = `Usage:
  retcon curate --cwd <dir> --goal <text> [--remember <path>] [--out-dir <dir>] [--budget <bytes>] [--prompt-style plain|contract|prose] [--compile] [--start] [--json]
  retcon compile --cwd <dir> [--checkpoint <file> | --goal <text> --files a,b] [--baseline <cmd>] [--thinking off|low|high|max] [--prompt-style plain|contract|prose] [--out-dir <dir>] [--json]
  retcon prune <session.jsonl> --cwd <dir> [--out-dir <dir>] [--refresh] [--keep-paths a,b] [--json]
  retcon start --cwd <dir> [same options as compile]`;

const PROMPT_STYLES: PromptStyle[] = ["plain", "contract", "prose"];

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (k: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const flag = (k: string) => argv.includes(`--${k}`);

/** `--prompt-style`; undefined keeps whatever the checkpoint already specified. */
function promptStyle(): PromptStyle | undefined {
  const raw = opt("prompt-style");
  if (raw === undefined) return undefined;
  if (!PROMPT_STYLES.includes(raw as PromptStyle)) {
    throw new Error(`Unknown --prompt-style ${raw} (expected ${PROMPT_STYLES.join("|")})`);
  }
  return raw as PromptStyle;
}

/** Apply the CLI prompt style on top of a checkpoint without dropping its other options. */
function withPromptStyle(cp: CuratedCheckpoint): CuratedCheckpoint {
  const style = promptStyle();
  return style ? { ...cp, options: { ...cp.options, prompt_style: style } } : cp;
}

function readCheckpoint(): CuratedCheckpoint {
  const file = opt("checkpoint");
  if (file) return JSON.parse(readFileSync(file, "utf8")) as CuratedCheckpoint;
  if (!process.stdin.isTTY && !opt("goal")) {
    return JSON.parse(readFileSync(0, "utf8")) as CuratedCheckpoint;
  }
  const goal = opt("goal");
  if (!goal) throw new Error("Supply --checkpoint <file>, pipe JSON on stdin, or pass --goal <text>");
  const files = (opt("files") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const thinking = (opt("thinking") as ThinkingLevel | undefined) ?? "low";
  return {
    schema_version: 2,
    task: { goal, targets: files },
    recommended_thinking: thinking,
    files,
    baseline_cmd: opt("baseline"),
    closing_anchor: {
      say: `Context loaded.\n- Files read: ${files.join(", ") || "(none)"}\n\nTask: ${goal}\nNext: implement and verify.`,
    },
    options: { maxReadBytes: opt("budget") ? Number(opt("budget")) : undefined },
  };
}

async function main() {
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(USAGE);
    return;
  }
  const cwd = resolve(opt("cwd") ?? process.cwd());
  const outDir = resolve(opt("out-dir") ?? mkdtempSync(join(tmpdir(), "retcon-")));

  if (cmd === "curate") {
    const goal = opt("goal");
    if (!goal) throw new Error("curate requires --goal <text>");
    const curated = await curateCheckpoint({
      cwd,
      goal,
      rememberDir: opt("remember"),
      provider: opt("provider"),
      model: opt("model"),
      maxReadBytes: opt("budget") ? Number(opt("budget")) : undefined,
    });
    curated.checkpoint = withPromptStyle(curated.checkpoint);
    if (!flag("compile") && !flag("start")) {
      console.log(JSON.stringify(flag("json") ? curated : curated.checkpoint, null, 2));
      return;
    }
    const compiled = await compileCheckpoint({
      cwd,
      checkpoint: curated.checkpoint,
      outDir,
      provider: opt("provider"),
      model: opt("model"),
      thinking: opt("thinking") as ThinkingLevel | undefined,
    });
    writeFileSync(join(outDir, "curated.json"), JSON.stringify(curated, null, 2));
    if (flag("start")) {
      const child = spawnSync("pi", ["--session", compiled.fork], { cwd, stdio: "inherit" });
      process.exit(child.status ?? 0);
    }
    console.log(flag("json") ? JSON.stringify({ ...compiled, curator: curated.stats }, null, 2) : compiled.fork);
    return;
  }

  if (cmd === "compile" || cmd === "start") {
    const checkpoint = withPromptStyle(readCheckpoint());
    const result = await compileCheckpoint({
      cwd,
      checkpoint,
      outDir,
      provider: opt("provider"),
      model: opt("model"),
      thinking: opt("thinking") as ThinkingLevel | undefined,
    });
    if (cmd === "start") {
      const child = spawnSync("pi", ["--session", result.fork], { cwd, stdio: "inherit" });
      process.exit(child.status ?? 0);
    }
    console.log(flag("json") ? JSON.stringify(result, null, 2) : result.fork);
    return;
  }

  if (cmd === "prune") {
    const sessionFile = argv[1];
    if (!sessionFile || sessionFile.startsWith("--")) {
      throw new Error("prune requires a <session.jsonl> path");
    }
    const before = loadPiMessages(resolve(sessionFile));
    const drop = new Set<string>([...supersededIds(before), ...errorRetryIds(before)]);
    const keepPaths = opt("keep-paths")?.split(",").map((s) => s.trim()).filter(Boolean);
    if (keepPaths?.length) {
      for (const id of uncitedIds(before, keepPaths)) drop.add(id);
    }
    let messages = dropPairs(before, drop);
    let refreshed: string[] = [];
    if (flag("refresh")) {
      const r = await refreshReads(cwd, messages);
      messages = r.messages;
      refreshed = r.changed;
    }
    const { fork } = writeForkedSession(cwd, join(outDir, "sessions"), messages, Date.now() - 3600e3);
    const summary = {
      fork,
      droppedPairs: drop.size,
      refreshedFiles: refreshed,
      tokensBefore: approxTokens(before),
      tokensAfter: approxTokens(messages),
    };
    console.log(flag("json") ? JSON.stringify(summary, null, 2) : fork);
    return;
  }

  throw new Error(`Unknown command: ${cmd}\n${USAGE}`);
}

main().catch((err) => {
  console.error(`retcon: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
