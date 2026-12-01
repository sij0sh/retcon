// Real-repo A/B & checkpoint bench runner:
//   Mode 1 (A/B):           --bench <id,id> --arms A,B --trials 2
//   Mode 2 (Deterministic): --bench <id> --arms B --checkpoint <curated.json> [--thinking off|low|high|max]
//   Mode 3 (Single-arm):    --bench <id> --arms B --trials 1 [--dry]
// Usage: node --experimental-strip-types evals/bench/run-bench.ts [options]
import {
  createAgentSession,
  createExtensionRuntime,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { compileCheckpoint, DEFAULT_MODEL, DEFAULT_PROVIDER } from "../../src/compile.ts";
import { curateCheckpoint, type CurateResult } from "../../src/curate.ts";
import type { CuratedCheckpoint, ThinkingLevel } from "../../src/manifest.ts";
import type { Msg } from "../../src/prune.ts";
import { BENCHES, neutralWorkspace, type Bench } from "./benchmarks.ts";
import { sandboxTools } from "./sandbox.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const argv = process.argv.slice(2);
const opt = (k: string, d?: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const IDS = (opt("bench", "worq-runtime-defaults") ?? "worq-runtime-defaults").split(",");
const ARMS = (opt("arms", "A,B") ?? "A,B").split(",");
const TRIALS = Number(opt("trials", "2"));
const CONC = Number(opt("concurrency", "4"));
const TIMEOUT_MIN = Number(opt("timeout", "30"));
const OUT = join(ROOT, "runs", opt("out") ?? `bench-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`);
const DRY = argv.includes("--dry");
const PARALLEL_ARMS = argv.includes("--parallel-arms");
const CHECKPOINT_FILE = opt("checkpoint");
const THINKING_OVERRIDE = opt("thinking") as ThinkingLevel | undefined;
const PROVIDER = opt("provider") ?? DEFAULT_PROVIDER;
const MODEL_ID = opt("model") ?? DEFAULT_MODEL;
const CONTINUE = "Proceed with the task.";

const benches = IDS.map(
  (id) => BENCHES.find((b) => b.id === id) ?? (() => { throw new Error(`unknown bench ${id}`); })(),
);

/** Commands that would let an agent read the future (recordings, other refs) — flagged, not blocked. */
const LEAK =
  /\.pi\/agent\/sessions|\.claude\/projects|\.codex\/sessions|remember\.py|git (log|show|fetch)[^|;]*(--all|origin)|Projects\/(pi-extensions|sim-engine)\//;

const sbx = (b: Bench, ws: string) => ({
  ws,
  rw: Object.values(b.env ?? {}).filter((v) => v.startsWith("/")),
});

function bareLoader() {
  const runtime = createExtensionRuntime();
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => undefined,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  } as any;
}

async function openSession(
  cwd: string,
  sessionManager: SessionManager,
  customTools: ToolDefinition[],
  thinkingLevel: ThinkingLevel = "low",
) {
  const agentDir = join(homedir(), ".pi/agent");
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
  });
  const model = modelRuntime.getModel(PROVIDER, MODEL_ID);
  if (!model) throw new Error(`Worker model ${PROVIDER}/${MODEL_ID} not found`);
  const { session } = await createAgentSession({
    cwd,
    model,
    modelRuntime,
    thinkingLevel: thinkingLevel as any,
    resourceLoader: bareLoader(),
    sessionManager,
    noTools: "builtin",
    customTools,
    settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: true } }),
  });
  return session;
}

function loadCheckpointFile(file: string): { checkpoint: CuratedCheckpoint; stats?: CurateResult["stats"] } {
  const raw = JSON.parse(readFileSync(resolve(file), "utf8"));
  if (raw?.checkpoint && raw.checkpoint.schema_version === 2) {
    return { checkpoint: raw.checkpoint as CuratedCheckpoint, stats: raw.stats };
  }
  if (raw?.schema_version === 2) {
    return { checkpoint: raw as CuratedCheckpoint };
  }
  throw new Error(`${file} is not a v2 CuratedCheckpoint or CurateResult`);
}

