import { buildSessionContext, convertToLlm, createCodingTools, migrateSessionEntries, parseSessionEntries } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { normalize } from "node:path";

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

/** Re-execute every kept read against the current worktree; replaces toolResult content wholesale. */
export async function refreshReads(
  cwd: string,
  msgs: Msg[],
): Promise<{ messages: Msg[]; changed: string[] }> {
  const tools = Object.fromEntries(createCodingTools(cwd).map((t) => [t.name, t]));
  const reads = new Map(pairs(msgs).filter((p) => p.name === "read" && !p.isError).map((p) => [p.id, p]));
  const changed: string[] = [];
  const out: Msg[] = [];

  for (const m of msgs) {
    const p = m.role === "toolResult" ? reads.get(m.toolCallId) : undefined;
    if (!p) {
      out.push(m);
      continue;
    }
    const r = await (tools.read as any).execute(p.id, p.args, new AbortController().signal, () => {});
    if (JSON.stringify(r.content) !== JSON.stringify(m.content)) {
      changed.push(norm(p.args.path));
    }
    out.push({ ...m, content: r.content, details: r.details });
  }
  return { messages: out, changed };
}

/** Pi session body entries (header dropped), migrated to the current SDK version. */
function readPiEntries(sessionFile: string): any[] {
  const entries = parseSessionEntries(readFileSync(sessionFile, "utf8")) as any[];
  migrateSessionEntries(entries);
  return entries.filter((e) => e.type !== "session" && e.id);
}

/** True when `entryId` exists and its parentId chain reaches a root inside this file (no dangling parent, no cycle). */
export function piAncestryComplete(sessionFile: string, entryId: string): boolean {
  const byId = new Map(readPiEntries(sessionFile).map((e) => [e.id as string, e]));
  const seen = new Set<string>();
  for (let id: string | null | undefined = entryId; id; id = byId.get(id)?.parentId) {
    if (seen.has(id) || !byId.has(id)) return false;
    seen.add(id);
  }
  return true;
}

/**
 * Pi's model context at `entryId` (default: the file's last entry, i.e. the active leaf) via the Pi SDK:
 * walks parentId to root (abandoned `/tree` branches excluded); the latest compaction on the path becomes
 * its summary + kept entries. Converted to LLM roles (summaries → user text).
 */
export function loadPiContext(sessionFile: string, entryId?: string): Msg[] {
  const body = readPiEntries(sessionFile);
  // buildSessionContext silently falls back to the file's last entry for an unknown id.
  if (entryId !== undefined && !body.some((e) => e.id === entryId)) throw new Error(`entry ${entryId} not found in ${sessionFile}`);
  const { messages } = buildSessionContext(body, entryId);
  return (convertToLlm(messages as any) as Msg[]).map((m) =>
    typeof m.timestamp === "number" || m.timestamp === undefined ? m : { ...m, timestamp: Date.parse(String(m.timestamp)) },
  );
}

/** Active-branch messages of a Pi JSONL session file (branch- and compaction-safe). */
export const loadPiMessages = (sessionFile: string): Msg[] => loadPiContext(sessionFile);
