// Real-repo A/B & checkpoint bench runner:
//   Mode 1 (A/B):           --bench <id,id> --arms A,B --trials 2
//   Mode 2 (Deterministic): --bench <id> --arms B --checkpoint <curated.json> [--thinking off|low|high|max]
//   Mode 3 (Single-arm):    --bench <id> --arms B --trials 1 [--dry]
//   Prompt shape:           --prompt-style plain|contract|prose (see src/compile.ts renderTurn1)
//   Real preview:           --dry compiles once and writes <out>/<bench>/_preview/{turn1.txt,preview.json,seededThinks.txt}
//   Trial slices:           --trial-start <n>; reruns merge into results.json instead of clobbering it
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
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { compileCheckpoint, DEFAULT_MODEL, DEFAULT_PROVIDER } from "../../src/compile.ts";
import { curateCheckpoint, type CurateResult } from "../../src/curate.ts";
import type { CuratedCheckpoint, ThinkingLevel } from "../../src/manifest.ts";
import { loadPiMessages, type Msg } from "../../src/prune.ts";
import { isFileWrite } from "./analyze-continuation.ts";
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
const TRIAL_START = Number(opt("trial-start", "1"));
const PROMPT_STYLES = ["plain", "contract", "prose"] as const;
const PROMPT_STYLE = (() => {
  const v = opt("prompt-style");
  if (v === undefined) return undefined;
  if (!(PROMPT_STYLES as readonly string[]).includes(v)) {
    throw new Error(`unknown --prompt-style ${v} (expected ${PROMPT_STYLES.join("|")})`);
  }
  return v as (typeof PROMPT_STYLES)[number];
})();
const THINKING_OVERRIDE = opt("thinking") as ThinkingLevel | undefined;
const PROVIDER = opt("provider") ?? DEFAULT_PROVIDER;
const MODEL_ID = opt("model") ?? DEFAULT_MODEL;
const CONTINUE = "Proceed with the task.";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const sha256File = (f: string) => sha256(readFileSync(f));

/** Neutralize Pi's <docs> section, which otherwise lists this repo's node_modules paths. */
const NO_DOCS_HANDLER = (event: any) => {
  if (event?.systemPromptOptions?.sections) event.systemPromptOptions.sections.docs = "(none)";
};
const checkpointShas = new Map<string, string>();

// Belt and braces for the same leak: if NO_DOCS_HANDLER never runs, Pi's doc paths resolve to an
// empty neutral dir instead of this repo's node_modules.
if (!process.env.PI_PACKAGE_DIR) {
  const neutralPkg = join(homedir(), ".cache", "pi-pkg");
  mkdirSync(neutralPkg, { recursive: true });
  process.env.PI_PACKAGE_DIR = neutralPkg;
}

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

/** A pre-loaded extension record (handlers already bound), which is what ExtensionRunner consumes. */
function noDocsExtension() {
  return {
    path: "inline:no-docs",
    resolvedPath: "inline:no-docs",
    hidden: true,
    sourceInfo: { name: "no-docs", path: "inline:no-docs", origin: "inline" },
    handlers: new Map([["before_agent_start", [NO_DOCS_HANDLER]]]),
    tools: new Map(),
    messageRenderers: new Map(),
    commands: new Map(),
    flags: new Map(),
    shortcuts: new Map(),
  } as any;
}

