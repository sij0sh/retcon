// Aggregate runs/<out>/results.json (real-repo benches) into a markdown A/B table.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");

const rows = (JSON.parse(readFileSync(join(ROOT, "runs", process.argv[2] ?? "bench", "results.json"), "utf8")) as any[]).filter((r) => r.metrics);
const by = new Map<string, any[]>();
for (const r of rows) by.set(`${r.bench}|${r.arm}`, [...(by.get(`${r.bench}|${r.arm}`) ?? []), r]);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "–");
const k = (n: number) => (Number.isFinite(n) ? `${(n / 1000).toFixed(0)}k` : "–");
const out = ["| bench | arm | n | grade | calls→1st edit | re-reads | tool calls | think chars | in tok | out tok | wall s | leak calls |", "|---|---|---|---|---|---|---|---|---|---|---|---|"];
for (const [key, rs] of [...by].sort()) {
  const [b, arm] = key.split("|");
  const m = (x: string) => avg(rs.map((r) => r.metrics[x]).filter((v) => typeof v === "number"));
  const keys = Object.keys(rs[0].grade).filter((x) => !/Note|Error/.test(x));
  const grade = keys.map((g) => `${g}: ${rs.map((r) => (r.grade[g] === true ? "✓" : r.grade[g] === false ? "✗" : r.grade[g])).join(" ")}`).join("; ");
  out.push(`| ${b} | ${arm} | ${rs.length} | ${grade} | ${f(m("callsBeforeFirstEdit"))} | ${f(m("reReads"))} | ${f(m("toolCalls"))} | ${k(m("thinkChars"))} | ${k(m("input") + m("cacheRead"))} | ${k(m("output"))} | ${f(m("wallSec"), 0)} | ${f(m("leakCalls"))} |`);
}
console.log(out.join("\n"));
console.log("\n### first actions\n");
for (const r of rows.sort((a, b) => `${a.bench}${a.arm}${a.trial}`.localeCompare(`${b.bench}${b.arm}${b.trial}`)))
  console.log(`- ${r.bench} ${r.arm}-${r.trial}: ${r.metrics.sequence.slice(0, 6).join(" → ")}${r.metrics.sequence.length > 6 ? " …" : ""}`);
