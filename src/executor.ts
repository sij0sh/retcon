// Stage 2 — Executor: runs each planned tool call for real in `cwd`. No globals (env/cwd) touched,
// so concurrent compiles in different workspaces cannot interfere.
import { createCodingTools, createReadTool } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { relative, sep } from "node:path";
import { RetconError } from "./errors.ts";
import type { Call, Step, TurnPlan } from "./ir.ts";
import { repoPath, resolveContainedPath } from "./manifest.ts";
import type { Msg } from "./prune.ts";

export { repoPath };

export const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;
export const DEFAULT_GIT_TIMEOUT_MS = 30_000;

export interface ToolOutcome {
  content: Msg[];
  details?: unknown;
  isError: boolean;
}

export interface WorkspaceRunner {
  execute(call: Call, id: string, signal?: AbortSignal): Promise<ToolOutcome>;
}

export interface PiRunnerOptions {
  /** Per-tool-call timeout in ms (default 60_000). A bash call's `args.timeout` (seconds) caps below this. */
  commandTimeoutMs?: number;
}

export interface ExecuteStepsOptions {
  newId?: () => string;
  signal?: AbortSignal;
}

export interface ExecutedCall {
  id: string;
  tool: Call["tool"];
  args: Call["args"];
  result: ToolOutcome;
}

export type ExecutedTurn =
  | { user: string }
  | { think?: string; say?: string; calls: ExecutedCall[] };

/**
 * Tool-call id safe on every api (29 chars, `[a-zA-Z0-9_]`): within Chat Completions'
 * length limit and Anthropic's id charset, and replayable on Responses (Pi drops the
 * absent `fc_…` item id). The previous `call_…|fc_…` pipe form leaked onto all apis.
 */
export function defaultCallId(): string {
  return `call_${randomBytes(12).toString("hex")}`;
}

function throwIfAborted(
  caller?: AbortSignal,
  combined?: AbortSignal,
  label = "operation",
  timeoutMs?: number,
): void {
  if (caller?.aborted) {
    throw new RetconError("ABORTED", `${label} aborted`, { cause: caller.reason });
  }
  if (combined?.aborted) {
    throw new RetconError("TIMEOUT", `${label} timed out after ${timeoutMs}ms`, { cause: combined.reason });
  }
}

function buildCallSignal(caller: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timer = AbortSignal.timeout(timeoutMs);
  return caller ? AbortSignal.any([caller, timer]) : timer;
}

/** Pi's built-in coding tools bound to `cwd`. */
export function piRunner(cwd: string, opts: PiRunnerOptions = {}): WorkspaceRunner {
  const defaultTimeoutMs = opts.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const tools = Object.fromEntries(createCodingTools(cwd).map((t) => [t.name, t]));
  return {
    async execute(call, id, callerSignal) {
      throwIfAborted(callerSignal, undefined, `tool ${call.tool}`);
      if (call.tool === "read") {
        resolveContainedPath(cwd, call.args.path);
      }
      const tool = tools[call.tool] as any;
      if (!tool) throw new RetconError("EXECUTION_FAILED", `no tool ${call.tool}`);

      const requestedMs =
        call.tool === "bash" && typeof call.args.timeout === "number" && call.args.timeout > 0
          ? Math.min(defaultTimeoutMs, Math.round(call.args.timeout * 1000))
          : defaultTimeoutMs;
      const callSignal = buildCallSignal(callerSignal, requestedMs);
      try {
        const r = await tool.execute(id, call.args, callSignal, () => {});
        throwIfAborted(callerSignal, callSignal, `tool ${call.tool}`, requestedMs);
        return { content: r.content, details: r.details, isError: false };
      } catch (e) {
        if (e instanceof RetconError) throw e;
        throwIfAborted(callerSignal, callSignal, `tool ${call.tool}`, requestedMs);
        return { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true };
      }
    },
  };
}

const SHA = /^[0-9a-f]{7,40}$/i;

export interface GitSnapshotOptions {
  cwd: string;
  /** Pinned commit (`as_of.sha`); null: snapshots only. */
  sha?: string | null;
  /** Exact text of files dirty at X (`file_snapshots`), preferred over `git show`. */
  snapshots?: Record<string, string>;
  /** Timeout for `git show` / `git log` subprocesses in ms (default 30_000). */
  commandTimeoutMs?: number;
}

/** Text of `path` as of (sha, snapshots), or undefined. Never reads the live worktree. */
export function historicText(o: GitSnapshotOptions, path: string): string | undefined {
  const rel = repoPath(path);
  const snap = o.snapshots?.[rel] ?? o.snapshots?.[`./${rel}`];
  if (snap !== undefined) return snap;
  if (!o.sha || !SHA.test(o.sha)) return undefined;
  try {
    const buf = execFileSync("git", ["show", `${o.sha}:${rel}`], {
      cwd: o.cwd,
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 << 20,
      timeout: o.commandTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    });
    return buf.subarray(0, 8192).includes(0) ? undefined : buf.toString("utf8");
  } catch {
    return undefined;
  }
}

