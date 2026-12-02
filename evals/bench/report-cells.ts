// Cell-level report for the ab1 prompt-style × thinking 2×2 (changes: plan §3 S3b; rules: plan §1, §6).
// Usage: node --experimental-strip-types evals/bench/report-cells.ts [--validity-only] <out> [<out>...]
// --validity-only prints the validity block + stopping-rule counts/lines only — that is the Stage-1 gate (§6).
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { analyzeRun, loadMessages, readSeeding } from "./analyze-continuation.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const ARGS = process.argv.slice(2);
const VALIDITY_ONLY = ARGS.includes("--validity-only");
const OUTS = ARGS.filter((a) => !a.startsWith("--"));

const B = 10_000;      // bootstrap resamples of the median (§3 S3b)
const CAP_SEC = 1800;  // TIMEOUT_MIN(30) × 60 — timed-out runs are pinned here and flagged, never dropped (§1)
// Same answer-leak surface as run-bench.ts:50-51, copied because importing run-bench would execute it.
const LEAK = /\.pi\/agent\/sessions|\.claude\/projects|\.codex\/sessions|remember\.py|git (log|show|fetch)[^|;]*(--all|origin)|Projects\/(pi-extensions|sim-engine)\//;
const LEAK_PATH = /Projects\/(pi-extensions|sim-engine)|\/\.pi\/agent\/sessions|\.claude\/projects|\.codex\/sessions/;
const HIDDEN_MARGIN_FRAC = 3 / 16;  // §1: at most −3 hidden tests per 16 before the guardrail fails
const SUITE_FAIL_MARGIN = 1;        // §1: at most 1 extra failing suite/typecheck run
const HANG_MARGIN = 1;              // §1: at most 1 extra midflight hang

type M = Record<string, any>;
type Dist = { d: number; lo: number; hi: number };

interface Run { out: string; bench: string; arm: string; trial: number; style: string; thinking: string; cell: string; r: M; a?: M; v: Record<string, number | undefined> }
interface Cell {
  key: string; style: string; thinking: string; n: number;
  timeouts: number; errors: number; envLeak: number; leakHits: number; leakFlagged: number;
  fixMax: number; fixRatio: number; fixOver: number; gradeBad: number;
  hidden: number; tests: number; inherit: number; midflight: number; hang: number; failRuns: number;
  vals: Record<string, number[]>;
  boot: Record<string, number[]>;
}

const METRICS = ["wallSec", "firstEditTurn", "callsBeforeFirstEdit", "stallTurns", "stallCalls", "outTok",
  "thinkChars", "hesitPer10k", "hesitateText", "toolErrors", "repeatedCalls", "diffLoC", "fallbackRefs", "cacheRatio"];

// ---------- small numeric helpers ----------
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.floor(s.length / 2);
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
};
const pct = (xs: number[], p: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (i - lo);
};
const f = (x: number | null | undefined, d = 1) => (x === null || x === undefined || !Number.isFinite(x) ? "–" : x.toFixed(d));
const row = (xs: (string | number)[]) => "| " + xs.join(" | ") + " |";
const distinct = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];
const short = (h: string) => h.slice(0, 12) + "…";
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Percentile bootstrap of the median; every cell gets its own resampling stream (seed 1), so reruns are identical. */
function bootMedians(xs: number[], rnd: () => number): number[] {
  const out = new Array<number>(B), n = xs.length;
  for (let b = 0; b < B; b++) {
    const s = new Array<number>(n);
    for (let i = 0; i < n; i++) s[i] = xs[(rnd() * n) | 0];
    out[b] = median(s);
  }
  return out;
}

// ---------- loading ----------
function loadRuns(): { runs: Run[]; notes: string[] } {
  const runs: Run[] = [];
  const notes: string[] = [];
  for (const out of OUTS) {
    const dir = join(ROOT, "runs", out);
    if (!existsSync(dir)) { notes.push("no runs: runs/" + out + " does not exist"); continue; }
    let found = false;
    for (const bench of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
      const bdir = join(dir, bench);
      const runDirs = readdirSync(bdir).filter((d) => /^[A-Z]-\d+$/.test(d)).sort();
      for (const run of runDirs) {
        const rf = join(bdir, run, "result.json");
        if (!existsSync(rf)) continue;
        let r: M;
        try { r = JSON.parse(readFileSync(rf, "utf8")); } catch { notes.push("unreadable result.json: runs/" + out + "/" + bench + "/" + run); continue; }
        const arm = String(r.arm ?? run[0]);
        let seeded = new Set<string>();
        try { seeded = readSeeding(bdir, arm).seeded; } catch { /* no manifest/curated.json: seeded reads are just reads */ }
        const style = String(r.cell?.promptStyle ?? "plain");
        const thinking = String(r.cell?.thinking ?? "low");
        const a = analyzeRun(join(bdir, run), arm, new Set<string>(), [], seeded);
        const run0: Run = { out, bench, arm, trial: Number(r.trial ?? run.split("-")[1]), style, thinking, cell: style + "/" + thinking, r, a: a ?? undefined, v: {} };
        run0.v = values(run0);
        runs.push(run0);
        found = true;
      }
    }
    if (!found) notes.push("no runs: runs/" + out + " has no <arm>-<n>/result.json");
  }
  return { runs, notes };
}

