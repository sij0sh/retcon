import { readFileSync } from "node:fs";
import { normalize } from "node:path";
import { RetconError } from "./errors.ts";
import { resolveContainedPath } from "./manifest.ts";

// Pi session loading lives in pi-loader.ts (zero-dep, sync); re-exported here for back-compat.
export { loadPiContext, loadPiMessages, piAncestryComplete } from "./pi-loader.ts";

export type Msg = Record<string, any>;

export interface Pair {
  id: string;
  turn: number;
  name: string;
  args: any;
  result?: Msg;
  isError: boolean;
}

const norm = (p: string) => normalize(String(p)).replace(/^\.\//, "");
const isFullRead = (p: Pair) =>
  p.name === "read" && p.args?.offset === undefined && p.args?.limit === undefined;

export const approxTokens = (msgs: Msg[]) =>
  Math.round(JSON.stringify(msgs.map((m) => m.content)).length / 3.6);

/** Index every (toolCall, toolResult) pair in order. */
export function pairs(msgs: Msg[]): Pair[] {
  const res = new Map(
    msgs.filter((m) => m.role === "toolResult").map((m) => [m.toolCallId, m]),
  );
  const out: Pair[] = [];
  msgs.forEach((m, i) => {
    if (m.role !== "assistant") return;
    for (const c of m.content ?? []) {
      if (c.type !== "toolCall") continue;
      const r = res.get(c.id);
      out.push({ id: c.id, turn: i, name: c.name, args: c.arguments, result: r, isError: !!r?.isError });
    }
  });
  return out;
}

/** Remove whole (toolCall, toolResult) pairs. Never edits inside a toolResult. */
export function dropPairs(msgs: Msg[], ids: Set<string>): Msg[] {
  const out: Msg[] = [];
  for (const m of msgs) {
    if (m.role === "toolResult") {
      if (!ids.has(m.toolCallId)) out.push(m);
      continue;
    }
    if (m.role !== "assistant") {
      out.push(m);
      continue;
    }
    const content = (m.content ?? []).filter(
      (c: Msg) => !(c.type === "toolCall" && ids.has(c.id)),
    );
    const calls = content.filter((c: Msg) => c.type === "toolCall").length;
    if (!calls && !content.some((c: Msg) => c.type === "text" && c.text)) continue;
    out.push({ ...m, content, ...(calls ? {} : { stopReason: "stop", rawStopReason: "stop" }) });
  }
  return out;
}

/** Drop reads covered by a later full read of the same path. Never drops edit/write pairs. */
export function supersededIds(msgs: Msg[]): Set<string> {
  const ps = pairs(msgs);
  const lastFull = new Map<string, number>();
  ps.forEach((p, i) => {
    if (isFullRead(p) && !p.isError) lastFull.set(norm(p.args.path), i);
  });
  const drop = new Set<string>();
  ps.forEach((p, i) => {
    if (p.name !== "read" || p.isError) return;
    const last = lastFull.get(norm(p.args.path));
    if (last !== undefined && i < last) drop.add(p.id);
  });
  return drop;
}

/** Drop errored read/bash pairs followed within `window` calls by a successful same-intent call. */
export function errorRetryIds(msgs: Msg[], window = 3): Set<string> {
  const ps = pairs(msgs);
  const key = (p: Pair) =>
    p.name === "read"
      ? `read:${norm(p.args.path).split("/").pop()}`
      : p.name === "bash"
        ? `bash:${String(p.args.command ?? "").trim().split(/\s+/)[0]}`
        : undefined;
  const drop = new Set<string>();
  ps.forEach((p, i) => {
    const k = key(p);
    if (!p.isError || !k) return;
    if (ps.slice(i + 1, i + 1 + window).some((q) => !q.isError && key(q) === k)) drop.add(p.id);
  });
  return drop;
}

/** Drop read/search pairs touching only paths not in `keepPaths` (writes always kept). */
export function uncitedIds(msgs: Msg[], keepPaths: string[]): Set<string> {
  const keep = new Set(keepPaths.map(norm));
  const drop = new Set<string>();
  for (const p of pairs(msgs)) {
    if (p.name === "read" && !keep.has(norm(p.args.path))) drop.add(p.id);
    if (["ls", "find", "grep"].includes(p.name) && p.args?.path && !keep.has(norm(p.args.path))) {
      drop.add(p.id);
    }
  }
  return drop;
}

/**
 * Re-execute kept `read` pairs against the current worktree, skipping any read that precedes
 * a later `edit`/`write` to the same path (preventing time-travel leaks).
 */
export async function refreshReads(
  cwd: string,
  msgs: Msg[],
  opts: { signal?: AbortSignal; commandTimeoutMs?: number } = {},
): Promise<{ messages: Msg[]; changed: string[] }> {
  const timeoutMs = opts.commandTimeoutMs ?? 60_000;
  const ps = pairs(msgs);
  const refreshable = new Map<string, Pair>();
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    if (p.name !== "read" || p.isError || !p.args?.path) continue;
    const target = norm(p.args.path);
    const editedLater = ps
      .slice(i + 1)
      .some((q) => (q.name === "edit" || q.name === "write") && q.args?.path && norm(q.args.path) === target);
    if (!editedLater) refreshable.set(p.id, p);
  }
  if (!refreshable.size) return { messages: msgs, changed: [] };

  // Pi's read tool when the SDK is installed (exact windowing/truncation text); the SDK is loaded
  // lazily here so importing prune.ts never pulls `@earendil-works/pi-coding-agent` at module load.
  let readTool: any;
  try {
    const sdk = await import("@earendil-works/pi-coding-agent");
    readTool = Object.fromEntries(sdk.createCodingTools(cwd).map((t) => [t.name, t])).read;
  } catch {
    readTool = undefined;
  }
  const readLocal = (p: Pair): string => {
    const { full } = resolveContainedPath(cwd, p.args.path);
    const lines = readFileSync(full, "utf8").split("\n");
    const start = Math.max(0, Math.floor(p.args.offset ?? 1) - 1);
    const end = p.args.limit === undefined ? lines.length : Math.min(lines.length, start + Math.floor(p.args.limit));
    const window = lines.slice(start, end).join("\n");
    const remaining = lines.length - end;
    return remaining > 0 ? `${window}\n\n[${remaining} more lines in file. Use offset=${end + 1} to continue.]` : window;
  };
  const changed: string[] = [];
  const out: Msg[] = [];

  for (const m of msgs) {
    if (opts.signal?.aborted) {
      throw new RetconError("ABORTED", "refreshReads aborted", { cause: opts.signal.reason });
    }
    const p = m.role === "toolResult" ? refreshable.get(m.toolCallId) : undefined;
    if (!p) {
      out.push(m);
      continue;
    }
    resolveContainedPath(cwd, p.args.path);
    const timer = AbortSignal.timeout(timeoutMs);
    const callSignal = opts.signal ? AbortSignal.any([opts.signal, timer]) : timer;
    try {
      const r = readTool
        ? await readTool.execute(p.id, p.args, callSignal, () => {})
        : { content: [{ type: "text", text: readLocal(p) }], details: undefined };
      if (opts.signal?.aborted) {
        throw new RetconError("ABORTED", "refreshReads aborted", { cause: opts.signal.reason });
      }
      if (callSignal.aborted) {
        throw new RetconError("TIMEOUT", `refreshReads timed out after ${timeoutMs}ms`, { cause: callSignal.reason });
      }
      if (JSON.stringify(r.content) !== JSON.stringify(m.content)) {
        changed.push(norm(p.args.path));
      }
      out.push({ ...m, content: r.content, details: r.details });
    } catch (e) {
      if (e instanceof RetconError) throw e;
      if (opts.signal?.aborted) {
        throw new RetconError("ABORTED", "refreshReads aborted", { cause: opts.signal.reason });
      }
      if (callSignal.aborted) {
        throw new RetconError("TIMEOUT", `refreshReads timed out after ${timeoutMs}ms`, { cause: callSignal.reason });
      }
      out.push(m);
    }
  }
  return { messages: out, changed };
}