/**
 * Frozen read-only runner: `read` from snapshots then `git show <sha>:<path>`; `bash` only
 * `git log|show ... <sha>` anchored to the pinned commit (no shell). Never touches the live worktree.
 */
export function gitSnapshotRunner(o: GitSnapshotOptions): WorkspaceRunner {
  const timeout = o.commandTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const fail = (text: string): ToolOutcome => ({ content: [{ type: "text", text }], isError: true });
  const at = (abs: string) => {
    const text = historicText(o, relative(o.cwd, abs).split(sep).join("/"));
    if (text === undefined) throw new Error(`File not found at ${o.sha?.slice(0, 12) ?? "snapshot"}: ${relative(o.cwd, abs)}`);
    return text;
  };
  // Pi's own read tool (exact windowing/truncation text), backed by the frozen tree.
  const read = createReadTool(o.cwd, {
    operations: {
      access: async (abs) => void at(abs),
      readFile: async (abs) => Buffer.from(at(abs), "utf8"),
      detectImageMimeType: async () => null,
    },
  }) as any;
  return {
    async execute(call, id, callerSignal) {
      throwIfAborted(callerSignal, undefined, `historic tool ${call.tool}`);
      if (call.tool === "read") {
        const callSignal = buildCallSignal(callerSignal, timeout);
        try {
          repoPath(call.args.path);
          const r = await read.execute(id, call.args, callSignal, () => {});
          throwIfAborted(callerSignal, callSignal, "historic read", timeout);
          return { content: r.content, details: r.details, isError: false };
        } catch (e) {
          if (e instanceof RetconError && (e.code === "ABORTED" || e.code === "TIMEOUT")) throw e;
          throwIfAborted(callerSignal, callSignal, "historic read", timeout);
          return fail(e instanceof Error ? e.message : String(e));
        }
      }
      const cmd = call.args.command.trim();
      const argv = cmd.split(/\s+/);
      const last = argv.at(-1) ?? "";
      const anchored = !!o.sha && SHA.test(last) && o.sha.toLowerCase().startsWith(last.toLowerCase());
      const unsafe = argv.some((a) => /^--(output|ext-diff|textconv)/.test(a));
      if (/[;&|`$<>()\\'"]/.test(cmd) || argv[0] !== "git" || !["log", "show"].includes(argv[1]) || !anchored || unsafe) {
        return fail(`historic runner: blocked command: ${cmd}`);
      }
      try {
        const out = execFileSync("git", [argv[1], "--no-ext-diff", "--no-textconv", ...argv.slice(2)], {
          cwd: o.cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          maxBuffer: 4 << 20,
          timeout,
        });
        return { content: [{ type: "text", text: out.trimEnd() || "(no output)" }], isError: false };
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e));
      }
    },
  };
}

export async function executeSteps(
  steps: TurnPlan,
  runner: WorkspaceRunner,
  optsOrNewId: (() => string) | ExecuteStepsOptions = defaultCallId,
): Promise<ExecutedTurn[]> {
  const opts = typeof optsOrNewId === "function" ? { newId: optsOrNewId } : optsOrNewId;
  const newId = opts.newId ?? defaultCallId;
  const signal = opts.signal;
  const out: ExecutedTurn[] = [];
  for (const step of steps as Step[]) {
    throwIfAborted(signal, undefined, "compile");
    if ("user" in step) {
      out.push({ user: step.user });
      continue;
    }
    const calls: ExecutedCall[] = [];
    const planned = (step.calls ?? []).map((c) => ({ ...c, id: newId() }));
    for (const { recorded, ...c } of planned as (Call & {
      id: string;
      recorded?: { content: string; isError?: boolean };
    })[]) {
      throwIfAborted(signal, undefined, `tool ${c.tool}`);
      // Recorded calls (e.g. plugin-injected steps) replay a fixed result and never touch the workspace.
      const result: ToolOutcome = recorded
        ? { content: [{ type: "text", text: recorded.content }], isError: Boolean(recorded.isError) }
        : await runner.execute(c as Call, c.id, signal);
      if (result.isError && !step.expectError) {
        throw new RetconError("EXECUTION_FAILED", `compile tool failed (${c.tool}): ${result.content[0]?.text ?? ""}`);
      }
      calls.push({ id: c.id, tool: c.tool, args: c.args, result });
    }
    out.push({ think: step.think, say: step.say, calls });
  }
  return out;
}
