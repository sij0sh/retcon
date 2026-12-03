import type { ThinkingLevel } from "../manifest.ts";
import { deepseek } from "./deepseek.ts";
import { instruct } from "./instruct.ts";
import { signed } from "./signed.ts";
import type { DialectKind, ThinkingPolicy } from "./types.ts";

export type { CanonicalMessage, DialectContext, DialectKind, ThinkingPolicy } from "./types.ts";

/** Registry keyed by name and by kind. */
export const DIALECTS: Record<string, ThinkingPolicy> = {
  deepseek,
  signed,
  instruct,
  plaintext_inject: deepseek,
  signed_boundary: signed,
  none: instruct,
};

const SIGNED = /anthropic|claude|gemini|google|vertex|bedrock|openai-responses/i;

/** Explicit name wins; `thinking: off` → none; signed-thinking providers → signed_boundary; else deepseek. */
export function resolveDialect(o: {
  dialect?: string;
  provider: string;
  model: string;
  thinking: ThinkingLevel;
}): ThinkingPolicy {
  if (o.dialect) {
    const d = DIALECTS[o.dialect];
    if (!d) throw new Error(`Unknown dialect ${o.dialect} (expected ${Object.keys(DIALECTS).join("|")})`);
    return d;
  }
  if (o.thinking === "off") return instruct;
  if (SIGNED.test(o.provider) || SIGNED.test(o.model)) return signed;
  return deepseek;
}

/** Pi `api` id for a provider/model; defaults to openai-completions (DeepSeek / OpenAI-compat). */
export function apiFor(provider: string, model: string): string {
  const s = `${provider} ${model}`;
  if (/anthropic|claude/i.test(s)) return "anthropic-messages";
  if (/vertex/i.test(s)) return "google-vertex";
  if (/gemini|google/i.test(s)) return "google-generative-ai";
  if (/bedrock/i.test(s)) return "bedrock-converse-stream";
  if (/openai-responses/i.test(s)) return "openai-responses";
  return "openai-completions";
}

export const dialectKinds: DialectKind[] = ["plaintext_inject", "signed_boundary", "none"];
