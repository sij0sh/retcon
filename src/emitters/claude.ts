// Zero-dep emitter for Claude Code native JSONL transcripts.
// Tool ids are remapped to `toolu_<hex>`, contiguous toolResults are batched into a single
// user entry (strict alternation), canonical tools map to Read/Bash, and the signed-boundary
// invariants (no thinking blocks, ends on a completed assistant turn) are asserted defensively.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { CanonicalMessage } from "../dialects/index.ts";
import { RetconError } from "../errors.ts";
import { buildLaunchSpec, type EmitContext, type SessionEmitter } from "./types.ts";

const CLAUDE_FORMAT_VERSION = "2.1.0";
const ANTHROPIC_ID = /^[a-zA-Z0-9_-]+$/;

/** Matches Claude Code's per-cwd directory slug under `~/.claude/projects/`. */
export function claudeProjectSlug(cwd: string): string {
  return resolve(cwd).replace(/[^a-zA-Z0-9-]/g, "-");
}

export function claudeStoreDir(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const base = env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude");
  return join(base, "projects", claudeProjectSlug(cwd));
}

const textOf = (content: CanonicalMessage[]): string =>
  content
    .filter((c) => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text as string)
    .join("\n");

function mapToolCall(cwd: string, name: string, args: Record<string, unknown>) {
  if (name === "read") {
    const filePath = resolve(cwd, String(args.path ?? ""));
    return {
      name: "Read",
      input: {
        file_path: filePath,
        ...(typeof args.offset === "number" ? { offset: args.offset } : {}),
        ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
      },
    };
  }
  if (name === "bash") {
    return {
      name: "Bash",
      input: {
        command: String(args.command ?? ""),
        ...(typeof args.timeout === "number" ? { timeout: args.timeout * 1000 } : {}),
      },
    };
  }
  return { name, input: args };
}

export function toClaudeEntries(
  messages: CanonicalMessage[],
  ctx: EmitContext,
  sessionId: string,
): Record<string, unknown>[] {
  const last = messages.at(-1);
  if (!last || last.role !== "assistant" || last.stopReason !== "stop") {
    throw new RetconError("INTEGRITY_ERROR", "claude-code emitter requires history to end on a completed assistant turn");
  }

  const cwd = resolve(ctx.cwd);
  const idMap = new Map<string, string>();
  const mapCallId = (raw: string): string => {
    let mapped = idMap.get(raw);
    if (!mapped) {
      mapped =
        ANTHROPIC_ID.test(raw) && raw.startsWith("toolu_") ? raw : `toolu_${randomBytes(12).toString("hex")}`;
      idMap.set(raw, mapped);
    }
    return mapped;
  };

  const entries: Record<string, unknown>[] = [];
  let parentUuid: string | null = null;
  let promptId: string | undefined;
  const iso = (ts: unknown, fallback: number) =>
    new Date(typeof ts === "number" && Number.isFinite(ts) ? ts : fallback).toISOString();

  const baseEnvelope = (ts: string, withPrompt = false) => {
    if (withPrompt && !promptId) promptId = randomUUID();
    return {
      parentUuid,
      isSidechain: false,
      userType: "external",
      cwd,
      sessionId,
      version: CLAUDE_FORMAT_VERSION,
      ...(ctx.gitBranch ? { gitBranch: ctx.gitBranch } : {}),
      ...(withPrompt ? { promptId } : {}),
      uuid: randomUUID(),
      timestamp: ts,
    };
  };

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];

    if (m.role === "user") {
      promptId = randomUUID();
      const env = baseEnvelope(iso(m.timestamp, ctx.startMs), true);
      entries.push({
        ...env,
        type: "user",
        message: { role: "user", content: textOf(m.content ?? []) },
      });
      parentUuid = env.uuid;
      continue;
    }

    if (m.role === "assistant") {
      const blocks: Record<string, unknown>[] = [];
      for (const c of m.content ?? []) {
        if (c.type === "thinking" || c.type === "redacted_thinking") {
          throw new RetconError("INTEGRITY_ERROR", "claude-code emitter cannot serialize synthetic thinking blocks");
        }
        if (c.type === "text" && c.text) {
          blocks.push({ type: "text", text: c.text });
        } else if (c.type === "toolCall") {
          const mapped = mapToolCall(cwd, c.name, (c.arguments ?? {}) as Record<string, unknown>);
          blocks.push({
            type: "tool_use",
            id: mapCallId(String(c.id)),
            name: mapped.name,
            input: mapped.input,
          });
        }
      }
      const env = baseEnvelope(iso(m.timestamp, ctx.startMs));
      entries.push({
        ...env,
        type: "assistant",
        message: {
          id:
            typeof m.responseId === "string" && m.responseId.startsWith("msg_")
              ? m.responseId
              : `msg_${randomBytes(12).toString("hex")}`,
          type: "message",
          role: "assistant",
          model: ctx.model,
          content: blocks,
          stop_reason: m.stopReason === "toolUse" ? "tool_use" : "end_turn",
          stop_sequence: null,
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
        },
      });
      parentUuid = env.uuid;
      continue;
    }

    if (m.role === "toolResult") {
      // Batch contiguous toolResult turns into one user message.
      const results: Record<string, unknown>[] = [];
      let batchTs = m.timestamp;
      while (i < messages.length && messages[i].role === "toolResult") {
        const tr = messages[i];
        batchTs = tr.timestamp ?? batchTs;
        results.push({
          type: "tool_result",
          tool_use_id: mapCallId(String(tr.toolCallId)),
          content: textOf(tr.content ?? []),
          ...(tr.isError ? { is_error: true } : {}),
        });
        i++;
      }
      i--; // outer loop increments
      const env = baseEnvelope(iso(batchTs, ctx.startMs), true);
      entries.push({
        ...env,
        type: "user",
        message: { role: "user", content: results },
      });
      parentUuid = env.uuid;
    }
  }

  // Optional label entry so `--resume` pickers and T3 Code / Orca importers display the task goal.
  if (ctx.title?.trim()) {
    entries.push({
      type: "custom-title",
      customTitle: ctx.title.trim().slice(0, 120),
      sessionId,
    });
  }

  return entries;
}

export const claudeCodeEmitter: SessionEmitter = {
  harness: "claude-code",
  emit(messages, ctx) {
    const sessionId = randomUUID();
    const entries = toClaudeEntries(messages, ctx, sessionId);
    const jsonl = `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`;
    const registered = Boolean(ctx.register);
    const dir = registered ? claudeStoreDir(ctx.cwd) : ctx.outDir;
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${sessionId}.jsonl`);
    writeFileSync(path, jsonl);

    return {
      jsonl,
      path,
      sessionId,
      registered,
      launch: buildLaunchSpec("claude", ["--resume", registered ? sessionId : path], resolve(ctx.cwd)),
    };
  },
};
