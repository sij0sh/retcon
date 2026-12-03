// compileSession(): the single entry point. Planner → Executor → Dialect → Emitter.
// Stateless and concurrency-safe: no process.env / process.cwd mutation.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_THINKING } from "./defaults.ts";
import { apiFor, resolveDialect } from "./dialects/index.ts";
import type { DialectKind } from "./dialects/types.ts";
import { resolveEmitter, type Harness } from "./emitters/index.ts";
import { executeSteps, piRunner, type WorkspaceRunner } from "./executor.ts";
import { compileSteps, gitState, renderTurn1 } from "./ir.ts";
import { selectFiles, validateCheckpoint, type CuratedCheckpoint, type PromptStyle, type ThinkingLevel } from "./manifest.ts";
import { approxTokens } from "./prune.ts";

export interface CompileTarget {
  harness?: Harness;
  provider?: string;
  model?: string;
  thinking?: ThinkingLevel;
  /** Dialect name/kind (deepseek|signed|instruct|plaintext_inject|signed_boundary|none); auto-resolved if omitted. */
  dialect?: string;
}

export interface CompileRequest {
  cwd: string;
  checkpoint: CuratedCheckpoint;
  target?: CompileTarget;
  /** Where session files go. Omitted: a temp dir, removed afterwards when format is "jsonl". */
  outDir?: string;
  /** "file" (default): keep files, return paths. "jsonl": also return the session text in `jsonl`. */
  format?: "file" | "jsonl";
  /** Override tool execution (defaults to Pi coding tools in `cwd`). */
  runner?: WorkspaceRunner;
}

export interface CompileResult {
  harness: Harness;
  dialect: DialectKind;
  /** Primary session file (absent when format "jsonl" used a temp dir). */
  path?: string;
  fork?: string;
  source?: string;
  jsonl?: string;
  thinking: ThinkingLevel;
  files: string[];
  omitted: string[];
  readBytes: number;
  approxTokens: number;
  messageCount: number;
  gitRepo: boolean;
  promptStyle: PromptStyle;
  turn1Chars: number;
  turn1Sha256: string;
  payloadSha256: string;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function compileSession(req: CompileRequest): Promise<CompileResult> {
  const cp = validateCheckpoint(req.checkpoint);
  const t = req.target ?? {};
  const provider = t.provider ?? DEFAULT_PROVIDER;
  const model = t.model ?? DEFAULT_MODEL;
  const thinking = t.thinking ?? cp.recommended_thinking ?? DEFAULT_THINKING;
  const format = req.format ?? "file";

  // 1. Plan
  const { selected, omitted, bytes } = selectFiles(req.cwd, cp.files, cp.options?.maxReadBytes ?? 48_000);
  const effective: CuratedCheckpoint = { ...cp, files: selected };
  const turn1 = renderTurn1(effective);
  const repo = gitState(req.cwd);
  const startMs = Date.now() - 3600e3;
  const steps = compileSteps(effective, repo, thinking);

  // 2. Execute
  const turns = await executeSteps(steps, req.runner ?? piRunner(req.cwd));

  // 3. Dialect
  const dialect = resolveDialect({ dialect: t.dialect, provider, model, thinking });
  const messages = dialect.shape(turns, { provider, model, thinking, api: apiFor(provider, model), startMs });

  // 4. Emit
  const emitter = resolveEmitter(t.harness);
  const temp = !req.outDir;
  const outDir = req.outDir ?? mkdtempSync(join(tmpdir(), "retcon-"));
  const emitted = emitter.emit(messages, { cwd: req.cwd, outDir, provider, model, thinking, startMs });
  const dropFiles = temp && format === "jsonl";
  if (dropFiles) rmSync(outDir, { recursive: true, force: true });

  // Stable across styles/efforts/dialects: only the real tool payload, never ids, timestamps or details.
  const payloadSha256 = sha256(
    messages
      .filter((m) => m.role === "toolResult")
      .map((m) => JSON.stringify(m.content))
      .join("\n"),
  );

  return {
    harness: emitter.harness,
    dialect: dialect.kind,
    ...(dropFiles ? {} : { path: emitted.path, fork: emitted.fork, source: emitted.source }),
    ...(format === "jsonl" ? { jsonl: emitted.jsonl } : {}),
    thinking,
    files: selected,
    omitted,
    readBytes: bytes,
    approxTokens: approxTokens(messages),
    messageCount: messages.length,
    gitRepo: repo.repo,
    promptStyle: effective.options?.prompt_style ?? "plain",
    turn1Chars: turn1.length,
    turn1Sha256: sha256(turn1),
    payloadSha256,
  };
}
