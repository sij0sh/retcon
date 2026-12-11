import { RetconError } from "../errors.ts";
import type { ThinkingLevel } from "../manifest.ts";
import { isPlaintextApi, isSignedApi } from "./common.ts";
import { deepseek } from "./deepseek.ts";
import { instruct } from "./instruct.ts";
import { signed } from "./signed.ts";
import type { DialectKind, ThinkingPolicy } from "./types.ts";

export { isPlaintextApi, isSignedApi } from "./common.ts";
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

/**
 * Explicit dialect wins (throws if plaintext_inject is forced on a signed api with thinking on);
 * `thinking: off` → none; explicit `api` → allowlist (`openai-completions` → deepseek, else signed);
 * fallback → regex on provider/model.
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
  if (api) return isPlaintextApi(api) ? deepseek : signed;
  if (SIGNED.test(o.provider) || SIGNED.test(o.model)) return signed;
  return deepseek;
}

/** Pi `api` id for a provider/model; explicit api wins, else regex fallback defaulting to openai-completions. */
export function apiFor(provider: string, model: string, explicitApi?: string): string {
  const explicit = explicitApi?.trim();
  if (explicit) return explicit;
  const s = `${provider} ${model}`;
  if (/anthropic|claude/i.test(s)) return "anthropic-messages";
  if (/vertex/i.test(s)) return "google-vertex";
  if (/gemini|google/i.test(s)) return "google-generative-ai";
  if (/bedrock/i.test(s)) return "bedrock-converse-stream";
  if (/openai-responses/i.test(s)) return "openai-responses";
  return "openai-completions";
}