/** One row of numbers per run; undefined = not recorded (skipped from medians, never coerced to 0 except stalls). */
function values(run: Run): Record<string, number | undefined> {
  const m: M = run.r.metrics ?? {}, g: M = run.r.grade ?? {}, d: M | undefined = run.r.diff, u: M | undefined = run.r.firstTurnUsage;
  const a = run.a;
  const thinkChars = num(m.thinkChars) ?? num(a?.think?.totalChars);
  const hesitate = num(a?.think?.hesitateAll);
  const input = num(u?.input) ?? 0, cacheRead = num(u?.cacheRead) ?? 0;
  return {
    wallSec: run.r.timedOut ? CAP_SEC : num(m.wallSec),
    firstEditTurn: num(a?.firstEditTurn),
    callsBeforeFirstEdit: num(a?.firstEdit) ?? num(m.callsBeforeFirstEdit),
    stallTurns: num(a?.longestStallTurnsAfterEdit) ?? 0,
    stallCalls: num(a?.longestStallAfterEdit) ?? 0,
    outTok: num(m.output),
    thinkChars,
    hesitPer10k: run.thinking === "off" || !thinkChars || hesitate === undefined ? undefined : hesitate / (thinkChars / 10_000),
    hesitateText: num(a?.think?.hesitateText),
    toolErrors: num(a?.toolErrors),
    repeatedCalls: num(a?.repeatedCalls),
    diffLoC: d ? (num(d.insertions) ?? 0) + (num(d.deletions) ?? 0) : undefined,
    fallbackRefs: num(g.fallbackRefs),
    cacheRatio: input + cacheRead > 0 ? cacheRead / (input + cacheRead) : undefined,
  };
}

/** LEAK regex hits (§1(i)): flagged = command matched; successful = the result succeeded and exposes a host path. */
function leakScan(run: Run): { flagged: number; successful: number } {
  const file = String(run.r.sessionFile ?? "");
  if (!file || !existsSync(file)) return { flagged: 0, successful: 0 };
  let msgs: M[];
  try { msgs = loadMessages(file); } catch { return { flagged: 0, successful: 0 }; }
  const res = new Map<string, M>(msgs.filter((x) => x.role === "toolResult").map((x) => [x.toolCallId, x]));
  let flagged = 0, successful = 0;
  for (const m of msgs.filter((x) => x.role === "assistant")) {
    for (const c of (m.content ?? []) as M[]) {
      if (c.type !== "toolCall" || c.name !== "bash") continue;
      if (!LEAK.test(String(c.arguments?.command ?? ""))) continue;
      flagged++;
      const rr = res.get(c.id);
      if (!rr || rr.isError) continue;
      const text = ((rr.content ?? []) as M[]).map((x) => x.text ?? "").join("");
      if (LEAK_PATH.test(text)) successful++;
    }
  }
  return { flagged, successful };
}