function bareLoader() {
  const runtime = createExtensionRuntime();
  return {
    getExtensions: () => ({ extensions: [noDocsExtension()], errors: [], runtime }),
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

/** Real --dry preview: compile once and dump Turn 1 plus the hashes every cell must share. */
async function preview(b: Bench, dir: string, checkpoint: CuratedCheckpoint, checkpointSha256: string) {
  const ws = neutralWorkspace(b, join(dir, "_prep"));
  const outDir = join(dir, "_preview");
  rmSync(outDir, { recursive: true, force: true });
  try {
    const compiled = await compileCheckpoint({
      cwd: ws,
      checkpoint,
      outDir,
      provider: PROVIDER,
      model: MODEL_ID,
      thinking: THINKING_OVERRIDE ?? checkpoint.recommended_thinking,
    });
    const forkMsgs = loadPiMessages(compiled.fork);
    const first = forkMsgs.find((m) => m.role === "user") as Msg | undefined;
    const text = (first?.content ?? []).filter((c: Msg) => c.type === "text").map((c: Msg) => c.text).join("\n");
    writeFileSync(join(outDir, "turn1.txt"), text);
    const seededThinks = forkMsgs
      .filter((m) => m.role === "assistant")
      .flatMap((m) => ((m.content ?? []) as Msg[]).filter((c) => c.type === "thinking").map((c) => (c as Msg).thinking ?? ""))
      .slice(0, 2);
    writeFileSync(join(outDir, "seededThinks.txt"), seededThinks.join("\n---\n"));
    writeFileSync(
      join(outDir, "preview.json"),
      JSON.stringify(
        {
          promptStyle: compiled.promptStyle,
          thinking: compiled.thinking,
          turn1Chars: compiled.turn1Chars,
          turn1Tokens: Math.ceil(compiled.turn1Chars / 3.6),
          prefixTokens: compiled.approxTokens,
          payloadSha256: compiled.payloadSha256,
          turn1Sha256: compiled.turn1Sha256,
          checkpointSha256,
        },
        null,
        2,
      ),
    );
    console.log(
      `[preview] ${b.id} style=${compiled.promptStyle} thinking=${compiled.thinking} turn1=${compiled.turn1Chars}ch prefix≈${compiled.approxTokens}tok payload=${compiled.payloadSha256.slice(0, 12)}`,
    );
  } finally {
    rmSync(dirname(ws), { recursive: true, force: true });
    rmSync(join(dir, "_prep"), { force: true });
  }
}

async function prep(b: Bench): Promise<{ curated?: CurateResult; checkpoint?: CuratedCheckpoint }> {
  const dir = join(OUT, b.id);
  mkdirSync(dir, { recursive: true });
  for (const [k, v] of Object.entries(b.env ?? {})) process.env[k] = v;

  if (CHECKPOINT_FILE) {
    const checkpointSha256 = sha256File(resolve(CHECKPOINT_FILE));
    checkpointShas.set(b.id, checkpointSha256);
    const loaded = loadCheckpointFile(CHECKPOINT_FILE);
    let checkpoint: CuratedCheckpoint = THINKING_OVERRIDE
      ? { ...loaded.checkpoint, recommended_thinking: THINKING_OVERRIDE }
      : loaded.checkpoint;
    if (PROMPT_STYLE) {
      checkpoint = { ...checkpoint, options: { ...checkpoint.options, prompt_style: PROMPT_STYLE } };
    }
    writeFileSync(join(dir, "curated.json"), JSON.stringify({ checkpoint, stats: loaded.stats }, null, 2));
    console.log(
      `[checkpoint] ${b.id} loaded=${CHECKPOINT_FILE} files=${checkpoint.files.length} thinking=${checkpoint.recommended_thinking} style=${checkpoint.options?.prompt_style ?? "plain"} sha=${checkpointSha256.slice(0, 12)}`,
    );
    if (DRY) await preview(b, dir, checkpoint, checkpointSha256);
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
  if (PROMPT_STYLE) {
    curated.checkpoint = { ...curated.checkpoint, options: { ...curated.checkpoint.options, prompt_style: PROMPT_STYLE } };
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
  let compiledInfo: { promptStyle: string; payloadSha256: string; turn1Sha256: string; turn1Chars: number; prefixTokens: number } | undefined;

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
    compiledInfo = {
      promptStyle: compiled.promptStyle,
      payloadSha256: compiled.payloadSha256,
      turn1Sha256: compiled.turn1Sha256,
      turn1Chars: compiled.turn1Chars,
      prefixTokens: compiled.approxTokens,
    };
    manager = SessionManager.open(compiled.fork, join(dir, "sessions", "fork"));
    prompt = CONTINUE;
  } else {
    manager = SessionManager.create(ws, join(dir, "sessions", "fresh"));
    prompt = b.goal;
  }

  const session = await openSession(ws, manager, tools, thinking);
  const seeded = session.messages.length;
  const t0 = Date.now();
  // A timed-out run stays in the wall-time medians at its capped value (survivor bias otherwise).
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; session.abort(); }, TIMEOUT_MIN * 60e3);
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

  const firstTurn = msgs.find((m) => m.role === "assistant");
  const firstTurnUsage = { input: firstTurn?.usage?.input ?? 0, cacheRead: firstTurn?.usage?.cacheRead ?? 0 };
  const envLeak = msgs.some(
    (m) => m.role === "toolResult" && /CLAUDE_CODE|API_KEY|SSH_AUTH_SOCK|retcon/.test((m.content as Msg[]).map((c) => c.text ?? "").join("\n")),
  );
  // Both diffs are read BEFORE grading: the grader writes the hidden test into the workspace.
  const diff = diffStats(ws);
  const fixOverlap = overlapWithFix(b, ws);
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
    timedOut,
    cell: { promptStyle: compiledInfo?.promptStyle ?? "plain", thinking },
    checkpointSha256: checkpointShas.get(b.id) ?? "",
    payloadSha256: compiledInfo?.payloadSha256 ?? "",
    turn1Sha256: compiledInfo?.turn1Sha256 ?? "",
    turn1Chars: compiledInfo?.turn1Chars ?? 0,
    prefixTokens: compiledInfo?.prefixTokens ?? 0,
    firstTurnUsage,
    write_paths: checkpoint?.task.write_paths ?? [],
    targets: checkpoint?.task.targets ?? [],
    diff,
    fixOverlap,
    envLeak,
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
    `[done] ${b.id} ${arm}-${trial} ${Math.round(wall / 1000)}s calls=${metrics.toolCalls} 1stEdit@${metrics.callsBeforeFirstEdit} reReads=${metrics.reReads} leak=${metrics.leakCalls} envLeak=${envLeak} grade=${JSON.stringify(grade)}${timedOut ? " TIMEOUT" : ""}${error ? ` ERR ${error}` : ""}`,
  );
  return result;
}

