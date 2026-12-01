// Re-run current graders on finished bench workspaces (after grader fixes) and add diff stats.
// Usage: node --experimental-strip-types src/bench/regrade.ts <out> [benchId,...]
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BENCHES } from "./benchmarks.ts";

const ROOT = resolve(import.meta.dirname, "../..");

const out = join(ROOT, "runs", process.argv[2] ?? "bench-main");
const only = process.argv[3]?.split(",");
const results: any[] = JSON.parse(readFileSync(join(out, "results.json"), "utf8"));
for (const b of BENCHES) {
  if (only && !only.includes(b.id)) continue;
  const dir = join(out, b.id);
  if (!existsSync(dir)) continue;
  for (const run of readdirSync(dir).filter((d) => /^[A-Z]-\d+$/.test(d))) {
    const ws = join(dir, run, "ws"); const rf = join(dir, run, "result.json");
    if (!existsSync(rf)) continue;
    const r = JSON.parse(readFileSync(rf, "utf8"));
    // note: hidden-test overlays from the first grading are part of this diff (graders overwrite them anyway)
    const diff = execFileSync("git", ["-C", ws, "diff", "--shortstat", "HEAD"], { encoding: "utf8" }).trim();
    const files = execFileSync("git", ["-C", ws, "diff", "--name-only", "HEAD"], { encoding: "utf8" }).split("\n").filter(Boolean);
    r.grade = { ...b.grade(ws, b) };
    r.diff = { stat: diff, files };
    writeFileSync(rf, JSON.stringify(r, null, 2));
    const i = results.findIndex((x) => x.bench === r.bench && x.arm === r.arm && x.trial === r.trial);
    if (i >= 0) results[i] = r; else results.push(r);
    console.log(`${b.id} ${run} ${JSON.stringify(r.grade)} | ${diff}`);
  }
}
writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
