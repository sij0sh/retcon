// Stage 3 — Model dialect: ExecutedTurn[] → canonical (Pi) message list, per model family's thinking rules.
import type { ExecutedTurn } from "../executor.ts";
import type { ThinkingLevel } from "../manifest.ts";
import type { Msg } from "../prune.ts";

export type DialectKind = "plaintext_inject" | "signed_boundary" | "none";

export interface DialectContext {
  provider: string;
  model: string;
  thinking: ThinkingLevel;
  /** Pi `api` id stamped on assistant messages (e.g. openai-completions, anthropic-messages). */
  api: string;
  /** Timestamp of the first synthetic event (ms). */
  startMs: number;
}

export type CanonicalMessage = Msg;

export interface ThinkingPolicy {
  kind: DialectKind;
  /** Registry name, e.g. "plaintext". */
  name: string;
  shape(turns: ExecutedTurn[], ctx: DialectContext): CanonicalMessage[];
}
