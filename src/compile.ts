import { createCodingTools, SessionManager } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  narrowManifest,
  renderCites,
  renderShow,
  selectFiles,
  type CheckpointManifest,
} from "./manifest.ts";
import { approxTokens, type Msg } from "./prune.ts";

export const DEFAULT_PROVIDER = "commandcode";
export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";
export const DEFAULT_THINKING = "max" as const;

export type Call =
  | { tool: "read"; args: { path: string; offset?: number; limit?: number } }
  | { tool: "bash"; args: { command: string; timeout?: number } };

export type Step =
  | { user: string }
  | { think: string; say?: string; calls?: Call[]; expectError?: boolean };

const q = (s: string) => (/^[\w./:@=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
const hex = (n: number) => randomBytes(n).toString("hex");
const callId = () => {
  const h = `01a2${hex(14)}`;
  return `call_${h}|fc_${h}`;
};
const tokens = (s: string) => Math.ceil(s.length / 3.6);

const symbolOf = (t: string) =>
  /`([A-Za-z_][\w.]{3,})`/.exec(t)?.[1] ??
  /\b([a-z]+[A-Z]\w{2,}|[a-z]+_[a-z0-9_]{3,}|[A-Z][a-z]+[A-Z]\w+)\b/.exec(t)?.[1];

export function gitState(cwd: string) {
  const run = (...a: string[]) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    run("rev-parse", "--git-dir");
  } catch {
    return { repo: false as const, head: "", branch: "", dirty: false };
  }
  const head = (() => { try { return run("rev-parse", "HEAD"); } catch { return ""; } })();
  const branch = (() => { try { return run("rev-parse", "--abbrev-ref", "HEAD"); } catch { return ""; } })();
  const dirty = run("status", "--porcelain").length > 0;
  return { repo: true as const, head, branch, dirty };
}

/** Pre-render cites/show text + a tiny `retcon` shim so bash tool calls are real with no engine leak. */
export function bakeCheckpoint(m: CheckpointManifest, dir: string, rewrite: [string, string][] = []) {
  const rw = (t: string) => rewrite.reduce((a, [from, to]) => a.split(from).join(to), t);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "show"), { recursive: true });
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "cites.txt"), rw(renderCites(m)) + "\n");
  for (const c of m.cites ?? []) {
    writeFileSync(join(dir, "show", `${c.id}.txt`), rw(renderShow(m, c.id)) + "\n");
  }
  writeFileSync(
    join(dir, "bin", "retcon"),
    `#!/bin/sh
d=$(dirname "$(dirname "$(readlink -f "$0")")")
case "$1" in
  cites) cat "$d/cites.txt" ;;
  show) if [ -f "$d/show/$2.txt" ]; then cat "$d/show/$2.txt"; else echo "unknown cite $2" >&2; exit 1; fi ;;
  *) echo "usage: retcon cites | retcon show <CITE_ID>" >&2; exit 2 ;;
esac
`,
  );
  chmodSync(join(dir, "bin", "retcon"), 0o755);
}

