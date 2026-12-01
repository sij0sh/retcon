// Shared harness: synthetic Pi history builder, session factory, metrics.
import {
  createAgentSession, createCodingTools, createExtensionRuntime, ModelRuntime, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { homedir } from "node:os";

export const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
export const PROVIDER = "commandcode";
export const MODEL_ID = "deepseek/deepseek-v4.1-flash";
export const THINKING = "max" as const;

// Agent's bash must find the same node we run on (mise shims don't resolve outside the repo).
process.env.PATH = `${dirname(process.execPath)}:${process.env.PATH}`;

/** ---------- Scenario script types ---------- */
export type Call =
  | { tool: "read"; args: { path: string; offset?: number; limit?: number } }
  | { tool: "bash"; args: { command: string; timeout?: number } }
  | { tool: "edit"; args: { path: string; edits: { oldText: string; newText: string }[] } }
  | { tool: "write"; args: { path: string; content: string } };

export type Step =
  | { user: string }
  /** One assistant turn: plaintext reasoning, optional visible text, then tool calls (all executed for real). */
  | { think: string; say?: string; calls?: Call[]; expectError?: boolean };

export interface Scenario {
  id: string;
  title: string;
  /** Friction point this scenario probes. */
  angle: string;
  /** Scripted history; a function gets the fresh workspace (e.g. for deterministic pre-flight). */
  steps: Step[] | ((cwd: string) => Step[]);
  /** git init + baseline commit before history replay (env parity). */
  git?: boolean;
  /** Fork variants by arm name: transform the built history (pruning). If set, every arm is a fork. */
  variants?: Record<string, (h: BuiltHistory) => BuiltHistory & { dropped?: string[] }>;
  /** Mutations applied to disk after the history and before continuation (e.g. teammate drift). */
  afterHistory?: (cwd: string) => void;
  /** Gold-standard handoff (arm A, handoff-style runs). */
  handoff?: string;
  /** Continuation instruction given to both arms. */
  continuation: string;
  /** Hidden grader: returns named checks. */
  grade: (cwd: string, ctx: GradeCtx) => Record<string, boolean | number | string>;
}
export interface GradeCtx { before: Map<string, string>; after: Map<string, string> }

/** ---------- filesystem helpers ---------- */
export function snapshotTree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".pi" || e.name === ".git") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.set(relative(dir, p), readFileSync(p, "utf8"));
    }
  };
  walk(dir);
  return out;
}
export const sha = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 10);

export function freshWorkspace(dest: string) {
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(join(ROOT, "fixture/base"), dest, { recursive: true });
}

/** ---------- synthetic history ---------- */
const hex = (n: number) => randomBytes(n).toString("hex");
const callId = () => { const h = `01a2${hex(14)}`; return `call_${h}|fc_${h}`; };
const tokens = (s: string) => Math.ceil(s.length / 3.6);

type Msg = Record<string, any>;

export interface BuiltHistory {
  messages: Msg[];
  /** Files (relative) read during the history, with the content hash at time of read. */
  reads: Map<string, string>;
}

/**
 * Execute a scenario script against `cwd` with Pi's real tools, producing the exact messages a live
 * Pi session would have recorded. No LLM is involved.
 */
