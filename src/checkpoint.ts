// Deterministic checkpoint construction (no LLM): env parity, tiered pre-spawn sequence, pair-level
// pruning, re-execution refresh. Implements .agents/artifacts/pruning-construcntion.md §1–2.
import { createCodingTools } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import type { BuiltHistory, Call, Step } from "./lib.ts";

type Msg = Record<string, any>;

/* ---------- environment parity ---------- */

/** `git init` + baseline commit so history edits show up as a real uncommitted diff. */
export function gitBaseline(cwd: string, message = "baseline") {
  const env = { ...process.env, GIT_AUTHOR_NAME: "dev", GIT_AUTHOR_EMAIL: "dev@example.com", GIT_COMMITTER_NAME: "dev", GIT_COMMITTER_EMAIL: "dev@example.com",
    GIT_AUTHOR_DATE: "2026-11-28T10:00:00Z", GIT_COMMITTER_DATE: "2026-11-28T10:00:00Z" };
  const git = (...a: string[]) => execFileSync("git", a, { cwd, env, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", message);
}

/* ---------- repo profiling / pre-spawn sequence ---------- */

const SKIP = new Set([".git", "node_modules", ".pi", "dist", "build", "target", ".venv"]);
export function repoProfile(cwd: string) {
  let files = 0, bytes = 0;
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p); else { files++; bytes += statSync(p).size; }
  } };
  walk(cwd);
  const tier = files <= 40 && bytes <= 40_000 ? 1 : files <= 600 ? 2 : 3;
  const toolchain = existsSync(join(cwd, "package.json")) ? "node" : existsSync(join(cwd, "go.mod")) ? "go"
    : existsSync(join(cwd, "Cargo.toml")) ? "rust" : existsSync(join(cwd, "pyproject.toml")) ? "python" : "unknown";
  return { files, bytes, tier: tier as 1 | 2 | 3, toolchain };
}

const BASELINE: Record<string, string> = {
  node: "npm test 2>&1 | tail -n 8", go: "go test ./... 2>&1 | tail -n 20", rust: "cargo check 2>&1 | tail -n 20", python: "pytest -q 2>&1 | tail -n 15",
};

