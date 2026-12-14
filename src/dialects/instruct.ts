// none: non-reasoning instruct models or `thinking: off`. Plain text/toolCall/toolResult turns only.
import { shapeMessages, wireFor } from "./common.ts";
import type { ThinkingPolicy } from "./types.ts";

export const instruct: ThinkingPolicy = {
  kind: "none",
  name: "instruct",
  shape: (turns, ctx) => shapeMessages(turns, ctx, { thinking: false, ...wireFor(ctx.api) }),
};
