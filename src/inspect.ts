// Multi-harness session JSONL format detector and integrity inspector.
// Sniffs the format (`pi` | `claude-code` | `messages`) from the entries and runs
// harness-appropriate checks, preserving the existing Pi report shape.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { RetconError } from "./errors.ts";
import { loadPiMessages } from "./pi-loader.ts";
import { approxTokens, type Msg } from "./prune.ts";
import {
  editedPaths,
  lastThought,
  pairIntegrity,
  signatureIntegrity,
  type PairIntegrity,
  type SignatureIssue,
} from "./splice.ts";

export type SessionFormat = "pi" | "claude-code" | "messages";

export interface InspectReport {
  file: string;
  format: SessionFormat;
  sessionId?: string;
  messageCount: number;
  approxTokens: number;
  editedPaths: string[];
  hasLastThought: boolean;
  pairIntegrity: PairIntegrity;
  /** Pi only: signed-api thinking-signature mismatches. */
  signatureIntegrity?: SignatureIssue[];
  /** Claude Code only: parent-chain gaps, alternation breaks, bad tool ids, unsigned thinking. */
  claudeIntegrity?: {
    parentChainIssues: string[];
    alternationIssues: string[];
    invalidToolIds: string[];
    unsignedThinking: number[];
    endsOnStop: boolean;
  };
  ok: boolean;
}

const ANTHROPIC_ID = /^[a-zA-Z0-9_-]+$/;
const CLAUDE_TYPES = new Set(["user", "assistant", "system", "summary", "custom-title", "progress", "file-history-snapshot"]);
const CHAT_ROLES = new Set(["system", "user", "assistant", "tool"]);

function parseJsonl(filePath: string): Msg[] {
  const raw = readFileSync(filePath, "utf8");
  const lines = raw.split("\n").filter((l) => l.trim().length > 0);
  if (!lines.length) throw new RetconError("INVALID_INPUT", `${filePath}: empty JSONL file`);
  return lines.map((line, i) => {
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("expected JSON object");
      }
      return parsed as Msg;
    } catch (err) {
      throw new RetconError("INVALID_INPUT", `${filePath}:${i + 1}: invalid JSONL (${err instanceof Error ? err.message : String(err)})`, {
        cause: err,
      });
    }
  });
}

/** Detect session JSONL format from its leading entries (zero external dependencies). */
export function detectSessionFormat(entries: readonly Msg[]): SessionFormat {
  const first = entries[0];
  if (!first) throw new RetconError("INVALID_INPUT", "empty session file");
  if (first.type === "session") return "pi";

  // Claude Code transcripts carry `sessionId` and/or `parentUuid` envelopes on message entries.
  const probe = entries.slice(0, 10);
  if (
    probe.some(
      (e) =>
        typeof e.sessionId === "string" &&
        (e.parentUuid !== undefined || (typeof e.type === "string" && CLAUDE_TYPES.has(e.type))),
    )
  ) {
    return "claude-code";
  }

  if (typeof first.role === "string" && CHAT_ROLES.has(first.role)) return "messages";

  throw new RetconError(
    "INVALID_INPUT",
    `unrecognized session JSONL format (first line keys: ${Object.keys(first).slice(0, 8).join(", ")})`,
  );
}

