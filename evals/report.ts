// Aggregate runs/<out>/results.json into a per-scenario A vs B table (markdown to stdout).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./lib.ts";

const out = process.argv[2] ?? "main";
const rows = JSON.parse(readFileSync(join(ROOT, "runs", out, "results.json"), "utf8")) as any[];
const by = new Map<string, any[]>();
for (const r of rows) { const k = `${r.scenario}|${r.arm}`; by.set(k, [...(by.get(k) ?? []), r]); }
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "–");
const pct = (xs: boolean[]) => `${Math.round((100 * xs.filter(Boolean).length) / Math.max(1, xs.length))}%`;

const lines = ["| scenario | arm | n | hidden pass | suite green | calls→1st edit | re-reads (hist files) | edit errs | tool calls | turns | 1st-turn ctx tok | total input tok | output tok | wall s | scenario checks |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"];
for (const [k, rs] of [...by].sort()) {
  const [sc, arm] = k.split("|");
  const ok = rs.filter((r) => r.metrics);
  const m = (key: string) => avg(ok.map((r) => r.metrics[key]).filter((x) => typeof x === "number"));
  const hidden = ok.map((r) => `${r.grade.hiddenPass}/${r.grade.hiddenTotal}`).join(" ");
  const extra = new Set(Object.keys(ok[0]?.grade ?? {}).filter((x) => !["hiddenPass", "hiddenTotal", "suiteGreen"].includes(x)));
  const checks = [...extra].map((x) => `${x}: ${ok.map((r) => (r.grade[x] === true ? "✓" : r.grade[x] === false ? "✗" : r.grade[x])).join("")}`).join("; ");
  lines.push(`| ${sc} | ${arm} | ${ok.length}${rs.length > ok.length ? ` (+${rs.length - ok.length} err)` : ""} | ${hidden} | ${pct(ok.map((r) => r.grade.suiteGreen))} | ${f(m("callsBeforeFirstEdit"))} | ${f(m("reReadsOfHistoryFiles"))} | ${f(m("editErrors"))} | ${f(m("toolCalls"))} | ${f(m("turns"))} | ${f(m("firstTurnContextTokens"), 0)} | ${f(m("input") + m("cacheRead"), 0)} | ${f(m("output"), 0)} | ${f(m("wallSec"), 0)} | ${checks} |`);
}
console.log(lines.join("\n"));
console.log("\n### first actions\n");
for (const r of rows.filter((r) => r.metrics).sort((a, b) => `${a.scenario}${a.arm}${a.trial}`.localeCompare(`${b.scenario}${b.arm}${b.trial}`)))
  console.log(`- ${r.scenario} ${r.arm}-${r.trial}: ${r.metrics.sequence.slice(0, 6).join(" → ")}${r.metrics.sequence.length > 6 ? " …" : ""}`);
