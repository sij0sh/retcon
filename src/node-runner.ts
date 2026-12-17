// Pure-Node workspace runner (`read` + `bash`), zero dependency on `@earendil-works/pi-coding-agent`.
// Used as the default runner for non-Pi harnesses so `retcon compile --harness claude-code`/`messages`
// runs cleanly with the Pi SDK absent; also the shared line-window formatter for the frozen historic runner.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { RetconError } from "./errors.ts";
import type { LiveCall } from "./ir.ts";
import { isBinaryFile, resolveContainedPath } from "./manifest.ts";
import type { Msg } from "./prune.ts";

export interface ToolOutcome {
  content: Msg[];
  details?: unknown;
  isError: boolean;
}

export interface WorkspaceRunner {
  execute(call: LiveCall, id: string, signal?: AbortSignal): Promise<ToolOutcome>;
}

export const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_READ_LINES = 2_000;
const DEFAULT_MAX_READ_BYTES = 50 * 1024;
const DEFAULT_MAX_BASH_BYTES = 50 * 1024;

export interface NodeRunnerOptions {
  /** Per-tool-call timeout in ms (default 60_000). A bash call's `args.timeout` (seconds) caps below this. */
  commandTimeoutMs?: number;
  /** `"raw"` matches Pi's read output; `"numbered"` emits 1-based `cat -n` style lines for Claude Code. */
  readStyle?: "raw" | "numbered";
  /** Max lines returned by a single `read` call (default 2_000). */
  maxReadLines?: number;
  /** Max UTF-8 bytes returned by a single `read` call (default 50 KB). */
  maxReadBytes?: number;
  /** Max combined stdout+stderr bytes captured from a `bash` call (default 50 KB). */
  maxBashBytes?: number;
}

export function throwIfAborted(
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

export function buildCallSignal(caller: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timer = AbortSignal.timeout(timeoutMs);
  return caller ? AbortSignal.any([caller, timer]) : timer;
}

/** Deterministic 1-based line-window formatter shared by `nodeRunner` and the `gitSnapshotRunner` fallback. */
export function formatReadWindow(
  rawText: string,
  opts: {
    offset?: number;
    limit?: number;
    readStyle?: "raw" | "numbered";
    maxLines?: number;
    maxBytes?: number;
  } = {},
): string {
  const allLines = rawText.split("\n");
  const totalLines = allLines.length;
  const startLine = Math.max(1, Math.floor(opts.offset ?? 1));
  if (startLine > totalLines) {
    return `(offset ${startLine} exceeds file length of ${totalLines} lines)`;
  }

  const maxLines = opts.maxLines ?? DEFAULT_MAX_READ_LINES;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_READ_BYTES;
  const requestedLimit = opts.limit !== undefined ? Math.max(1, Math.floor(opts.limit)) : totalLines - startLine + 1;
  const lineCap = Math.min(requestedLimit, maxLines);
  const style = opts.readStyle ?? "raw";

  const out: string[] = [];
  let bytes = 0;
  let lastLine = startLine - 1;
  let byteTruncated = false;

  for (let i = 0; i < lineCap && startLine - 1 + i < totalLines; i++) {
    const lineNo = startLine + i;
    const raw = allLines[lineNo - 1];
    const formatted = style === "numbered" ? `${String(lineNo).padStart(6)}→${raw}` : raw;
    const addBytes = Buffer.byteLength(formatted, "utf8") + (out.length > 0 ? 1 : 0);
    if (out.length > 0 && bytes + addBytes > maxBytes) {
      byteTruncated = true;
      break;
    }
    out.push(formatted);
    bytes += addBytes;
    lastLine = lineNo;
  }

  const moreLines = lastLine < totalLines;
  const hitCap = byteTruncated || (moreLines && lastLine - startLine + 1 < requestedLimit);
  if (hitCap || (opts.limit !== undefined && moreLines)) {
    out.push(`\n[Showing lines ${startLine}-${lastLine} of ${totalLines}. Use offset=${lastLine + 1} to continue.]`);
  }
  return out.join("\n");
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform !== "win32") process.kill(-pid, "SIGKILL");
    else process.kill(pid, "SIGKILL");
  } catch {
    // Process already exited.
  }
}

