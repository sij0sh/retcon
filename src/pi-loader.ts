// Pi session loading, extracted from prune.ts so `session.ts`/`splice.ts` never need the Pi SDK at
// module load. Zero-dependency reimplementation of the SDK 1.7 read path (`parseSessionEntries` +
// `migrateSessionEntries` + `buildSessionContext` + `convertToLlm`, see pi-coding-agent's
// core/session-manager.js & core/messages.js): branch walk by parentId, latest-compaction view
// (summary + kept entries), context edits, and LLM-role conversion. Keeps the synchronous exports.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { RetconError } from "./errors.ts";

export type Msg = Record<string, any>;

const CURRENT_SESSION_VERSION = 3;
const COMPACTION_SUMMARY_PREFIX = `The conversation history before this point was compacted into the following summary:\n\n<summary>\n`;
const COMPACTION_SUMMARY_SUFFIX = `\n</summary>`;
const BRANCH_SUMMARY_PREFIX = `The following is a summary of a branch that this conversation came back from:\n\n<summary>\n`;
const BRANCH_SUMMARY_SUFFIX = `</summary>`;

function generateId(byId: Set<string>): string {
  for (let i = 0; i < 100; i++) {
    const id = randomUUID().slice(0, 8);
    if (!byId.has(id)) return id;
  }
  return randomUUID();
}

/** Migrate v1 → v2: add id/parentId tree structure. Mutates in place. */
function migrateV1ToV2(entries: any[]): void {
  const ids = new Set<string>();
  let prevId: string | null = null;
  for (const entry of entries) {
    if (entry.type === "session") {
      entry.version = 2;
      continue;
    }
    entry.id = generateId(ids);
    ids.add(entry.id);
    entry.parentId = prevId;
    prevId = entry.id;
    if (entry.type === "compaction" && typeof entry.firstKeptEntryIndex === "number") {
      const targetEntry = entries[entry.firstKeptEntryIndex];
      if (targetEntry && targetEntry.type !== "session") entry.firstKeptEntryId = targetEntry.id;
      delete entry.firstKeptEntryIndex;
    }
  }
}

/** Migrate v2 → v3: rename hookMessage role to custom. Mutates in place. */
function migrateV2ToV3(entries: any[]): void {
  for (const entry of entries) {
    if (entry.type === "session") {
      entry.version = 3;
      continue;
    }
    if (entry.type === "message" && entry.message?.role === "hookMessage") entry.message.role = "custom";
  }
}

/** Run all necessary migrations to bring entries to current version. Mutates in place. */
function migrateSessionEntries(entries: any[]): void {
  const header = entries.find((e) => e.type === "session");
  const version = header?.version ?? 1;
  if (version >= CURRENT_SESSION_VERSION) return;
  if (version < 2) migrateV1ToV2(entries);
  if (version < 3) migrateV2ToV3(entries);
}

/** Parse JSONL lines, skipping malformed ones (mirrors the SDK's `parseSessionEntries`). */
function parseSessionEntries(content: string): any[] {
  const entries: any[] = [];
  for (const line of content.trim().split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === "object") entries.push(entry);
    } catch {
      // Skip malformed lines.
    }
  }
  return entries;
}

/** Pi session body entries (header dropped), migrated to the current SDK version. */
function readPiEntries(sessionFile: string): any[] {
  const entries = parseSessionEntries(readFileSync(sessionFile, "utf8"));
  migrateSessionEntries(entries);
  return entries.filter((e) => e.type !== "session" && e.id);
}

/** Path from root to `leafId` (default: the file's last entry) by walking parentId. */
function buildSessionPath(entries: any[], leafId?: string): any[] {
  const index = new Map(entries.map((e) => [e.id as string, e]));
  let leaf: any;
  if (leafId) leaf = index.get(leafId);
  leaf ??= entries[entries.length - 1];
  if (!leaf) return [];
  const path: any[] = [];
  let current: any = leaf;
  while (current) {
    path.push(current);
    current = current.parentId ? index.get(current.parentId) : undefined;
  }
  path.reverse();
  return path;
}

/** Compaction-aware entry list: latest compaction on the path, then kept entries, then newer entries. */
function buildContextEntries(entries: any[], leafId?: string): any[] {
  const path = buildSessionPath(entries, leafId);
  let compaction: any;
  for (const entry of path) {
    if (entry.type === "compaction") compaction = entry;
  }
  if (!compaction) return path;
  const compactionIdx = path.findIndex((entry) => entry.id === compaction.id);
  if (compactionIdx < 0) return path;
  const contextEntries: any[] = [compaction];
  let foundFirstKept = false;
  for (let i = 0; i < compactionIdx; i++) {
    const entry = path[i];
    if (entry.id === compaction.firstKeptEntryId) foundFirstKept = true;
    if (foundFirstKept && !(entry.type === "message" && entry.message?.role === "system")) {
      contextEntries.push(entry);
    }
  }
  for (let i = compactionIdx + 1; i < path.length; i++) contextEntries.push(path[i]);
  return contextEntries;
}

const tsMs = (timestamp: unknown): number => new Date(String(timestamp)).getTime();

