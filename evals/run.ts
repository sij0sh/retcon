// A/B runner: arm A = fresh session + gold handoff; arm B = forked synthetic Pi history.
// Usage: node --experimental-strip-types src/run.ts [--scenarios s1,s2,s3,s4,s5] [--trials 2] [--arms A,B | A,B,C] [--concurrency 4] [--out name]
// Scenarios with `variants` (s5) run every arm as a fork with that arm's pruning transform.
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitBaseline, approxTokens } from "./checkpoint.ts";
import { buildHistory, freshWorkspace, openSession, ROOT, sha, snapshotTree, writeSourceAndFork, type Scenario } from "./lib.ts";

const argv = process.argv.slice(2);
const opt = (k: string, d: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const SCEN = opt("scenarios", "s1,s2,s3,s4").split(",");
const TRIALS = Number(opt("trials", "2"));
const ARMS = opt("arms", "A,B").split(",");
const CONC = Number(opt("concurrency", "4"));
const TIMEOUT_MIN = Number(opt("timeout", "25"));
const OUT = join(ROOT, "runs", opt("out", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)));

const scenarios: Scenario[] = [];
for (const s of SCEN) {
  const mod = await import(`./scenarios/${s}.ts`);
  scenarios.push(Object.values(mod).find((v: any) => v?.steps && v?.id && (v?.handoff || v?.variants)) as Scenario);
}

const handoffPrompt = (sc: Scenario) =>
  `You're picking up a task from a previous agent session in this repo. Its handoff notes:\n\n<handoff>\n${(sc.handoff ?? "").trim()}\n</handoff>\n\n${sc.continuation}`;

type Msg = Record<string, any>;
const text = (m: Msg) => (Array.isArray(m.content) ? m.content : []).filter((c: Msg) => c.type === "text").map((c: Msg) => c.text).join("\n");
const READ_CMD = /\b(cat|sed -n|head|tail|less|nl|awk)\b[^|;&]*?([\w./-]+\.(?:js|mjs|json|md|csv))/g;

async function runOne(sc: Scenario, arm: string, trial: number) {
  const dir = join(OUT, sc.id, `${arm}-${trial}`);
  const ws = join(dir, "ws");
  freshWorkspace(ws);
  if (sc.git) gitBaseline(ws);
  const start = Date.now() - (2 * 3600e3 + Math.random() * 3600e3);
  const built = await buildHistory(ws, typeof sc.steps === "function" ? sc.steps(ws) : sc.steps, start);
  const variant = sc.variants ? sc.variants[arm]?.(built) : undefined;
  if (sc.variants && !variant) throw new Error(`${sc.id}: no variant for arm ${arm}`);
  const history = variant ?? built;
  const prune = variant ? { dropped: variant.dropped ?? [], messages: history.messages.length, approxTokens: approxTokens(history.messages), fullTokens: approxTokens(built.messages) } : undefined;
  sc.afterHistory?.(ws);
  const before = snapshotTree(ws);

  let manager: SessionManager; let prompt: string; let sessionFiles: Record<string, string> = {};
  // Arm C: identical fork with every implanted thinking block removed.
  if (!sc.variants && arm === "C") for (const m of history.messages) if (m.role === "assistant") m.content = m.content.filter((c: Msg) => c.type !== "thinking");
  if (sc.variants || arm === "B" || arm === "C") {
    const f = writeSourceAndFork(ws, join(dir, "sessions"), history, start);
    manager = f.manager; prompt = sc.continuation; sessionFiles = { source: f.source, fork: f.fork };
  } else {
    manager = SessionManager.create(ws, join(dir, "sessions", "handoff"));
    prompt = handoffPrompt(sc);
  }
  const session = await openSession(ws, manager);
  const seeded = session.messages.length;
  const events: { t: number; kind: string; name?: string; args?: any; isError?: boolean; excerpt?: string }[] = [];
  const t0 = Date.now();
  session.subscribe((e: any) => {
    if (e.type === "tool_execution_start") events.push({ t: Date.now() - t0, kind: "start", name: e.toolName, args: e.args });
    if (e.type === "tool_execution_end") {
      const c = e.result?.content as Msg[] | undefined;
      events.push({ t: Date.now() - t0, kind: "end", name: e.toolName, isError: e.isError, excerpt: c?.map((x) => x.text ?? "").join("").slice(0, 300) });
    }
  });
  const timer = setTimeout(() => { events.push({ t: Date.now() - t0, kind: "timeout" }); session.abort(); }, TIMEOUT_MIN * 60e3);
  let error: string | undefined;
  try { await session.prompt(prompt); } catch (e) { error = e instanceof Error ? e.message : String(e); }
  clearTimeout(timer);
  const wall = Date.now() - t0;
  const msgs = session.messages.slice(seeded) as Msg[];
  sessionFiles.live = session.sessionFile ?? "";
  session.dispose();

  const after = snapshotTree(ws);
  const grade = sc.grade(ws, { before, after });
  const m = metrics(msgs, history.reads, before, wall);
  const result = { scenario: sc.id, arm, trial, error, grade, metrics: m, sessionFiles, promptChars: prompt.length, prune, historyMessages: history.messages.length };
  writeFileSync(join(dir, "result.json"), JSON.stringify(result, null, 2));
  writeFileSync(join(dir, "transcript.md"), transcript(sc, arm, prompt, msgs));
  console.log(`[done] ${sc.id} ${arm}-${trial} ${Math.round(wall / 1000)}s turns=${m.turns} calls=${m.toolCalls} firstEditAfter=${m.callsBeforeFirstEdit} reReads=${m.reReadsOfHistoryFiles} editErr=${m.editErrors} hidden=${grade.hiddenPass}/${grade.hiddenTotal} green=${grade.suiteGreen}${error ? ` ERR ${error}` : ""}`);
  return result;
}

