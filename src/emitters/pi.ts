// Pi session JSONL: write a source session via SessionManager, backdate timestamps, fork it.
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_THINKING } from "../defaults.ts";
import type { ThinkingLevel } from "../manifest.ts";
import type { Msg } from "../prune.ts";
import type { SessionEmitter } from "./types.ts";

export function writeForkedSession(
  cwd: string,
  sessionDir: string,
  messages: Msg[],
  startMs: number,
  opts: {
    provider?: string;
    model?: string;
    thinking?: ThinkingLevel;
    /** Identity the synthetic prefix ran under; differing values get switched back at the fork boundary. */
    prefixProvider?: string;
    prefixModel?: string;
    prefixThinking?: ThinkingLevel;
    parentSession?: string;
  } = {},
) {
  mkdirSync(sessionDir, { recursive: true });
  const tProvider = opts.provider ?? DEFAULT_PROVIDER;
  const tModel = opts.model ?? DEFAULT_MODEL;
  const tThinking = opts.thinking ?? DEFAULT_THINKING;
  const pProvider = opts.prefixProvider ?? tProvider;
  const pModel = opts.prefixModel ?? tModel;
  const pThinking = opts.prefixThinking ?? tThinking;
  const src = SessionManager.create(cwd, join(sessionDir, "source"));
  src.appendModelChange(pProvider, pModel);
  src.appendThinkingLevelChange(pThinking as any);
  for (const m of messages) src.appendMessage(m as any);
  // Fork boundary: the live session resumes under the target identity.
  if (pProvider !== tProvider || pModel !== tModel) src.appendModelChange(tProvider, tModel);
  if (pThinking !== tThinking) src.appendThinkingLevelChange(tThinking as any);
  const source = src.getSessionFile()!;
  if (!existsSync(source)) throw new Error("source session was not persisted");

  const lines = readFileSync(source, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  // Leading metadata predates the first message; trailing (fork-boundary) metadata follows the last, monotonic.
  let i = 0;
  let lastMsgTs = startMs;
  let trailing = 0;
  for (const e of lines) {
    let ts: number;
    if (e.type === "message") {
      ts = messages[i++]?.timestamp ?? startMs;
      lastMsgTs = ts;
    } else if (i === 0) ts = startMs - 500;
    else ts = lastMsgTs + 250 * ++trailing;
    e.timestamp = new Date(ts).toISOString();
  }
  writeFileSync(source, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

  const manager = SessionManager.forkFrom(source, cwd, join(sessionDir, "fork"));
  const fork = manager.getSessionFile()!;
  if (opts.parentSession) {
    // forkFrom always points at the synthetic source; relink to the real parent for lineage walks.
    const [head, ...rest] = readFileSync(fork, "utf8").split("\n");
    writeFileSync(fork, [JSON.stringify({ ...JSON.parse(head), parentSession: resolve(opts.parentSession) }), ...rest].join("\n"));
  }
  return { source, fork };
}

export const piEmitter: SessionEmitter = {
  harness: "pi",
  emit(messages, ctx) {
    const { source, fork } = writeForkedSession(ctx.cwd, join(ctx.outDir, "sessions"), messages, ctx.startMs, ctx);
    return { jsonl: readFileSync(fork, "utf8"), path: fork, source, fork };
  },
};