/** Static 1-hop JS/TS neighbourhood: relative imports of `file` and files importing it. */
export function oneHop(cwd: string, file: string): string[] {
  const rx = /(?:import|export)[^'"]*?from\s*["'](\.{1,2}\/[^"']+)["']|import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;
  const imports = (f: string) => [...readFileSync(join(cwd, f), "utf8").matchAll(rx)].map((m) => normalize(join(dirname(f), m[1] ?? m[2])));
  const all: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(join(cwd, d), { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = d ? `${d}/${e.name}` : e.name;
    if (e.isDirectory()) walk(p); else if (/\.(m?js|ts)$/.test(e.name)) all.push(p);
  } };
  walk("");
  const out = new Set(imports(file).filter((p) => existsSync(join(cwd, p))));
  for (const f of all) if (f !== file && !f.startsWith("test/") && imports(f).includes(file)) out.add(f);
  return [...out].sort();
}

export interface PreflightOpts { files: string[]; scope?: string; neighbours?: boolean; baseline?: boolean }
/**
 * Deterministic pre-spawn turn(s). Tier 1: status, manifests, target files. Tier 2: + git log, 1-hop
 * neighbours. Tier 3: scoped to `scope` package dir. Last call = real baseline check.
 */
export function preflight(cwd: string, o: PreflightOpts): Step[] {
  const p = repoProfile(cwd);
  const base = o.scope ?? "";
  const at = (f: string) => (base ? `${base}/${f}` : f);
  const manifests = ["package.json", "README.md", "docs/ARCHITECTURE.md", "go.mod", "Cargo.toml", "pyproject.toml"].map(at).filter((f) => existsSync(join(cwd, f)));
  if (p.tier === 3) manifests.splice(1); // package manifest only
  const targets = new Set(o.files);
  if (o.neighbours ?? p.tier === 2) for (const f of o.files) for (const n of oneHop(cwd, f)) targets.add(n);
  const status = p.tier === 1 ? "git status -sb" : "git status -sb && git log -n 5 --oneline";
  const calls: Call[] = [{ tool: "bash", args: { command: base ? `cd ${base} && ${status}` : status } }];
  for (const f of [...manifests, ...[...targets].filter((t) => !manifests.includes(t))]) calls.push({ tool: "read", args: { path: f } });
  const steps: Step[] = [{ think: `Orient: repo state, manifest/docs, then the files this task touches (${o.files.join(", ")}).`, calls }];
  if ((o.baseline ?? true) && BASELINE[p.toolchain]) steps.push({ think: "Baseline test run before changing anything.", calls: [{ tool: "bash", args: { command: base ? `cd ${base} && ${BASELINE[p.toolchain]}` : BASELINE[p.toolchain] } }] });
  return steps;
}

/* ---------- pair-level pruning ---------- */

export interface Pair { id: string; turn: number; name: string; args: any; result?: Msg; isError: boolean }
/** Index every (toolCall, toolResult) pair in order. `turn` = index of the assistant message. */
export function pairs(msgs: Msg[]): Pair[] {
  const res = new Map(msgs.filter((m) => m.role === "toolResult").map((m) => [m.toolCallId, m]));
  const out: Pair[] = [];
  msgs.forEach((m, i) => { if (m.role === "assistant") for (const c of m.content) if (c.type === "toolCall") {
    const r = res.get(c.id); out.push({ id: c.id, turn: i, name: c.name, args: c.arguments, result: r, isError: !!r?.isError });
  } });
  return out;
}

/**
 * Remove whole pairs. Assistant messages left without tool calls or visible text are removed (with
 * their thinking); ones left with text only become `stop` turns. Never edits inside a toolResult.
 */
export function dropPairs(msgs: Msg[], ids: Set<string>): Msg[] {
  const out: Msg[] = [];
  for (const m of msgs) {
    if (m.role === "toolResult") { if (!ids.has(m.toolCallId)) out.push(m); continue; }
    if (m.role !== "assistant") { out.push(m); continue; }
    const content = m.content.filter((c: Msg) => !(c.type === "toolCall" && ids.has(c.id)));
    const calls = content.filter((c: Msg) => c.type === "toolCall").length;
    if (!calls && !content.some((c: Msg) => c.type === "text" && c.text)) continue;
    out.push({ ...m, content, ...(calls ? {} : { stopReason: "stop", rawStopReason: "stop" }) });
  }
  return out;
}

const norm = (p: string) => normalize(String(p)).replace(/^\.\//, "");
const isFullRead = (p: Pair) => p.name === "read" && p.args.offset === undefined && p.args.limit === undefined;
const writesTo = (p: Pair) => (p.name === "edit" || p.name === "write") && !p.isError ? norm(p.args.path) : undefined;

/**
 * Supersession: drop every successful read of a path that a later *full* read of the same path covers.
 * `collapseEdits`: also drop edit/write pairs on a path made before its latest full read (the read
 * already shows the result) — "as if the file had always looked like that".
 */
export function supersededIds(msgs: Msg[], o: { collapseEdits?: boolean; only?: string[] } = {}): Set<string> {
  const ps = pairs(msgs);
  const lastFull = new Map<string, number>();
  ps.forEach((p, i) => { if (isFullRead(p) && !p.isError) lastFull.set(norm(p.args.path), i); });
  const drop = new Set<string>();
  ps.forEach((p, i) => {
    const path = p.name === "read" ? norm(p.args.path) : writesTo(p);
    if (!path || (o.only && !o.only.includes(path))) return;
    const last = lastFull.get(path);
    if (last === undefined || i >= last) return;
    if (p.name === "read" && !p.isError) drop.add(p.id);
    if (o.collapseEdits && writesTo(p)) drop.add(p.id);
  });
  return drop;
}

/** Error-recovery: errored read/bash pair followed within `window` calls by a successful same-intent call. */
export function errorRetryIds(msgs: Msg[], window = 3): Set<string> {
  const ps = pairs(msgs);
  const key = (p: Pair) => (p.name === "read" ? `read:${norm(p.args.path).split("/").pop()}` : p.name === "bash" ? `bash:${String(p.args.command).trim().split(/\s+/)[0]}` : undefined);
  const drop = new Set<string>();
  ps.forEach((p, i) => {
    if (!p.isError || !key(p)) return;
    if (ps.slice(i + 1, i + 1 + window).some((q) => !q.isError && key(q) === key(p))) drop.add(p.id);
  });
  return drop;
}

/** Dead-end: drop read/ls/find/grep pairs touching only paths not in `cited` (writes always kept). */
export function uncitedIds(msgs: Msg[], cited: string[]): Set<string> {
  const keep = new Set(cited.map(norm));
  const drop = new Set<string>();
  for (const p of pairs(msgs)) {
    if (p.name === "read" && !keep.has(norm(p.args.path))) drop.add(p.id);
    if (["ls", "find", "grep"].includes(p.name) && p.args.path && !keep.has(norm(p.args.path))) drop.add(p.id);
  }
  return drop;
}

/** Re-execution refresh: re-run every kept read against the current worktree; results replaced wholesale. */
export async function refreshReads(cwd: string, msgs: Msg[]): Promise<{ messages: Msg[]; changed: string[] }> {
  const tools = Object.fromEntries(createCodingTools(cwd).map((t) => [t.name, t]));
  const reads = new Map(pairs(msgs).filter((p) => p.name === "read" && !p.isError).map((p) => [p.id, p]));
  const changed: string[] = [];
  const out: Msg[] = [];
  for (const m of msgs) {
    const p = m.role === "toolResult" ? reads.get(m.toolCallId) : undefined;
    if (!p) { out.push(m); continue; }
    const r = await (tools.read as any).execute(p.id, p.args, new AbortController().signal, () => {});
    const before = JSON.stringify(m.content);
    if (JSON.stringify(r.content) !== before) changed.push(norm(p.args.path));
    out.push({ ...m, content: r.content, details: r.details });
  }
  return { messages: out, changed };
}

/* ---------- variant helpers ---------- */

export const approxTokens = (msgs: Msg[]) => Math.round(JSON.stringify(msgs.map((m) => m.content)).length / 3.6);

export function pruneHistory(h: BuiltHistory, ids: Set<string>): BuiltHistory & { dropped: string[] } {
  const ps = new Map(pairs(h.messages).map((p) => [p.id, p]));
  const dropped = [...ids].map((id) => { const p = ps.get(id)!; return `${p.name}:${p.args.path ?? String(p.args.command).slice(0, 40)}@turn${p.turn}`; });
  return { messages: dropPairs(h.messages, ids), reads: h.reads, dropped };
}
