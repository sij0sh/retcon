// Stage 2 — Executor: runs each planned tool call for real in `cwd`. No globals (env/cwd) touched,
// so concurrent compiles in different workspaces cannot interfere.
import { createCodingTools } from "@earendil-works/pi-coding-agent";
import { randomBytes } from "node:crypto";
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
      // Recorded calls (recall prelude) replay a fixed result and never touch the workspace.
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
