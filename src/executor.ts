// Stage 2 — Executor: runs each planned tool call for real in `cwd`. No globals (env/cwd) touched,
// so concurrent compiles in different workspaces cannot interfere.
import { createCodingTools, createReadTool } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { posix, relative, sep } from "node:path";
import type { Call, Step, TurnPlan } from "./ir.ts";
import type { Msg } from "./prune.ts";

export interface ToolOutcome {
  content: Msg[];
  details?: unknown;
  isError: boolean;
}

export interface WorkspaceRunner {
  execute(call: Call, id: string): Promise<ToolOutcome>;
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

/** OpenAI-compatible tool-call id (`call_<h>|fc_<h>`), as DeepSeek/commandcode emit it. */
export function defaultCallId(): string {
  const h = `01a2${randomBytes(14).toString("hex")}`;
  return `call_${h}|fc_${h}`;
}

/** Pi's built-in coding tools bound to `cwd`. */
export function piRunner(cwd: string): WorkspaceRunner {
  const tools = Object.fromEntries(createCodingTools(cwd).map((t) => [t.name, t]));
  return {
    async execute(call, id) {
      const tool = tools[call.tool] as any;
      if (!tool) throw new Error(`no tool ${call.tool}`);
      try {
        const r = await tool.execute(id, call.args, new AbortController().signal, () => {});
        return { content: r.content, details: r.details, isError: false };
      } catch (e) {
        return { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true };
      }
    },
  };
}

const SHA = /^[0-9a-f]{7,40}$/i;

/** Repo-relative POSIX path, or throws for absolute / escaping paths. */
export function repoPath(raw: string): string {
  const p = posix.normalize(String(raw ?? "").replace(/\\/g, "/")).replace(/^\.\//, "");
  if (!p || p === "." || p === ".." || p.startsWith("../") || p.startsWith("/")) throw new Error(`invalid repo path: ${raw}`);
  return p;
}

export interface GitSnapshotOptions {
  cwd: string;
  /** Pinned commit (`as_of.sha`); null: snapshots only. */
  sha?: string | null;
  /** Exact text of files dirty at X (`file_snapshots`), preferred over `git show`. */
  snapshots?: Record<string, string>;
}

/** Text of `path` as of (sha, snapshots), or undefined. Never reads the live worktree. */
export function historicText(o: GitSnapshotOptions, path: string): string | undefined {
  const rel = repoPath(path);
  const snap = o.snapshots?.[rel] ?? o.snapshots?.[`./${rel}`];
  if (snap !== undefined) return snap;
  if (!o.sha || !SHA.test(o.sha)) return undefined;
  try {
    const buf = execFileSync("git", ["show", `${o.sha}:${rel}`], { cwd: o.cwd, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 });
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
    async execute(call, id) {
      if (call.tool === "read") {
        try {
          repoPath(call.args.path);
          const r = await read.execute(id, call.args, new AbortController().signal, () => {});
          return { content: r.content, details: r.details, isError: false };
        } catch (e) {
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
        const out = execFileSync("git", [argv[1], "--no-ext-diff", "--no-textconv", ...argv.slice(2)], { cwd: o.cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 4 << 20 });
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
  newId: () => string = defaultCallId,
): Promise<ExecutedTurn[]> {
  const out: ExecutedTurn[] = [];
  for (const step of steps as Step[]) {
    if ("user" in step) {
      out.push({ user: step.user });
      continue;
    }
    const calls: ExecutedCall[] = [];
    const planned = (step.calls ?? []).map((c) => ({ ...c, id: newId() }));
    for (const { recorded, ...c } of planned as (Call & { id: string; recorded?: { content: string; isError?: boolean } })[]) {
      // Recorded calls (e.g. plugin-injected steps) replay a fixed result and never touch the workspace.
      const result: ToolOutcome = recorded
        ? { content: [{ type: "text", text: recorded.content }], isError: Boolean(recorded.isError) }
        : await runner.execute(c as Call, c.id);
      if (result.isError && !step.expectError) {
        throw new Error(`compile tool failed (${c.tool}): ${result.content[0]?.text ?? ""}`);
      }
      calls.push({ id: c.id, tool: c.tool, args: c.args, result });
    }
    out.push({ think: step.think, say: step.say, calls });
  }
  return out;
}
