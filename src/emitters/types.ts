// Stage 4 — Harness emitter: canonical messages → native session format.
import type { CanonicalMessage } from "../dialects/index.ts";
import type { ThinkingLevel } from "../manifest.ts";

export type Harness = "pi" | "messages";

export interface EmitContext {
  cwd: string;
  /** Directory the emitter may write into. */
  outDir: string;
  provider: string;
  model: string;
  thinking: ThinkingLevel;
  /** Identity the synthetic prefix was shaped under (defaults to the live target). */
  prefixProvider?: string;
  prefixModel?: string;
  prefixThinking?: ThinkingLevel;
  startMs: number;
  /** Pi: fork header `parentSession` override (defaults to the synthetic source session). */
  parentSession?: string;
}

export interface EmitResult {
  /** Native session as newline-delimited JSON. */
  jsonl: string;
  /** Primary file written (Pi: the forked session). */
  path: string;
  /** Pi only: source session and fork. */
  source?: string;
  fork?: string;
}

export interface SessionEmitter {
  harness: Harness;
  emit(messages: CanonicalMessage[], ctx: EmitContext): EmitResult;
}
