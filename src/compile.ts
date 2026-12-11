// Back-compat surface: compileCheckpoint() = compileSession() with the Pi harness, file output.
import type { CuratedCheckpoint, ThinkingLevel } from "./manifest.ts";
import { compileSession } from "./session.ts";

export { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_THINKING } from "./defaults.ts";
export { writeForkedSession } from "./emitters/index.ts";
export { compileSteps, gitState, renderExecuteContract, renderProse, renderTurn1, type Call, type Step } from "./ir.ts";

export async function compileCheckpoint(opts: {
  cwd: string;
  checkpoint: CuratedCheckpoint;
  outDir: string;
  api?: string;
  provider?: string;
  model?: string;
  thinking?: ThinkingLevel;
  dialect?: string;
}) {
  const r = await compileSession({
    cwd: opts.cwd,
    checkpoint: opts.checkpoint,
    outDir: opts.outDir,
    target: { harness: "pi", api: opts.api, provider: opts.provider, model: opts.model, thinking: opts.thinking, dialect: opts.dialect },
  });
  return { ...r, fork: r.fork!, source: r.source! };
}