/** Diff of the agent's own edits, before the grader overlays anything. */
function diffStats(ws: string) {
  const run = (...a: string[]) => {
    try { return execFileSync("git", a, { cwd: ws, encoding: "utf8", maxBuffer: 64e6 }).trim(); } catch { return ""; }
  };
  const shortstat = run("diff", "--shortstat", "HEAD");
  return {
    files: run("diff", "--name-only", "HEAD").split("\n").filter(Boolean),
    insertions: Number(/(\d+) insertion/.exec(shortstat)?.[1] ?? 0),
    deletions: Number(/(\d+) deletion/.exec(shortstat)?.[1] ?? 0),
  };
}

/** Long added `src/` lines, the unit an answer leak actually shows up in. */
const leakLines = (patch: string) =>
  new Set(
    patch
      .split("\n")
      .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
      .map((l) => l.slice(1).trim())
      .filter((l) => l.length >= 40 && !/^import\b/.test(l)),
  );
const fixLineCache = new Map<string, Set<string>>();

/** How much of the real fix's added source the agent reproduced verbatim (leak threshold in §1). */
function overlapWithFix(b: Bench, ws: string) {
  let fix = fixLineCache.get(b.id);
  if (!fix) {
    try {
      fix = leakLines(execFileSync("git", ["-C", b.repo, "show", "--format=", b.fix, "--", "src"], { encoding: "utf8", maxBuffer: 64e6 }));
    } catch {
      fix = new Set<string>();
    }
    fixLineCache.set(b.id, fix);
  }
  let agent = new Set<string>();
  try {
    agent = leakLines(execFileSync("git", ["-C", ws, "diff", "HEAD", "--", "src"], { encoding: "utf8", maxBuffer: 64e6 }));
  } catch {}
  let matched = 0;
  for (const line of agent) if (fix.has(line)) matched++;
  return { matched, total: fix.size };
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
    } else if (c.name === "bash" && isFileWrite(cmd, seeded)) {
      edits++;
      if (firstEdit < 0) firstEdit = i;
      if (res.get(c.id)?.isError) editErrors++;
      if ([...targets].some((t) => t && cmd.includes(t))) targetEdits++;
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
for (let t = TRIAL_START; t < TRIAL_START + TRIALS; t++) {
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

// Reruns must not clobber other trials: keep the previous file, drop only the planned keys.
const plannedKeys = new Set<string>();
for (let t = TRIAL_START; t < TRIAL_START + TRIALS; t++)
  for (const b of benches) for (const arm of ARMS) plannedKeys.add(`${b.id}|${arm}|${t}`);
const results: unknown[] = (() => {
  const file = join(OUT, "results.json");
  if (!existsSync(file)) return [];
  try {
    const prev = JSON.parse(readFileSync(file, "utf8")) as { bench?: string; arm?: string; trial?: number }[];
    return prev.filter((r) => !plannedKeys.has(`${r?.bench}|${r?.arm}|${r?.trial}`));
  } catch {
    return [];
  }
})();
const saveResults = () => writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
if (PARALLEL_ARMS) {
  for (let t = TRIAL_START; t < TRIAL_START + TRIALS; t++) {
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
      saveResults();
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
      saveResults();
    }
  }),
);
console.log(`results: ${join(OUT, "results.json")}`);
process.exit(0);
