// Deterministic grader check: the hidden tests must fail at base and pass at the fix commit.
// Usage: node --experimental-strip-types evals/bench/validate-grader.ts <bench-id>
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BENCHES, makeWorkspace } from "./benchmarks.ts";

const id = process.argv[2];
if (!id) {
  console.error("usage: validate-grader.ts <bench-id>");
  process.exit(2);
}
const bench = BENCHES.find((b) => b.id === id);
if (!bench) {
  console.error(`unknown bench ${id} (have: ${BENCHES.map((b) => b.id).join(", ")})`);
  process.exit(2);
}

const problems: string[] = [];
const check = (what: string, ok: boolean, grade: unknown) => {
  if (!ok) problems.push(`${what}: ${JSON.stringify(grade)}`);
};

const baseDir = mkdtempSync(join(tmpdir(), "retcon-grade-base-"));
const fixDir = mkdtempSync(join(tmpdir(), "retcon-grade-fix-"));
try {
  const baseWs = join(baseDir, "ws");
  makeWorkspace(bench, baseWs);
  const base = bench.grade(baseWs, bench);
  console.log(`base: ${JSON.stringify(base)}`);
  check("base.hiddenPass should be 0", base.hiddenPass === 0, base);
  check("base.inherit should be false", base.inherit === false, base);
  check("base.midflight should be false", base.midflight === false, base);

  const fixWs = join(fixDir, "ws");
  makeWorkspace(bench, fixWs);
  // makeWorkspace resolves the base to a full sha before fetching; a short fix sha is not a remote ref.
  const fixSha = execFileSync("git", ["-C", bench.repo, "rev-parse", `${bench.fix}^{commit}`], { encoding: "utf8" }).trim();
  execFileSync("git", ["-C", fixWs, "fetch", "-q", bench.repo, fixSha]);
  execFileSync("git", ["-C", fixWs, "checkout", "-q", "FETCH_HEAD", "--", "."]);
  const fix = bench.grade(fixWs, bench);
  console.log(`fix:  ${JSON.stringify(fix)}`);
  check("fix.hiddenPass should be 2", fix.hiddenPass === 2, fix);
  check("fix.inherit should be true", fix.inherit === true, fix);
  check("fix.midflight should be true", fix.midflight === true, fix);
  check("fix.hiddenHang should be false", fix.hiddenHang === false, fix);
} finally {
  rmSync(baseDir, { recursive: true, force: true });
  rmSync(fixDir, { recursive: true, force: true });
}

if (problems.length) {
  console.error(`grader mismatch for ${id}:\n${problems.join("\n")}`);
  process.exit(1);
}
console.log(`grader ok: ${id} base 0/2, fix 2/2`);
