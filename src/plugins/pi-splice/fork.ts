// spliceFork(): whole-lineage fork-compaction. Lineage → ledger fold → working set → reactivation →
// CuratedCheckpoint → retcon compileSession (+ SpliceTail) → fork placed beside the parent.
// Never touches the parent session; on any failure nothing is written to the session dir.
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  compileSession,
  lastThought,
  rounds,
  type CompileResult,
  type CompileTarget,
  type Msg,
  type RetconPlugin,
  type WorkspaceRunner,
} from "../../index.ts";
import { buildCheckpoint, reactivate, workingSet } from "./checkpoint.ts";
import { reduceLedger, type LedgerItem, type LedgerState } from "./ledger.ts";
import {
  branchMessages,
  discoverLineage,
  LEDGER_TYPE,
  ledgerEvents,
  SPLICE_TYPE,
  uncoveredMessages,
  type SessionFile,
} from "./lineage.ts";

export interface SpliceForkOptions {
  /** Active (leaf) session file, Sn. */
  sessionFile: string;
  /** Workspace; defaults to the session header cwd. */
  cwd?: string;
  target?: CompileTarget;
  /** Uncovered rounds at or under this are carried verbatim with no LLM call. Default 4. */
  maxTailRounds?: number;
  /** Verbatim rounds kept when the uncovered tail is larger. Default 2. */
  keepRounds?: number;
  /** On-demand ledger flush (Project 1) for a large uncovered tail; lineage is re-read afterwards. */
  flush?: (sessionFile: string) => Promise<void>;
  /** Extra file providers (e.g. remember 1-hop tests/consumers) given the working-set paths. */
  extraFiles?: (paths: string[]) => string[] | Promise<string[]>;
  ledgerType?: string;
  baselineCmd?: string;
  maxReadBytes?: number;
  /** Where the fork goes. Default: beside the parent. */
  sessionDir?: string;
  plugins?: RetconPlugin[];
  runner?: WorkspaceRunner;
}

export interface SpliceForkResult {
  fork: string;
  parent: string;
  lineage: string[];
  ledger: LedgerState;
  reactivated: LedgerItem[];
  uncoveredRounds: number;
  tailRounds: number;
  flushed: boolean;
  compile: CompileResult;
}

function load(path: string, ledgerType: string) {
  const lineage = discoverLineage(path);
  const leaf = lineage.at(-1)!;
  const ledger = reduceLedger(ledgerEvents(lineage, ledgerType));
  const uncovered = uncoveredMessages(leaf, ledger.coverage);
  return { lineage, leaf, ledger, uncovered };
}

const firstUserText = (lineage: SessionFile[]) => {
  for (const s of lineage) {
    const u = branchMessages(s).find((m) => m.role === "user");
    const text = typeof u?.content === "string"
      ? u.content
      : (u?.content ?? []).filter((c: Msg) => c.type === "text").map((c: Msg) => c.text).join("\n");
    if (text) return text;
  }
  return undefined;
};

export async function spliceFork(o: SpliceForkOptions): Promise<SpliceForkResult> {
  const parent = resolve(o.sessionFile);
  const ledgerType = o.ledgerType ?? LEDGER_TYPE;
  const maxTail = o.maxTailRounds ?? 4;
  const keep = o.keepRounds ?? 2;

  let st = load(parent, ledgerType);
  let flushed = false;
  if (rounds(st.uncovered).length > maxTail && o.flush) {
    await o.flush(parent);
    flushed = true;
    st = load(parent, ledgerType);
  }
  const uncoveredRounds = rounds(st.uncovered).length;
  const nTail = uncoveredRounds <= maxTail ? uncoveredRounds : keep;
  const tail = rounds(st.uncovered).slice(-nTail).flat();

  const cwd = o.cwd ?? st.leaf.header.cwd;
  if (!cwd) throw new Error("pi-splice: no cwd (session header has none)");
  const recent = rounds(branchMessages(st.leaf)).slice(-5).flat();
  const ws = workingSet(cwd, st.ledger, recent);
  const reactivated = reactivate(st.ledger, ws);
  const checkpoint = buildCheckpoint(st.ledger, {
    ws,
    reactivated,
    extraFiles: o.extraFiles ? await o.extraFiles(ws.paths) : [],
    fallbackGoal: firstUserText(st.lineage),
    thinking: o.target?.thinking,
    think: lastThought(branchMessages(st.leaf)),
    baselineCmd: o.baselineCmd,
    maxReadBytes: o.maxReadBytes,
  });

  const outDir = mkdtempSync(join(tmpdir(), "pi-splice-"));
  try {
    const compile = await compileSession({
      cwd,
      checkpoint,
      target: { ...o.target, harness: "pi" },
      outDir,
      tail,
      parentSession: parent,
      plugins: o.plugins,
      runner: o.runner,
    });
    const fork = place(compile, parent, o.sessionDir ?? dirname(parent), {
      tailRounds: nTail,
      lineage: st.lineage.map((s) => s.path),
      reactivated: reactivated.map((i) => i.id),
    });
    return {
      fork,
      parent,
      lineage: st.lineage.map((s) => s.path),
      ledger: st.ledger,
      reactivated,
      uncoveredRounds,
      tailRounds: nTail,
      flushed,
      compile,
    };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

/** Append the pi-splice marker and move the fork into `dir` atomically (write temp, rename). */
function place(r: CompileResult, parent: string, dir: string, meta: Record<string, unknown>): string {
  const lines = readFileSync(r.fork!, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const msgs = lines.filter((l) => l.type === "message");
  const prefixEnd = msgs[msgs.length - r.tailMessages - 1];
  const last = lines.at(-1);
  lines.push({
    type: "custom",
    customType: SPLICE_TYPE,
    id: randomUUID().slice(0, 8),
    parentId: last.id ?? null,
    timestamp: new Date().toISOString(),
    data: { v: 1, parentSession: parent, covered_through_id: prefixEnd?.id, ...meta },
  });
  const final = join(dir, basename(r.fork!));
  const tmp = join(dir, `.${basename(r.fork!)}.tmp`);
  writeFileSync(tmp, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", { flag: "wx" });
  renameSync(tmp, final);
  return final;
}
