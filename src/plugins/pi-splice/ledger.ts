// pi-ledger event schema + deterministic reducer. Append-only deltas in, current ledger out.
// Code owns ids and status; the LLM only proposes `add` items and `transitions` by id.

export type ItemKind = "invariant" | "decision" | "pitfall" | "dead_end" | "open_issue" | "note";
export type ItemStatus = "active" | "superseded" | "resolved" | "rejected";

export const ID_PREFIX: Record<ItemKind, string> = {
  invariant: "I",
  decision: "D",
  pitfall: "P",
  dead_end: "X",
  open_issue: "O",
  note: "N",
};

export interface LedgerAdd {
  kind: ItemKind;
  text: string;
  paths?: string[];
  topics?: string[];
  /** Pre-stamped by the writer (pi-ledger); assigned here when absent. */
  id?: string;
}

/** `by` is an existing id or `new:<index into this delta's add[]>`. */
export type LedgerTransition =
  | { op: "supersede"; id: string; by?: string; reason?: string }
  | { op: "resolve"; id: string; evidence?: string }
  | { op: "reopen"; id: string }
  | { op: "reject"; id: string; reason?: string };

export interface RollingState {
  goal?: string;
  in_progress?: string;
  blockers?: string;
  next_step?: string;
}

/** `data` of a CustomEntry with customType "pi-ledger". */
export interface LedgerDelta {
  v: 1;
  coverage_start_id?: string;
  coverage_end_id: string;
  git_head?: string;
  dirty_files?: string[];
  /** Stamped by code: the delta window contains a human user message (invariant authority). */
  has_user_message?: boolean;
  add?: LedgerAdd[];
  transitions?: LedgerTransition[];
  topics?: string[];
  key_files?: string[];
  rolling_state?: RollingState;
}

/** A delta as read from disk, with provenance. */
export interface LedgerEvent {
  session: string;
  entryId: string;
  timestamp: string;
  data: LedgerDelta;
}

export interface LedgerItem {
  id: string;
  kind: ItemKind;
  text: string;
  paths: string[];
  topics: string[];
  status: ItemStatus;
  session: string;
  entryId: string;
  timestamp: string;
  supersededBy?: string;
  reason?: string;
  evidence?: string;
}

export interface LedgerState {
  /** Insertion order. Nothing is ever deleted. */
  items: LedgerItem[];
  rolling_state: RollingState;
  key_files: string[];
  /** Topics of the most recent delta that carried any. */
  topics: string[];
  coverage?: { session: string; end_id: string };
  git_head?: string;
  rejected: { session: string; entryId: string; transition: LedgerTransition; why: string }[];
}

export const emptyLedger = (): LedgerState => ({
  items: [],
  rolling_state: {},
  key_files: [],
  topics: [],
  rejected: [],
});

const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))];

/** Fold deltas in chronological order. Pure and deterministic. */
export function reduceLedger(events: LedgerEvent[], init: LedgerState = emptyLedger()): LedgerState {
  const s: LedgerState = { ...init, items: init.items.map((i) => ({ ...i })), rejected: [...init.rejected] };
  const byId = new Map(s.items.map((i) => [i.id, i]));
  const next = new Map<string, number>();
  const bump = (prefix: string, n: number) => next.set(prefix, Math.max(next.get(prefix) ?? 1, n + 1));
  for (const i of s.items) bump(i.id.replace(/\d+$/, ""), Number(i.id.match(/\d+$/)?.[0] ?? 0));

  for (const ev of events) {
    const d = ev.data;
    if (!d || d.v !== 1) continue;
    const added: string[] = [];
    for (const a of d.add ?? []) {
      if (!a?.text || !(a.kind in ID_PREFIX)) continue;
      const prefix = ID_PREFIX[a.kind];
      let id = a.id && !byId.has(a.id) && a.id.startsWith(prefix) ? a.id : undefined;
      if (!id) {
        const n = next.get(prefix) ?? 1;
        id = `${prefix}${n}`;
      }
      bump(prefix, Number(id.match(/\d+$/)?.[0] ?? 0));
      const item: LedgerItem = {
        id,
        kind: a.kind,
        text: a.text.trim(),
        paths: uniq(a.paths ?? []),
        topics: uniq(a.topics ?? []),
        status: "active",
        session: ev.session,
        entryId: ev.entryId,
        timestamp: ev.timestamp,
      };
      s.items.push(item);
      byId.set(id, item);
      added.push(id);
    }

    for (const t of d.transitions ?? []) {
      const reject = (why: string) => s.rejected.push({ session: ev.session, entryId: ev.entryId, transition: t, why });
      const item = byId.get(t?.id);
      if (!item) {
        reject("unknown id");
        continue;
      }
      switch (t.op) {
        case "supersede":
        case "reject": {
          if (item.status !== "active") { reject(`not active (${item.status})`); break; }
          if (item.kind === "invariant" && !d.has_user_message) {
            reject("invariant change needs a human user message in the delta");
            break;
          }
          let by: string | undefined;
          if (t.op === "supersede" && t.by) {
            const m = /^new:(\d+)$/.exec(t.by);
            by = m ? added[Number(m[1])] : byId.has(t.by) ? t.by : undefined;
            if (!by) { reject(`unknown replacement ${t.by}`); break; }
          }
          item.status = t.op === "supersede" ? "superseded" : "rejected";
          if (by) item.supersededBy = by;
          if (t.reason) item.reason = t.reason;
          break;
        }
        case "resolve":
          if (item.kind === "invariant") { reject("invariants are superseded, not resolved"); break; }
          if (item.status !== "active") { reject(`not active (${item.status})`); break; }
          item.status = "resolved";
          if (t.evidence) item.evidence = t.evidence;
          break;
        case "reopen":
          if (item.status !== "resolved") { reject(`not resolved (${item.status})`); break; }
          item.status = "active";
          break;
        default:
          reject("unknown op");
      }
    }

    if (d.rolling_state) s.rolling_state = { ...d.rolling_state };
    if (d.key_files?.length) s.key_files = uniq([...d.key_files, ...s.key_files]);
    if (d.topics?.length) s.topics = uniq(d.topics);
    if (d.coverage_end_id) s.coverage = { session: ev.session, end_id: d.coverage_end_id };
    if (d.git_head) s.git_head = d.git_head;
  }
  return s;
}

export const activeItems = (s: LedgerState, kind?: ItemKind) =>
  s.items.filter((i) => i.status === "active" && (!kind || i.kind === kind));
