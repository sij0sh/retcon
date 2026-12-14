// plaintext_inject: DeepSeek V4.x, Kimi, Qwen, and other OpenAI-compat `reasoning_content` endpoints.
// Brief factual thinking blocks are injected; stripping them caused confabulated intent on DeepSeek.
import { RetconError } from "../errors.ts";
import { isSignedApi, shapeMessages, wireFor } from "./common.ts";
import type { ThinkingPolicy } from "./types.ts";

export const plaintext: ThinkingPolicy = {
  kind: "plaintext_inject",
  name: "plaintext",
  shape(turns, ctx) {
    if (ctx.thinking !== "off" && isSignedApi(ctx.api)) {
      throw new RetconError("DIALECT_INCOMPATIBLE", `plaintext_inject dialect cannot emit reasoning_content on signed api ${ctx.api}`);
    }
    return shapeMessages(turns, ctx, {
      thinking: ctx.thinking !== "off",
      thinkingSignature: "reasoning_content",
      ...wireFor(ctx.api),
    });
  },
};
