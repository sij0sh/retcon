import {
  createAgentSession,
  createExtensionRuntime,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from "./compile.ts";
import type { CuratedCheckpoint, ThinkingLevel } from "./manifest.ts";

const CURATOR_SYSTEM = `You are a read-only checkpoint curator for a coding agent.
Your job is to inspect the repository and (when available) query the \`remember\` skill so a downstream worker wakes up ready to implement immediately.

Rules:
- NEVER modify repository files. Use only read-only inspection (\`read\`, \`git status\`, \`git log\`, \`rg\`, \`remember.py\`).
- Verify any historical leads from \`remember\` against current source before including them. Drop superseded past asks, raw cites, and environment/harness errors.
- Pick only the files the worker actually needs to read first (target files, direct consumers, and key tests — stay under ~48 KB total).
- Choose \`recommended_thinking\` for the worker:
  - "off": unambiguous spec, <=3 files, clear baseline.
  - "low": default for multi-file edits, bugfixes, or minor design choices.
  - "high": ambiguous spec, cross-module refactor, or tricky concurrency/lifecycle wiring.
  - "max": only if the problem is unusually deep or previously failed.
- Write \`orient_think\` and \`closing_anchor.think\` in terse, telegraphic notes (1-2 short sentences, no fluff). Omit both if \`recommended_thinking\` is "off".
- Finish by calling \`submit_checkpoint\`.`;

const SUBMIT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["recommended_thinking", "files", "closing_anchor"],
  properties: {
    recommended_thinking: { type: "string", enum: ["off", "low", "high", "max"] },
    files: { type: "array", items: { type: "string" }, maxItems: 16 },
    targets: { type: "array", items: { type: "string" }, maxItems: 8 },
    baseline_cmd: { type: "string" },
    verified_invariants: { type: "array", items: { type: "string" }, maxItems: 5 },
    verified_pitfalls: { type: "array", items: { type: "string" }, maxItems: 3 },
    orient_think: { type: "string" },
    closing_anchor: {
      type: "object",
      additionalProperties: false,
      required: ["say"],
      properties: {
        think: { type: "string" },
        say: { type: "string" },
      },
    },
  },
};

function bareLoader(systemPrompt: string) {
  const runtime = createExtensionRuntime();
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => systemPrompt,
    getSystemPromptSource: () => "retcon-curator",
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  } as any;
}

export interface CurateResult {
  checkpoint: CuratedCheckpoint;
  stats: {
    wallMs: number;
    turns: number;
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
  };
}

export async function curateCheckpoint(opts: {
  cwd: string;
  goal: string;
  rememberDir?: string;
  provider?: string;
  model?: string;
  thinking?: ThinkingLevel;
  maxReadBytes?: number;
}): Promise<CurateResult> {
  const agentDir = join(homedir(), ".pi/agent");
  const mr = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
  });
  const provider = opts.provider ?? DEFAULT_PROVIDER;
  const modelId = opts.model ?? DEFAULT_MODEL;
  const model = mr.getModel(provider, modelId);
  if (!model) throw new Error(`Curator model ${provider}/${modelId} not found`);

  let submitted: any;
  const submitTool: ToolDefinition = {
    name: "submit_checkpoint",
    label: "submit_checkpoint",
    description: "Submit the curated checkpoint specification for the downstream worker.",
    parameters: SUBMIT_SCHEMA as any,
    async execute(_id, params) {
      submitted = params;
      return {
        content: [{ type: "text", text: "Checkpoint recorded. End your turn now." }],
        details: undefined,
      };
    },
  };

  const rememberPath =
    opts.rememberDir ?? join(homedir(), ".agents/skills/remember/scripts/remember.py");
  const hasRemember = existsSync(rememberPath);

  const sessionManager = SessionManager.inMemory(opts.cwd);
  const { session } = await createAgentSession({
    cwd: opts.cwd,
    model,
    modelRuntime: mr,
    thinkingLevel: (opts.thinking ?? "low") as any,
    resourceLoader: bareLoader(CURATOR_SYSTEM),
    sessionManager,
    tools: ["read", "bash", "submit_checkpoint"],
    customTools: [submitTool],
    settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: true } }),
  });

  const prompt = [
    `Task for the downstream worker:\n${opts.goal}`,
    hasRemember
      ? `The \`remember\` skill is available at \`python3 ${rememberPath}\`. Use \`investigate\`, \`inspect\`, or \`trace\` with \`--format table\` only if past sessions or commits may hold non-obvious pitfalls or invariants.`
      : "No `remember` skill found; rely on repository files and git history.",
    "Inspect the repo, verify what matters, and call `submit_checkpoint`.",
  ].join("\n\n");

  const t0 = Date.now();
  try {
    await session.prompt(prompt);
  } finally {
    const msgs = session.messages as Record<string, any>[];
    session.dispose();

    if (!submitted) {
      throw new Error("Curator finished without calling submit_checkpoint");
    }

    const assistants = msgs.filter((m) => m.role === "assistant");
    const stats = assistants.reduce(
      (acc, m) => ({
        wallMs: Date.now() - t0,
        turns: acc.turns + 1,
        inputTokens: acc.inputTokens + (m.usage?.input ?? 0) + (m.usage?.cacheRead ?? 0),
        outputTokens: acc.outputTokens + (m.usage?.output ?? 0),
        reasoningTokens: acc.reasoningTokens + (m.usage?.reasoning ?? 0),
      }),
      { wallMs: 0, turns: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0 },
    );

    const checkpoint: CuratedCheckpoint = {
      schema_version: 2,
      task: {
        goal: opts.goal,
        targets: submitted.targets,
      },
      recommended_thinking: submitted.recommended_thinking,
      files: submitted.files,
      ...(submitted.baseline_cmd ? { baseline_cmd: submitted.baseline_cmd } : {}),
      ...(submitted.verified_invariants?.length ? { verified_invariants: submitted.verified_invariants } : {}),
      ...(submitted.verified_pitfalls?.length ? { verified_pitfalls: submitted.verified_pitfalls } : {}),
      ...(submitted.orient_think ? { orient_think: submitted.orient_think } : {}),
      closing_anchor: submitted.closing_anchor,
      ...(opts.maxReadBytes ? { options: { maxReadBytes: opts.maxReadBytes } } : {}),
    };

    return { checkpoint, stats };
  }
}
