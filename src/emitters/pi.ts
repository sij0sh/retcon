// Pi session JSONL: write a source session, backdate timestamps, fork it.
// Zero-dependency reimplementation of the SDK 1.7 SessionManager create/forkFrom file layout
// (header + chained entries in `<timestamp>_<uuid>.jsonl`), so the pi emitter never needs
// `@earendil-works/pi-coding-agent` at module load; files remain byte-compatible with Pi itself.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_THINKING } from "../defaults.ts";
import { RetconError } from "../errors.ts";
import type { ThinkingLevel } from "../manifest.ts";
import type { Msg } from "../prune.ts";
import { buildLaunchSpec, type SessionEmitter } from "./types.ts";

const CURRENT_SESSION_VERSION = 3;

/** Pi's canonical per-cwd session store (`$PI_CODING_AGENT_DIR/sessions/<encoded-cwd>/`). */
function piStoreDir(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const base = env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  const slug = `--${resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return join(base, "sessions", slug);
}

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
    /** Session display name (Pi `session_info` entry), e.g. the checkpoint goal. */
    title?: string;
    /** Fork directory override (defaults to `<sessionDir>/fork`; registration passes the Pi store). */
    forkSessionDir?: string;
  } = {},
) {
  const tProvider = opts.provider ?? DEFAULT_PROVIDER;
  const tModel = opts.model ?? DEFAULT_MODEL;
  const tThinking = opts.thinking ?? DEFAULT_THINKING;
  const pProvider = opts.prefixProvider ?? tProvider;
  const pModel = opts.prefixModel ?? tModel;
  const pThinking = opts.prefixThinking ?? tThinking;

  const cwdAbs = resolve(cwd);
  const sourceDir = join(sessionDir, "source");
  mkdirSync(sourceDir, { recursive: true });

  const ids = new Set<string>();
  const newEntryId = () => {
    for (let i = 0; i < 100; i++) {
      const id = randomUUID().slice(0, 8);
      if (!ids.has(id)) {
        ids.add(id);
        return id;
      }
    }
    return randomUUID();
  };

  const baseTs = new Date().toISOString();
  const sourceId = randomUUID();
  const source = join(sourceDir, `${baseTs.replace(/[:.]/g, "-")}_${sourceId}.jsonl`);
  const entries: Record<string, unknown>[] = [
    { type: "session", version: CURRENT_SESSION_VERSION, id: sourceId, timestamp: baseTs, cwd: cwdAbs },
  ];
  let leafId: string | null = null;
  const append = (entry: Record<string, unknown>) => {
    // Keep SDK field order (type, id, parentId, timestamp, ...payload).
    const { type, ...payload } = entry;
    const id = newEntryId();
    entries.push({ type, id, parentId: leafId, timestamp: new Date().toISOString(), ...payload });
    leafId = id;
  };
  append({ type: "model_change", provider: pProvider, modelId: pModel });
  append({ type: "thinking_level_change", thinkingLevel: pThinking });
  for (const m of messages) append({ type: "message", message: m });
  // Fork boundary: the live session resumes under the target identity.
  if (pProvider !== tProvider || pModel !== tModel) append({ type: "model_change", provider: tProvider, modelId: tModel });
  if (pThinking !== tThinking) append({ type: "thinking_level_change", thinkingLevel: tThinking });
  if (opts.title?.trim()) {
    append({ type: "session_info", name: opts.title.replace(/[\r\n]+/g, " ").trim().slice(0, 120) });
  }

  // Mirrors SessionManager's deferred persistence: no file until a user/assistant message exists.
  const hasConversation = entries.some(
    (e) => e.type === "message" && ["user", "assistant"].includes((e.message as Msg)?.role),
  );
  if (!hasConversation) throw new RetconError("EXECUTION_FAILED", "source session was not persisted");

  // Backdate: leading metadata predates the first message; trailing (fork-boundary) metadata
  // follows the last, monotonic.
  let i = 0;
  let lastMsgTs = startMs;
  let trailing = 0;
  for (const e of entries) {
    let ts: number;
    if (e.type === "message") {
      ts = messages[i++]?.timestamp ?? startMs;
      lastMsgTs = ts;
    } else if (i === 0) ts = startMs - 500;
    else ts = lastMsgTs + 250 * ++trailing;
    e.timestamp = new Date(ts).toISOString();
  }
  writeFileSync(source, entries.map((l) => JSON.stringify(l)).join("\n") + "\n");
  if (!existsSync(source)) throw new RetconError("EXECUTION_FAILED", "source session was not persisted");

  const forkDir = opts.forkSessionDir ?? join(sessionDir, "fork");
  mkdirSync(forkDir, { recursive: true });
  const sessionId = randomUUID();
  const forkTs = new Date().toISOString();
  const fork = join(forkDir, `${forkTs.replace(/[:.]/g, "-")}_${sessionId}.jsonl`);
  const header: Record<string, unknown> = {
    type: "session",
    version: CURRENT_SESSION_VERSION,
    id: sessionId,
    timestamp: forkTs,
    cwd: cwdAbs,
    parentSession: resolve(opts.parentSession ?? source),
  };
  const forkEntries = [header, ...entries.filter((e) => e.type !== "session")];
  writeFileSync(fork, forkEntries.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return { source, fork, sessionId };
}

export const piEmitter: SessionEmitter = {
  harness: "pi",
  emit(messages, ctx) {
    const registered = Boolean(ctx.register);
    const { source, fork, sessionId } = writeForkedSession(ctx.cwd, join(ctx.outDir, "sessions"), messages, ctx.startMs, {
      ...ctx,
      ...(registered ? { forkSessionDir: piStoreDir(ctx.cwd) } : {}),
    });
    return {
      jsonl: readFileSync(fork, "utf8"),
      path: fork,
      source,
      fork,
      sessionId,
      registered,
      launch: buildLaunchSpec("pi", ["--session", fork], resolve(ctx.cwd)),
    };
  },
};