function inspectClaude(file: string, entries: Msg[]): InspectReport {
  const allByUuid = new Map<string, Msg>();
  const parentChainIssues: string[] = [];
  const msgEntries: Msg[] = [];
  let sessionId: string | undefined;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!sessionId && typeof e.sessionId === "string") sessionId = e.sessionId;
    if (typeof e.uuid === "string" && e.uuid) {
      if (allByUuid.has(e.uuid)) parentChainIssues.push(`line ${i + 1}: duplicate uuid ${e.uuid}`);
      allByUuid.set(e.uuid, e);
    }
    if ((e.type === "user" || e.type === "assistant") && e.message && typeof e.message === "object") {
      msgEntries.push(e);
    }
  }

  // 1. Validate parentUuid references and cycle freedom.
  const roots: string[] = [];
  for (const [uuid, e] of allByUuid) {
    const parent = e.parentUuid;
    if (parent === null || parent === undefined) {
      roots.push(uuid);
      continue;
    }
    if (typeof parent !== "string" || !allByUuid.has(parent)) {
      parentChainIssues.push(`uuid ${uuid}: dangling parentUuid ${String(parent)}`);
      continue;
    }
    const seen = new Set<string>([uuid]);
    let cur: string | null | undefined = parent;
    while (cur) {
      if (seen.has(cur)) {
        parentChainIssues.push(`uuid ${uuid}: cycle detected at ${cur}`);
        break;
      }
      seen.add(cur);
      cur = allByUuid.get(cur)?.parentUuid;
    }
  }
  if (allByUuid.size > 0 && roots.length === 0) {
    parentChainIssues.push("no root entry with parentUuid=null");
  }

  // 2. Alternation, tool pairing, tool id regex, signed-thinking checks, and edited paths.
  const alternationIssues: string[] = [];
  const called = new Set<string>();
  const answered = new Set<string>();
  const orphanedResults: string[] = [];
  const invalidToolIds: string[] = [];
  const unsignedThinking: number[] = [];
  const edits = new Set<string>();
  let hasLastThought = false;
  let prevRole: string | undefined;

  msgEntries.forEach((entry, idx) => {
    const msg = entry.message as Msg;
    const role = String(msg.role ?? entry.type);
    if (role === "user" && prevRole === "user") {
      alternationIssues.push(
        `msg[${idx}]: consecutive user turns (tool_result blocks must be batched into one user entry)`,
      );
    }
    prevRole = role;

    const blocks = Array.isArray(msg.content) ? msg.content : [];
    if (role === "assistant") {
      for (const b of blocks) {
        if (!b || typeof b !== "object") continue;
        if (b.type === "thinking") {
          if (b.thinking) hasLastThought = true;
          if (typeof b.signature !== "string" || !b.signature.trim()) unsignedThinking.push(idx);
        } else if (b.type === "tool_use") {
          const id = String(b.id ?? "");
          if (!ANTHROPIC_ID.test(id)) invalidToolIds.push(id || `<empty@${idx}>`);
          if (id) called.add(id);
          if (["Edit", "Write", "MultiEdit"].includes(String(b.name)) && typeof b.input?.file_path === "string") {
            edits.add(b.input.file_path);
          }
        }
      }
    } else if (role === "user") {
      for (const b of blocks) {
        if (!b || typeof b !== "object" || b.type !== "tool_result") continue;
        const id = String(b.tool_use_id ?? "");
        if (!ANTHROPIC_ID.test(id)) invalidToolIds.push(id || `<empty@${idx}>`);
        if (!called.has(id)) orphanedResults.push(id);
        answered.add(id);
      }
    }
  });

  const danglingCalls = [...called].filter((id) => !answered.has(id));
  const lastMsg = msgEntries.at(-1)?.message as Msg | undefined;
  const endsOnStop = Boolean(lastMsg && lastMsg.role === "assistant" && lastMsg.stop_reason === "end_turn");

  const ok =
    parentChainIssues.length === 0 &&
    alternationIssues.length === 0 &&
    orphanedResults.length === 0 &&
    danglingCalls.length === 0 &&
    invalidToolIds.length === 0 &&
    unsignedThinking.length === 0 &&
    endsOnStop;

  return {
    file,
    format: "claude-code",
    ...(sessionId ? { sessionId } : {}),
    messageCount: msgEntries.length,
    approxTokens: approxTokens(msgEntries.map((e) => e.message as Msg)),
    editedPaths: [...edits],
    hasLastThought,
    pairIntegrity: { orphanedResults, danglingCalls },
    claudeIntegrity: { parentChainIssues, alternationIssues, invalidToolIds, unsignedThinking, endsOnStop },
    ok,
  };
}

function inspectMessages(file: string, entries: Msg[]): InspectReport {
  const called = new Set<string>();
  const answered = new Set<string>();
  const orphanedResults: string[] = [];
  let hasLastThought = false;

  for (const m of entries) {
    if (m.role === "assistant") {
      if (typeof m.reasoning_content === "string" && m.reasoning_content.trim()) hasLastThought = true;
      for (const tc of m.tool_calls ?? []) {
        if (typeof tc?.id === "string") called.add(tc.id);
      }
    } else if (m.role === "tool") {
      const id = String(m.tool_call_id ?? "");
      if (!called.has(id)) orphanedResults.push(id);
      answered.add(id);
    }
  }
  const danglingCalls = [...called].filter((id) => !answered.has(id));

  return {
    file,
    format: "messages",
    messageCount: entries.length,
    approxTokens: Math.round(JSON.stringify(entries).length / 3.6),
    editedPaths: [],
    hasLastThought,
    pairIntegrity: { orphanedResults, danglingCalls },
    ok: orphanedResults.length === 0 && danglingCalls.length === 0,
  };
}

export function inspectSession(filePath: string): InspectReport {
  const file = resolve(filePath);
  const entries = parseJsonl(file);
  const format = detectSessionFormat(entries);

  if (format === "claude-code") return inspectClaude(file, entries);
  if (format === "messages") return inspectMessages(file, entries);

  const msgs = loadPiMessages(file);
  const pairsStatus = pairIntegrity(msgs);
  const sigStatus = signatureIntegrity(msgs);
  const sessionId = typeof entries[0]?.id === "string" ? entries[0].id : undefined;
  return {
    file,
    format: "pi",
    ...(sessionId ? { sessionId } : {}),
    messageCount: msgs.length,
    approxTokens: approxTokens(msgs),
    editedPaths: editedPaths(msgs),
    hasLastThought: Boolean(lastThought(msgs)),
    pairIntegrity: pairsStatus,
    signatureIntegrity: sigStatus,
    ok: pairsStatus.orphanedResults.length === 0 && pairsStatus.danglingCalls.length === 0 && sigStatus.length === 0,
  };
}
