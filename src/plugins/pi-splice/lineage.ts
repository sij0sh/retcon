// Pi session lineage S1 → … → Sn via header `parentSession`, read without opening a SessionManager
// (no side effects on the user's session store).
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import type { Msg } from "../../index.ts";
import type { LedgerDelta, LedgerEvent } from "./ledger.ts";

export const LEDGER_TYPE = "pi-ledger";
export const SPLICE_TYPE = "pi-splice";

export interface Entry {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
  [k: string]: any;
}

export interface SessionFile {
  path: string;
  header: Record<string, any>;
  /** Root → leaf along the active branch (leaf = last appended entry). */
  branch: Entry[];
}

export function readSession(path: string): SessionFile {
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const header = lines.find((l) => l.type === "session");
  if (!header) throw new Error(`not a Pi session (no header): ${path}`);
  const entries: Entry[] = lines.filter((l) => l.type !== "session" && l.id);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const branch: Entry[] = [];
  const seen = new Set<string>();
  for (let e = entries.at(-1); e && !seen.has(e.id); e = e.parentId ? byId.get(e.parentId) : undefined) {
    seen.add(e.id);
    branch.push(e);
  }
  return { path, header, branch: branch.reverse() };
}

/** Root-first list of session files ending at `path`. Stops at missing files and cycles. */
export function discoverLineage(path: string): SessionFile[] {
  const out: SessionFile[] = [];
  const seen = new Set<string>();
  let cur: string | undefined = resolve(path);
  while (cur && !seen.has(cur) && existsSync(cur)) {
    seen.add(cur);
    const s = readSession(cur);
    out.push(s);
    const parent = s.header.parentSession as string | undefined;
    cur = parent ? (isAbsolute(parent) ? parent : resolve(dirname(cur), parent)) : undefined;
  }
  return out.reverse();
}

export const branchMessages = (s: SessionFile): Msg[] =>
  s.branch.filter((e) => e.type === "message").map((e) => e.message);

/** Every ledger delta across the lineage, chronological (session order, then branch order). */
export function ledgerEvents(lineage: SessionFile[], customType = LEDGER_TYPE): LedgerEvent[] {
  return lineage.flatMap((s) =>
    s.branch
      .filter((e) => e.type === "custom" && e.customType === customType && e.data)
      .map((e) => ({ session: s.path, entryId: e.id, timestamp: e.timestamp, data: e.data as LedgerDelta })),
  );
}

/**
 * Messages on the leaf session's branch not yet covered: after the later of the ledger's
 * `coverage_end_id` (if it lies in this session) and the last pi-splice marker's `covered_through_id`.
 * With neither, the whole branch is uncovered.
 */
export function uncoveredMessages(leaf: SessionFile, coverage?: { session: string; end_id: string }): Msg[] {
  let cut = -1;
  leaf.branch.forEach((e, i) => {
    if (coverage && resolve(coverage.session) === resolve(leaf.path) && e.id === coverage.end_id) cut = Math.max(cut, i);
    if (e.type === "custom" && e.customType === SPLICE_TYPE && e.data?.covered_through_id) {
      const j = leaf.branch.findIndex((x) => x.id === e.data.covered_through_id);
      cut = Math.max(cut, j);
    }
  });
  return leaf.branch.slice(cut + 1).filter((e) => e.type === "message").map((e) => e.message);
}
