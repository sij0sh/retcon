// Session-history engine: discover + parse Pi / Claude Code / Codex recordings for a repo into one
// normalized event stream, then extract typed facts (invariant, correction, pitfall, decision, task, failure).
// Recordings are untrusted data: facts carry refs back to source, never instructions.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, isAbsolute } from "node:path";

export type Harness = "pi" | "claude" | "codex";
export interface Ev {
  harness: Harness; session: string; file: string; idx: number; ts: number;
  kind: "user" | "text" | "thinking" | "call" | "result";
  text: string; tool?: string; args?: any; callId?: string; isError?: boolean;
  /** repo-relative paths this event touched (read/edit/write/mentioned in a command) */
  paths: string[]; op?: "read" | "edit" | "write" | "bash" | "search";
}
export interface Session { harness: Harness; id: string; file: string; cwd: string; start: number; end: number; events: Ev[] }

export type FactKind = "invariant" | "correction" | "pitfall" | "decision" | "task" | "outcome" | "failure";
export interface Fact {
  kind: FactKind; ref: string; harness: Harness; session: string; idx: number; ts: number;
  text: string; evidence: "human" | "assistant" | "tool"; paths: string[];
}

const HOME = homedir();
const MAX_FILE = 200 * 1024 * 1024;

/* ---------------- discovery ---------------- */

/** All recordings whose cwd is `root` or below it. `before` (ms) drops sessions that started after it. */
export function discover(root: string, o: { before?: number; harnesses?: Harness[] } = {}): { harness: Harness; file: string }[] {
  const want = new Set(o.harnesses ?? ["pi", "claude", "codex"]);
  const out: { harness: Harness; file: string }[] = [];
  const under = (cwd?: string) => !!cwd && (cwd === root || cwd.startsWith(root + "/"));
  const jsonl = (d: string) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".jsonl")).map((f) => join(d, f)) : []);
  const firstLines = (f: string, n = 30) => {
    const fd = openSync(f, "r"); const buf = Buffer.alloc(400_000); const len = readSync(fd, buf, 0, buf.length, 0); closeSync(fd);
    return buf.subarray(0, len).toString("utf8").split("\n").slice(0, n).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
  };
  if (want.has("pi")) {
    const base = join(HOME, ".pi/agent/sessions");
    const slug = `--${root.slice(1).replace(/\//g, "-")}`;
    if (existsSync(base)) for (const d of readdirSync(base)) {
      if (!(d === `${slug}--` || d.startsWith(`${slug}-`))) continue;
      for (const f of jsonl(join(base, d))) { const h = firstLines(f, 1)[0]; if (h?.type === "session" && under(h.cwd)) out.push({ harness: "pi", file: f }); }
    }
  }
  if (want.has("claude")) {
    const base = join(HOME, ".claude/projects");
    const slug = root.replace(/[/.]/g, "-");
    if (existsSync(base)) for (const d of readdirSync(base)) {
      if (!d.startsWith(slug)) continue;
      for (const f of jsonl(join(base, d))) { const cwd = firstLines(f).find((e) => e.cwd)?.cwd; if (under(cwd)) out.push({ harness: "claude", file: f }); }
    }
  }
  if (want.has("codex")) {
    const walk = (d: string): string[] => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".jsonl") ? [join(d, e.name)] : [])) : []);
    for (const f of walk(join(HOME, ".codex/sessions"))) { const m = firstLines(f, 5).find((e) => e.type === "session_meta"); if (under(m?.payload?.cwd)) out.push({ harness: "codex", file: f }); }
  }
  return out.filter((x) => statSync(x.file).size < MAX_FILE);
}

/* ---------------- parsing ---------------- */

const tsOf = (v: any) => (typeof v === "number" ? v : v ? Date.parse(v) : 0);
const textOf = (c: any): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (typeof x === "string" ? x : x?.text ?? x?.content ?? "")).map(textOf).join("\n") : c?.text ?? "";

