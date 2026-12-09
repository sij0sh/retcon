#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeForkedSession } from "./emitters/index.ts";
import { validateCheckpoint, type CuratedCheckpoint, type PromptStyle, type ThinkingLevel } from "./manifest.ts";
import type { PreludeMode } from "./ir.ts";
import { compileHistoricSliceSet, historicPrompt, validateHistoricSliceSet, type HistoricMode } from "./historic.ts";
import { createRetconServer } from "./serve.ts";
import { compileSession } from "./session.ts";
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
  retcon compile --cwd <dir> [--checkpoint <file> | --goal <text> --files a,b] [--baseline <cmd>] [--thinking off|low|high|max] [--prompt-style plain|contract|prose]
                 [--max-single-file-bytes <n>]
                 [--harness pi|messages] [--dialect deepseek|signed|instruct] [--provider <p>] [--model <m>] [--out-dir <dir>] [--stdout | --json]
                 [--prelude none|recall] [--prefix-thinking off|low|high|max] [--prefix-provider <p>] [--prefix-model <m>]
  retcon historic --cwd <dir> [--slices <file> | stdin HistoricSliceSet] [--slice-id slice:<hex>] [--mode auto|native|synthetic]
                 [--max-tokens <n>] [--question <text>] [--harness pi|messages] [--dialect ...] [--provider <p>] [--model <m>] [--thinking ...]
                 [--out-dir <dir>] [--stdout]
  retcon prune <session.jsonl> --cwd <dir> [--out-dir <dir>] [--refresh] [--keep-paths a,b] [--json]
  retcon start --cwd <dir> [same options as compile]
  retcon serve [--port 7433] [--host 127.0.0.1]`;

const PROMPT_STYLES: PromptStyle[] = ["plain", "contract", "prose"];
const PRELUDES: PreludeMode[] = ["none", "recall"];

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
  const single = opt("max-single-file-bytes");
  const options = {
    ...cp.options,
    ...(style ? { prompt_style: style } : {}),
    ...(single ? { maxSingleFileBytes: Number(single) } : {}),
  };
  return style || single ? validateCheckpoint({ ...cp, options }) : cp;
}

function prelude(): PreludeMode | undefined {
  const raw = opt("prelude");
  if (raw === undefined) return undefined;
  if (!PRELUDES.includes(raw as PreludeMode)) throw new Error(`Unknown --prelude ${raw} (expected ${PRELUDES.join("|")})`);
  return raw as PreludeMode;
}

function readCheckpoint(): CuratedCheckpoint {
  const file = opt("checkpoint");
  if (file) return validateCheckpoint(JSON.parse(readFileSync(file, "utf8")));
  if (!process.stdin.isTTY && !opt("goal")) {
    return validateCheckpoint(JSON.parse(readFileSync(0, "utf8")));
  }
  const goal = opt("goal");
  if (!goal) throw new Error("Supply --checkpoint <file>, pipe JSON on stdin, or pass --goal <text>");
  const files = (opt("files") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const thinking = (opt("thinking") as ThinkingLevel | undefined) ?? "low";
  return validateCheckpoint({
    schema_version: 2,
    task: { goal, targets: files },
    recommended_thinking: thinking,
    files,
    baseline_cmd: opt("baseline"),
    closing_anchor: {
      say: `Context loaded.\n- Files read: ${files.join(", ") || "(none)"}\n\nTask: ${goal}\nNext: implement and verify.`,
    },
    options: { maxReadBytes: opt("budget") ? Number(opt("budget")) : undefined },
  });
}

async function main() {
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(USAGE);
    return;
  }
  if (cmd === "serve") {
    const port = Number(opt("port") ?? 7433);
    const host = opt("host") ?? "127.0.0.1";
    const server = createRetconServer();
    server.listen(port, host, () => console.error(`retcon serve: http://${host}:${port}/v1/compile`));
    return;
  }

  const cwd = resolve(opt("cwd") ?? process.cwd());
  const stdout = flag("stdout");
  const outDir = opt("out-dir") ? resolve(opt("out-dir")!) : stdout ? undefined : mkdtempSync(join(tmpdir(), "retcon-"));

  if (cmd === "compile" || cmd === "start") {
    const checkpoint = withPromptStyle(readCheckpoint());
    const result = await compileSession({
      cwd,
      checkpoint,
      outDir,
      format: stdout ? "jsonl" : "file",
      prelude: prelude(),
      target: {
        harness: cmd === "start" ? "pi" : (opt("harness") as any),
        provider: opt("provider"),
        model: opt("model"),
        thinking: opt("thinking") as ThinkingLevel | undefined,
        dialect: opt("dialect"),
        prefixThinking: opt("prefix-thinking") as ThinkingLevel | undefined,
        prefixProvider: opt("prefix-provider"),
        prefixModel: opt("prefix-model"),
      },
    });
    if (cmd === "start") {
      const child = spawnSync("pi", ["--session", result.fork!], { cwd, stdio: "inherit" });
      process.exit(child.status ?? 0);
    }
    for (const w of result.warnings) console.error(`retcon: warning: ${w}`);
    if (stdout) process.stdout.write(result.jsonl ?? "");
    else console.log(flag("json") ? JSON.stringify(result, null, 2) : result.path);
    return;
  }

  if (cmd === "historic") {
    const file = opt("slices");
    if (!file && process.stdin.isTTY) throw new Error("Supply --slices <file> or pipe `remember slices` JSON on stdin");
    const set = validateHistoricSliceSet(JSON.parse(readFileSync(file ?? 0, "utf8")));
    const mode = (opt("mode") ?? "auto") as HistoricMode;
    if (!["auto", "native", "synthetic"].includes(mode)) throw new Error(`Unknown --mode ${mode} (expected auto|native|synthetic)`);
    const opts = {
      cwd,
      mode,
      maxTokens: opt("max-tokens") ? Number(opt("max-tokens")) : undefined,
      outDir,
      format: (stdout ? "jsonl" : "file") as "jsonl" | "file",
      target: {
        harness: opt("harness") as any,
        provider: opt("provider"),
        model: opt("model"),
        thinking: opt("thinking") as ThinkingLevel | undefined,
        dialect: opt("dialect"),
      },
    };
    const question = opt("question") ?? set.query.goal ?? undefined;
    const id = opt("slice-id");
    const slices = id ? set.slices.filter((s) => s.slice_id === id) : set.slices;
    if (id && !slices.length) throw new Error(`${id} not in HistoricSliceSet`);
    const batch = await compileHistoricSliceSet({ ...set, slices }, opts);
    for (const r of batch.results) for (const w of r.warnings) console.error(`retcon: ${r.sliceId}: warning: ${w}`);
    if (batch.noneFound) console.error("retcon: remember found no relevant slices (none_found)");
    const bySlice = new Map(set.slices.map((s) => [s.slice_id, s]));
    const results = batch.results.map((r) => ({ ...r, ...(question ? { prompt: historicPrompt(bySlice.get(r.sliceId)!, question) } : {}) }));
    // --stdout: one JSON line per slice ({sliceId, ..., jsonl}) so a fan-out runner can stream them.
    if (stdout) for (const r of results) process.stdout.write(JSON.stringify(r) + "\n");
    else console.log(JSON.stringify({ query: batch.query, gate: batch.gate, noneFound: batch.noneFound, results }, null, 2));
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
    const { fork } = writeForkedSession(cwd, join(outDir ?? mkdtempSync(join(tmpdir(), "retcon-")), "sessions"), messages, Date.now() - 3600e3);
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
