// plaintext_inject (v1 default): DeepSeek V4.x, Qwen, OpenAI-compat `reasoning_content` endpoints.
// Brief factual thinking blocks are injected; stripping them caused confabulated intent on DeepSeek.
import { openaiIds, shapeMessages } from "./common.ts";
import type { ThinkingPolicy } from "./types.ts";

export const deepseek: ThinkingPolicy = {
  kind: "plaintext_inject",
  name: "deepseek",
  shape: (turns, ctx) =>
    shapeMessages(turns, ctx, {
      thinking: ctx.thinking !== "off",
      thinkingSignature: "reasoning_content",
      ...openaiIds,
    }),
};
