import { RetconError } from "../errors.ts";
import type { ThinkingLevel } from "../manifest.ts";
import { isPlaintextApi, isSignedApi } from "./common.ts";
import { instruct } from "./instruct.ts";
import { plaintext } from "./plaintext.ts";
import { signed } from "./signed.ts";
import type { DialectKind, ThinkingPolicy } from "./types.ts";

export { isPlaintextApi, isSignedApi } from "./common.ts";
export type { CanonicalMessage, DialectContext, DialectKind, ThinkingPolicy } from "./types.ts";

/** Registry keyed by name and by kind ("deepseek" is a back-compat alias for "plaintext"). */
export const DIALECTS: Record<string, ThinkingPolicy> = {
  plaintext,
  deepseek: plaintext,
  signed,
  instruct,
  plaintext_inject: plaintext,
  signed_boundary: signed,
  none: instruct,
};

interface ModelApi {
  match: RegExp;
  api: string;
  /** Reasoning cannot be turned off (provider rejects or coerces `thinking: "off"`). */
  alwaysOnThinking?: boolean;
  /** Warn when a thinkingless prefix precedes live thinking (DeepSeek momentum-s0 finding). */
  warnThinkinglessPrefix?: boolean;
}

/** Ordered provider/model → Pi `api` heuristics; first match wins. Specific entries first. */
const MODEL_APIS: readonly ModelApi[] = [
  { match: /bedrock/i, api: "bedrock-converse-stream" },
  { match: /vertex/i, api: "google-vertex" },
  { match: /gemini-[34]/i, api: "google-generative-ai", alwaysOnThinking: true },
  { match: /gemini|google/i, api: "google-generative-ai" },
  { match: /anthropic|claude/i, api: "anthropic-messages" },
  { match: /\bmuse\b|\bmeta\b/i, api: "openai-responses", alwaysOnThinking: true },
  { match: /openai-responses|\bopenai\b|\bgpt-[56]\b|\bcodex\b|\bo[134](?:-|\b)/i, api: "openai-responses" },
  { match: /deepseek/i, api: "openai-completions", warnThinkinglessPrefix: true },
  { match: /kimi|moonshot|qwen|glm|minimax/i, api: "openai-completions" },
];

const modelEntry = (provider: string, model: string): ModelApi | undefined => {
  const s = `${provider} ${model}`;
  return MODEL_APIS.find((e) => e.match.test(s));
};

/** Behaviour hints for a provider/model (internal; not part of the public package surface). */
export function modelHints(provider: string, model: string): { alwaysOnThinking: boolean; warnThinkinglessPrefix: boolean } {
  const e = modelEntry(provider, model);
  return { alwaysOnThinking: e?.alwaysOnThinking ?? false, warnThinkinglessPrefix: e?.warnThinkinglessPrefix ?? false };
}

/**
 * Explicit dialect wins (throws if plaintext_inject is forced on a signed api with thinking on);
 * `thinking: off` → none; otherwise route by api (explicit, else the `apiFor` heuristic).
 */
export function resolveDialect(o: {
  dialect?: string;
  api?: string;
  provider: string;
  model: string;
  thinking: ThinkingLevel;
}): ThinkingPolicy {
  const api = o.api?.trim() || undefined;
  if (o.dialect) {
    const d = DIALECTS[o.dialect];
    if (!d) throw new RetconError("INVALID_DIALECT", `Unknown dialect ${o.dialect} (expected ${Object.keys(DIALECTS).join("|")})`);
    if (d.kind === "plaintext_inject" && o.thinking !== "off" && api && isSignedApi(api)) {
      throw new RetconError("DIALECT_INCOMPATIBLE", `dialect ${o.dialect} (plaintext_inject) is incompatible with signed api ${api}`);
    }
    return d;
  }
  if (o.thinking === "off") return instruct;
  return isPlaintextApi(api ?? apiFor(o.provider, o.model)) ? plaintext : signed;
}

/**
 * Pi `api` id for a provider/model; explicit api wins, else the `MODEL_APIS` heuristic,
 * else `openai-completions`. Heuristic is last resort (explicit > tail/recording >
 * Pi models registry > here) and fails closed: an unknown reasoning model resolves
 * signed rather than being poisoned with plaintext `reasoning_content`.
 */
export function apiFor(provider: string, model: string, explicitApi?: string): string {
  const explicit = explicitApi?.trim();
  if (explicit) return explicit;
  return modelEntry(provider, model)?.api ?? "openai-completions";
}
