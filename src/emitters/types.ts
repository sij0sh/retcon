// Stage 4 — Harness emitter: canonical messages → native session format.
import type { CanonicalMessage } from "../dialects/index.ts";
import type { ThinkingLevel } from "../manifest.ts";

export type Harness = "pi" | "claude-code" | "messages";

export interface LaunchSpec {
  /** Executable name (e.g. "pi", "claude"). */
  cmd: string;
  /** Exact argv to resume the compiled session. */
  args: string[];
  /** Working directory the harness must start in. */
  cwd: string;
  /** POSIX-quoted single-line command for `exec $(retcon compile --print-cmd ...)` or `hc run`. */
  shell: string;
}

export interface EmitContext {
  cwd: string;
  /** Scratch/output directory used when `register` is false (or for auxiliary files). */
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
  /** Write into the harness's canonical session store so T3 Code / Orca / `--resume` discover it. */
  register?: boolean;
  /** Human-readable session label derived from `checkpoint.task.goal`. */
  title?: string;
  /** Optional git branch for emitters that stamp branch metadata on transcript entries. */
  gitBranch?: string;
}

export interface EmitResult {
  /** Native session as newline-delimited JSON. */
  jsonl: string;
  /** Primary file written (Pi: the forked session). */
  path: string;
  /** Native session identifier (UUID for Claude Code, header `id` for Pi). */
  sessionId?: string;
  /** True when emitted into the harness's native session store. */
  registered?: boolean;
  /** Absent for non-interactive formats like `"messages"`. */
  launch?: LaunchSpec;
  /** Pi only: source session and fork. */
  source?: string;
  fork?: string;
}

export interface SessionEmitter {
  harness: Harness;
  emit(messages: CanonicalMessage[], ctx: EmitContext): EmitResult | Promise<EmitResult>;
}

const shQuote = (s: string) => (/^[\w./:@=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

export function buildLaunchSpec(cmd: string, args: string[], cwd: string): LaunchSpec {
  return { cmd, args, cwd, shell: [cmd, ...args].map(shQuote).join(" ") };
}
