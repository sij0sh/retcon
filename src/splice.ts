// SpliceTail: carry the last N real rounds of a parent session verbatim after the synthetic prefix.
// Generic (harness-agnostic, extension-agnostic): pair integrity, safe pruning, per-dialect thinking
// routing, and re-timing so the spliced tail follows the prefix on one monotonic clock.
import { isSignedApi, type DialectKind } from "./dialects/index.ts";
import { defaultReadRunner } from "./executor.ts";
import type { WorkspaceRunner } from "./node-runner.ts";
import { approxTokens, dropPairs, errorRetryIds, pairs, supersededIds, type Msg } from "./prune.ts";

export interface PairIntegrity {
  /** toolResult ids with no matching toolCall earlier in the list. */
  orphanedResults: string[];
  /** toolCall ids with no toolResult. */
  danglingCalls: string[];
}

export function pairIntegrity(msgs: Msg[]): PairIntegrity {
  const called = new Set<string>();
  const orphanedResults: string[] = [];
  const answered = new Set<string>();
  for (const m of msgs) {
    if (m.role === "assistant") {
      for (const c of m.content ?? []) if (c.type === "toolCall") called.add(c.id);
    } else if (m.role === "toolResult") {
      if (!called.has(m.toolCallId)) orphanedResults.push(m.toolCallId);
      answered.add(m.toolCallId);
    }
  }
  return { orphanedResults, danglingCalls: [...called].filter((id) => !answered.has(id)) };
}

export interface SignatureIssue {
  index: number;
  api: string;
  signature: string;
  reason: string;
}

const RESPONSES_API = /responses/i;
const PLAINTEXT_SIGNATURES = new Set(["reasoning_content", "reasoning", "reasoning_text"]);

/**
 * Verify no assistant turn combines a signed API stamp with an incompatible thinking signature
 * (e.g. plaintext `"reasoning_content"` on `openai-responses`, which crashes Pi's JSON.parse on resume).
 *
 * `requireSignature` (compile paths): also flag thinking blocks with a missing/empty signature
 * on signed apis — retcon's own shaping never emits those, so any that reach the gate came from
 * a plugin or an unprepared tail. Default off: `inspect` on arbitrary Pi sessions keeps the
 * lenient semantics Pi itself applies (unsigned thinking is downgraded/dropped, not a 400).
 * Redacted blocks are exempt — their `thinkingSignature` carries the redacted payload.
 */
export function signatureIntegrity(msgs: Msg[], opts?: { requireSignature?: boolean }): SignatureIssue[] {
  const issues: SignatureIssue[] = [];
  msgs.forEach((m, index) => {
    if (m.role !== "assistant") return;
    const api = typeof m.api === "string" ? m.api.trim() : "";
    if (!api || !isSignedApi(api)) return;
    for (const c of m.content ?? []) {
      if (c.type !== "thinking" || c.redacted === true) continue;
      const sig = typeof c.thinkingSignature === "string" ? c.thinkingSignature : "";
      if (PLAINTEXT_SIGNATURES.has(sig)) {
        issues.push({ index, api, signature: sig, reason: `plaintext ${sig} signature on signed api` });
        continue;
      }
      if (!sig && opts?.requireSignature) {
        issues.push({ index, api, signature: "", reason: "missing thinkingSignature on signed api" });
        continue;
      }
      if (RESPONSES_API.test(api) && sig) {
        try {
          JSON.parse(sig);
        } catch {
          issues.push({ index, api, signature: sig.slice(0, 32), reason: "non-JSON thinkingSignature on responses api" });
        }
      }
    }
  });
  return issues;
}

/** Most recent non-empty `api` stamped on an assistant message matching `(provider, model)`. */
export function inferApiFor(msgs: Msg[], provider?: string, model?: string): string | undefined {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role !== "assistant" || typeof m.api !== "string" || !m.api.trim()) continue;
    if (provider && m.provider !== provider) continue;
    if (model && m.model !== model) continue;
    return m.api.trim();
  }
  return undefined;
}

/** Split into rounds; a round starts at each user message. Messages before the first user message are dropped. */
function rounds(msgs: Msg[]): Msg[][] {
  const out: Msg[][] = [];
  for (const m of msgs) {
    if (m.role === "user") out.push([m]);
    else if (out.length) out.at(-1)!.push(m);
  }
  return out;
}

/** Last `n` rounds, flattened (starts on a user message). */
export const tailRounds = (msgs: Msg[], n: number): Msg[] => (n > 0 ? rounds(msgs).slice(-n).flat() : []);