export function compileSteps(
  m: CheckpointManifest,
  cwd: string,
  repo: { repo: boolean; head: string; branch: string; dirty: boolean },
): Step[] {
  const steps: Step[] = [];
  const cites = m.cites ?? [];
  const targets = m.task.targets ?? [];
  const checkLeads = m.options?.checkLeads ?? true;
  const showTop = m.options?.showTop ?? 3;

  // Turn 1: User task + verified human invariants.
  const invariants = cites.filter((c) => c.kind === "invariant" && c.evidence === "human");
  const invBlock = invariants.length
    ? `\n\nHard constraints from past sessions:\n${invariants.map((c) => `- ${c.text}`).join("\n")}`
    : "";
  steps.push({ user: `${m.task.goal}${invBlock}` });

  // Turn 2: Real git state + real file reads.
  const reads: Call[] = m.files.map((f) => ({ tool: "read", args: { path: f.path } }));
  const orientCalls: Call[] = [
    ...(repo.repo ? [{ tool: "bash" as const, args: { command: "git status -sb && git log -n 5 --oneline" } }] : []),
    ...reads,
  ];
  if (orientCalls.length) {
    steps.push({
      think: `Inspecting workspace state and reading ${m.files.length} relevant files (${m.files.map((f) => f.path).join(", ")}).`,
      calls: orientCalls,
      expectError: true,
    });
  }

  // Turn 3+: Baked history leads + optional current-state verification.
  if (cites.length) {
    steps.push({
      think: "Checking past sessions and commits for pitfalls, constraints, and earlier decisions.",
      calls: [{ tool: "bash", args: { command: "retcon cites" } }],
    });
    const shows = cites.filter((c) => c.context).slice(0, showTop);
    const commits = cites.filter((c) => c.kind === "prior_work").slice(0, 2);
    if (shows.length || commits.length) {
      steps.push({
        think: "Opening the most relevant leads in context.",
        calls: [
          ...shows.map((c): Call => ({ tool: "bash", args: { command: `retcon show ${c.id}` } })),
          ...commits.map((c): Call => ({
            tool: "bash",
            args: { command: `git show --stat --format='%H %ad%n%s%n%n%b' --date=short ${q(c.ref)} | head -n 40` },
          })),
        ],
        expectError: true,
      });
    }
    if (checkLeads && repo.repo) {
      const checks = cites
        .filter((c) => c.kind !== "prior_work" && c.paths.length)
        .slice(0, 4)
        .flatMap((c): Call[] => {
          const paths = c.paths.slice(0, 3).map(q).join(" ");
          const sym = symbolOf(c.text);
          const since = `${new Date(c.ts).toISOString().slice(0, 16).replace("T", " ")} +0000`;
          return [
            {
              tool: "bash",
              args: {
                command: `git log --oneline --since='${since}' -- ${paths} | head -n 10; echo "(${c.id}: commits since ${since.slice(0, 16)} UTC: $(git log --oneline --since='${since}' -- ${paths} | wc -l))"`,
              },
            },
            ...(sym
              ? [{
                  tool: "bash" as const,
                  args: { command: `rg -n -m 5 ${q(sym)} ${paths} || echo "(${c.id}: ${sym} not found in current source)"` },
                }]
              : []),
          ];
        });
      if (checks.length) {
        steps.push({
          think: "Checking historical leads against current source and recent commits.",
          calls: checks,
          expectError: true,
        });
      }
    }
  }

  // Optional baseline test run.
  if (m.baseline_cmd) {
    steps.push({
      think: "Running baseline check before making changes.",
      calls: [{ tool: "bash", args: { command: m.baseline_cmd } }],
      expectError: true,
    });
  }

  // Closing status anchor: restates the task so "Proceed with the task." stays grounded.
  const loaded = m.files.map((f) => f.path).join(", ") || "(none)";
  const branchInfo = repo.repo
    ? `Branch ${repo.branch || "?"} @ ${repo.head.slice(0, 10) || "?"}${repo.dirty ? " (dirty)" : ""}`
    : `Workspace ${cwd} (not a git repo)`;
  steps.push({
    think: `Workspace state, ${m.files.length} files, and ${cites.length} history leads are loaded. Ready to proceed.`,
    say: [
      "Context loaded.",
      `- ${branchInfo}`,
      `- Files read: ${loaded}`,
      ...(cites.length ? [`- History leads loaded: ${cites.length} (verify claims against current source)`] : []),
      ...(m.baseline_cmd ? [`- Baseline ran: \`${m.baseline_cmd}\``] : []),
      "",
      `Task: ${m.task.goal.replace(/\s+/g, " ").slice(0, 600)}`,
      `Next: make the change${targets.length ? ` (starting from ${targets.slice(0, 2).join(", ")})` : ""}, then verify.`,
    ].join("\n"),
  });

  return steps;
}

