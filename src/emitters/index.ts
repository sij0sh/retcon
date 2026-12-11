import { RetconError } from "../errors.ts";
import { messagesEmitter } from "./messages.ts";
import { piEmitter } from "./pi.ts";
import type { Harness, SessionEmitter } from "./types.ts";

export type { EmitContext, EmitResult, Harness, SessionEmitter } from "./types.ts";
export { toChatMessages } from "./messages.ts";
export { writeForkedSession } from "./pi.ts";

export const EMITTERS: Record<Harness, SessionEmitter> = { pi: piEmitter, messages: messagesEmitter };

export function resolveEmitter(harness: string = "pi"): SessionEmitter {
  const e = EMITTERS[harness as Harness];
  if (!e) throw new RetconError("INVALID_HARNESS", `Unknown harness ${harness} (expected ${Object.keys(EMITTERS).join("|")})`);
  return e;
}
