import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

export type ThinkingLevel = "off" | "low" | "high" | "max";

export interface CuratedCheckpoint {
  schema_version: 2;
  task: {
    goal: string;
    targets?: string[];
  };
  recommended_thinking: ThinkingLevel;
  files: string[];
  baseline_cmd?: string;
  verified_invariants?: string[];
  verified_pitfalls?: string[];
  orient_think?: string;
  closing_anchor: {
    think?: string;
    say: string;
  };
  options?: {
    maxReadBytes?: number;
  };
}

/** Enforce byte budget on curated files against live disk; preserves priority order. */
export function selectFiles(
  cwd: string,
  files: string[],
  maxBytes = 48_000,
): { selected: string[]; omitted: string[]; bytes: number } {
  const selected: string[] = [];
  const omitted: string[] = [];
  const seen = new Set<string>();
  let used = 0;

  for (const path of files) {
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const full = join(cwd, path);
    if (!existsSync(full)) {
      omitted.push(path);
      continue;
    }
    const size = statSync(full).size;
    const must = selected.length < 2;
    if (!must && (used + Math.min(size, 50_000) > maxBytes || size > 24_000)) {
      omitted.push(path);
      continue;
    }
    selected.push(path);
    used += Math.min(size, 50_000);
  }
  return { selected, omitted, bytes: used };
}