export async function buildHistory(cwd: string, steps: Step[], startMs: number, toolDefs?: { name: string; execute: (...a: any[]) => any }[]): Promise<BuiltHistory> {
  const tools = Object.fromEntries((toolDefs ?? createCodingTools(cwd)).map((t) => [t.name, t]));
  const messages: Msg[] = [];
  const reads = new Map<string, string>();
  let clock = startMs;
  let ctx = 2600; // system prompt + tool schema tokens
  const tick = (ms: number) => (clock += ms);

  for (const step of steps) {
    if ("user" in step) {
      tick(20_000 + Math.random() * 40_000);
      messages.push({ role: "user", content: [{ type: "text", text: step.user }], timestamp: clock });
      ctx += tokens(step.user);
      continue;
    }
    const calls = (step.calls ?? []).map((c) => ({ ...c, id: callId() }));
    const content: Msg[] = [{ type: "thinking", thinking: step.think, thinkingSignature: "reasoning_content" }];
    if (step.say) content.push({ type: "text", text: step.say });
    for (const c of calls) content.push({ type: "toolCall", id: c.id, name: c.tool, arguments: c.args });
    const out = tokens(step.think) + tokens(step.say ?? "") + calls.reduce((n, c) => n + tokens(JSON.stringify(c.args)), 0);
    const dur = 1500 + out * 18 + Math.random() * 1500;
    tick(dur);
    messages.push({
      role: "assistant", content, api: "openai-completions", provider: PROVIDER, model: MODEL_ID,
      usage: { input: Math.round(ctx * 0.08), output: out, cacheRead: Math.round(ctx * 0.92), cacheWrite: 0, reasoning: tokens(step.think),
        totalTokens: ctx + out, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, totalFromProvider: false } },
      stopReason: calls.length ? "toolUse" : "stop", timestamp: clock, responseId: `chatcmpl-${hex(16)}`,
      rawStopReason: calls.length ? "tool_calls" : "stop", durationMs: Math.round(dur), thinkingLevel: THINKING,
    });
    ctx += out;
    for (const c of calls) {
      let result: { content: Msg[]; details?: unknown }; let isError = false;
      try {
        result = await (tools[c.tool] as any).execute(c.id, c.args, new AbortController().signal, () => {});
      } catch (e) {
        isError = true;
        result = { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], details: undefined };
      }
      if (isError && !step.expectError) throw new Error(`history step failed (${c.tool} ${JSON.stringify(c.args).slice(0, 200)}):\n${result.content[0]?.text}`);
      if (c.tool === "read") {
        const p = c.args.path;
        reads.set(p, sha(readFileSync(join(cwd, p), "utf8")));
      }
      tick(c.tool === "bash" ? 900 : 40);
      messages.push({ role: "toolResult", toolCallId: c.id, toolName: c.tool, content: result.content, details: result.details, isError, timestamp: clock });
      ctx += tokens(result.content.map((x: Msg) => x.text ?? "").join(""));
    }
  }
  return { messages, reads };
}

/** Write a "source" Pi session file as Pi itself would, then fork it like `/fork` does. */
export function writeSourceAndFork(cwd: string, sessionDir: string, history: BuiltHistory, startMs: number): { source: string; fork: string; manager: SessionManager } {
  mkdirSync(sessionDir, { recursive: true });
  const src = SessionManager.create(cwd, join(sessionDir, "source"));
  src.appendModelChange(PROVIDER, MODEL_ID);
  src.appendThinkingLevelChange(THINKING);
  for (const m of history.messages) src.appendMessage(m as any);
  const source = src.getSessionFile()!;
  // Pi only flushes a new session file once an assistant message exists; force it if needed.
  if (!existsSync(source)) throw new Error("source session was not persisted");
  // Rewrite timestamps in the source file to match the synthetic clock (header & entries).
  retime(source, startMs, history.messages);
  const manager = SessionManager.forkFrom(source, cwd, join(sessionDir, "fork"));
  return { source, fork: manager.getSessionFile()!, manager };
}

function retime(file: string, startMs: number, messages: Msg[]) {
  const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  let i = 0;
  for (const e of lines) {
    if (e.type === "message") e.timestamp = new Date(messages[i++]?.timestamp ?? startMs).toISOString();
    else e.timestamp = new Date(startMs - 500).toISOString();
  }
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

/** ---------- live agent ---------- */
let runtimePromise: Promise<ModelRuntime> | undefined;
export function modelRuntime() {
  const agentDir = join(homedir(), ".pi/agent");
  runtimePromise ??= ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json") });
  return runtimePromise;
}

function bareLoader() {
  const runtime = createExtensionRuntime();
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime }),
    getSkills: () => ({ skills: [], diagnostics: [] }), getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }), getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => undefined, getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources: () => {}, reload: async () => {},
  } as any;
}

export async function openSession(cwd: string, sessionManager: SessionManager, customTools?: any[]) {
  const mr = await modelRuntime();
  const model = mr.getModel(PROVIDER, MODEL_ID);
  if (!model) throw new Error(`model ${PROVIDER}/${MODEL_ID} not found`);
  const { session } = await createAgentSession({
    cwd, model, modelRuntime: mr, thinkingLevel: THINKING, resourceLoader: bareLoader(), sessionManager,
    tools: ["read", "bash", "edit", "write"], customTools,
    settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: true } }),
  });
  return session;
}