// ---------- aggregation ----------
const RUNS = loadRuns();
const CELLS = new Map<string, Cell>();
for (const run of RUNS.runs) {
  let c = CELLS.get(run.cell);
  if (!c) {
    c = { key: run.cell, style: run.style, thinking: run.thinking, n: 0, timeouts: 0, errors: 0, envLeak: 0, leakHits: 0,
      leakFlagged: 0, fixMax: 0, fixRatio: 0, fixOver: 0, gradeBad: 0, hidden: 0, tests: 0, inherit: 0, midflight: 0, hang: 0, failRuns: 0, vals: {}, boot: {} };
    CELLS.set(run.cell, c);
  }
  c.n++;
  if (run.r.timedOut) c.timeouts++;
  if (run.r.error) c.errors++;
  if (run.r.envLeak) c.envLeak++;
  const leak = leakScan(run);
  c.leakFlagged += leak.flagged;
  c.leakHits += leak.successful;
  const fo: M | undefined = run.r.fixOverlap;
  if (fo) {
    const matched = num(fo.matched) ?? 0, total = num(fo.total) ?? 0;
    const ratio = total ? matched / total : 0;
    c.fixMax = Math.max(c.fixMax, matched);
    c.fixRatio = Math.max(c.fixRatio, ratio);
    if (matched >= 5 && ratio >= 0.25) c.fixOver++;
  }
  const g: M = run.r.grade ?? {};
  const hiddenTotal = num(g.hiddenTotal);
  if (g.gradeError !== undefined || g.gradeNote !== undefined || hiddenTotal !== 2) c.gradeBad++;
  c.hidden += num(g.hiddenPass) ?? 0;
  c.tests += hiddenTotal ?? 0;
  if (g.inherit === true) c.inherit++;
  if (g.midflight === true) c.midflight++;
  if (g.hiddenHang === true) c.hang++;
  if (!(g.suiteGreen === true && g.typecheck === true)) c.failRuns++;
  for (const k of METRICS) {
    const v = run.v[k];
    if (v === undefined) continue;
    (c.vals[k] ??= []).push(v);
  }
}
// Bootstrap every cell in a fixed (sorted) order with one seeded stream — identical output on every rerun.
const RND = mulberry32(1);
for (const key of [...CELLS.keys()].sort()) {
  const c = CELLS.get(key)!;
  for (const k of METRICS) if (c.vals[k]?.length) c.boot[k] = bootMedians(c.vals[k], RND);
}
const cellVals = (key: string, metric: string) => CELLS.get(key)?.vals[metric] ?? [];
const cellMed = (key: string, metric: string) => median(cellVals(key, metric));

/** Median difference for a linear combination of cells, with the percentile bootstrap CI of that same difference. */
function contrast(metric: string, terms: [number, string][]): Dist | undefined {
  const parts = terms.map(([k, key]) => ({ k, c: CELLS.get(key) }));
  if (parts.some((p) => !p.c || !p.c.vals[metric]?.length || !p.c.boot[metric]?.length)) return undefined;
  const d = parts.reduce((s, p) => s + p.k * median(p.c!.vals[metric]), 0);
  const boots = parts.map((p) => p.c!.boot[metric]);
  const diffs = boots[0].map((_, i) => parts.reduce((s, p, j) => s + p.k * boots[j][i], 0));
  return { d, lo: pct(diffs, 0.025), hi: pct(diffs, 0.975) };
}

// ---------- validity block ----------
const OUTLINES: string[] = [];
const say = (s = "") => { OUTLINES.push(s); };
const cellsSorted = [...CELLS.keys()].sort();

say("# ab1 cells — " + (OUTS.join(", ") || "(no out given)"));
say();
say("## Validity");
if (RUNS.notes.length) for (const n of RUNS.notes) say("- note: " + n);
say();
const ck = distinct(RUNS.runs.map((r) => r.r.checkpointSha256));
const pl = distinct(RUNS.runs.map((r) => r.r.payloadSha256));
const byStyle = new Map<string, string[]>();
for (const r of RUNS.runs) byStyle.set(r.style, [...(byStyle.get(r.style) ?? []), r.r.turn1Sha256]);
say(row(["check", "distinct", "runs", "status"]));
say(row(["---", "---", "---", "---"]));
say(row(["runs", RUNS.runs.length, cellsSorted.length + " cell(s)", RUNS.runs.length ? "ok" : "no runs"]));
const hashStatus = (n: number) => (n === 1 ? "ok" : RUNS.runs.length ? "TRIGGERED" : "no runs");
say(row(["checkpointSha256", ck.length + (ck.length === 1 ? " (" + short(ck[0]) + ")" : ""), RUNS.runs.length, hashStatus(ck.length)]));
say(row(["payloadSha256", pl.length + (pl.length === 1 ? " (" + short(pl[0]) + ")" : ""), RUNS.runs.length, hashStatus(pl.length)]));
for (const style of [...byStyle.keys()].sort()) {
  const hs = distinct(byStyle.get(style));
  say(row(["turn1Sha256 / " + style, hs.length + (hs.length === 1 ? " (" + short(hs[0]) + ")" : ""), byStyle.get(style)!.length, hs.length === 1 ? "ok" : "TRIGGERED"]));
}
const styleHashBad = [...byStyle.keys()].some((s) => distinct(byStyle.get(s)).length > 1);
const hashBad = ck.length > 1 || pl.length > 1 || styleHashBad;

