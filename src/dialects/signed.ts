// signed_boundary: Anthropic (thinking `signature`), Gemini (`thoughtSignature`), OpenAI Responses
// (encrypted reasoning). Never fabricate thinking or signatures; synthetic history must end on a
// completed assistant turn so the live run starts with a fresh user turn.
import { RetconError } from "../errors.ts";
import { anthropicIds, openaiIds, shapeMessages } from "./common.ts";
import type { ThinkingPolicy } from "./types.ts";

export const signed: ThinkingPolicy = {
  kind: "signed_boundary",
  name: "signed",
  shape(turns, ctx) {
    const messages = shapeMessages(turns, ctx, {
      thinking: false,
      ...(ctx.api === "anthropic-messages" ? anthropicIds : openaiIds),
    });
    const last = messages.at(-1);
    if (!last || last.role !== "assistant" || last.stopReason !== "stop") {
      throw new RetconError("INTEGRITY_ERROR", "signed_boundary: synthetic history must end on a completed assistant turn");
    }
    return messages;
  },
};