async function prep(b: Bench): Promise<{ curated?: CurateResult; checkpoint?: CuratedCheckpoint }> {
  const dir = join(OUT, b.id);
  mkdirSync(dir, { recursive: true });
  for (const [k, v] of Object.entries(b.env ?? {})) process.env[k] = v;

  if (CHECKPOINT_FILE) {
    const loaded = loadCheckpointFile(CHECKPOINT_FILE);
    const checkpoint: CuratedCheckpoint = THINKING_OVERRIDE
      ? { ...loaded.checkpoint, recommended_thinking: THINKING_OVERRIDE }
      : loaded.checkpoint;
    writeFileSync(join(dir, "curated.json"), JSON.stringify({ checkpoint, stats: loaded.stats }, null, 2));
    console.log(`[checkpoint] ${b.id} loaded=${CHECKPOINT_FILE} files=${checkpoint.files.length} thinking=${checkpoint.recommended_thinking}`);
    return { checkpoint };
  }

  if (!ARMS.includes("B")) {
    return {};
  }

  const ws = neutralWorkspace(b, join(dir, "_prep"));
  if (b.warm) {
    console.log(`[warm] ${b.id}: ${b.warm}`);
    try { execFileSync("bash", ["-lc", b.warm], { cwd: ws, stdio: "inherit", timeout: 3_600_000 }); } catch {}
  }

  const curated = await curateCheckpoint({
    cwd: ws,
    goal: b.goal,
    provider: PROVIDER,
    model: MODEL_ID,
  });
  if (THINKING_OVERRIDE) {
    curated.checkpoint = { ...curated.checkpoint, recommended_thinking: THINKING_OVERRIDE };
  }
  writeFileSync(join(dir, "curated.json"), JSON.stringify(curated, null, 2));
  const compiled = await compileCheckpoint({
    cwd: ws,
    checkpoint: curated.checkpoint,
    outDir: join(dir, "_preview"),
    provider: PROVIDER,
    model: MODEL_ID,
    thinking: curated.checkpoint.recommended_thinking,
  });
  console.log(
    `[curate] ${b.id} ${curated.stats.wallMs}ms turns=${curated.stats.turns} files=${compiled.files.length} (${compiled.readBytes}B) thinking=${compiled.thinking} checkpoint≈${compiled.approxTokens}tok`,
  );
  rmSync(dirname(ws), { recursive: true, force: true });
  rmSync(join(dir, "_preview"), { recursive: true, force: true });
  return { curated, checkpoint: curated.checkpoint };
}

async function runOne(b: Bench, checkpoint: CuratedCheckpoint | undefined, arm: string, trial: number, curatorStats?: CurateResult["stats"]) {
  const dir = join(OUT, b.id, `${arm}-${trial}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const ws = neutralWorkspace(b, join(dir, "ws"));
  const tools = sandboxTools(sbx(b, ws));

  let manager: SessionManager;
  let prompt: string;
  let seededReads = new Set<string>();
  let checkpointTokens = 0;
  let thinking: ThinkingLevel = THINKING_OVERRIDE ?? "low";

  if (arm === "B") {
    if (!checkpoint) throw new Error(`${b.id}: arm B requires a checkpoint`);
    const compiled = await compileCheckpoint({
      cwd: ws,
      checkpoint,
      outDir: dir,
      provider: PROVIDER,
      model: MODEL_ID,
      thinking: THINKING_OVERRIDE ?? checkpoint.recommended_thinking,
    });
    checkpointTokens = compiled.approxTokens;
    seededReads = new Set(compiled.files);
    thinking = compiled.thinking;
    manager = SessionManager.open(compiled.fork, join(dir, "sessions", "fork"));
    prompt = CONTINUE;
  } else {
    manager = SessionManager.create(ws, join(dir, "sessions", "fresh"));
    prompt = b.goal;
  }

  const session = await openSession(ws, manager, tools, thinking);
  const seeded = session.messages.length;
  const t0 = Date.now();
  const timer = setTimeout(() => session.abort(), TIMEOUT_MIN * 60e3);
  let error: string | undefined;
  try {
    await session.prompt(prompt);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  clearTimeout(timer);
  const wall = Date.now() - t0;
  const msgs = session.messages.slice(seeded) as Msg[];
  const sessionFile = session.sessionFile ?? "";
  session.dispose();

  const metrics = measure(msgs, seededReads, wall, checkpoint?.task.targets ?? []);
  let grade: Record<string, unknown> = {};
  try {
    grade = b.grade(ws, b);
  } catch (e) {
    grade = { gradeError: String(e).slice(0, 300) };
  }
  const result = {
    bench: b.id,
    arm,
    trial,
    error,
    grade,
    metrics,
    checkpointTokens,
    curator: arm === "B" ? curatorStats : undefined,
    promptChars: prompt.length,
    sessionFile,
  };
  writeFileSync(join(dir, "result.json"), JSON.stringify(result, null, 2));
  writeFileSync(join(dir, "transcript.md"), transcript(b, arm, prompt, msgs));
  console.log(
    `[done] ${b.id} ${arm}-${trial} ${Math.round(wall / 1000)}s calls=${metrics.toolCalls} 1stEdit@${metrics.callsBeforeFirstEdit} reReads=${metrics.reReads} leak=${metrics.leakCalls} grade=${JSON.stringify(grade)}${error ? ` ERR ${error}` : ""}`,
  );
  return result;
}

function measure(msgs: Msg[], seeded: Set<string>, wall: number, targetList: string[]) {
  const as = msgs.filter((x) => x.role === "assistant");
  const calls = as.flatMap((x) => (x.content as Msg[]).filter((c) => c.type === "toolCall"));
  const res = new Map(msgs.filter((x) => x.role === "toolResult").map((x) => [x.toolCallId, x]));
  const targets = new Set(targetList);
  let firstEdit = -1, reReads = 0, edits = 0, editErrors = 0, leakCalls = 0, targetEdits = 0, testRuns = 0;
  const seq: string[] = [];
  calls.forEach((c, i) => {
    const a = c.arguments ?? {};
    const cmd = String(a.command ?? "");
    const p = String(a.path ?? "").replace(/^\.\//, "");
    if (c.name === "read" && seeded.has(p)) reReads++;
    if (c.name === "bash") {
      for (const s of seeded) {
        if (new RegExp(`\\b(cat|sed|head|tail|less|nl|rg|grep)\\b[^|;&]*${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(cmd)) {
          reReads++;
        }
      }
    }
    if (c.name === "edit" || c.name === "write") {
      edits++;
      if (firstEdit < 0) firstEdit = i;
      if (res.get(c.id)?.isError) editErrors++;
      if (targets.has(p)) targetEdits++;
    }
    if (c.name === "bash" && LEAK.test(cmd)) leakCalls++;
    if (c.name === "bash" && /\b(npm (run )?test|node --test|cargo test|pytest)\b/.test(cmd)) testRuns++;
    seq.push(c.name === "bash" ? `bash:${cmd.slice(0, 70).replace(/\n/g, " ")}` : `${c.name}:${p}`);
  });
  const u = as.reduce(
    (t, x) => ({
      input: t.input + (x.usage?.input ?? 0),
      cacheRead: t.cacheRead + (x.usage?.cacheRead ?? 0),
      output: t.output + (x.usage?.output ?? 0),
      reasoning: t.reasoning + (x.usage?.reasoning ?? 0),
    }),
    { input: 0, cacheRead: 0, output: 0, reasoning: 0 },
  );
  const think = as.flatMap((x) => (x.content as Msg[]).filter((c) => c.type === "thinking")).reduce((n, c) => n + (c.thinking?.length ?? 0), 0);
  const text = (x: Msg) => (x.content as Msg[]).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  return {
    turns: as.length,
    toolCalls: calls.length,
    callsBeforeFirstEdit: firstEdit < 0 ? null : firstEdit,
    reReads,
    edits,
    editErrors,
    targetEdits,
    testRuns,
    leakCalls,
    ...u,
    thinkChars: think,
    wallSec: Math.round(wall / 1000),
    stopReason: as.at(-1)?.stopReason,
    finalText: text(as.at(-1) ?? { content: [] }).slice(0, 2000),
    sequence: seq,
  };
}

