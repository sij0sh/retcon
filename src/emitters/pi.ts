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
  opts: { provider?: string; model?: string; thinking?: ThinkingLevel; parentSession?: string } = {},
) {
  mkdirSync(sessionDir, { recursive: true });
  const src = SessionManager.create(cwd, join(sessionDir, "source"));
  src.appendModelChange(opts.provider ?? DEFAULT_PROVIDER, opts.model ?? DEFAULT_MODEL);
  src.appendThinkingLevelChange((opts.thinking ?? DEFAULT_THINKING) as any);
  for (const m of messages) src.appendMessage(m as any);
  const source = src.getSessionFile()!;
  if (!existsSync(source)) throw new Error("source session was not persisted");

  const lines = readFileSync(source, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  let i = 0;
  for (const e of lines) {
    e.timestamp = new Date(
      e.type === "message" ? (messages[i++]?.timestamp ?? startMs) : startMs - 500,
    ).toISOString();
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
