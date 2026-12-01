#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compileCheckpoint, writeForkedSession } from "./compile.ts";
import type { CheckpointManifest } from "./manifest.ts";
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
  retcon compile --cwd <dir> [--manifest <file> | --goal <text> --files a,b] [--baseline <cmd>] [--out-dir <dir>] [--budget <bytes>] [--no-check-leads] [--json]
  retcon prune <session.jsonl> --cwd <dir> [--out-dir <dir>] [--refresh] [--keep-paths a,b] [--json]
  retcon start --cwd <dir> [same options as compile]`;

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (k: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const flag = (k: string) => argv.includes(`--${k}`);

function readManifest(): CheckpointManifest {
  const file = opt("manifest");
  if (file) return JSON.parse(readFileSync(file, "utf8")) as CheckpointManifest;
  if (!process.stdin.isTTY && !opt("goal")) {
    return JSON.parse(readFileSync(0, "utf8")) as CheckpointManifest;
  }
  const goal = opt("goal");
  if (!goal) throw new Error("Supply --manifest <file>, pipe JSON on stdin, or pass --goal <text>");
  const files = (opt("files") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((path) => ({ path, reason: "target" }));
  return {
    schema_version: 1,
    task: { goal, targets: files.map((f) => f.path) },
    files,
    baseline_cmd: opt("baseline"),
    options: {
      maxReadBytes: opt("budget") ? Number(opt("budget")) : undefined,
      checkLeads: !flag("no-check-leads"),
    },
  };
}

async function main() {
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(USAGE);
    return;
  }
  const cwd = resolve(opt("cwd") ?? process.cwd());
  const outDir = resolve(opt("out-dir") ?? mkdtempSync(join(tmpdir(), "retcon-")));

  if (cmd === "compile" || cmd === "start") {
    const manifest = readManifest();
    if (flag("no-check-leads")) manifest.options = { ...manifest.options, checkLeads: false };
    if (opt("budget")) manifest.options = { ...manifest.options, maxReadBytes: Number(opt("budget")) };
    const result = await compileCheckpoint({
      cwd,
      manifest,
      outDir,
      provider: opt("provider"),
      model: opt("model"),
      thinking: opt("thinking"),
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
