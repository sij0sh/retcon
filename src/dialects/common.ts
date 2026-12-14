import { randomBytes } from "node:crypto";
import type { ExecutedTurn } from "../executor.ts";
import type { CanonicalMessage, DialectContext } from "./types.ts";

const hex = (n: number) => randomBytes(n).toString("hex");
const tokens = (s: string) => Math.ceil(s.length / 3.6);

export interface ShapeOptions {
  /** Emit `thinking` blocks for turns that carry `think`. */
  thinking: boolean;
  /** `thinkingSignature` on emitted thinking blocks (plaintext dialects only). */
  thinkingSignature?: string;
  responseId: () => string;
  rawStopReason: (toolUse: boolean) => string;
}

/** Shared message builder: synthetic clock, usage and ids; dialects differ only in ShapeOptions. */
export function shapeMessages(turns: ExecutedTurn[], ctx: DialectContext, o: ShapeOptions): CanonicalMessage[] {
  const messages: CanonicalMessage[] = [];
  let clock = ctx.startMs;
  let ctxTok = 2600;

  for (const turn of turns) {
    if ("user" in turn) {
      clock += 25_000;
      messages.push({ role: "user", content: [{ type: "text", text: turn.user }], timestamp: clock });
      ctxTok += tokens(turn.user);
      continue;
    }
    const withThink = o.thinking && !!turn.think;
    const content: CanonicalMessage[] = [];
    if (withThink) {
      content.push({
        type: "thinking",
        thinking: turn.think,
        ...(o.thinkingSignature ? { thinkingSignature: o.thinkingSignature } : {}),
      });
    }
    if (turn.say) content.push({ type: "text", text: turn.say });
    for (const c of turn.calls) content.push({ type: "toolCall", id: c.id, name: c.tool, arguments: c.args });

    const thinkTok = withThink ? tokens(turn.think!) : 0;
    const out =
      thinkTok + tokens(turn.say ?? "") + turn.calls.reduce((n, c) => n + tokens(JSON.stringify(c.args)), 0);
    const dur = 1500 + out * 18;
    const toolUse = turn.calls.length > 0;
    clock += dur;
    messages.push({
      role: "assistant",
      content,
      api: ctx.api,
      provider: ctx.provider,
      model: ctx.model,
      usage: {
        input: Math.round(ctxTok * 0.08),
        output: out,
        cacheRead: Math.round(ctxTok * 0.92),
        cacheWrite: 0,
        reasoning: thinkTok,
        totalTokens: ctxTok + out,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, totalFromProvider: false },
      },
      stopReason: toolUse ? "toolUse" : "stop",
      timestamp: clock,
      responseId: o.responseId(),
      rawStopReason: o.rawStopReason(toolUse),
      durationMs: Math.round(dur),
      thinkingLevel: ctx.thinking,
    });
    ctxTok += out;

    for (const c of turn.calls) {
      clock += c.tool === "bash" ? 900 : 40;
      messages.push({
        role: "toolResult",
        toolCallId: c.id,
        toolName: c.tool,
        content: c.result.content,
        details: c.result.details,
        isError: c.result.isError,
        timestamp: clock,
      });
      ctxTok += tokens(c.result.content.map((x: CanonicalMessage) => x.text ?? "").join(""));
    }
  }
  return messages;
}

const openaiIds = {
  responseId: () => `chatcmpl-${hex(16)}`,
  rawStopReason: (toolUse: boolean) => (toolUse ? "tool_calls" : "stop"),
};

/** True for APIs that accept plaintext `"reasoning_content"` thinking signatures. */
export function isPlaintextApi(api: string): boolean {
  return api === "openai-completions";
}

/** True for APIs whose thinking signatures are opaque/JSON/encrypted (never plaintext `"reasoning_content"`). */
export function isSignedApi(api: string): boolean {
  return Boolean(api) && !isPlaintextApi(api);
}

const anthropicIds = {
  responseId: () => `msg_${hex(12)}`,
  rawStopReason: (toolUse: boolean) => (toolUse ? "tool_use" : "end_turn"),
};

/** Response-id / raw-stop-reason stamps for an api (cosmetic metadata; Pi keys off canonical `stopReason`). */
export function wireFor(api: string): { responseId: () => string; rawStopReason: (toolUse: boolean) => string } {
  return /anthropic|bedrock/i.test(api) ? anthropicIds : openaiIds;
}
