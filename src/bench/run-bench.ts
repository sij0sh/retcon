// Real-repo A/B: A = cold session given the task; B = forked from a deterministic synthetic checkpoint compiled
// from engine cites (sessions × git × repo index); C (optional) = cold session with the same cites as prose.
// Usage: node --experimental-strip-types src/bench/run-bench.ts [--bench id,id] [--arms A,B] [--trials 2]
//        [--concurrency 4] [--timeout 30] [--out name] [--dry]   (--dry: build manifests + checkpoints only)
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { bakeCheckpoint, compileProse, compileSteps, filesOnlyManifest, narrowManifest } from "../engine/compile.ts";
import { buildManifest, renderCites, type CheckpointManifest } from "../engine/manifest.ts";
import { buildHistory, openSession, ROOT, writeSourceAndFork } from "../lib.ts";
import { approxTokens } from "../checkpoint.ts";
import { BENCHES, makeWorkspace, neutralWorkspace, type Bench } from "./benchmarks.ts";
import { sandboxTools } from "./sandbox.ts";

const argv = process.argv.slice(2);
const opt = (k: string, d: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const IDS = opt("bench", "worq-runtime-defaults").split(",");
const ARMS = opt("arms", "A,B").split(",");
const TRIALS = Number(opt("trials", "2"));
const CONC = Number(opt("concurrency", "4"));
const TIMEOUT_MIN = Number(opt("timeout", "30"));
const OUT = join(ROOT, "runs", opt("out", `bench-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`));
const DRY = argv.includes("--dry");
/** run all arms of a trial together (Promise.all), trials in sequence */
const PARALLEL_ARMS = argv.includes("--parallel-arms");
const CONTINUE = "Proceed with the task.";

type Msg = Record<string, any>;
const benches = IDS.map((id) => BENCHES.find((b) => b.id === id) ?? (() => { throw new Error(`unknown bench ${id}`); })());

/** Commands that would let an agent read the future (recordings, other refs) — flagged, not blocked. */
const LEAK = /\/opt\/retcon|ckpt\/|manifest\.json|\.pi\/agent\/sessions|\.claude\/projects|\.codex\/sessions|remember\.py|git (log|show|fetch)[^|;]*(--all|origin)|Projects\/(pi-extensions|sim-engine)\//;

/** Sandbox mounts: ws rw; baked checkpoint (cites/show text + `retcon` shim, no engine src) ro at /opt/retcon; bench rw extras. */
const CKPT = "/opt/retcon";
/** Only arm B (and prep) may see the baked checkpoint: bench-main A arms found ../ckpt/manifest.json mid-run (contaminated controls). */
const sbx = (b: Bench, ws: string, ckpt: string, withCkpt = true) => ({ ws, binds: (withCkpt ? [[ckpt, CKPT]] : []) as [string, string][], path: withCkpt ? [`${CKPT}/bin`] : [], rw: Object.values(b.env ?? {}).filter((v) => v.startsWith("/")) });

async function prep(b: Bench) {
  const dir = join(OUT, b.id);
  mkdirSync(dir, { recursive: true });
  const ws = neutralWorkspace(b, join(dir, "_prep"));
  for (const [k, v] of Object.entries(b.env ?? {})) process.env[k] = v;
  if (b.warm) { console.log(`[warm] ${b.id}: ${b.warm}`); try { execFileSync("bash", ["-lc", b.warm], { cwd: ws, stdio: "inherit", timeout: 3_600_000 }); } catch {} }
  const t0 = Date.now();
  const m = buildManifest({ ws, goal: b.goal, historyRoot: b.repo, before: Date.parse(b.before), baseline: b.baseline, showTop: 12 });
  const mf = join(dir, "ckpt");
  bakeCheckpoint(m, mf, [[b.repo, "."]]); // history refers to the original checkout; the agent is "in" it
  const mN = narrowManifest(m);
  bakeCheckpoint(mN, join(dir, "ckpt-N"), [[b.repo, "."]]);
  writeFileSync(join(dir, "manifest-N.json"), JSON.stringify(mN, null, 2));
  writeFileSync(join(dir, "manifest-F.json"), JSON.stringify(filesOnlyManifest(m), null, 2));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(m, null, 2));
  writeFileSync(join(dir, "cites.txt"), renderCites(m));
  const steps = compileSteps(m, {});
  const h = await buildHistory(ws, steps, Date.now() - 3600e3, sandboxTools(sbx(b, ws, mf)));
  writeFileSync(join(dir, "checkpoint-preview.json"), JSON.stringify(h.messages, null, 1));
  console.log(`[manifest] ${b.id} ${Date.now() - t0}ms targets=${m.task.targets.join(",")} files=${m.files_to_read.length} (${m.budget.selected_read_bytes}B) cites=${m.cites.length} sessions=${m.history.sessions} commits=${m.history.commits} checkpoint≈${approxTokens(h.messages)}tok msgs=${h.messages.length}`);
  rmSync(dirname(ws), { recursive: true, force: true }); rmSync(join(dir, "_prep"), { force: true });
  return { m, mf };
}

