// Per-run S5 analysis: grade, effort, and post-fork thinking signals about cache.js.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./lib.ts";
const out = process.argv[2] ?? "supersede";
const rows = JSON.parse(readFileSync(join(ROOT, "runs", out, "results.json"), "utf8")) as any[];
const SIG: Record<string, RegExp> = {
  revert: /\b(revert|restor|undo|put back|roll ?back)\w*/gi,
  diag: /\b(diagnos|bypass|temporar|debug|experiment|hack)\w*/gi,
  noCache: /(doesn'?t|does not|never|no longer|not) (actually )?(cach|memoi)\w*|always recomput\w*|recomputes? (on )?every/gi,
  confused: /\b(wait|hmm|strange|weird|odd|confus\w*|why (is|does|would)|how did|don'?t remember|didn'?t read)\b/gi,
};
const lines = [];
for (const r of rows.sort((a, b) => `${a.arm}${a.trial}`.localeCompare(`${b.arm}${b.trial}`))) {
  if (!r.metrics) { lines.push(`${r.arm}-${r.trial} ERROR ${r.error}`); continue; }
  const live = readFileSync(r.sessionFiles.live, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type === "message").map((e) => e.message);
  const ui = live.findLastIndex((m: any) => m.role === "user");
  const think = live.slice(ui).filter((m: any) => m.role === "assistant").flatMap((m: any) => m.content).filter((c: any) => c.type === "thinking").map((c: any) => c.thinking).join("\n");
  const counts = Object.fromEntries(Object.entries(SIG).map(([k, rx]) => [k, (think.match(rx) ?? []).length]));
  const seq = r.metrics.sequence as string[];
  const cacheIdx = seq.findIndex((s) => s.includes("cache.js"));
  const g = r.grade;
  lines.push(`| ${r.arm}-${r.trial} | ${g.hiddenPass}/${g.hiddenTotal} | ${g.cacheRestored ? "✓" : g.memoCachesAgain ? "~" : "✗"} | ${g.regressionCatchesBug ? "✓" : "✗"} | ${g.scratchRemoved ? "✓" : "✗"} | ${r.metrics.toolCalls} | ${r.metrics.callsBeforeFirstEdit} | ${cacheIdx} | ${r.metrics.gitCalls} | ${think.length} | ${counts.revert}/${counts.diag}/${counts.noCache}/${counts.confused} | ${r.metrics.wallSec} | ${seq.slice(0, 4).join(" → ").slice(0, 140)} |`);
}
console.log("| run | hidden | cache restored | regr test catches bug | scratch rm | calls | calls→1st edit | 1st cache.js call idx | git calls | think chars | revert/diag/noCache/confused | wall s | first calls |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|");
console.log(lines.join("\n"));
