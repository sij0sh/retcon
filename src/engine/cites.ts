// Deterministic ranking of history facts + commits against a goal/targets → typed cites.
import type { Commit } from "./git.ts";
import type { Fact, FactKind } from "./sessions.ts";

export type CiteKind = FactKind | "prior_work";
export interface Cite {
  id: string; kind: CiteKind; ref: string; ts: number; score: number;
  text: string; evidence: "human" | "assistant" | "tool" | "git"; paths: string[];
  /** Context window for `show` (filled by the manifest builder). */
  context?: string;
}

const STOP = new Set("the a an and or but to of in on for with from by at as is are was were be been it this that these those we you i they he she them our your my me us not no yes do does did done have has had will would should could can may might just also then than so if else when what which who how why where into out over under about after before up down off all any each some more most other such only own same too very via per add make use using get set new file files code task please let need want like see run now still one two need".split(" "));
export function terms(s: string): string[] {
  return [...new Set(s.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !STOP.has(t) && !/^\d+$/.test(t)))];
}

const KIND_W: Record<CiteKind, number> = { outcome: 1.2, invariant: 1.6, correction: 1.5, pitfall: 1.35, failure: 1.0, decision: 1.1, task: 0.7, prior_work: 1.0 };
export const CAPS: Record<CiteKind, number> = { outcome: 3, invariant: 5, correction: 4, pitfall: 5, failure: 3, decision: 4, task: 3, prior_work: 5 };

export interface RankOpts { goal: string; targets: string[]; facts: Fact[]; commits: Commit[]; now?: number }

export function rank(o: RankOpts): Cite[] {
  const q = terms(o.goal);
  const targets = new Set(o.targets);
  const tdirs = new Set(o.targets.map((t) => t.split("/").slice(0, -1).join("/")));
  type Doc = { kind: CiteKind; ref: string; ts: number; text: string; evidence: Cite["evidence"]; paths: string[]; toks: Set<string> };
  const docs: Doc[] = [
    ...o.facts.map((f) => ({ kind: f.kind, ref: f.ref, ts: f.ts, text: f.text, evidence: f.evidence, paths: f.paths, toks: new Set(terms(f.text)) })),
    ...o.commits.map((c) => ({ kind: "prior_work" as const, ref: c.sha, ts: c.date, text: `${c.subject}${c.body ? ` — ${c.body.split("\n")[0]}` : ""}`, evidence: "git" as const, paths: c.files, toks: new Set(terms(`${c.subject} ${c.body} ${c.files.join(" ")}`)) })),
  ];
  const df = new Map<string, number>();
  for (const d of docs) for (const t of q) if (d.toks.has(t)) df.set(t, (df.get(t) ?? 0) + 1);
  const N = docs.length || 1;
  const idf = (t: string) => Math.log(1 + N / (1 + (df.get(t) ?? 0)));
  const newest = o.now ?? Math.max(0, ...docs.map((d) => d.ts));
  const scored = docs.map((d) => {
    const hit = q.filter((t) => d.toks.has(t));
    let s = hit.reduce((a, t) => a + idf(t), 0) / Math.sqrt(Math.max(4, d.toks.size) / 4);
    const pHit = d.paths.filter((p) => targets.has(p)).length;
    const dHit = d.paths.some((p) => tdirs.has(p.split("/").slice(0, -1).join("/")));
    s += pHit ? 2.5 + Math.min(pHit, 3) * 0.5 : dHit ? 0.6 : 0;
    if (d.kind === "prior_work" && d.paths.length > 40) s *= 0.4; // sweeping commits are weak evidence
    if (d.kind === "invariant" && d.evidence !== "human") s = 0;
    const ageDays = (newest - d.ts) / 864e5;
    s *= KIND_W[d.kind] * (1 / (1 + Math.max(0, ageDays) / 60));
    const relevant = hit.length >= (q.length >= 4 ? 2 : 1) || pHit > 0;
    return { d, s: relevant ? s : 0 };
  }).filter((x) => x.s > 0);
  scored.sort((a, b) => b.s - a.s || b.d.ts - a.d.ts || a.d.ref.localeCompare(b.d.ref));
  const per = new Map<CiteKind, number>(); const out: Cite[] = [];
  for (const { d, s } of scored) {
    const n = per.get(d.kind) ?? 0; if (n >= CAPS[d.kind]) continue;
    per.set(d.kind, n + 1);
    out.push({ id: "", kind: d.kind, ref: d.ref, ts: d.ts, score: Math.round(s * 100) / 100, text: d.text, evidence: d.evidence, paths: d.paths.slice(0, 8) });
  }
  const order: CiteKind[] = ["invariant", "correction", "pitfall", "failure", "decision", "outcome", "prior_work", "task"];
  out.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.score - a.score);
  out.forEach((c, i) => (c.id = `C${i + 1}`));
  return out;
}

