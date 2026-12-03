// Pi extension: `/fork-compact` → spliceFork() → switch onto the fork. Falls back to Pi's native
// compaction if anything fails; the active session is never mutated.
// Load via package.json `pi.extensions` or `pi -e retcon/plugins/pi-splice/extension`.
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { ThinkingLevel } from "../../index.ts";
import { spliceFork, type SpliceForkOptions } from "./fork.ts";

/** Pi thinking levels → retcon's. */
export function toRetconThinking(level: string | undefined): ThinkingLevel | undefined {
  switch (level) {
    case undefined:
      return undefined;
    case "off":
      return "off";
    case "minimal":
    case "low":
      return "low";
    case "xhigh":
    case "max":
      return "max";
    default:
      return "high";
  }
}

/** Event-bus channel Project 1 (pi-ledger) listens on for an on-demand flush; it replies via `done`. */
export const FLUSH_CHANNEL = "pi-ledger:flush";

export type PiSpliceConfig = Omit<SpliceForkOptions, "sessionFile" | "cwd" | "target" | "flush"> & {
  command?: string;
  /** Ask pi-ledger to flush over the event bus before forking a large tail. Default true. */
  flushViaEvents?: boolean;
  flushTimeoutMs?: number;
};

export function createPiSplice(config: PiSpliceConfig = {}) {
  return function piSplice(pi: ExtensionAPI) {
    const { command = "fork-compact", flushViaEvents = true, flushTimeoutMs = 60_000, ...forkOpts } = config;

    const flush = (sessionFile: string) =>
      new Promise<void>((done) => {
        const timer = setTimeout(done, flushTimeoutMs);
        pi.events.emit(FLUSH_CHANNEL, {
          sessionFile,
          done: () => {
            clearTimeout(timer);
            done();
          },
        });
      });

    pi.registerCommand(command, {
      description: "Fork-compact: rebuild context from the session ledger + live repo state",
      handler: async (_args: string, ctx: ExtensionCommandContext) => {
        await ctx.waitForIdle();
        const sessionFile = ctx.sessionManager.getSessionFile();
        if (!sessionFile) {
          ctx.ui.notify("pi-splice: session is not persisted; using native compaction", "warning");
          ctx.compact();
          return;
        }
        try {
          const r = await spliceFork({
            ...forkOpts,
            sessionFile,
            cwd: ctx.cwd,
            target: {
              provider: ctx.model?.provider,
              model: ctx.model?.id,
              thinking: toRetconThinking(pi.getThinkingLevel()),
            },
            ...(flushViaEvents ? { flush } : {}),
          });
          await ctx.switchSession(r.fork);
          ctx.ui.notify(
            `pi-splice: forked (~${r.compile.approxTokens} tok, ${r.tailRounds} verbatim rounds, ${r.reactivated.length} reactivated)`,
            "info",
          );
        } catch (e) {
          ctx.ui.notify(`pi-splice failed (${e instanceof Error ? e.message : e}); using native compaction`, "warning");
          ctx.compact();
        }
      },
    });
  };
}

export default createPiSplice();