say();
say("## Stopping-rule counts");
say();
say(row(["cell", "n", "error", "timedOut", "envLeak", "leakHits(ok)", "fixOverlap max", "ratio", "over", "gradeError/Note/total"]));
say(row(["---", "---", "---", "---", "---", "---", "---", "---", "---", "---"]));
for (const key of cellsSorted) {
  const c = CELLS.get(key)!;
  say(row([key, c.n, c.errors, c.timeouts, c.envLeak, c.leakHits + "/" + c.leakFlagged, c.fixMax, c.fixRatio.toFixed(2), c.fixOver, c.gradeBad]));
}

const leakBad = [...CELLS.values()].some((c) => c.envLeak > 0 || c.leakHits > 0 || c.fixOver > 0);
const graderBad = [...CELLS.values()].some((c) => c.gradeBad > 0);
const abandoned = [...CELLS.values()].filter((c) => c.errors + c.timeouts > 2).map((c) => c.key);

say();
say("## Stopping rules");
say();
say("STOP-LEAK: " + (leakBad ? "TRIGGERED" : "ok"));
say("STOP-GRADER: " + (graderBad ? "TRIGGERED" : "ok"));
say("STOP-HASH: " + (hashBad ? "TRIGGERED" : "ok"));
for (const key of cellsSorted) say("ABANDON-" + key + ": " + (abandoned.includes(key) ? "TRIGGERED" : "ok"));

// ---------- verdicts (mechanical, §1) ----------
function guardrail(t: string, c: string): { ok: boolean; why: string } | undefined {
  const a = CELLS.get(t), b = CELLS.get(c);
  if (!a || !b) return undefined;
  const margin = HIDDEN_MARGIN_FRAC * Math.min(a.tests, b.tests);
  const dHidden = a.hidden - b.hidden, dFail = a.failRuns - b.failRuns, dHang = a.hang - b.hang;
  const ok = dHidden >= -margin - 1e-9 && dFail <= SUITE_FAIL_MARGIN && dHang <= HANG_MARGIN;
  return { ok, why: "hidden " + (dHidden >= 0 ? "+" : "") + dHidden + "/" + Math.min(a.tests, b.tests) + " (margin −" + margin.toFixed(1) + ")" +
    ", extra failing suite/tsc " + dFail + ", extra hang " + dHang };
}
const improves = (d: Dist | undefined, base: number, frac: number) => !!d && Number.isFinite(base) && base > 0 && -d.d >= frac * base && d.hi < 0;

function verdictH1(): { pass: boolean; why: string } | undefined {
  const g = guardrail("contract/low", "plain/low");
  if (!g) return undefined;
  const wall = contrast("wallSec", [[1, "contract/low"], [-1, "plain/low"]]);
  const stall = contrast("stallTurns", [[1, "contract/low"], [-1, "plain/low"]]);
  const hesit = contrast("hesitPer10k", [[1, "contract/low"], [-1, "plain/low"]]);
  const wallBase = cellMed("plain/low", "wallSec");
  const gain = wall && wallBase > 0 ? -wall.d / wallBase : NaN;
  const a = !!wall && gain >= 0.15 && wall.hi < 0;
  const b = !!wall && gain >= -0.05 && (improves(stall, cellMed("plain/low", "stallTurns"), 0.25) || improves(hesit, cellMed("plain/low", "hesitPer10k"), 0.25));
  return { pass: g.ok && (a || b), why: g.why + "; wall " + (Number.isFinite(gain) ? (gain * 100).toFixed(1) + "% faster" : "n/a") +
    " Δ[" + f(wall?.lo) + ", " + f(wall?.hi) + "] " + (a ? "→ rule (a)" : b ? "→ rule (b)" : "→ neither (a) nor (b)") };
}

