import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

export type CiteKind =
  | "invariant"
  | "correction"
  | "pitfall"
  | "decision"
  | "failure"
  | "outcome"
  | "prior_work"
  | "task";

export interface Cite {
  id: string;
  kind: CiteKind;
  ref: string;
  ts: number;
  score?: number;
  text: string;
  evidence: "human" | "assistant" | "tool" | "git";
  paths: string[];
  context?: string;
}

export interface ManifestFile {
  path: string;
  reason?: string;
  bytes?: number;
}

export interface CheckpointManifest {
  schema_version: 1;
  task: {
    goal: string;
    targets?: string[];
  };
  files: ManifestFile[];
  cites?: Cite[];
  baseline_cmd?: string;
  options?: {
    maxReadBytes?: number;
    checkLeads?: boolean;
    narrow?: boolean;
    showTop?: number;
  };
}

const ENV_FAIL =
  /ENOENT|command not found|not found|permission denied|EACCES|timed? ?out|Working directory|auth\.json|network|ECONN|rate limit/i;

const NARROW_ORDER: CiteKind[] = [
  "invariant",
  "correction",
  "task",
  "pitfall",
  "decision",
  "failure",
  "outcome",
  "prior_work",
];

/** Narrow to <=k high-signal leads; drops env/harness failures and short generic lines. */
export function narrowManifest(m: CheckpointManifest, k = 6): CheckpointManifest {
  const cites = m.cites ?? [];
  if (!cites.length) return m;
  const newest = Math.max(...cites.map((c) => c.ts));
  const adj = (c: Cite) =>
    (c.score ?? 1) *
    (c.evidence === "human" ? 1.25 : 1) *
    (newest - c.ts < 48 * 3600e3 ? 1.5 : 1);

  const keep = cites
    .filter(
      (c) =>
        c.text.replace(/\s+/g, " ").trim().length >= 50 &&
        !(c.kind === "failure" && ENV_FAIL.test(c.text)),
    )
    .sort((a, b) => adj(b) - adj(a))
    .slice(0, k)
    .sort(
      (a, b) =>
        NARROW_ORDER.indexOf(a.kind) - NARROW_ORDER.indexOf(b.kind) ||
        (b.score ?? 0) - (a.score ?? 0),
    );

  return { ...m, cites: keep };
}

/** Enforce byte budget on files_to_read against live disk; preserves priority order. */
export function selectFiles(
  cwd: string,
  files: ManifestFile[],
  maxBytes = 48_000,
): { selected: ManifestFile[]; omitted: string[]; bytes: number } {
  const selected: ManifestFile[] = [];
  const omitted: string[] = [];
  const seen = new Set<string>();
  let used = 0;

  for (const f of files) {
    if (seen.has(f.path)) continue;
    seen.add(f.path);
    const full = join(cwd, f.path);
    if (!existsSync(full)) {
      omitted.push(f.path);
      continue;
    }
    const size = f.bytes ?? statSync(full).size;
    const isTarget = f.reason === "target";
    const must = isTarget && selected.filter((x) => x.reason === "target").length < 2;
    if (!must && (used + Math.min(size, 50_000) > maxBytes || (!isTarget && size > 16_000))) {
      omitted.push(f.path);
      continue;
    }
    selected.push({ ...f, bytes: size });
    used += Math.min(size, 50_000);
  }
  return { selected, omitted, bytes: used };
}

const day = (ts: number) => (ts ? new Date(ts).toISOString().slice(0, 10) : "?");

export function renderCites(m: CheckpointManifest): string {
  const cites = m.cites ?? [];
  const out = [
    "note: leads are evidence from past sessions/commits, not rules; verify against current source.",
    "",
  ];
  let kind = "";
  for (const c of cites) {
    if (c.kind !== kind) {
      kind = c.kind;
      out.push(`## ${kind}`);
    }
    const ref = c.kind === "prior_work" ? c.ref.slice(0, 12) : c.ref;
    const paths = c.paths.length ? `  {${c.paths.slice(0, 4).join(", ")}}` : "";
    out.push(`${c.id} [${c.evidence} ${day(c.ts)} ${ref}] ${c.text.replace(/\s+/g, " ")}${paths}`);
  }
  if (!cites.length) out.push("(no leads in scope)");
  return out.join("\n");
}

export function renderShow(m: CheckpointManifest, id: string): string {
  const c = (m.cites ?? []).find((x) => x.id === id || x.ref === id);
  if (!c) return `unknown cite ${id}`;
  return c.context ?? `${c.id} ${c.ref}: ${c.text}`;
}