function runShellCommand(
  cwd: string,
  command: string,
  opts: { callerSignal?: AbortSignal; callSignal: AbortSignal; timeoutMs: number; maxBytes: number },
): Promise<ToolOutcome> {
  return new Promise((resolvePromise, rejectPromise) => {
    const isWin = process.platform === "win32";
    const child = isWin
      ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", command], {
          cwd,
          stdio: ["ignore", "pipe", "pipe"],
        })
      : spawn("sh", ["-c", command], {
          cwd,
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
        });

    const chunks: Buffer[] = [];
    let captured = 0;
    let truncated = false;
    let settled = false;

    const append = (buf: Buffer) => {
      if (captured >= opts.maxBytes) {
        truncated = true;
        return;
      }
      const remaining = opts.maxBytes - captured;
      if (buf.length <= remaining) {
        chunks.push(buf);
        captured += buf.length;
      } else {
        chunks.push(buf.subarray(0, remaining));
        captured += remaining;
        truncated = true;
      }
    };

    child.stdout?.on("data", append);
    child.stderr?.on("data", append);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      killProcessTree(child.pid);
      try {
        throwIfAborted(opts.callerSignal, opts.callSignal, "tool bash", opts.timeoutMs);
      } catch (err) {
        rejectPromise(err);
      }
    };

    opts.callSignal.addEventListener("abort", onAbort, { once: true });
    if (opts.callSignal.aborted) onAbort();

    const cleanup = () => {
      opts.callSignal.removeEventListener("abort", onAbort);
    };

    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise({ content: [{ type: "text", text: err.message }], isError: true });
    });

    child.once("close", (code, sig) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        throwIfAborted(opts.callerSignal, opts.callSignal, "tool bash", opts.timeoutMs);
      } catch (err) {
        rejectPromise(err);
        return;
      }
      let text = Buffer.concat(chunks).toString("utf8").trimEnd();
      if (truncated) text += `\n[Output truncated at ${opts.maxBytes} bytes]`;
      const isError = code !== 0;
      if (!text) text = isError ? `Command exited with ${sig ? `signal ${sig}` : `code ${code}`}` : "(no output)";
      resolvePromise({ content: [{ type: "text", text }], isError });
    });
  });
}

/** Pure-Node workspace runner (`read` + `bash`), zero dependency on `@earendil-works/pi-coding-agent`. */
export function nodeRunner(cwd: string, opts: NodeRunnerOptions = {}): WorkspaceRunner {
  const defaultTimeoutMs = opts.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const maxBashBytes = opts.maxBashBytes ?? DEFAULT_MAX_BASH_BYTES;

  return {
    async execute(call: LiveCall, _id: string, callerSignal?: AbortSignal): Promise<ToolOutcome> {
      throwIfAborted(callerSignal, undefined, `tool ${call.tool}`);

      if (call.tool === "read") {
        // Throws PATH_ESCAPE on lexical traversal or external symlinks (matches piRunner).
        const { rel, full } = resolveContainedPath(cwd, call.args.path);
        if (!existsSync(full) || !statSync(full).isFile()) {
          return { content: [{ type: "text", text: `File not found: ${rel}` }], isError: true };
        }
        if (isBinaryFile(full)) {
          return { content: [{ type: "text", text: `Cannot read binary file: ${rel}` }], isError: true };
        }
        try {
          const text = formatReadWindow(readFileSync(full, "utf8"), {
            offset: call.args.offset,
            limit: call.args.limit,
            readStyle: opts.readStyle,
            maxLines: opts.maxReadLines,
            maxBytes: opts.maxReadBytes,
          });
          return { content: [{ type: "text", text }], isError: false };
        } catch (e) {
          return { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true };
        }
      }

      if (call.tool === "bash") {
        const requestedMs =
          typeof call.args.timeout === "number" && call.args.timeout > 0
            ? Math.min(defaultTimeoutMs, Math.round(call.args.timeout * 1000))
            : defaultTimeoutMs;
        const callSignal = buildCallSignal(callerSignal, requestedMs);
        return runShellCommand(cwd, call.args.command, {
          callerSignal,
          callSignal,
          timeoutMs: requestedMs,
          maxBytes: maxBashBytes,
        });
      }

      throw new RetconError("EXECUTION_FAILED", `no tool ${(call as { tool: string }).tool}`);
    },
  };
}