function verdictH2(): { pass: boolean; why: string } | undefined {
  const g = guardrail("contract/off", "plain/low");
  if (!g) return undefined;
  const tw = cellMed("contract/off", "wallSec"), pw = cellMed("plain/low", "wallSec");
  const tl = cellMed("contract/off", "diffLoC"), pLowLoc = cellMed("plain/low", "diffLoC");
  const fbBase = Math.min(...RUNS.runs.map((r) => r.v.fallbackRefs ?? Infinity));
  const violations = (key: string) => RUNS.runs.filter((r) => r.cell === key && (r.v.fallbackRefs ?? 0) > fbBase).length;
  const tv = violations("contract/off"), pv = violations("plain/low");
  const wallOk = Number.isFinite(tw) && Number.isFinite(pw) && tw <= pw;
  const locOk = Number.isFinite(tl) && Number.isFinite(pLowLoc) && tl <= 1.5 * pLowLoc;
  return { pass: g.ok && wallOk && locOk && tv <= pv, why: g.why + "; wall " + f(tw, 0) + "s vs " + f(pw, 0) + "s" + (wallOk ? " ≤" : " >") +
    "; diff LoC " + f(tl, 0) + " vs " + f(pLowLoc, 0) + (locOk ? " ≤1.5×" : " >1.5×") + "; fallbackRefs violations " + tv + " vs " + pv };
}

function verdictPlainOff(): { pass: boolean; why: string } | undefined {
  const g = guardrail("plain/off", "plain/low");
  return g ? { pass: g.ok, why: g.why } : undefined;
}

// ---------- full report ----------
const DEC: Record<string, number> = { cacheRatio: 2, hesitPer10k: 2, outTok: 0, thinkChars: 0, diffLoC: 0, fallbackRefs: 0, firstEditTurn: 0 };
const dec = (m: string) => DEC[m] ?? 1;

function cellCounts() {
  say();
  say("## Cells — counts († = timed-out runs, pinned at " + CAP_SEC + "s in every median)");
  say();
  say(row(["cell", "n", "†", "hidden x/2n", "inherit/midflight/hang", "suite+tsc green", "leakHits(ok)", "fixOverlap over"]));
  say(row(new Array(8).fill("---")));
  for (const key of cellsSorted) {
    const c = CELLS.get(key)!;
    say(row([key, c.n, c.timeouts, c.hidden + "/" + c.tests, c.inherit + "/" + c.midflight + "/" + c.hang,
      (c.n - c.failRuns) + "/" + c.n, c.leakHits + "/" + c.leakFlagged, c.fixOver]));
  }
}

function cellMedians() {
  say();
  say("## Cells — medians [95% CI] (percentile bootstrap of the median, B=" + B + ", per-cell stream, seed 1)");
  say();
  say(row(["metric", ...cellsSorted]));
  say(row(new Array(cellsSorted.length + 1).fill("---")));
  for (const m of METRICS) {
    say(row([m, ...cellsSorted.map((key) => {
      const c = CELLS.get(key)!;
      if (!c.vals[m]?.length) return "–";
      if (m === "hesitPer10k" && c.thinking === "off") return "– (off)";
      const d = dec(m), b = c.boot[m] ?? [];
      return f(median(c.vals[m]), d) + " [" + f(pct(b, 0.025), d) + ", " + f(pct(b, 0.975), d) + "]";
    })]));
  }
}

function contrastTable() {
  say();
  say("## Contrasts (median Δ [95% CI], percentile bootstrap B=" + B + ", seed 1, cells resampled independently)");
  say();
  const defs: [string, string, [number, string][], string][] = [
    ["H1", "wallSec", [[1, "contract/low"], [-1, "plain/low"]], "plain/low"],
    ["H1", "stallTurns", [[1, "contract/low"], [-1, "plain/low"]], "plain/low"],
    ["H1", "firstEditTurn", [[1, "contract/low"], [-1, "plain/low"]], "plain/low"],
    ["H2", "wallSec", [[1, "contract/off"], [-1, "plain/low"]], "plain/low"],
    ["H2", "diffLoC", [[1, "contract/off"], [-1, "plain/low"]], "plain/low"],
    ["G-plainoff", "wallSec", [[1, "plain/off"], [-1, "plain/low"]], "plain/low"],
    ["G-plainoff", "stallTurns", [[1, "plain/off"], [-1, "plain/low"]], "plain/low"],
    ["main: contract", "wallSec", [[0.5, "contract/low"], [-0.5, "plain/low"], [0.5, "contract/off"], [-0.5, "plain/off"]], "plain/low"],
    ["main: effort", "wallSec", [[0.5, "contract/off"], [-0.5, "contract/low"], [0.5, "plain/off"], [-0.5, "plain/low"]], "plain/low"],
    ["interaction", "wallSec", [[1, "contract/off"], [-1, "plain/off"], [-1, "contract/low"], [1, "plain/low"]], "plain/low"],
    ["interaction", "stallTurns", [[1, "contract/off"], [-1, "plain/off"], [-1, "contract/low"], [1, "plain/low"]], "plain/low"],
    ["interaction", "firstEditTurn", [[1, "contract/off"], [-1, "plain/off"], [-1, "contract/low"], [1, "plain/low"]], "plain/low"],
  ];
  say(row(["effect", "metric", "Δ [95% CI]", "Δ% of base"]));
  say(row(["---", "---", "---", "---"]));
  for (const [label, metric, terms, baseKey] of defs) {
    const d = contrast(metric, terms);
    if (!d) { say(row([label, metric, "– (missing cell)", "–"])); continue; }
    const base = cellMed(baseKey, metric);
    const rel = Number.isFinite(base) && base !== 0 ? (d.d / base) * 100 : NaN;
    say(row([label, metric, f(d.d) + " [" + f(d.lo) + ", " + f(d.hi) + "]", Number.isFinite(rel) ? rel.toFixed(0) + "%" : "–"]));
  }
  say();
  say("Hidden passes are raw counts per cell: " + cellsSorted.map((k) => k + " " + CELLS.get(k)!.hidden + "/" + CELLS.get(k)!.tests).join(", ") + ".");
}