function metrics(msgs: Msg[], histReads: Map<string, string>, before: Map<string, string>, wall: number) {
  const assistants = msgs.filter((m) => m.role === "assistant");
  const calls = assistants.flatMap((m) => (m.content as Msg[]).filter((c) => c.type === "toolCall"));
  const results = new Map(msgs.filter((m) => m.role === "toolResult").map((m) => [m.toolCallId, m]));
  const known = new Set(histReads.keys());
  const touched = (c: Msg): string[] => {
    if (c.name === "read") return [String(c.arguments.path).replace(/^\.\//, "")];
    if (c.name === "bash") return [...String(c.arguments.command).matchAll(READ_CMD)].map((x) => x[2].replace(/^\.\//, ""));
    return [];
  };
  let firstEdit = -1; const seq: string[] = [];
  let reReads = 0, reReadsUnchanged = 0, reads = 0, editErrors = 0, edits = 0, testRuns = 0, gitCalls = 0;
  calls.forEach((c, i) => {
    const r = results.get(c.id);
    const files = touched(c);
    if (c.name === "read" || files.length) reads++;
    for (const f of files) if (known.has(f)) { reReads++; if (histReads.get(f) === sha(before.get(f) ?? "")) reReadsUnchanged++; }
    if (c.name === "edit" || c.name === "write") { edits++; if (firstEdit < 0) firstEdit = i; if (r?.isError) editErrors++; }
    if (c.name === "bash" && /npm test|node --test/.test(c.arguments.command)) testRuns++;
    if (c.name === "bash" && /\bgit\b/.test(c.arguments.command)) gitCalls++;
    seq.push(c.name === "bash" ? `bash:${String(c.arguments.command).slice(0, 60).replace(/\n/g, " ")}` : `${c.name}:${c.arguments.path ?? ""}`);
  });
  const u = assistants.reduce((a, m) => ({
    input: a.input + (m.usage?.input ?? 0), cacheRead: a.cacheRead + (m.usage?.cacheRead ?? 0),
    output: a.output + (m.usage?.output ?? 0), reasoning: a.reasoning + (m.usage?.reasoning ?? 0), cost: a.cost + (m.usage?.cost?.total ?? 0),
  }), { input: 0, cacheRead: 0, output: 0, reasoning: 0, cost: 0 });
  const firstCtx = assistants[0] ? (assistants[0].usage?.input ?? 0) + (assistants[0].usage?.cacheRead ?? 0) : 0;
  return {
    turns: assistants.length, toolCalls: calls.length, firstAction: seq[0] ?? "(none)", callsBeforeFirstEdit: firstEdit < 0 ? null : firstEdit,
    reads, reReadsOfHistoryFiles: reReads, reReadsUnchangedSinceHistory: reReadsUnchanged, edits, editErrors, testRuns, gitCalls,
    firstTurnContextTokens: firstCtx, ...u, wallSec: Math.round(wall / 1000), stopReason: assistants.at(-1)?.stopReason,
    finalText: text(assistants.at(-1) ?? {}).slice(0, 1500), sequence: seq,
  };
}

function transcript(sc: Scenario, arm: string, prompt: string, msgs: Msg[]) {
  const out = [`# ${sc.id} — arm ${arm}\n`, `## Prompt\n\n${arm === "A" && !sc.variants ? "(handoff + continuation, see scenario)" : ""}\n\n> ${sc.continuation}\n`];
  for (const m of msgs) {
    if (m.role === "user") out.push(`### user\n${text(m).slice(0, 400)}`);
    if (m.role === "assistant") {
      for (const c of m.content as Msg[]) {
        if (c.type === "thinking" && c.thinking) out.push(`**thinking:** ${c.thinking.slice(0, 1200).replace(/\n/g, " ")}`);
        if (c.type === "text" && c.text) out.push(`**assistant:** ${c.text}`);
        if (c.type === "toolCall") out.push(`**→ ${c.name}** \`${JSON.stringify(c.arguments).slice(0, 600)}\``);
      }
    }
    if (m.role === "toolResult") out.push(`<details><summary>${m.isError ? "❌ " : ""}${m.toolName} result</summary>\n\n\`\`\`\n${text(m).slice(0, 1500)}\n\`\`\`\n</details>`);
  }
  return out.join("\n\n");
}

// ---- pool ----
mkdirSync(OUT, { recursive: true });
const jobs: (() => Promise<unknown>)[] = [];
for (let t = 1; t <= TRIALS; t++) for (const sc of scenarios) for (const arm of ARMS) jobs.push(() => runOne(sc, arm, t).catch((e) => {
  console.error(`[fail] ${sc.id} ${arm}-${t}`, e); return { scenario: sc.id, arm, trial: t, error: String(e) };
}));
const results: unknown[] = [];
let next = 0;
await Promise.all(Array.from({ length: CONC }, async () => { while (next < jobs.length) results.push(await jobs[next++]()); }));
writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
console.log(`results: ${join(OUT, "results.json")}`);
process.exit(0);
