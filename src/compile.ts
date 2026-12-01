import { createCodingTools, SessionManager } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { selectFiles, type CuratedCheckpoint, type ThinkingLevel } from "./manifest.ts";
import { approxTokens, type Msg } from "./prune.ts";

export const DEFAULT_PROVIDER = "commandcode";
export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";
export const DEFAULT_THINKING: ThinkingLevel = "low";

export type Call =
  | { tool: "read"; args: { path: string; offset?: number; limit?: number } }
  | { tool: "bash"; args: { command: string; timeout?: number } };

export type Step =
  | { user: string }
  | { think?: string; say?: string; calls?: Call[]; expectError?: boolean };

const hex = (n: number) => randomBytes(n).toString("hex");
const callId = () => {
  const h = `01a2${hex(14)}`;
  return `call_${h}|fc_${h}`;
};
const tokens = (s: string) => Math.ceil(s.length / 3.6);

export function gitState(cwd: string) {
  const run = (...a: string[]) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    run("rev-parse", "--git-dir");
  } catch {
    return { repo: false as const, head: "", branch: "", dirty: false };
  }
  const head = (() => { try { return run("rev-parse", "HEAD"); } catch { return ""; } })();
  const branch = (() => { try { return run("rev-parse", "--abbrev-ref", "HEAD"); } catch { return ""; } })();
  const dirty = run("status", "--porcelain").length > 0;
  return { repo: true as const, head, branch, dirty };
}

export function compileSteps(
  cp: CuratedCheckpoint,
  repo: { repo: boolean; head: string; branch: string; dirty: boolean },
  thinking: ThinkingLevel,
): Step[] {
  const steps: Step[] = [];
  const useThink = thinking !== "off";

  // Turn 1: User task + verified human invariants (no raw cites, no past asks).
  const sections = [cp.task.goal];
  if (cp.verified_invariants?.length) {
    sections.push(`Hard constraints:\n${cp.verified_invariants.map((x) => `- ${x}`).join("\n")}`);
  }
  if (cp.verified_pitfalls?.length) {
    sections.push(`Verified notes:\n${cp.verified_pitfalls.map((x) => `- ${x}`).join("\n")}`);
  }
  steps.push({ user: sections.join("\n\n") });

  // Turn 2: Real git state + real file reads.
  const orientCalls: Call[] = [
    ...(repo.repo ? [{ tool: "bash" as const, args: { command: "git status -sb && git log -n 5 --oneline" } }] : []),
    ...cp.files.map((path): Call => ({ tool: "read", args: { path } })),
  ];
  if (orientCalls.length) {
    steps.push({
      ...(useThink
        ? { think: cp.orient_think ?? "Let me check git status and read the relevant files." }
        : {}),
      calls: orientCalls,
      expectError: true,
    });
  }

  // Turn 3 (optional): Real baseline test run (no thinking block — matches DeepSeek's native cadence).
  if (cp.baseline_cmd) {
    steps.push({
      calls: [{ tool: "bash", args: { command: cp.baseline_cmd } }],
      expectError: true,
    });
  }

  // Turn 4: Closing status anchor restating the task.
  steps.push({
    ...(useThink
      ? { think: cp.closing_anchor.think ?? "Files and baseline loaded. Ready to implement." }
      : {}),
    say: cp.closing_anchor.say,
  });

  return steps;
}

