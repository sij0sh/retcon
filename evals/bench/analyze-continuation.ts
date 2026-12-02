// Continuation analysis: how the model behaves right after a synthetic checkpoint (B) vs cold (A).
// Usage: node --experimental-strip-types evals/bench/analyze-continuation.ts <out> [<out>...]  → <out>/continuation.json + stdout table
// Import-safe: analyzeRun/readSeeding are reused by report-cells.ts, nothing runs at import time.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");

type M = Record<string, any>;

export const MARK = {
  // references to the checkpoint's own content
  ckptRef: /\b(already (read|loaded|checked|seen|reviewed)|from the (context|checkpoint|cites?|leads?)|context (is )?loaded|C\d{1,2}\b|leads? (say|show|indicate)|past session|earlier session|previous session|prior session|history (shows|says))/gi,
  // re-verification / distrust
  reverify: /\b(let me (re-?read|re-?check|verify|double-check|look again|check the current)|re-?read|verify (that|the current|against)|actual current|current state|stale|may be outdated|not (the )?current)/gi,
  // hesitation / replanning
  hesitate: /\b(wait[,.]|hmm|actually[,]|on second thought|let me reconsider|i'?m not sure|unclear|confus)/gi,
  // planning statements
  plan: /\b(plan:|my plan|steps?:|first,? i'?ll|next,? i'?ll|then i'?ll|approach:)/gi,
};
export const count = (rx: RegExp, s: string) => (s.match(rx) ?? []).length;

/** Bash counts as a file-write iff it redirects/heredocs/tees into a seeded or code file. /tmp and /dev/null never count. */
export function isFileWrite(cmd: string, seeded: Set<string>): boolean {
  if (/\/tmp\/|\/dev\/null/.test(cmd)) return false;
  const seededHit = [...seeded].some((s) => s && cmd.includes(s));
  const codePath = /[A-Za-z0-9_./-]+\.(ts|js|json|md)\b/.test(cmd);
  if (!seededHit && !codePath) return false;
  if (/<<\s*['"]?\w+/.test(cmd)) return true;
  if (/>\s*>?\s*["']?[^\s;|&'"]+/.test(cmd)) return true;
  if (/\btee\b(\s+-[a-zA-Z]+)*\s+[^\s-]/.test(cmd)) return true;
  return false;
}

export function loadMessages(file: string): M[] {
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === "message").map((e) => e.message);
}

/** Per-arm seeding for one bench dir: v1 `manifest[-X].json` (cites + files_to_read) or a v2 `curated.json` (seeded files only). */
export function readSeeding(dir: string, arm: string): { cites: M[]; refs: string[]; seeded: Set<string> } {
  const mfile = [join(dir, `manifest-${arm}.json`), join(dir, "manifest.json")].find(existsSync);
  if (mfile) {
    const m = JSON.parse(readFileSync(mfile, "utf8"));
    const cites: M[] = arm === "A" ? [] : m.cites ?? [];
    const refs: string[] = cites.flatMap((c) => (c.kind === "prior_work" ? [c.ref.slice(0, 7)] : [String(c.ref).split(":")[1]?.slice(0, 8)])).filter((x: string) => x && x.length >= 7);
    const seeded = new Set<string>(arm === "A" ? [] : (m.files_to_read ?? []).map((f: M) => f.path));
    return { cites, refs, seeded };
  }
  // v2: a CurateResult ({checkpoint, stats}) or a bare CuratedCheckpoint; no cites, seeded files only
  const raw = JSON.parse(readFileSync(join(dir, "curated.json"), "utf8"));
  const cp = raw?.checkpoint?.schema_version === 2 ? raw.checkpoint : raw;
  return { cites: [], refs: [], seeded: new Set<string>(arm === "A" ? [] : cp?.files ?? []) };
}

export function analyzeRun(dir: string, arm: string, ckptCites: Set<string>, ckptRefs: string[], seeded: Set<string>) {
  const r = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
  if (!r.sessionFile || !existsSync(r.sessionFile)) return undefined;
  const all = loadMessages(r.sessionFile);
  // post-continuation = after the last seeded user message ("Proceed with the task." for B, the goal for A/C)
  const lastUser = all.map((m) => m.role).lastIndexOf("user");
  const post = all.slice(lastUser + 1);
  const as = post.filter((m) => m.role === "assistant");
  const results = new Map(post.filter((m) => m.role === "toolResult").map((m) => [m.toolCallId, m]));
  const thinkOf = (m: M) => (m.content as M[]).filter((c) => c.type === "thinking").map((c) => c.thinking ?? "").join("\n");
  const textOf = (m: M) => (m.content as M[]).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
  const callsOf = (m: M) => (m.content as M[]).filter((c) => c.type === "toolCall");

  type Row = { turn: number; name: string; cmd: string; path: string; cat: string; err: boolean };
  const rows: Row[] = [];
  let firstEdit = -1;
  as.forEach((m, t) => callsOf(m).forEach((c) => {
    const a = c.arguments ?? {}; const cmd = String(a.command ?? ""); const p = String(a.path ?? "").replace(/^\.\//, "");
    const err = !!results.get(c.id)?.isError;
    let cat = "explore";
    if (c.name === "edit" || c.name === "write") cat = "edit";
    else if (c.name === "bash" && isFileWrite(cmd, seeded)) cat = "edit";
    else if (c.name === "read" && seeded.has(p)) cat = "reread";
    else if (c.name === "bash" && /\b(npm (run )?(test|check)|node --test|cargo (test|build)|tsc|pytest|prettier)\b/.test(cmd)) cat = "verify";
    else if (c.name === "bash" && /\bretcon\b|git (show|log|blame)|\.pi\/agent|\.claude\/projects|\.codex/.test(cmd)) cat = "history";
    else if (c.name === "bash" && /^\s*git (status|diff)/.test(cmd)) cat = "state";
    else if (c.name === "bash" && [...seeded].some((s) => cmd.includes(s) && /\b(cat|sed|head|tail|nl)\b/.test(cmd))) cat = "reread";
    if (cat === "edit" && firstEdit < 0) firstEdit = rows.length;
    rows.push({ turn: t, name: c.name, cmd: cmd.slice(0, 90).replace(/\n/g, " "), path: p, cat, err });
  }));
  const pre = firstEdit < 0 ? rows : rows.slice(0, firstEdit);
  const mix = (rs: Row[]) => rs.reduce((o, x) => ({ ...o, [x.cat]: (o[x.cat] ?? 0) + 1 }), {} as Record<string, number>);

  // momentum: after first edit, longest run of non-edit calls; edit→verify cycles; repeated identical commands
  let longestStall = 0, cur = 0;
  for (const x of firstEdit < 0 ? [] : rows.slice(firstEdit)) { if (x.cat === "edit") cur = 0; else longestStall = Math.max(longestStall, ++cur); }
  const seen = new Map<string, number>(); let repeats = 0;
  for (const x of rows) { const k = `${x.name}|${x.cmd}|${x.path}`; seen.set(k, (seen.get(k) ?? 0) + 1); if (seen.get(k)! > 1 && x.cat !== "verify") repeats++; }

  // turn-based momentum: cross-effort contrasts stay valid when `off` changes tool granularity (plan §8)
  const editTurns = new Set(rows.filter((x) => x.cat === "edit").map((x) => x.turn));
  const firstEditTurn = firstEdit < 0 ? null : rows[firstEdit].turn;
  let stallTurns = 0, curTurns = 0;
  if (firstEditTurn !== null) {
    for (let t = firstEditTurn; t < as.length; t++) { if (editTurns.has(t)) curTurns = 0; else stallTurns = Math.max(stallTurns, ++curTurns); }
  }

  // thinking pattern: first turn + per-turn chars + markers
  const thinks = as.map(thinkOf); const texts = as.map(textOf);
  const allThink = thinks.join("\n"); const allText = texts.join("\n");
  const firstN = (n: number) => thinks.slice(0, n).join("\n");
  const citeMentions = [...new Set([...(allThink + allText).matchAll(/\bC(\d{1,2})\b/g)].map((m) => `C${m[1]}`).filter((c) => ckptCites.has(c)))];
  const refHits = ckptRefs.filter((ref) => (allThink + allText).includes(ref));
  const firstCiteTurn = thinks.findIndex((t, i) => /\bC\d{1,2}\b/.test(t + texts[i]) || ckptRefs.some((ref) => (t + texts[i]).includes(ref)));

  return {
    bench: r.bench, arm, trial: r.trial, grade: r.grade, error: r.error, stopReason: as.at(-1)?.stopReason,
    turns: as.length, calls: rows.length, firstEdit: firstEdit < 0 ? null : firstEdit, firstEditTurn,
    preEditMix: mix(pre), totalMix: mix(rows), toolErrors: rows.filter((x) => x.err).length,
    longestStallAfterEdit: longestStall, longestStallTurnsAfterEdit: stallTurns, repeatedCalls: repeats,
    think: {
      firstTurnChars: thinks[0]?.length ?? 0, first3Chars: firstN(3).length, totalChars: allThink.length,
      perTurn: thinks.slice(0, 12).map((t) => t.length),
      ckptRefFirst3: count(MARK.ckptRef, firstN(3)), ckptRefAll: count(MARK.ckptRef, allThink + allText),
      reverifyFirst3: count(MARK.reverify, firstN(3)), reverifyAll: count(MARK.reverify, allThink),
      hesitateAll: count(MARK.hesitate, allThink), hesitateText: count(MARK.hesitate, allText),
      planFirst3: count(MARK.plan, firstN(3)),
    },
    uptake: { citesMentioned: citeMentions, refsMentioned: refHits, firstCiteTurn },
    firstTurn: { thinking: (thinks[0] ?? "").slice(0, 1200), text: (texts[0] ?? "").slice(0, 400), calls: rows.filter((x) => x.turn === 0).map((x) => `${x.name}:${x.cmd || x.path}`) },
    allCalls: rows as M[],
    first10: rows.slice(0, 10).map((x) => `${x.cat}:${x.name}:${(x.cmd || x.path).slice(0, 60)}`),
  };
}

async function main() {
  const outs = process.argv.slice(2).map((o) => join(ROOT, "runs", o));
  const all: M[] = [];
  for (const out of outs) for (const bench of readdirSync(out).filter((d) => existsSync(join(out, d, "manifest.json")) || existsSync(join(out, d, "curated.json")))) {
    for (const run of readdirSync(join(out, bench)).filter((d) => /^[A-Z]-\d+$/.test(d)).sort()) {
      const arm = run[0];
      const { cites, refs, seeded } = readSeeding(join(out, bench), arm);
      const a = analyzeRun(join(out, bench, run), arm, new Set(cites.map((c) => c.id)), refs, seeded);
      if (!a) continue;
      // uptake (remember lesson 4): lead opened → cited path edited → outcome, recorded separately
      const citedPaths = new Set<string>(cites.flatMap((c) => c.paths ?? []));
      const edits = a.allCalls.filter((x: M) => x.cat === "edit");
      const uptake = { ...a.uptake, showsOpened: a.allCalls.filter((x: M) => /\bretcon show\b/.test(x.cmd)).length,
        editsOnCitedPaths: edits.filter((x: M) => citedPaths.has(x.path)).length, edits: edits.length };
      const { allCalls: _calls, ...rest } = a;
      all.push({ out: out.split("/").pop(), ...rest, uptake });
    }
  }
  for (const out of outs) writeFileSync(join(out, "continuation.json"), JSON.stringify(all.filter((x) => x.out === out.split("/").pop()), null, 2));
  const f = (n: number | null | undefined) => (n == null ? "–" : String(n));
  console.log("| run | 1stEdit | pre-edit mix | stall | rep | err | think 1st/first3/total | ckptRef f3/all | reverify f3/all | hesit | cites used (1st turn) | shows/edits-on-cited | grade | stop |");
  console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const x of all) console.log(`| ${x.bench.replace(/^(worq|shadow|sim)-/, "")} ${x.arm}-${x.trial} | ${f(x.firstEdit)} | ${Object.entries(x.preEditMix).map(([k, v]) => `${k}${v}`).join(" ")} | ${x.longestStallAfterEdit} | ${x.repeatedCalls} | ${x.toolErrors} | ${x.think.firstTurnChars}/${x.think.first3Chars}/${x.think.totalChars} | ${x.think.ckptRefFirst3}/${x.think.ckptRefAll} | ${x.think.reverifyFirst3}/${x.think.reverifyAll} | ${x.think.hesitateAll} | ${x.uptake.citesMentioned.join(",") || "-"}${x.uptake.refsMentioned.length ? "+" + x.uptake.refsMentioned.length + "ref" : ""} (${x.uptake.firstCiteTurn}) | ${x.uptake.showsOpened}/${x.uptake.editsOnCitedPaths}of${x.uptake.edits} | ${x.grade?.hiddenPass ?? "?"}/${x.grade?.hiddenTotal ?? "?"} | ${x.stopReason}${x.error ? " ERR" : ""} |`);
}

// Guarded so importing this module (report-cells.ts) has no side effects.
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await main();
