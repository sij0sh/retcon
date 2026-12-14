import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_THINKING } from "./defaults.ts";
import type { Harness } from "./emitters/index.ts";
import { RetconError } from "./errors.ts";
import { DEFAULT_COMMAND_TIMEOUT_MS } from "./executor.ts";
import {
  DEFAULT_MAX_READ_BYTES,
  DEFAULT_MAX_SINGLE_FILE_BYTES,
  type PromptStyle,
  type ThinkingLevel,
} from "./manifest.ts";

export interface RetconConfig {
  harness?: Harness;
  provider?: string;
  model?: string;
  api?: string;
  thinking?: ThinkingLevel;
  dialect?: string;
  promptStyle?: PromptStyle;
  maxReadBytes?: number;
  maxSingleFileBytes?: number;
  commandTimeoutMs?: number;
}

export interface ResolvedRetconConfig {
  harness: Harness;
  provider: string;
  model: string;
  api?: string;
  thinking: ThinkingLevel;
  dialect?: string;
  promptStyle: PromptStyle;
  maxReadBytes: number;
  maxSingleFileBytes: number;
  commandTimeoutMs: number;
}

const HARNESSES = new Set<string>(["pi", "claude-code", "messages"]);
const THINKING = new Set<string>(["off", "low", "high", "max"]);
const PROMPT_STYLES = new Set<string>(["plain", "contract", "prose"]);
const ALLOWED_KEYS = new Set([
  "harness",
  "provider",
  "model",
  "api",
  "thinking",
  "dialect",
  "promptStyle",
  "maxReadBytes",
  "maxSingleFileBytes",
  "commandTimeoutMs",
]);

export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.RETCON_CONFIG?.trim()) return env.RETCON_CONFIG.trim();
  const xdg = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  return join(xdg, "retcon", "config.json");
}

function parsePositiveInt(val: unknown, label: string): number {
  const n = typeof val === "string" ? Number(val) : val;
  if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) {
    throw new RetconError("INVALID_CONFIG", `${label}: expected positive integer`);
  }
  return n;
}

function validateConfigObject(raw: unknown, source: string): RetconConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new RetconError("INVALID_CONFIG", `${source}: expected JSON object`);
  }
  const obj = raw as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (!ALLOWED_KEYS.has(k)) throw new RetconError("INVALID_CONFIG", `${source}: unknown setting "${k}"`);
  }
  const out: RetconConfig = {};
  if (obj.harness !== undefined) {
    if (typeof obj.harness !== "string" || !HARNESSES.has(obj.harness)) {
      throw new RetconError("INVALID_CONFIG", `${source}.harness: expected pi|claude-code|messages`);
    }
    out.harness = obj.harness as Harness;
  }
  for (const k of ["provider", "model", "api", "dialect"] as const) {
    if (obj[k] !== undefined) {
      if (typeof obj[k] !== "string" || !obj[k].trim()) {
        throw new RetconError("INVALID_CONFIG", `${source}.${k}: expected non-empty string`);
      }
      out[k] = obj[k].trim();
    }
  }
  if (obj.thinking !== undefined) {
    if (typeof obj.thinking !== "string" || !THINKING.has(obj.thinking)) {
      throw new RetconError("INVALID_CONFIG", `${source}.thinking: expected off|low|high|max`);
    }
    out.thinking = obj.thinking as ThinkingLevel;
  }
  if (obj.promptStyle !== undefined) {
    if (typeof obj.promptStyle !== "string" || !PROMPT_STYLES.has(obj.promptStyle)) {
      throw new RetconError("INVALID_CONFIG", `${source}.promptStyle: expected plain|contract|prose`);
    }
    out.promptStyle = obj.promptStyle as PromptStyle;
  }
  if (obj.maxReadBytes !== undefined) out.maxReadBytes = parsePositiveInt(obj.maxReadBytes, `${source}.maxReadBytes`);
  if (obj.maxSingleFileBytes !== undefined) {
    out.maxSingleFileBytes = parsePositiveInt(obj.maxSingleFileBytes, `${source}.maxSingleFileBytes`);
  }
  if (obj.commandTimeoutMs !== undefined) {
    out.commandTimeoutMs = parsePositiveInt(obj.commandTimeoutMs, `${source}.commandTimeoutMs`);
  }
  return out;
}

/** Fail-open read of `~/.pi/agent/settings.json` so Pi users inherit their default model automatically. */
function readPiDefaults(env: NodeJS.ProcessEnv): Pick<RetconConfig, "provider" | "model"> {
  const dir = env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  try {
    const raw = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as Record<string, unknown>;
    const provider = typeof raw.defaultProvider === "string" ? raw.defaultProvider.trim() : "";
    const model = typeof raw.defaultModel === "string" ? raw.defaultModel.trim() : "";
    return provider && model ? { provider, model } : {};
  } catch {
    return {};
  }
}

export type ApiSource = "explicit" | "tail" | "recording" | "pi-models" | "harness-default" | "heuristic";

const nonEmptyStr = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