/** Paths in free text (commands, patches) that exist in the repo's file set. */
export function pathsIn(s: string, cwd: string, root: string, files?: Set<string>): string[] {
  const out = new Set<string>();
  for (const m of s.matchAll(/(?:^|[\s"'`=(:,])((?:\/|\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z0-9]{1,6})(?=$|[\s"'`),:;])/gm)) {
    const r = relPath(m[1], cwd, root);
    if (r && (!files || files.has(r))) out.add(r);
  }
  return [...out];
}
export function relPath(p: string, cwd: string, root: string): string | undefined {
  if (!p || typeof p !== "string") return;
  const abs = isAbsolute(p) ? p : join(cwd, p);
  const r = relative(root, abs);
  return r && !r.startsWith("..") && !isAbsolute(r) ? r : undefined;
}

function pushCall(s: Session, root: string, files: Set<string> | undefined, base: Omit<Ev, "paths" | "kind" | "text">, tool: string, args: any) {
  const name = tool.toLowerCase();
  let op: Ev["op"]; let paths: string[] = [];
  const p = args?.path ?? args?.file_path ?? args?.notebook_path;
  if (/^(read|view)$/.test(name)) { op = "read"; paths = [relPath(p, s.cwd, root)].filter(Boolean) as string[]; }
  else if (/^(edit|multiedit|str_replace)/.test(name)) { op = "edit"; paths = [relPath(p, s.cwd, root)].filter(Boolean) as string[]; }
  else if (/^(write|create)/.test(name)) { op = "write"; paths = [relPath(p, s.cwd, root)].filter(Boolean) as string[]; }
  else if (/^(grep|glob|find|ls|search)/.test(name)) { op = "search"; }
  else {
    const cmd = typeof args === "string" ? args : args?.command ?? args?.cmd ?? args?.input ?? JSON.stringify(args ?? "");
    op = /apply_patch|\*\*\* (Update|Add) File/.test(cmd) ? "edit" : "bash";
    paths = pathsIn(String(cmd), s.cwd, root, files);
    for (const m of String(cmd).matchAll(/\*\*\* (?:Update|Add|Delete) File: (\S+)/g)) { const r = relPath(m[1], s.cwd, root); if (r) paths.push(r); }
  }
  const text = typeof args === "string" ? args : args?.command ?? args?.cmd ?? JSON.stringify(args ?? {});
  s.events.push({ ...base, kind: "call", tool, args, text: String(text).slice(0, 4000), paths: [...new Set(paths)], op });
}

const SKIP_USER = /^\s*(<(system-reminder|environment_context|user_instructions|command-|local-command|task-notification)|# AGENTS\.md|Caveat:|\[Request interrupted)/;

export function parseSession(harness: Harness, file: string, root: string, files?: Set<string>): Session | undefined {
  const lines = readFileSync(file, "utf8").split("\n");
  const s: Session = { harness, id: "", file, cwd: root, start: 0, end: 0, events: [] };
  let i = 0;
  const base = (ts: number, extra: Partial<Ev> = {}) => ({ harness, session: s.id, file, idx: i++, ts, ...extra });
  const callTool = new Map<string, string>();
  for (const line of lines) {
    if (!line) continue;
    let e: any; try { e = JSON.parse(line); } catch { continue; }
    if (harness === "pi") {
      if (e.type === "session") { s.id = e.id; s.cwd = e.cwd ?? root; s.start = tsOf(e.timestamp); continue; }
      if (e.type !== "message") continue;
      const m = e.message; const ts = tsOf(m.timestamp ?? e.timestamp);
      if (m.role === "user") { const t = textOf(m.content); if (t && !SKIP_USER.test(t)) s.events.push({ ...base(ts), kind: "user", text: t, paths: pathsIn(t, s.cwd, root, files) }); }
      else if (m.role === "assistant") for (const c of m.content ?? []) {
        if (c.type === "thinking" && c.thinking) s.events.push({ ...base(ts), kind: "thinking", text: c.thinking, paths: [] });
        else if (c.type === "text" && c.text) s.events.push({ ...base(ts), kind: "text", text: c.text, paths: pathsIn(c.text, s.cwd, root, files) });
        else if (c.type === "toolCall") { callTool.set(c.id, c.name); pushCall(s, root, files, base(ts, { callId: c.id }), c.name, c.arguments); }
      }
      else if (m.role === "toolResult") s.events.push({ ...base(ts), kind: "result", tool: m.toolName, callId: m.toolCallId, isError: !!m.isError, text: textOf(m.content).slice(0, 8000), paths: [] });
    } else if (harness === "claude") {
      if (e.isSidechain || e.isMeta) continue;
      if (!s.id && e.sessionId) { s.id = e.sessionId; s.cwd = e.cwd ?? root; s.start = tsOf(e.timestamp); }
      const ts = tsOf(e.timestamp);
      if (e.type === "user") {
        const c = e.message?.content;
        if (typeof c === "string") { if (!SKIP_USER.test(c)) s.events.push({ ...base(ts), kind: "user", text: c, paths: pathsIn(c, s.cwd, root, files) }); }
        else for (const x of c ?? []) {
          if (x.type === "tool_result") s.events.push({ ...base(ts), kind: "result", tool: callTool.get(x.tool_use_id), callId: x.tool_use_id, isError: !!x.is_error, text: textOf(x.content).slice(0, 8000), paths: [] });
          else if (x.type === "text" && x.text && !SKIP_USER.test(x.text)) s.events.push({ ...base(ts), kind: "user", text: x.text, paths: pathsIn(x.text, s.cwd, root, files) });
        }
      } else if (e.type === "assistant") for (const c of e.message?.content ?? []) {
        if (c.type === "thinking" && c.thinking) s.events.push({ ...base(ts), kind: "thinking", text: c.thinking, paths: [] });
        else if (c.type === "text" && c.text) s.events.push({ ...base(ts), kind: "text", text: c.text, paths: pathsIn(c.text, s.cwd, root, files) });
        else if (c.type === "tool_use") { callTool.set(c.id, c.name); pushCall(s, root, files, base(ts, { callId: c.id }), c.name, c.input); }
      }
    } else {
      const p = e.payload ?? {}; const ts = tsOf(e.timestamp);
      if (e.type === "session_meta") { s.id = p.id ?? p.session_id; s.cwd = p.cwd ?? root; s.start = tsOf(p.timestamp ?? e.timestamp); continue; }
      if (e.type !== "response_item") continue;
      if (p.type === "message") {
        const t = textOf(p.content?.map((x: any) => ({ text: x.text })));
        if (p.role === "user" && t && !SKIP_USER.test(t)) s.events.push({ ...base(ts), kind: "user", text: t, paths: pathsIn(t, s.cwd, root, files) });
        if (p.role === "assistant" && t) s.events.push({ ...base(ts), kind: "text", text: t, paths: pathsIn(t, s.cwd, root, files) });
      } else if (p.type === "reasoning") {
        const t = textOf(p.summary ?? p.content ?? []); if (t) s.events.push({ ...base(ts), kind: "thinking", text: t, paths: [] });
      } else if (p.type === "function_call" || p.type === "custom_tool_call") {
        let args: any = p.input ?? p.arguments; try { if (p.type === "function_call") args = JSON.parse(p.arguments); } catch {}
        callTool.set(p.call_id, p.name); pushCall(s, root, files, base(ts, { callId: p.call_id }), p.name, args);
      } else if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
        const t = typeof p.output === "string" ? p.output : textOf(p.output);
        const code = /"exit_code":\s*(-?\d+)/.exec(t)?.[1] ?? /Exit code:? (\d+)/.exec(t)?.[1];
        s.events.push({ ...base(ts), kind: "result", tool: callTool.get(p.call_id), callId: p.call_id, isError: !!code && code !== "0", text: t.slice(0, 8000), paths: [] });
      }
    }
  }
  if (!s.id || !s.events.length) return;
  s.start ||= s.events[0].ts; s.end = Math.max(...s.events.map((x) => x.ts));
  return s;
}

/** Load every session for `root`, truncated to events strictly before `before` (time cutoff for benchmarks). */
export function loadSessions(root: string, o: { before?: number; exclude?: string[]; files?: Set<string>; harnesses?: Harness[] } = {}): Session[] {
  const out: Session[] = [];
  for (const { harness, file } of discover(root, o)) {
    const s = parseSession(harness, file, root, o.files);
    if (!s || o.exclude?.some((x) => s.id.startsWith(x))) continue;
    if (o.before) { s.events = s.events.filter((e) => e.ts && e.ts < o.before!); if (!s.events.length) continue; s.end = Math.max(...s.events.map((x) => x.ts)); }
    out.push(s);
  }
  return out.sort((a, b) => a.start - b.start);
}

/* ---------------- fact extraction ---------------- */

const sentences = (t: string) => t.replace(/```[\s\S]*?```/g, " ").split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim().replace(/^[-*>#\d.)\s]+/, "")).filter((x) => x.length >= 12 && x.length <= 400);
const RX = {
  invariant: /\b(never|must not|must|always|do not|don't|dont|cannot|can't|shouldn't|should not|not allowed|only ever|keep .{0,30} (unchanged|stable)|make sure)\b/i,
  correction: /^(no[,. !]|nope|wrong|that'?s (not|wrong)|not what i|actually[, ]|stop |why did you|you (broke|missed|forgot|didn'?t)|revert|undo|instead[, ]|this is wrong|still (broken|fail|not))/i,
  pitfall: /\b(root cause|the (real )?(issue|problem|bug|culprit) (is|was)|turns out|gotcha|quirk|pitfall|footgun|silently|workaround|regress(ed|ion)|broke because|fails? because|caused by|the reason (is|was)|race condition|off-by-one|stale|doesn'?t support|not supported|undocumented)\b/i,
  decision: /\b(decided|decision|we('| wi)ll (use|go with|keep)|going with|chose|choose to|opted|rather than|instead of|trade-?off|prefer(red)?|settled on|let'?s (use|go with|keep|switch))\b/i,
};

export function extractFacts(sessions: Session[]): Fact[] {
  const facts: Fact[] = [];
  const ref = (e: Ev) => `${e.harness}:${e.session.slice(0, 8)}#${e.idx}`;
  const add = (e: Ev, kind: FactKind, text: string, evidence: Fact["evidence"], paths = e.paths) =>
    facts.push({ kind, ref: ref(e), harness: e.harness, session: e.session, idx: e.idx, ts: e.ts, text: text.slice(0, 400), evidence, paths });
  for (const s of sessions) {
    const evs = s.events;
    const recentPaths = (i: number) => [...new Set(evs.slice(Math.max(0, i - 12), i + 1).flatMap((e) => (e.op === "edit" || e.op === "write" || e.op === "read" ? e.paths : [])))].slice(-6);
    // files the agent edited in response to the ask at i (until the next substantive user turn)
    const editedAfter = (i: number) => { const out = new Set<string>(); for (let j = i + 1; j < evs.length; j++) { const x = evs[j]; if (x.kind === "user" && x.text.trim().length > 40) break; if (x.op === "edit" || x.op === "write") for (const p of x.paths) out.add(p); } return [...out].slice(0, 8); };
    let userCount = 0;
    evs.forEach((e, i) => {
      if (e.kind === "user") {
        userCount++;
        const t = e.text.trim();
        if (t.length > 6000) return; // pasted docs/skills, not a human instruction
        const ctx = e.paths.length ? e.paths : recentPaths(i);
        if (userCount > 1 && RX.correction.test(t)) add(e, "correction", t.split("\n").slice(0, 4).join(" "), "human", ctx);
        for (const sn of sentences(t)) if (RX.invariant.test(sn) && !/\?$/.test(sn)) add(e, "invariant", sn, "human", ctx);
        if (userCount === 1 || t.length < 1500) { const ed = editedAfter(i); add(e, "task", t.split("\n").slice(0, 6).join(" "), "human", ed.length ? ed : ctx); }
      } else if (e.kind === "text" || e.kind === "thinking") {
        const seen = new Set<string>();
        for (const sn of sentences(e.text)) {
          const k = RX.pitfall.test(sn) ? "pitfall" : RX.decision.test(sn) && e.kind === "text" ? "decision" : undefined;
          if (k && !seen.has(k)) { seen.add(k); add(e, k, sn, "assistant", e.paths.length ? e.paths : recentPaths(i)); }
        }
      } else if (e.kind === "result" && e.isError) {
        const call = evs.slice(Math.max(0, i - 20), i).reverse().find((x) => x.kind === "call" && x.callId === e.callId);
        if (!call || call.op === "search") return;
        const err = e.text.split("\n").find((l) => /error|fail|exception|cannot|not found|denied|assert/i.test(l)) ?? e.text.split("\n")[0];
        add(e, "failure", `${call.tool}: ${call.text.split("\n")[0].slice(0, 160)} → ${err.trim().slice(0, 220)}`, "tool", call.paths.length ? call.paths : recentPaths(i));
      }
    });
  }
  // outcome claim: each session's last substantive assistant text (a claim, not current state)
  for (const s of sessions) {
    const last = [...s.events].reverse().find((e) => e.kind === "text" && e.text.trim().length > 80);
    if (!last) continue;
    const edited = [...new Set(s.events.filter((e) => e.op === "edit" || e.op === "write").flatMap((e) => e.paths))];
    add(last, "outcome", last.text.replace(/\s+/g, " ").slice(0, 400), "assistant", edited.length ? edited.slice(0, 8) : last.paths);
  }
  // de-dup identical text within a session
  const seen = new Set<string>();
  return facts.filter((f) => { const k = `${f.session}|${f.kind}|${f.text.toLowerCase().replace(/\W+/g, " ").slice(0, 120)}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Per-file observation counts across sessions (read/edit/write), with last-touch time. */
export function fileActivity(sessions: Session[]) {
  const m = new Map<string, { reads: number; edits: number; sessions: Set<string>; last: number }>();
  for (const s of sessions) for (const e of s.events) if (e.op === "read" || e.op === "edit" || e.op === "write") for (const p of e.paths) {
    const r = m.get(p) ?? { reads: 0, edits: 0, sessions: new Set(), last: 0 };
    if (e.op === "read") r.reads++; else r.edits++;
    r.sessions.add(s.id); r.last = Math.max(r.last, e.ts); m.set(p, r);
  }
  return m;
}

/** Context window around a ref for `show`: the event plus neighbours (truncated). */
export function showRef(sessions: Session[], ref: string, radius = 3): string {
  const m = /^(\w+):([0-9a-f-]+)#(\d+)$/.exec(ref);
  if (!m) return `bad ref ${ref}`;
  const s = sessions.find((x) => x.harness === m[1] && x.id.startsWith(m[2]));
  if (!s) return `session not found: ${ref}`;
  const i = s.events.findIndex((e) => e.idx === Number(m[3]));
  const lines = [`session ${s.harness}:${s.id} cwd=${s.cwd} started=${new Date(s.start).toISOString()}`];
  for (const e of s.events.slice(Math.max(0, i - radius), i + radius + 1)) {
    const mark = e.idx === Number(m[3]) ? ">>" : "  ";
    const body = e.text.replace(/\s+/g, " ").slice(0, e.idx === Number(m[3]) ? 900 : 300);
    lines.push(`${mark} #${e.idx} ${new Date(e.ts).toISOString().slice(0, 16)} ${e.kind}${e.tool ? `(${e.tool})` : ""}${e.isError ? " ERROR" : ""}: ${body}`);
  }
  return lines.join("\n");
}