/** Project one selected session entry into LLM/runtime messages. */
function sessionEntryToContextMessages(entry: any): Msg[] {
  if (entry.type === "message") {
    const message = entry.message;
    if (!message || typeof message !== "object") return [];
    if (message.role === "system" && message.content == null) return [{ ...message, content: "" }];
    if (
      (message.role === "user" || message.role === "assistant" || message.role === "toolResult") &&
      message.content == null
    ) {
      return [{ ...message, content: [] }];
    }
    return [message];
  }
  if (entry.type === "custom_message") {
    return [
      {
        role: "custom",
        customType: entry.customType,
        content: entry.content ?? [],
        display: entry.display,
        details: entry.details,
        timestamp: tsMs(entry.timestamp),
      },
    ];
  }
  if (entry.type === "branch_summary" && entry.summary) {
    return [{ role: "branchSummary", summary: entry.summary, fromId: entry.fromId, timestamp: tsMs(entry.timestamp) }];
  }
  if (entry.type === "compaction") {
    const summary: Msg = {
      role: "compactionSummary",
      summary: entry.summary,
      tokensBefore: entry.tokensBefore,
      timestamp: tsMs(entry.timestamp),
    };
    return entry.systemMessage ? [entry.systemMessage, summary] : [summary];
  }
  return [];
}

/** Apply a context_edit replacement to projected messages, when present. */
function projectContextEntry(entry: any, edit: any): Msg[] {
  const messages = sessionEntryToContextMessages(entry);
  if (!edit) return messages;
  const replacement = edit.replacement;
  if (replacement === null) return [];
  return messages.map((message: Msg) => {
    if (
      message.role !== "user" &&
      message.role !== "assistant" &&
      message.role !== "toolResult" &&
      message.role !== "custom"
    ) {
      return message;
    }
    const content =
      (message.role === "assistant" || message.role === "toolResult") && typeof replacement.content === "string"
        ? [{ type: "text", text: replacement.content }]
        : replacement.content;
    return { ...message, content };
  });
}

function bashTruncationNote(msg: Msg): string {
  if (msg.fullOutputPath) return `Output truncated. Full output: ${msg.fullOutputPath}`;
  if (msg.fullOutputError) return `Output truncated. Could not save the full output: ${msg.fullOutputError}`;
  return "Output truncated.";
}

function bashExecutionToText(msg: Msg): string {
  let text = `Ran \`${msg.command}\`\n`;
  text += msg.output ? `\`\`\`\n${msg.output}\n\`\`\`` : "(no output)";
  if (msg.cancelled) text += "\n\n(command cancelled)";
  else if (msg.exitCode !== null && msg.exitCode !== undefined && msg.exitCode !== 0) {
    text += `\n\nCommand exited with code ${msg.exitCode}`;
  }
  if (msg.truncated) text += `\n\n[${bashTruncationNote(msg)}]`;
  return text;
}

/** Convert AgentMessages (compaction/branch summaries, custom, bash executions) to LLM roles. */
function convertToLlm(messages: Msg[]): Msg[] {
  const out: Msg[] = [];
  for (const m of messages) {
    switch (m.role) {
      case "bashExecution":
        if (m.excludeFromContext) break;
        out.push({
          role: "user",
          content: [{ type: "text", text: bashExecutionToText(m) }],
          timestamp: m.timestamp,
        });
        break;
      case "custom": {
        const content = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
        out.push({ role: "user", content, timestamp: m.timestamp });
        break;
      }
      case "branchSummary":
        out.push({
          role: "user",
          content: [{ type: "text", text: BRANCH_SUMMARY_PREFIX + m.summary + BRANCH_SUMMARY_SUFFIX }],
          timestamp: m.timestamp,
        });
        break;
      case "compactionSummary":
        out.push({
          role: "user",
          content: [{ type: "text", text: COMPACTION_SUMMARY_PREFIX + m.summary + COMPACTION_SUMMARY_SUFFIX }],
          timestamp: m.timestamp,
        });
        break;
      case "system":
      case "user":
      case "assistant":
      case "toolResult":
        out.push(m);
        break;
      default:
        break;
    }
  }
  return out;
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
 * Pi's model context at `entryId` (default: the file's last entry, i.e. the active leaf):
 * walks parentId to root (abandoned `/tree` branches excluded); the latest compaction on the
 * path becomes its summary + kept entries. Converted to LLM roles (summaries → user text).
 */
export function loadPiContext(sessionFile: string, entryId?: string): Msg[] {
  const body = readPiEntries(sessionFile);
  if (entryId !== undefined && !body.some((e) => e.id === entryId)) {
    throw new RetconError("INVALID_INPUT", `entry ${entryId} not found in ${sessionFile}`);
  }
  const contextEntries = buildContextEntries(body, entryId);
  const edits = new Map<string, any>();
  for (const entry of contextEntries) {
    if (entry.type === "context_edit") edits.set(entry.targetId, entry);
  }
  const projected = contextEntries.flatMap((sourceEntry, index) =>
    sourceEntry.type === "compaction" && index > 0 ? [] : projectContextEntry(sourceEntry, edits.get(sourceEntry.id)),
  );
  return convertToLlm(projected).map((m) =>
    typeof m.timestamp === "number" || m.timestamp === undefined
      ? m
      : { ...m, timestamp: Date.parse(String(m.timestamp)) },
  );
}

/** Active-branch messages of a Pi JSONL session file (branch- and compaction-safe). */
export const loadPiMessages = (sessionFile: string): Msg[] => loadPiContext(sessionFile);