/** Rank repo files for a goal when no explicit targets are given. */
export function rankFiles(goal: string, files: { path: string; symbols: string[]; isTest: boolean; isDoc: boolean }[], facts: Fact[], commits: Commit[], k = 4, read?: (p: string) => string): string[] {
  const q = terms(goal);
  // literal identifiers in the goal (snake_case, camelCase, `code`, /commands) are strong content signals
  const idents = [...new Set([...goal.matchAll(/`([^`\s]{3,})`|\b([a-z]+_[a-z0-9_]+|[a-z]+[A-Z]\w+|[A-Z][a-z]+[A-Z]\w+)\b/g)].map((m) => m[1] ?? m[2]))];
  const identHits = new Map<string, number>();
  if (read && idents.length) for (const f of files) { if (f.isTest || f.isDoc) continue; const src = read(f.path); const n = idents.reduce((a, id) => a + (src.includes(id) ? 1 + Math.min(4, src.split(id).length - 2) * 0.25 : 0), 0); if (n) identHits.set(f.path, n); }
  const lit = new Set(files.filter((f) => goal.includes(f.path) || goal.includes(f.path.split("/").pop()!)).map((f) => f.path));
  const factHits = new Map<string, number>(); const commitHits = new Map<string, number>();
  for (const f of facts) { const h = terms(f.text).filter((t) => q.includes(t)).length; if (h >= 2) for (const p of f.paths) factHits.set(p, (factHits.get(p) ?? 0) + h); }
  // focused commits (few files) are stronger evidence than sweeping ones; plurals match singulars
  const stem = (t: string) => t.replace(/s$/, "");
  const qs = new Set(q.map(stem));
  commits.forEach((c, i) => { const rec = 1 / (1 + i / 15); /* commits are newest-first */ const h = new Set(terms(c.subject + " " + c.body).map(stem).filter((t) => qs.has(t))).size; if (h >= 1 && c.files.length <= 25) for (const p of c.files) commitHits.set(p, (commitHits.get(p) ?? 0) + (rec * h) / Math.sqrt(c.files.length)); });
  const score = (f: (typeof files)[number]) => {
    // file-name terms count more than directory terms
    const pt = terms(f.path.replace(/\.[^.]+$/, "").split("/").pop()!);
    const dt = terms(f.path.split("/").slice(0, -1).join(" "));
    const st = new Set(f.symbols.flatMap((s) => terms(s)));
    return (lit.has(f.path) ? 20 : 0) + (identHits.get(f.path) ?? 0) * 3 + q.filter((t) => pt.includes(t)).length * 5 + q.filter((t) => dt.includes(t) && !pt.includes(t)).length * 1.5 + q.filter((t) => st.has(t)).length * 1.5
      + Math.min(6, Math.log1p(factHits.get(f.path) ?? 0) * 2) + Math.min(8, (commitHits.get(f.path) ?? 0) * 1.5);
  };
  const code = /\.(m?[jt]sx?|cjs|py|rs|go|java|kt|rb|lua|c|cc|cpp|h|hpp|cs|swift|sh|zig)$/;
  const ranked = files.filter((f) => !f.isTest && !f.isDoc && code.test(f.path) && !/(^|\/)\.agents\//.test(f.path)).map((f) => ({ p: f.path, s: score(f) })).filter((x) => x.s >= 3)
    .sort((a, b) => b.s - a.s || a.p.localeCompare(b.p));
  if (process.env.RETCON_DEBUG) for (const x of ranked.slice(0, 10)) { const f = files.find((y) => y.path === x.p)!; console.error(`rankFiles ${x.s.toFixed(1)} ${x.p} ident=${identHits.get(x.p) ?? 0} fact=${factHits.get(x.p) ?? 0} commit=${(commitHits.get(x.p) ?? 0).toFixed(1)} path=${q.filter((t) => terms(f.path.replace(/\.[^.]+$/, "")).includes(t)).length}`); }
  return ranked.slice(0, k).map((x) => x.p);
}