const findProviderEntry = (map: Record<string, unknown>, provider: string): unknown => {
  if (provider in map) return map[provider];
  const lower = provider.toLowerCase();
  for (const [k, v] of Object.entries(map)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
};

/**
 * Fail-open lookup of a Pi model's wire `api` (e.g. `"openai-responses"`, `"openai-completions"`)
 * from `$PI_CODING_AGENT_DIR/models.json` and `models-store.json`.
 * Precedence: exact model in `models.json` > exact model in `models-store.json` > provider default `api` in `models.json`.
 */
export function lookupPiModelApi(
  provider: string,
  model: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const p = provider.trim();
  const m = model.trim();
  if (!p || !m) return undefined;
  const dir = env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  let providerFallbackApi: string | undefined;

  // 1. User-configured models.json: { providers: { [provider]: { api?, models?: [{ id, api? }] } } }
  try {
    const raw = JSON.parse(readFileSync(join(dir, "models.json"), "utf8")) as Record<string, unknown>;
    const providers = raw?.providers;
    if (providers && typeof providers === "object" && !Array.isArray(providers)) {
      const entry = findProviderEntry(providers as Record<string, unknown>, p);
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const rec = entry as Record<string, unknown>;
        const provApi = nonEmptyStr(rec.api);
        if (provApi) providerFallbackApi = provApi;
        if (Array.isArray(rec.models)) {
          for (const item of rec.models) {
            if (item && typeof item === "object" && (item as Record<string, unknown>).id === m) {
              const api = nonEmptyStr((item as Record<string, unknown>).api) ?? provApi;
              if (api) return api;
            }
          }
        }
      }
    }
  } catch {
    // Fail open: models.json is optional or may be outside sandbox.
  }

  // 2. Pi's cached models-store.json: { [provider]: { models: [{ id, provider?, api? }] } } or flat array.
  try {
    const raw = JSON.parse(readFileSync(join(dir, "models-store.json"), "utf8")) as unknown;
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        if (rec.id === m && typeof rec.provider === "string" && rec.provider.toLowerCase() === p.toLowerCase()) {
          const api = nonEmptyStr(rec.api);
          if (api) return api;
        }
      }
    } else if (raw && typeof raw === "object") {
      const entry = findProviderEntry(raw as Record<string, unknown>, p);
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const models = (entry as Record<string, unknown>).models;
        if (Array.isArray(models)) {
          for (const item of models) {
            if (item && typeof item === "object" && (item as Record<string, unknown>).id === m) {
              const api = nonEmptyStr((item as Record<string, unknown>).api);
              if (api) return api;
            }
          }
        }
      }
    }
  } catch {
    // Fail open.
  }

  return providerFallbackApi;
}

function readEnvConfig(env: NodeJS.ProcessEnv): RetconConfig {
  const raw: Record<string, unknown> = {};
  if (env.RETCON_HARNESS?.trim()) raw.harness = env.RETCON_HARNESS.trim();
  if (env.RETCON_PROVIDER?.trim()) raw.provider = env.RETCON_PROVIDER.trim();
  if (env.RETCON_MODEL?.trim()) raw.model = env.RETCON_MODEL.trim();
  if (env.RETCON_API?.trim()) raw.api = env.RETCON_API.trim();
  if (env.RETCON_THINKING?.trim()) raw.thinking = env.RETCON_THINKING.trim();
  if (env.RETCON_DIALECT?.trim()) raw.dialect = env.RETCON_DIALECT.trim();
  if (env.RETCON_PROMPT_STYLE?.trim()) raw.promptStyle = env.RETCON_PROMPT_STYLE.trim();
  if (env.RETCON_MAX_READ_BYTES?.trim()) {
    raw.maxReadBytes = parsePositiveInt(env.RETCON_MAX_READ_BYTES.trim(), "RETCON_MAX_READ_BYTES");
  }
  if (env.RETCON_MAX_SINGLE_FILE_BYTES?.trim()) {
    raw.maxSingleFileBytes = parsePositiveInt(env.RETCON_MAX_SINGLE_FILE_BYTES.trim(), "RETCON_MAX_SINGLE_FILE_BYTES");
  }
  if (env.RETCON_COMMAND_TIMEOUT_MS?.trim()) {
    raw.commandTimeoutMs = parsePositiveInt(env.RETCON_COMMAND_TIMEOUT_MS.trim(), "RETCON_COMMAND_TIMEOUT_MS");
  }
  return validateConfigObject(raw, "env");
}

export function loadRetconConfig(opts: { env?: NodeJS.ProcessEnv; file?: string } = {}): ResolvedRetconConfig {
  const env = opts.env ?? process.env;
  const path = opts.file ?? configPath(env);
  let fileCfg: RetconConfig = {};
  try {
    fileCfg = validateConfigObject(JSON.parse(readFileSync(path, "utf8")), path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      if (err instanceof RetconError) throw err;
      throw new RetconError("INVALID_CONFIG", `${path}: ${err instanceof Error ? err.message : String(err)}`, {
        cause: err,
      });
    }
  }
  const piCfg = readPiDefaults(env);
  const envCfg = readEnvConfig(env);
  return {
    harness: envCfg.harness ?? fileCfg.harness ?? "pi",
    provider: envCfg.provider ?? fileCfg.provider ?? piCfg.provider ?? DEFAULT_PROVIDER,
    model: envCfg.model ?? fileCfg.model ?? piCfg.model ?? DEFAULT_MODEL,
    api: envCfg.api ?? fileCfg.api,
    thinking: envCfg.thinking ?? fileCfg.thinking ?? DEFAULT_THINKING,
    dialect: envCfg.dialect ?? fileCfg.dialect,
    promptStyle: envCfg.promptStyle ?? fileCfg.promptStyle ?? "plain",
    maxReadBytes: envCfg.maxReadBytes ?? fileCfg.maxReadBytes ?? DEFAULT_MAX_READ_BYTES,
    maxSingleFileBytes: envCfg.maxSingleFileBytes ?? fileCfg.maxSingleFileBytes ?? DEFAULT_MAX_SINGLE_FILE_BYTES,
    commandTimeoutMs: envCfg.commandTimeoutMs ?? fileCfg.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
  };
}
