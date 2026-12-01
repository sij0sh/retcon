// Mine recorded uses of the `remember` skill across Pi/Claude/Codex sessions → JSON of episodes
// (user ask, remember commands, what the agent concluded, files edited after). Used to pick benchmarks.
// Usage: node --experimental-strip-types src/bench/mine-remember.ts [--out file.json]
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseSession, type Harness } from "../engine/sessions.ts";

const H = homedir();
const dirs: [Harness, string][] = [["pi", join(H, ".pi/agent/sessions")], ["claude", join(H, ".claude/projects")], ["codex", join(H, ".codex/sessions")]];
const out: any[] = [];
for (const [harness, d] of dirs) {
  let files: string[] = [];
  try { files = execFileSync("grep", ["-rl", "--include=*.jsonl", "remember.py", d], { encoding: "utf8", maxBuffer: 64e6 }).split("\n").filter(Boolean); } catch {}
  for (const f of files) {
    if (f.includes("/subagents/")) continue;
    const s = parseSession(harness, f, "/");
    if (!s) continue;
    const ev = s.events;
    const uses = ev.map((e, i) => [e, i] as const).filter(([e]) => e.kind === "call" && /remember\.py\s+\w+/.test(e.text));
    if (!uses.length) continue;
    const firstUse = uses[0][1];
    const asks = ev.slice(0, firstUse).filter((e) => e.kind === "user").map((e) => e.text.replace(/\s+/g, " ").slice(0, 500));
    const after = ev.slice(firstUse);
    const edits = [...new Set(after.filter((e) => e.op === "edit" || e.op === "write").flatMap((e) => e.paths.map((p) => p.replace(s.cwd.slice(1) + "/", ""))))];
    const results = uses.map(([e]) => ev.find((r) => r.kind === "result" && r.callId === e.callId));
    const leadLines = results.flatMap((r) => (r?.text ?? "").split("\n").filter((l) => /\b(pitfall|invariant|decision|prior_work|correction)\b/.test(l))).slice(0, 12);
    const concl = after.filter((e) => e.kind === "text").map((e) => e.text.replace(/\s+/g, " ")).filter((t) => /remember|pitfall|invariant|past session|earlier session|prior/i.test(t)).slice(0, 4).map((t) => t.slice(0, 500));
    out.push({ harness, session: s.id, file: f, cwd: s.cwd, start: new Date(s.start).toISOString(), events: ev.length, uses: uses.length,
      commands: uses.map(([e]) => e.text.replace(/\s+/g, " ").slice(0, 300)), asks, leadLines, conclusions: concl, edits: edits.slice(0, 30), editCount: edits.length });
  }
}
out.sort((a, b) => a.cwd.localeCompare(b.cwd) || a.start.localeCompare(b.start));
const file = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : "runs/mine-remember.json";
writeFileSync(file, JSON.stringify(out, null, 2));
console.log(`${out.length} episodes → ${file}`);
for (const e of out) console.log(`${e.start.slice(0, 16)} ${e.harness} ${e.session.slice(0, 8)} uses=${e.uses} edits=${e.editCount} ${e.cwd.replace(H, "~")} | ${(e.asks[e.asks.length - 1] ?? "").slice(0, 110)}`);
