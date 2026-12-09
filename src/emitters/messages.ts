// Plain OpenAI-style chat `messages[]`, one JSON message per line (also written as messages.jsonl).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalMessage } from "../dialects/index.ts";
import type { SessionEmitter } from "./types.ts";

const text = (content: CanonicalMessage[]) =>
  content.filter((c) => c.type === "text").map((c) => c.text).join("\n");

export function toChatMessages(messages: CanonicalMessage[]): Record<string, unknown>[] {
  return messages.map((m) => {
    if (m.role === "user") return { role: "user", content: text(m.content) };
    if (m.role === "toolResult") return { role: "tool", tool_call_id: m.toolCallId, content: text(m.content) };
    const thinking = m.content.filter((c: CanonicalMessage) => c.type === "thinking").map((c: CanonicalMessage) => c.thinking);
    const calls = m.content.filter((c: CanonicalMessage) => c.type === "toolCall");
    return {
      role: "assistant",
      content: text(m.content) || null,
      ...(thinking.length ? { reasoning_content: thinking.join("\n") } : {}),
      ...(calls.length
        ? {
            tool_calls: calls.map((c: CanonicalMessage) => ({
              id: c.id,
              type: "function",
              function: { name: c.name, arguments: JSON.stringify(c.arguments) },
            })),
          }
        : {}),
    };
  });
}

export const messagesEmitter: SessionEmitter = {
  harness: "messages",
  emit(messages, ctx) {
    const jsonl = toChatMessages(messages).map((m) => JSON.stringify(m)).join("\n") + "\n";
    mkdirSync(ctx.outDir, { recursive: true });
    const path = join(ctx.outDir, "messages.jsonl");
    writeFileSync(path, jsonl);
    return { jsonl, path };
  },
};
