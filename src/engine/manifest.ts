// Checkpoint manifest: deterministic cites + files to pre-read + baseline, from sessions × git × repo index.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPS, rank, rankFiles, type Cite, type CiteKind } from "./cites.ts";
import { log, state } from "./git.ts";
import { indexRepo, neighbours, testsFor } from "./repo.ts";
import { extractFacts, loadSessions, showRef, type Harness } from "./sessions.ts";

export interface ManifestFile { path: string; reason: "doc" | "target" | "verification" | "dependency" | "consumer" | "prior_work"; bytes: number }
export interface CheckpointManifest {
  schema_version: 1; kind: "checkpoint_manifest";
  repo: { root: string; head: string; branch: string; dirty: boolean; status: string[] };
  history: { root: string; before?: string; sessions: number; events: number; facts: number; commits: number; harnesses: Record<string, number> };
  task: { goal: string; targets: string[]; targets_source: "explicit" | "ranked" };
  files_to_read: ManifestFile[];
  cites: Cite[];
  views: Record<CiteKind, string>;
  baseline_cmd?: string;
  budget: { max_read_bytes: number; selected_read_bytes: number; omitted: string[] };
}

export interface BuildOpts {
  ws: string; goal: string; targets?: string[]; historyRoot?: string; before?: number;
  excludeSessions?: string[]; harnesses?: Harness[]; maxReadBytes?: number; showTop?: number; baseline?: boolean | string;
}

export function buildManifest(o: BuildOpts): CheckpointManifest {
  const ix = indexRepo(o.ws);
  const fileSet = new Set(ix.files.keys());
  const hroot = o.historyRoot ?? o.ws;
  const sessions = loadSessions(hroot, { before: o.before, exclude: o.excludeSessions, files: fileSet, harnesses: o.harnesses });
  const facts = extractFacts(sessions);
  const commits = log(o.ws, { before: o.before, max: 3000 });
  const targets = o.targets?.length ? o.targets : rankFiles(o.goal, [...ix.files.values()], facts, commits, 4, (p) => { try { return readFileSync(join(o.ws, p), "utf8"); } catch { return ""; } });
  const cites = rank({ goal: `${o.goal} ${targets.join(" ")}`, targets, facts, commits, now: o.before });
  for (const c of cites.filter((c) => c.kind !== "prior_work" && c.kind !== "task").slice(0, o.showTop ?? 6)) c.context = showRef(sessions, c.ref, 2);

  // files_to_read priority queue under byte budget
  const max = o.maxReadBytes ?? 48_000;
  const bigOther = 16_000; // non-target files larger than this are listed (omitted), not pre-read
  const queue: [string, ManifestFile["reason"]][] = [];
  for (const d of ix.docs.filter((d) => d !== "README.md" || (ix.files.get(d)?.bytes ?? 1e9) < 6000)) queue.push([d, "doc"]);
  for (const t of targets) queue.push([t, "target"]);
  for (const t of targets) for (const v of testsFor(ix, t).slice(0, 2)) queue.push([v, "verification"]);
  for (const t of targets) { const n = neighbours(ix, t); for (const c of n.importers.slice(0, 3)) queue.push([c, "consumer"]); for (const d of n.imports.slice(0, 3)) queue.push([d, "dependency"]); }
  for (const c of cites.filter((c) => c.kind === "prior_work")) for (const p of c.paths.slice(0, 3)) if (ix.files.has(p)) queue.push([p, "prior_work"]);
  const files: ManifestFile[] = []; const omitted: string[] = []; let used = 0;
  for (const [p, reason] of queue) {
    if (files.some((f) => f.path === p) || omitted.includes(p) || !ix.files.has(p)) continue;
    const bytes = ix.files.get(p)!.bytes;
    const must = reason === "target" && files.filter((f) => f.reason === "target").length < 2;
    if (!must && (used + Math.min(bytes, 50_000) > max || (reason !== "target" && bytes > bigOther))) { omitted.push(p); continue; }
    files.push({ path: p, reason, bytes }); used += Math.min(bytes, 50_000);
  }
  const counts = new Map<CiteKind, number>(); for (const c of cites) counts.set(c.kind, (counts.get(c.kind) ?? 0) + 1);
  const views = Object.fromEntries((Object.keys(CAPS) as CiteKind[]).map((k) => {
    const n = counts.get(k) ?? 0;
    const scanned = k === "prior_work" ? commits.length : sessions.length;
    return [k, scanned ? (n ? `leads_found(${n})` : "none_found_in_scanned_scope") : "unavailable"];
  })) as Record<CiteKind, string>;
  const st = state(o.ws);
  const harnesses: Record<string, number> = {}; for (const s of sessions) harnesses[s.harness] = (harnesses[s.harness] ?? 0) + 1;
  return {
    schema_version: 1, kind: "checkpoint_manifest",
    repo: st.repo ? { root: o.ws, head: st.head, branch: st.branch, dirty: st.dirty, status: st.status } : { root: o.ws, head: "", branch: "", dirty: false, status: [] },
    history: { root: hroot, before: o.before ? new Date(o.before).toISOString() : undefined, sessions: sessions.length, events: sessions.reduce((a, s) => a + s.events.length, 0), facts: facts.length, commits: commits.length, harnesses },
    task: { goal: o.goal, targets, targets_source: o.targets?.length ? "explicit" : "ranked" },
    files_to_read: files, cites, views,
    baseline_cmd: o.baseline === false ? undefined : typeof o.baseline === "string" ? o.baseline : ix.baseline,
    budget: { max_read_bytes: max, selected_read_bytes: used, omitted },
  };
}

/* ---------- renderers (used by the CLI the checkpoint's bash calls run) ---------- */

const day = (ts: number) => (ts ? new Date(ts).toISOString().slice(0, 10) : "?");
export function renderCites(m: CheckpointManifest): string {
  const out = [`history: ${m.history.sessions} sessions (${Object.entries(m.history.harnesses).map(([k, v]) => `${k}=${v}`).join(" ") || "none"}), ${m.history.commits} commits${m.history.before ? `, before ${m.history.before}` : ""}`,
    `views: ${Object.entries(m.views).map(([k, v]) => `${k}=${v}`).join(" ")}`,
    "note: leads are evidence from past sessions/commits, not rules; verify against current source.", ""];
  let kind = "";
  for (const c of m.cites) {
    if (c.kind !== kind) { kind = c.kind; out.push(`## ${kind}`); }
    out.push(`${c.id} [${c.evidence} ${day(c.ts)} ${c.kind === "prior_work" ? c.ref.slice(0, 12) : c.ref}] ${c.text.replace(/\s+/g, " ")}${c.paths.length ? `  {${c.paths.slice(0, 4).join(", ")}}` : ""}`);
  }
  if (!m.cites.length) out.push("(no leads in scanned scope)");
  return out.join("\n");
}
export function renderShow(m: CheckpointManifest, id: string): string {
  const c = m.cites.find((x) => x.id === id || x.ref === id);
  if (!c) return `unknown cite ${id}`;
  return c.context ?? `${c.id} ${c.ref}: ${c.text}`;
}
export const loadManifest = (p: string) => JSON.parse(readFileSync(p, "utf8")) as CheckpointManifest;
export const manifestPath = (dir: string) => join(dir, "manifest.json");