export async function buildHistory(
  cwd: string,
  steps: Step[],
  startMs: number,
  opts: { provider?: string; model?: string; thinking?: ThinkingLevel } = {},
): Promise<Msg[]> {
  const tools = Object.fromEntries(createCodingTools(cwd).map((t) => [t.name, t]));
  const provider = opts.provider ?? DEFAULT_PROVIDER;
  const model = opts.model ?? DEFAULT_MODEL;
  const thinking = opts.thinking ?? DEFAULT_THINKING;
  const messages: Msg[] = [];
  let clock = startMs;
  let ctx = 2600;

  for (const step of steps) {
    if ("user" in step) {
      clock += 25_000;
      messages.push({ role: "user", content: [{ type: "text", text: step.user }], timestamp: clock });
      ctx += tokens(step.user);
      continue;
    }
    const calls = (step.calls ?? []).map((c) => ({ ...c, id: callId() }));
    const content: Msg[] = [];
    if (thinking !== "off" && step.think) {
      content.push({ type: "thinking", thinking: step.think, thinkingSignature: "reasoning_content" });
    }
    if (step.say) content.push({ type: "text", text: step.say });
    for (const c of calls) content.push({ type: "toolCall", id: c.id, name: c.tool, arguments: c.args });

    const thinkTok = thinking !== "off" && step.think ? tokens(step.think) : 0;
    const out =
      thinkTok +
      tokens(step.say ?? "") +
      calls.reduce((n, c) => n + tokens(JSON.stringify(c.args)), 0);
    const dur = 1500 + out * 18;
    clock += dur;
    messages.push({
      role: "assistant",
      content,
      api: "openai-completions",
      provider,
      model,
      usage: {
        input: Math.round(ctx * 0.08),
        output: out,
        cacheRead: Math.round(ctx * 0.92),
        cacheWrite: 0,
        reasoning: thinkTok,
        totalTokens: ctx + out,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, totalFromProvider: false },
      },
      stopReason: calls.length ? "toolUse" : "stop",
      timestamp: clock,
      responseId: `chatcmpl-${hex(16)}`,
      rawStopReason: calls.length ? "tool_calls" : "stop",
      durationMs: Math.round(dur),
      thinkingLevel: thinking,
    });
    ctx += out;

    for (const c of calls) {
      let result: { content: Msg[]; details?: unknown };
      let isError = false;
      try {
        result = await (tools[c.tool] as any).execute(c.id, c.args, new AbortController().signal, () => {});
      } catch (e) {
        isError = true;
        result = { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] };
      }
      if (isError && !step.expectError) {
        throw new Error(`compile tool failed (${c.tool}): ${result.content[0]?.text ?? ""}`);
      }
      clock += c.tool === "bash" ? 900 : 40;
      messages.push({
        role: "toolResult",
        toolCallId: c.id,
        toolName: c.tool,
        content: result.content,
        details: result.details,
        isError,
        timestamp: clock,
      });
      ctx += tokens(result.content.map((x: Msg) => x.text ?? "").join(""));
    }
  }
  return messages;
}

export function writeForkedSession(
  cwd: string,
  sessionDir: string,
  messages: Msg[],
  startMs: number,
  opts: { provider?: string; model?: string; thinking?: ThinkingLevel } = {},
) {
  mkdirSync(sessionDir, { recursive: true });
  const src = SessionManager.create(cwd, join(sessionDir, "source"));
  src.appendModelChange(opts.provider ?? DEFAULT_PROVIDER, opts.model ?? DEFAULT_MODEL);
  src.appendThinkingLevelChange((opts.thinking ?? DEFAULT_THINKING) as any);
  for (const m of messages) src.appendMessage(m as any);
  const source = src.getSessionFile()!;
  if (!existsSync(source)) throw new Error("source session was not persisted");

  const lines = readFileSync(source, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  let i = 0;
  for (const e of lines) {
    e.timestamp = new Date(
      e.type === "message" ? (messages[i++]?.timestamp ?? startMs) : startMs - 500,
    ).toISOString();
  }
  writeFileSync(source, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

  const manager = SessionManager.forkFrom(source, cwd, join(sessionDir, "fork"));
  return { source, fork: manager.getSessionFile()! };
}

export async function compileCheckpoint(opts: {
  cwd: string;
  checkpoint: CuratedCheckpoint;
  outDir: string;
  provider?: string;
  model?: string;
  thinking?: ThinkingLevel;
}) {
  const thinking = opts.thinking ?? opts.checkpoint.recommended_thinking ?? DEFAULT_THINKING;
  const { selected, omitted, bytes } = selectFiles(
    opts.cwd,
    opts.checkpoint.files,
    opts.checkpoint.options?.maxReadBytes ?? 48_000,
  );
  const effective: CuratedCheckpoint = { ...opts.checkpoint, files: selected };
  const repo = gitState(opts.cwd);
  const startMs = Date.now() - 3600e3;
  const steps = compileSteps(effective, repo, thinking);
  const messages = await buildHistory(opts.cwd, steps, startMs, {
    provider: opts.provider,
    model: opts.model,
    thinking,
  });
  const { source, fork } = writeForkedSession(opts.cwd, join(opts.outDir, "sessions"), messages, startMs, {
    provider: opts.provider,
    model: opts.model,
    thinking,
  });

  return {
    fork,
    source,
    thinking,
    files: selected,
    omitted,
    readBytes: bytes,
    approxTokens: approxTokens(messages),
    messageCount: messages.length,
    gitRepo: repo.repo,
  };
}