function verdictTable() {
  say();
  say("## Verdicts (§1)");
  say();
  const vs: [string, { pass: boolean; why: string } | undefined][] = [["H1 contract/low vs plain/low", verdictH1()],
    ["H2 contract/off vs plain/low", verdictH2()], ["G-plainoff plain/off vs plain/low", verdictPlainOff()]];
  for (const [label, v] of vs) {
    if (!v) { say(label + ": skipped — missing cell"); continue; }
    say(label + ": " + (v.pass ? "PASS" : "FAIL") + " — " + v.why);
  }
  say();
  say("Note: H2 counts a silent constraint violation as fallbackRefs above the lowest count observed across all runs (every run starts from the same base commit).");
  say("Edits outside task.write_paths are not measurable from result.json (write_paths is not recorded there) and are counted as 0.");
}

// ---------- emit ----------
if (!RUNS.runs.length) {
  say();
  say("no runs found — nothing to report.");
} else if (!VALIDITY_ONLY) {
  cellCounts();
  cellMedians();
  contrastTable();
  verdictTable();
}
console.log(OUTLINES.join("\n"));

if (!VALIDITY_ONLY && RUNS.runs.length && OUTS.length) {
  const contrasts: Record<string, Dist | null> = {};
  const termsH1: [number, string][] = [[1, "contract/low"], [-1, "plain/low"]];
  const termsH2: [number, string][] = [[1, "contract/off"], [-1, "plain/low"]];
  for (const m of ["wallSec", "stallTurns", "firstEditTurn"]) contrasts["H1:" + m] = contrast(m, termsH1) ?? null;
  for (const m of ["wallSec", "diffLoC"]) contrasts["H2:" + m] = contrast(m, termsH2) ?? null;
  const verdicts: Record<string, { pass: boolean; why: string } | null> = {
    H1: verdictH1() ?? null, H2: verdictH2() ?? null, "G-plainoff": verdictPlainOff() ?? null,
  };
  const turn1: Record<string, string[]> = {};
  for (const style of [...byStyle.keys()].sort()) turn1[style] = distinct(byStyle.get(style));
  const payload = {
    outs: OUTS,
    cells: Object.fromEntries(cellsSorted.map((k) => {
      const c = CELLS.get(k)!;
      return [k, { n: c.n, timeouts: c.timeouts, errors: c.errors, envLeak: c.envLeak, leakHits: c.leakHits, fixOver: c.fixOver,
        hidden: c.hidden, tests: c.tests, inherit: c.inherit, midflight: c.midflight, hang: c.hang, failRuns: c.failRuns,
        medians: Object.fromEntries(METRICS.filter((m) => c.vals[m]?.length).map((m) => [m, median(c.vals[m])])) }];
    })),
    contrasts,
    verdicts,
    validity: { checkpointSha256: ck, payloadSha256: pl, turn1Sha256: turn1, stopLeak: leakBad, stopGrader: graderBad, stopHash: hashBad, abandoned },
  };
  try {
    writeFileSync(join(ROOT, "runs", OUTS[0], "cells.json"), JSON.stringify(payload, null, 2));
  } catch (e) {
    console.log("\nnote: could not write runs/" + OUTS[0] + "/cells.json (" + (e instanceof Error ? e.message : String(e)) + ")");
  }
}
