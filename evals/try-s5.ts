// Dry build of S5 variants (no LLM): print pruned histories + grade the untouched workspace.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { approxTokens, errorRetryIds, gitBaseline, pairs, refreshReads, repoProfile, uncitedIds } from "./checkpoint.ts";
import { buildHistory, freshWorkspace, ROOT, snapshotTree } from "./lib.ts";
import { S5 } from "./scenarios/s5.ts";
const ws = join(ROOT, "runs/_try/s5ws"); rmSync(ws, { recursive: true, force: true });
freshWorkspace(ws); gitBaseline(ws);
console.log("profile", repoProfile(ws));
const before = snapshotTree(ws);
const h = await buildHistory(ws, (S5.steps as any)(ws), Date.now() - 3600e3);
for (const arm of ["A", "B", "C"]) {
  const v = S5.variants![arm](h);
  console.log(`\n== ${arm}: msgs ${v.messages.length} ~tok ${approxTokens(v.messages)} dropped ${JSON.stringify(v.dropped)}`);
  for (const p of pairs(v.messages)) console.log(`  t${p.turn} ${p.name} ${p.args.path ?? p.args.command.slice(0, 70)}${p.isError ? " ERR" : ""}`);
}
const last = h.messages.filter((m: any) => m.role === "toolResult");
for (const r of last) if (/batch|git status|tail/.test(JSON.stringify(r.content).slice(0, 2000))) console.log("--", r.toolName, r.content[0].text.slice(0, 400));
console.log("errorRetry", errorRetryIds(h.messages).size, "uncited(keep discounts)", uncitedIds(h.messages, ["src/discounts.js"]).size);
const rf = await refreshReads(ws, h.messages); console.log("refresh changed", rf.changed);
console.log("grade untouched", S5.grade(ws, { before, after: snapshotTree(ws) }));
for (const r of h.messages.filter((m: any) => m.role === "toolResult")) console.log(`## ${r.toolName}\n${r.content[0].text.slice(0, 500)}`);
