// CI diff gate: blocks unapproved PR edits to protected boundary, linter, and workflow configs.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const record = JSON.parse(readFileSync(".agents/foundation.json", "utf8"));
const protectedPaths = record.must_not_change ?? [];
const baseRef = process.env.GITHUB_BASE_REF;

if (!baseRef || process.env.ALLOW_CONFIG_EDIT === "1") {
  process.exit(0);
}

const diff = execFileSync("git", ["diff", "--name-only", `origin/${baseRef}...HEAD`], { encoding: "utf8" });
const changed = diff.split("\n").map((s) => s.trim()).filter(Boolean);
const touched = changed.filter((file) =>
  protectedPaths.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p)),
);

if (touched.length > 0) {
  console.error(
    `Protected foundation/config files modified without approval (add 'allow-config-edit' label):\n${touched.map((f) => `  - ${f}`).join("\n")}`,
  );
  process.exit(1);
}
