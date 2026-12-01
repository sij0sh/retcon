import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Run hidden node:test source inside the workspace; returns pass/total counts. */
export function hiddenTests(cwd: string, source: string): { pass: number; total: number; out: string } {
  const dir = join(cwd, ".grader");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "hidden.test.js");
  writeFileSync(file, source);
  let out = "";
  try { out = execFileSync(process.execPath, ["--test", file], { cwd, encoding: "utf8", stdio: "pipe", timeout: 60_000 }); }
  catch (e: any) { out = `${e.stdout ?? ""}${e.stderr ?? ""}`; }
  rmSync(dir, { recursive: true, force: true });
  const num = (k: string) => Number(new RegExp(`ℹ ${k} (\\d+)`).exec(out)?.[1] ?? 0);
  return { pass: num("pass"), total: num("tests"), out };
}
