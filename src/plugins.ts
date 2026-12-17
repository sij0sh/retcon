// Compile-pipeline plugin hooks. Core knows only this interface; extension-specific logic
// (ledgers, lineage, triggers, harness commands) lives in plugins and is never imported by core.
import type { DialectKind } from "./dialects/index.ts";
import { isRetconError, RetconError } from "./errors.ts";
import type { TurnPlan } from "./ir.ts";
import type { CuratedCheckpoint, ThinkingLevel } from "./manifest.ts";
import type { Msg } from "./prune.ts";

export interface PluginContext {
  cwd: string;
  api?: string;
  provider: string;
  model: string;
  thinking: ThinkingLevel;
  dialect: DialectKind;
}

export interface RetconPlugin {
  name: string;
  /** Before planning. Result is re-validated. */
  checkpoint?(cp: CuratedCheckpoint, ctx: PluginContext): CuratedCheckpoint | Promise<CuratedCheckpoint>;
  /** After planning, before tool execution. */
  steps?(steps: TurnPlan, ctx: PluginContext): TurnPlan | Promise<TurnPlan>;
  /** Final canonical messages (prefix + spliced tail), before emit. Pair integrity is re-checked after. */
  messages?(msgs: Msg[], ctx: PluginContext): Msg[] | Promise<Msg[]>;
}

export async function runHook<K extends "checkpoint" | "steps" | "messages">(
  plugins: RetconPlugin[] | undefined,
  hook: K,
  value: Parameters<NonNullable<RetconPlugin[K]>>[0],
  ctx: PluginContext,
): Promise<typeof value> {
  let v = value;
  for (const p of plugins ?? []) {
    const fn = p[hook] as ((x: typeof v, c: PluginContext) => typeof v | Promise<typeof v>) | undefined;
    if (!fn) continue;
    try {
      v = await fn.call(p, v, ctx);
    } catch (e) {
      const message = `plugin ${p.name}.${hook}: ${e instanceof Error ? e.message : String(e)}`;
      throw new RetconError(isRetconError(e) ? e.code : "EXECUTION_FAILED", message, { cause: e });
    }
  }
  return v;
}