/** Most recent real thinking text (e.g. to seed `closing_anchor.think` on plaintext dialects). */
export function lastThought(msgs: Msg[]): string | undefined {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role !== "assistant") continue;
    const t = (m.content ?? []).filter((c: Msg) => c.type === "thinking" && c.thinking).at(-1);
    if (t) return t.thinking;
  }
  return undefined;
}

/** Paths a message list changes (edit/write pairs). The prefix must not pre-read these: the tail replays the change. */
export function editedPaths(msgs: Msg[]): string[] {
  const out = new Set<string>();
  for (const p of pairs(msgs)) {
    if ((p.name === "edit" || p.name === "write") && p.args?.path) out.add(String(p.args.path).replace(/^\.\//, ""));
  }
  return [...out];
}

const isThinking = (c: Msg) => c.type === "thinking" || c.type === "redacted_thinking";
const unsign = (c: Msg) =>
  Object.fromEntries(Object.entries(c).filter(([k]) => !/signature/i.test(k))) as Msg;

const MAX_BRIDGE_USER_CHARS = 800;
const TRIM_NOTE_RE = /\n*\[Earlier \d+ step\(s\) in this round were trimmed[^\]]*\]$/;

function userText(m: Msg): string {
  if (typeof m?.content === "string") return m.content.trim();
  if (!Array.isArray(m?.content)) return "";
  return m.content
    .filter((c: Msg) => c?.type === "text" && typeof c.text === "string")
    .map((c: Msg) => c.text as string)
    .join("\n")
    .trim();
}

/** Bounded copy of the round's opening user ask plus a trim note: keeps human intent through mid-round cuts. */
function bridgeUser(opening: Msg, dropped: number, firstTs: unknown): Msg {
  const raw = userText(opening).replace(TRIM_NOTE_RE, "").trim();
  const clipped = raw.length > MAX_BRIDGE_USER_CHARS ? `${raw.slice(0, MAX_BRIDGE_USER_CHARS - 1).trimEnd()}…` : raw;
  const note = `[Earlier ${dropped} step(s) in this round were trimmed; continuing from recent actions.]`;
  return {
    role: "user",
    content: [{ type: "text", text: `${clipped || "Continue."}\n\n${note}` }],
    timestamp: typeof firstTs === "number" ? firstTs - 1 : 0,
  };
}

/** Zero provider usage: Pi requires usage on every assistant message (footer totals, context estimate). */
const zeroUsage = () => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

export interface TailReport {
  orphanedResults: number;
  danglingCalls: number;
  pruned: number;
  strippedThinking: number;
  trimmed: number;
  /** Signed-API assistant turns whose thinking was stripped while preparing under plaintext_inject. */
  strippedSignedThinking?: number;
}

/** true | "live": superseded reads + errored retries. "historic": superseded reads only (failed attempts are rationale evidence). */
export type TailPruneMode = boolean | "live" | "historic";

export interface PrepareTailOptions {
  dialect: DialectKind;
  /** Pair-level pruning inside the tail (never edit/write pairs). Default true ("live"). */
  prune?: TailPruneMode;
  /** Text of the synthetic closing turn appended after a complete trailing toolResult (default "Continuing."). */
  closingText?: string;
  /** Upper bound on tail tokens; drops oldest complete rounds from the front while keeping at least the final round. */
  maxTailTokens?: number;
  /** Identity stamped on the synthetic closing turn and on replayed assistant turns missing api/provider/model. */
  closingIdentity?: { api: string; provider: string; model: string };
  /**
   * Zero the parent session's provider `usage` on replayed assistant turns (default true), so a harness
   * estimating context from the last usage does not anchor a small fork on the large parent.
   */
  resetUsage?: boolean;
}

/**
 * Make a raw tail safe to splice: whole pairs only, optional pair-level pruning, thinking routed by
 * dialect, starts on a user turn, ends on a completed assistant `stop`. Returns [] if nothing survives.
 *  - plaintext_inject: real thinking blocks kept with normalized `thinkingSignature: "reasoning_content"`;
 *    foreign `redacted_thinking` / Pi-format `redacted:true` blocks stripped; signed-api turns (incl. api backfilled from
 *    `closingIdentity`) have thinking stripped instead, never restamped `reasoning_content`.
 *  - signed_boundary / none: thinking + every *signature field stripped (signatures do not survive a
 *    rewritten prefix); assistant turns left empty are dropped.
 */
export function prepareTail(raw: Msg[], o: PrepareTailOptions): { messages: Msg[]; report: TailReport } {
  const report: TailReport = { orphanedResults: 0, danglingCalls: 0, pruned: 0, strippedThinking: 0, trimmed: 0 };
  let msgs = raw.filter((m) => m.role === "user" || m.role === "assistant" || m.role === "toolResult");
  msgs = msgs.slice(Math.max(0, msgs.findIndex((m) => m.role === "user")));
  if (!msgs.length || msgs[0].role !== "user") return { messages: [], report };

  const integ = pairIntegrity(msgs);
  report.orphanedResults = integ.orphanedResults.length;
  report.danglingCalls = integ.danglingCalls.length;
  const orphans = new Set(integ.orphanedResults);
  msgs = msgs.filter((m) => !(m.role === "toolResult" && orphans.has(m.toolCallId)));
  if (integ.danglingCalls.length) msgs = dropPairs(msgs, new Set(integ.danglingCalls));

  const prune = o.prune ?? true;
  if (prune) {
    const drop = new Set([...supersededIds(msgs), ...(prune === "historic" ? [] : errorRetryIds(msgs))]);
    report.pruned = drop.size;
    if (drop.size) msgs = dropPairs(msgs, drop);
  }

  const stripAssistant = (m: Msg): Msg[] => {
    const content = (m.content ?? [])
      .filter((c: Msg) => {
        if (isThinking(c)) report.strippedThinking++;
        return !isThinking(c);
      })
      .map(unsign);
    const live = content.some((c: Msg) => c.type === "toolCall" || (c.type === "text" && c.text));
    return live ? [{ ...m, content }] : [];
  };

  if (o.dialect === "plaintext_inject") {
    let strippedSigned = 0;
    msgs = msgs.flatMap((m) => {
      if (m.role !== "assistant") return [m];
      // Check effective api after normalizeAssistants backfill: never stamp reasoning_content onto a signed-api turn.
      const turnApi = typeof m.api === "string" && m.api.trim() ? m.api.trim() : o.closingIdentity?.api;
      if (turnApi && isSignedApi(turnApi)) {
        if ((m.content ?? []).some(isThinking)) strippedSigned++;
        return stripAssistant(m);
      }
      const content = (m.content ?? [])
        .filter((c: Msg) => {
          if (c.type === "redacted_thinking" || c.redacted === true) {
            report.strippedThinking++;
            return false;
          }
          return true;
        })
        .map((c: Msg) =>
          c.type === "thinking" ? { ...c, thinkingSignature: "reasoning_content" } : c,
        );
      const live = content.some(
        (c: Msg) => c.type === "toolCall" || (c.type === "text" && c.text) || (c.type === "thinking" && c.thinking),
      );
      return live ? [{ ...m, content }] : [];
    });
    if (strippedSigned > 0) report.strippedSignedThinking = strippedSigned;
  } else {
    msgs = msgs.flatMap((m) => (m.role === "assistant" ? stripAssistant(m) : [m]));
  }

  // Mid-session toolResult endings: if the tail ends on a toolResult whose pair is
  // complete (no dangling calls, no orphaned results), the run was interrupted mid-turn
  // rather than finished. Append a minimal synthetic closing assistant turn so the
  // end-on-assistant-stop trim below keeps the whole tail instead of dropping it.
  // Dialect-independent: plain text, no thinking block, no signatures.
  if (msgs.length > 0 && msgs[msgs.length - 1].role === "toolResult") {
    const tailInteg = pairIntegrity(msgs);
    if (tailInteg.orphanedResults.length === 0 && tailInteg.danglingCalls.length === 0) {
      const last = msgs[msgs.length - 1];
      msgs = [
        ...msgs,
        {
          role: "assistant",
          content: [{ type: "text", text: o.closingText ?? "Continuing." }],
          ...(o.closingIdentity ?? {}),
          usage: zeroUsage(),
          stopReason: "stop",
          timestamp: typeof last.timestamp === "number" ? last.timestamp + 1 : Date.now(),
        },
      ];
    }
  }

  // End on a completed assistant turn: a live run must resume with a fresh user turn.
  let end = msgs.length;
  while (end > 0 && !(msgs[end - 1].role === "assistant" && msgs[end - 1].stopReason === "stop")) end--;
  report.trimmed = msgs.length - end;
  msgs = msgs.slice(0, end);
  if (!msgs.length || msgs[0].role !== "user") return { messages: [], report };

  if (o.maxTailTokens !== undefined) {
    if (o.maxTailTokens <= 0) return { messages: [], report };
    const before = msgs.length;
    const r = rounds(msgs);
    while (r.length > 1 && approxTokens(r.flat()) > o.maxTailTokens) r.shift();
    msgs = r.flat();
    if (r.length === 1 && approxTokens(r[0]) > o.maxTailTokens) {
      // Single-round overflow: slice the round (past its opening user turn) into
      // assistant-step groups (each assistant plus its following toolResults) and
      // drop oldest steps until the tail fits, bridging with a bounded copy of the
      // opening user ask (budgeted inside maxTailTokens).
      const opening = r[0][0];
      const rest = r[0].slice(1);
      const steps: Msg[][] = [];
      for (const m of rest) {
        if (m.role === "assistant") steps.push([m]);
        else if (steps.length) steps.at(-1)!.push(m);
        else steps.push([m]);
      }
      const total = steps.length;
      const budget = o.maxTailTokens - approxTokens([bridgeUser(opening, total, 0)]);
      while (steps.length > 0 && approxTokens(steps.flat()) > budget) steps.shift();
      const kept = steps.flat();
      if (budget <= 0 || !kept.length || approxTokens(kept) > budget) {
        report.trimmed += before;
        return { messages: [], report };
      }
      msgs = [bridgeUser(opening, total - steps.length, kept[0].timestamp), ...kept];
    }
    report.trimmed += Math.max(0, before - msgs.length);
  }
  return { messages: normalizeAssistants(msgs, o), report };
}

const missing = (v: unknown) => typeof v !== "string" || !v;

/** Replayed assistant turns: zero parent usage (unless opted out) and backfill missing identity. */
function normalizeAssistants(msgs: Msg[], o: PrepareTailOptions): Msg[] {
  const reset = o.resetUsage ?? true;
  const id = o.closingIdentity;
  return msgs.map((m) => {
    if (m.role !== "assistant") return m;
    return {
      ...m,
      ...(id && missing(m.api) ? { api: id.api } : {}),
      ...(id && missing(m.provider) ? { provider: id.provider } : {}),
      ...(id && missing(m.model) ? { model: id.model } : {}),
      ...(reset || !m.usage ? { usage: zeroUsage() } : {}),
    };
  });
}

const normTailPath = (p: unknown) => String(p ?? "").trim().replace(/^\.\//, "");

/**
 * Re-execute kept `read` pairs against live disk through `runner` (default: Pi tools in `cwd` when
 * installed, else the Node runner; both enforce path containment, abort and per-call timeouts), skipping any read that precedes a later
 * `edit`/`write` to the same path (preventing time-travel leaks). Errored re-reads keep the original.
 */
export async function refreshReads(
  msgs: Msg[],
  opts: { cwd: string; runner?: WorkspaceRunner; signal?: AbortSignal; commandTimeoutMs?: number },
): Promise<{ messages: Msg[]; changed: string[] }> {
  const ps = pairs(msgs);
  const refreshable = new Map<string, (typeof ps)[number]>();
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    if (p.name !== "read" || p.isError || !p.args?.path) continue;
    const target = normTailPath(p.args.path);
    const editedLater = ps
      .slice(i + 1)
      .some((q) => (q.name === "edit" || q.name === "write") && normTailPath(q.args?.path) === target);
    if (!editedLater) refreshable.set(p.id, p);
  }
  if (!refreshable.size) return { messages: msgs, changed: [] };

  const runner = opts.runner ?? defaultReadRunner(opts.cwd, { commandTimeoutMs: opts.commandTimeoutMs });
  const changed: string[] = [];
  const out: Msg[] = [];
  for (const m of msgs) {
    const p = m.role === "toolResult" ? refreshable.get(m.toolCallId) : undefined;
    if (!p) {
      out.push(m);
      continue;
    }
    const r = await runner.execute({ tool: "read", args: p.args }, p.id, opts.signal);
    if (r.isError) {
      out.push(m);
      continue;
    }
    if (JSON.stringify(r.content) !== JSON.stringify(m.content)) {
      changed.push(normTailPath(p.args.path));
    }
    out.push({ ...m, content: r.content, details: r.details });
  }
  return { messages: out, changed };
}

/**
 * Re-time `tail` to follow `afterMs`, preserving real gaps; compressed if it would run past `nowMs`.
 * Content is never touched.
 */
export function rebaseMessages(tail: Msg[], afterMs: number, nowMs = Date.now()): Msg[] {
  if (!tail.length) return [];
  // Cumulative max: out-of-order source stamps become zero gaps, later forced to +1ms.
  let hi = -Infinity;
  const ts = tail.map((m, i) => (hi = Math.max(hi, typeof m.timestamp === "number" ? m.timestamp : i * 1000)));
  const span = ts.at(-1)! - ts[0];
  const budget = Math.max(0, nowMs - afterMs - tail.length); // reserve 1ms per message for strict ordering
  const lead = Math.min(1000, Math.floor(budget / 2));
  const scale = span > budget - lead ? Math.max(0, budget - lead) / span : 1;
  let prev = afterMs;
  return tail.map((m, i) => {
    const t = Math.max(prev + 1, Math.round(afterMs + lead + (ts[i] - ts[0]) * scale));
    prev = t;
    return { ...m, timestamp: t };
  });
}