function transcript(b: Bench, arm: string, prompt: string, msgs: Msg[]) {
  const out = [`# ${b.id} — arm ${arm}\n`, `## Prompt\n\n${prompt.slice(0, 3000)}\n`];
  for (const x of msgs) {
    if (x.role === "assistant") {
      for (const c of x.content as Msg[]) {
        if (c.type === "thinking" && c.thinking) out.push(`**thinking:** ${c.thinking.slice(0, 1500).replace(/\n/g, " ")}`);
        if (c.type === "text" && c.text) out.push(`**assistant:** ${c.text}`);
        if (c.type === "toolCall") out.push(`**→ ${c.name}** \`${JSON.stringify(c.arguments).slice(0, 500)}\``);
      }
    }
    if (x.role === "toolResult") {
      out.push(`<details><summary>${x.isError ? "❌ " : ""}${x.toolName}</summary>\n\n\`\`\`\n${(x.content as Msg[]).map((c) => c.text ?? "").join("").slice(0, 1500)}\n\`\`\`\n</details>`);
    }
  }
  return out.join("\n\n");
}

mkdirSync(OUT, { recursive: true });
const prepared = new Map<string, { curated?: CurateResult; checkpoint?: CuratedCheckpoint }>();
for (const b of benches) prepared.set(b.id, await prep(b));
if (DRY) {
  console.log(`dry run: ${OUT}`);
  process.exit(0);
}

const jobs: (() => Promise<unknown>)[] = [];
for (let t = 1; t <= TRIALS; t++) {
  for (const b of benches) {
    for (const arm of ARMS) {
      jobs.push(() => {
        const { curated, checkpoint } = prepared.get(b.id)!;
        return runOne(b, checkpoint, arm, t, curated?.stats).catch((e) => {
          console.error(`[fail] ${b.id} ${arm}-${t}`, e);
          return { bench: b.id, arm, trial: t, error: String(e) };
        });
      });
    }
  }
}

const results: unknown[] = [];
if (PARALLEL_ARMS) {
  for (let t = 1; t <= TRIALS; t++) {
    for (const b of benches) {
      const { curated, checkpoint } = prepared.get(b.id)!;
      console.log(`[trial ${t}] ${b.id}: ${ARMS.join(",")} in parallel`);
      const rs = await Promise.all(
        ARMS.map((arm) =>
          runOne(b, checkpoint, arm, t, curated?.stats).catch((e) => {
            console.error(`[fail] ${b.id} ${arm}-${t}`, e);
            return { bench: b.id, arm, trial: t, error: String(e) };
          }),
        ),
      );
      results.push(...rs);
      writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
    }
  }
  console.log(`results: ${join(OUT, "results.json")}`);
  process.exit(0);
}

let next = 0;
await Promise.all(
  Array.from({ length: CONC }, async () => {
    while (next < jobs.length) {
      const j = jobs[next++];
      results.push(await j());
      writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
    }
  }),
);
console.log(`results: ${join(OUT, "results.json")}`);
process.exit(0);