async function runOne(b: Bench, m: CheckpointManifest, mf: string, arm: string, trial: number) {
  const dir = join(OUT, b.id, `${arm}-${trial}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const ws = neutralWorkspace(b, join(dir, "ws"));
  const start = Date.now() - 2 * 3600e3;
  let manager: SessionManager; let prompt: string; let seededReads = new Set<string>(); let checkpointTokens = 0;
  // B = full checkpoint; N = narrow + current-state checks (ckpt-N); F = files/git/baseline only (no leads, no ckpt mount)
  const fork = arm === "B" || arm === "N" || arm === "F";
  const ckpt = arm === "N" ? join(dirname(mf), "ckpt-N") : mf;
  const tools = sandboxTools(sbx(b, ws, ckpt, arm === "B" || arm === "N"));
  if (fork) {
    const mv = arm === "N" ? narrowManifest(m) : arm === "F" ? filesOnlyManifest(m) : m;
    const h = await buildHistory(ws, compileSteps(mv, { checkLeads: arm === "N" }), start, tools);
    checkpointTokens = approxTokens(h.messages);
    seededReads = new Set(h.reads.keys());
    manager = writeSourceAndFork(ws, join(dir, "sessions"), h, start).manager;
    prompt = CONTINUE;
  } else {
    manager = SessionManager.create(ws, join(dir, "sessions", "fresh"));
    prompt = arm === "C" ? compileProse(m) : b.goal;
    if (arm === "C") seededReads = new Set(m.files_to_read.map((f) => f.path));
  }
  const session = await openSession(ws, manager, tools);
  const seeded = session.messages.length;
  const t0 = Date.now();
  const timer = setTimeout(() => session.abort(), TIMEOUT_MIN * 60e3);
  let error: string | undefined;
  try { await session.prompt(prompt); } catch (e) { error = e instanceof Error ? e.message : String(e); }
  clearTimeout(timer);
  const wall = Date.now() - t0;
  const msgs = session.messages.slice(seeded) as Msg[];
  const sessionFile = session.sessionFile ?? "";
  session.dispose();
  const metrics = measure(msgs, seededReads, wall, m);
  let grade: Record<string, unknown> = {};
  try { grade = b.grade(ws, b); } catch (e) { grade = { gradeError: String(e).slice(0, 300) }; }
  const result = { bench: b.id, arm, trial, error, grade, metrics, checkpointTokens, promptChars: prompt.length, sessionFile };
  writeFileSync(join(dir, "result.json"), JSON.stringify(result, null, 2));
  writeFileSync(join(dir, "transcript.md"), transcript(b, arm, prompt, msgs));
  console.log(`[done] ${b.id} ${arm}-${trial} ${Math.round(wall / 1000)}s calls=${metrics.toolCalls} 1stEdit@${metrics.callsBeforeFirstEdit} reReads=${metrics.reReads} leak=${metrics.leakCalls} grade=${JSON.stringify(grade)}${error ? ` ERR ${error}` : ""}`);
  return result;
}

function measure(msgs: Msg[], seeded: Set<string>, wall: number, m: CheckpointManifest) {
  const as = msgs.filter((x) => x.role === "assistant");
  const calls = as.flatMap((x) => (x.content as Msg[]).filter((c) => c.type === "toolCall"));
  const res = new Map(msgs.filter((x) => x.role === "toolResult").map((x) => [x.toolCallId, x]));
  const targets = new Set(m.task.targets);
  let firstEdit = -1, reReads = 0, edits = 0, editErrors = 0, leakCalls = 0, targetEdits = 0, testRuns = 0;
  const seq: string[] = [];
  calls.forEach((c, i) => {
    const a = c.arguments ?? {};
    const cmd = String(a.command ?? "");
    const p = String(a.path ?? "").replace(/^\.\//, "");
    if (c.name === "read" && seeded.has(p)) reReads++;
    if (c.name === "bash") for (const s of seeded) if (new RegExp(`\\b(cat|sed|head|tail|less|nl|rg|grep)\\b[^|;&]*${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(cmd)) reReads++;
    if (c.name === "edit" || c.name === "write") { edits++; if (firstEdit < 0) firstEdit = i; if (res.get(c.id)?.isError) editErrors++; if (targets.has(p)) targetEdits++; }
    if (c.name === "bash" && LEAK.test(cmd)) leakCalls++;
    if (c.name === "bash" && /\b(npm (run )?test|node --test|cargo test|pytest)\b/.test(cmd)) testRuns++;
    seq.push(c.name === "bash" ? `bash:${cmd.slice(0, 70).replace(/\n/g, " ")}` : `${c.name}:${p}`);
  });
  const u = as.reduce((t, x) => ({ input: t.input + (x.usage?.input ?? 0), cacheRead: t.cacheRead + (x.usage?.cacheRead ?? 0), output: t.output + (x.usage?.output ?? 0), reasoning: t.reasoning + (x.usage?.reasoning ?? 0) }), { input: 0, cacheRead: 0, output: 0, reasoning: 0 });
  const think = as.flatMap((x) => (x.content as Msg[]).filter((c) => c.type === "thinking")).reduce((n, c) => n + (c.thinking?.length ?? 0), 0);
  const text = (x: Msg) => (x.content as Msg[]).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  return { turns: as.length, toolCalls: calls.length, callsBeforeFirstEdit: firstEdit < 0 ? null : firstEdit, reReads, edits, editErrors, targetEdits, testRuns, leakCalls,
    ...u, thinkChars: think, wallSec: Math.round(wall / 1000), stopReason: as.at(-1)?.stopReason, finalText: text(as.at(-1) ?? { content: [] }).slice(0, 2000), sequence: seq };
}