export async function buildHistory(
  cwd: string,
  steps: Step[],
  startMs: number,
  opts: { provider?: string; model?: string; thinking?: string; extraPath?: string } = {},
): Promise<Msg[]> {
  const prevPath = process.env.PATH ?? "";
  if (opts.extraPath) process.env.PATH = `${opts.extraPath}:${prevPath}`;
  try {
    const tools = Object.fromEntries(createCodingTools(cwd).map((t) => [t.name, t]));
    const provider = opts.provider ?? DEFAULT_PROVIDER;
    const model = opts.model ?? DEFAULT_MODEL;
    const thinking = opts.thinking ?? DEFAULT_THINKING;
    const messages: Msg[] = [];
    let clock = startMs;
    let ctx = 2600;

    for (const step of steps) {
      if ("user" in step) {
        clock += 25_000;
        messages.push({ role: "user", content: [{ type: "text", text: step.user }], timestamp: clock });
        ctx += tokens(step.user);
        continue;
      }
      const calls = (step.calls ?? []).map((c) => ({ ...c, id: callId() }));
      const content: Msg[] = [{ type: "thinking", thinking: step.think, thinkingSignature: "reasoning_content" }];
      if (step.say) content.push({ type: "text", text: step.say });
      for (const c of calls) content.push({ type: "toolCall", id: c.id, name: c.tool, arguments: c.args });

      const out =
        tokens(step.think) +
        tokens(step.say ?? "") +
        calls.reduce((n, c) => n + tokens(JSON.stringify(c.args)), 0);
      const dur = 1500 + out * 18;
      clock += dur;
      messages.push({
        role: "assistant",
        content,
        api: "openai-completions",
        provider,
        model,
        usage: {
          input: Math.round(ctx * 0.08),
          output: out,
          cacheRead: Math.round(ctx * 0.92),
          cacheWrite: 0,
          reasoning: tokens(step.think),
          totalTokens: ctx + out,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, totalFromProvider: false },
        },
        stopReason: calls.length ? "toolUse" : "stop",
        timestamp: clock,
        responseId: `chatcmpl-${hex(16)}`,
        rawStopReason: calls.length ? "tool_calls" : "stop",
        durationMs: Math.round(dur),
        thinkingLevel: thinking,
      });
      ctx += out;

      for (const c of calls) {
        let result: { content: Msg[]; details?: unknown };
        let isError = false;
        try {
          result = await (tools[c.tool] as any).execute(c.id, c.args, new AbortController().signal, () => {});
        } catch (e) {
          isError = true;
          result = { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] };
        }
        if (isError && !step.expectError) {
          throw new Error(`compile tool failed (${c.tool}): ${result.content[0]?.text ?? ""}`);
        }
        clock += c.tool === "bash" ? 900 : 40;
        messages.push({
          role: "toolResult",
          toolCallId: c.id,
          toolName: c.tool,
          content: result.content,
          details: result.details,
          isError,
          timestamp: clock,
        });
        ctx += tokens(result.content.map((x: Msg) => x.text ?? "").join(""));
      }
    }
    return messages;
  } finally {
    process.env.PATH = prevPath;
  }
}

export function writeForkedSession(
  cwd: string,
  sessionDir: string,
  messages: Msg[],
  startMs: number,
  opts: { provider?: string; model?: string; thinking?: string } = {},
) {
  mkdirSync(sessionDir, { recursive: true });
  const src = SessionManager.create(cwd, join(sessionDir, "source"));
  src.appendModelChange(opts.provider ?? DEFAULT_PROVIDER, opts.model ?? DEFAULT_MODEL);
  src.appendThinkingLevelChange((opts.thinking ?? DEFAULT_THINKING) as any);
  for (const m of messages) src.appendMessage(m as any);
  const source = src.getSessionFile()!;
  if (!existsSync(source)) throw new Error("source session was not persisted");

  const lines = readFileSync(source, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  let i = 0;
  for (const e of lines) {
    e.timestamp = new Date(
      e.type === "message" ? (messages[i++]?.timestamp ?? startMs) : startMs - 500,
    ).toISOString();
  }
  writeFileSync(source, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

  const manager = SessionManager.forkFrom(source, cwd, join(sessionDir, "fork"));
  return { source, fork: manager.getSessionFile()! };
}

export async function compileCheckpoint(opts: {
  cwd: string;
  manifest: CheckpointManifest;
  outDir: string;
  provider?: string;
  model?: string;
  thinking?: string;
}) {
  const narrowed = opts.manifest.options?.narrow === false ? opts.manifest : narrowManifest(opts.manifest);
  const { selected, omitted, bytes } = selectFiles(
    opts.cwd,
    narrowed.files,
    narrowed.options?.maxReadBytes ?? 48_000,
  );
  const effective: CheckpointManifest = { ...narrowed, files: selected };
  const bakedDir = join(opts.outDir, "baked");
  if (effective.cites?.length) bakeCheckpoint(effective, bakedDir);

  const repo = gitState(opts.cwd);
  const startMs = Date.now() - 3600e3;
  const steps = compileSteps(effective, opts.cwd, repo);
  const messages = await buildHistory(opts.cwd, steps, startMs, {
    provider: opts.provider,
    model: opts.model,
    thinking: opts.thinking,
    extraPath: effective.cites?.length ? join(bakedDir, "bin") : undefined,
  });
  const { source, fork } = writeForkedSession(opts.cwd, join(opts.outDir, "sessions"), messages, startMs, {
    provider: opts.provider,
    model: opts.model,
    thinking: opts.thinking,
  });

  return {
    fork,
    source,
    bakedDir: effective.cites?.length ? bakedDir : undefined,
    files: selected.map((f) => f.path),
    omitted,
    readBytes: bytes,
    approxTokens: approxTokens(messages),
    messageCount: messages.length,
    gitRepo: repo.repo,
  };
}
