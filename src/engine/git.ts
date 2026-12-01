// Read-only git engine: state, commit log with touched files, per-path history. Supports a time/sha cutoff.
import { execFileSync } from "node:child_process";

export interface Commit { sha: string; date: number; author: string; subject: string; body: string; files: string[] }

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 });
export function isRepo(cwd: string) { try { git(cwd, "rev-parse", "--git-dir"); return true; } catch { return false; } }
export function toplevel(cwd: string) { return git(cwd, "rev-parse", "--show-toplevel").trim(); }

export function state(cwd: string) {
  if (!isRepo(cwd)) return { repo: false as const };
  const head = (() => { try { return git(cwd, "rev-parse", "HEAD").trim(); } catch { return ""; } })();
  const branch = (() => { try { return git(cwd, "rev-parse", "--abbrev-ref", "HEAD").trim(); } catch { return ""; } })();
  const status = git(cwd, "status", "--porcelain").split("\n").filter(Boolean);
  return { repo: true as const, head, branch, dirty: status.length > 0, status };
}

/** Commits reachable from `rev` (default HEAD), newest first, optionally only up to `before` (ms). */
export function log(cwd: string, o: { rev?: string; before?: number; max?: number; paths?: string[] } = {}): Commit[] {
  if (!isRepo(cwd)) return [];
  const args = ["log", "--no-merges", "--name-only", "--format=%x1e%H%x1f%aI%x1f%an%x1f%s%x1f%b%x1f", `-n${o.max ?? 2000}`];
  if (o.before) args.push(`--before=${new Date(o.before).toISOString()}`);
  args.push(o.rev ?? "HEAD");
  if (o.paths?.length) args.push("--", ...o.paths);
  let out = ""; try { out = git(cwd, ...args); } catch { return []; }
  return out.split("\x1e").filter((x) => x.trim()).map((rec) => {
    const [sha, date, author, subject, body, files] = rec.split("\x1f");
    return { sha, date: Date.parse(date), author, subject, body: body.trim(), files: (files ?? "").split("\n").map((f) => f.trim()).filter(Boolean) };
  });
}

export function lsFiles(cwd: string, rev?: string): string[] {
  try { return (rev ? git(cwd, "ls-tree", "-r", "--name-only", rev) : git(cwd, "ls-files", "--cached", "--others", "--exclude-standard")).split("\n").filter(Boolean); }
  catch { return []; }
}

/** Latest commit at or before `ts` on `rev`. */
export function shaAt(cwd: string, ts: number, rev = "HEAD"): string | undefined {
  try { return git(cwd, "rev-list", "-n1", `--before=${new Date(ts).toISOString()}`, rev).trim() || undefined; } catch { return; }
}

export function churn(commits: Commit[]) {
  const m = new Map<string, number>();
  for (const c of commits) for (const f of c.files) m.set(f, (m.get(f) ?? 0) + 1);
  return m;
}