function transcript(b: Bench, arm: string, prompt: string, msgs: Msg[]) {
  const out = [`# ${b.id} — arm ${arm}\n`, `## Prompt\n\n${prompt.slice(0, 3000)}\n`];
  for (const x of msgs) {
    if (x.role === "assistant") for (const c of x.content as Msg[]) {
      if (c.type === "thinking" && c.thinking) out.push(`**thinking:** ${c.thinking.slice(0, 1500).replace(/\n/g, " ")}`);
      if (c.type === "text" && c.text) out.push(`**assistant:** ${c.text}`);
      if (c.type === "toolCall") out.push(`**→ ${c.name}** \`${JSON.stringify(c.arguments).slice(0, 500)}\``);
    }
    if (x.role === "toolResult") out.push(`<details><summary>${x.isError ? "❌ " : ""}${x.toolName}</summary>\n\n\`\`\`\n${(x.content as Msg[]).map((c) => c.text ?? "").join("").slice(0, 1500)}\n\`\`\`\n</details>`);
  }
  return out.join("\n\n");
}

mkdirSync(OUT, { recursive: true });
const prepared = new Map<string, { m: CheckpointManifest; mf: string }>();
for (const b of benches) prepared.set(b.id, await prep(b));
if (DRY) { console.log(`dry run: ${OUT}`); process.exit(0); }
const jobs: (() => Promise<unknown>)[] = [];
for (let t = 1; t <= TRIALS; t++) for (const b of benches) for (const arm of ARMS) jobs.push(() => {
  const { m, mf } = prepared.get(b.id)!;
  return runOne(b, m, mf, arm, t).catch((e) => { console.error(`[fail] ${b.id} ${arm}-${t}`, e); return { bench: b.id, arm, trial: t, error: String(e) }; });
});
const results: unknown[] = [];
if (PARALLEL_ARMS) {
  for (let t = 1; t <= TRIALS; t++) for (const b of benches) {
    const { m, mf } = prepared.get(b.id)!;
    console.log(`[trial ${t}] ${b.id}: ${ARMS.join(",")} in parallel`);
    const rs = await Promise.all(ARMS.map((arm) => runOne(b, m, mf, arm, t).catch((e) => { console.error(`[fail] ${b.id} ${arm}-${t}`, e); return { bench: b.id, arm, trial: t, error: String(e) }; })));
    results.push(...rs); writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
  }
  console.log(`results: ${join(OUT, "results.json")}`);
  process.exit(0);
}
let next = 0;
await Promise.all(Array.from({ length: CONC }, async () => { while (next < jobs.length) { const j = jobs[next++]; results.push(await j()); writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2)); } }));
console.log(`results: ${join(OUT, "results.json")}`);
process.exit(0);
