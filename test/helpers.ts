import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { CuratedCheckpoint } from "../src/index.ts";

export const ROOT = resolve(import.meta.dirname, "..");
export const FIXTURE = join(ROOT, "test", "fixtures", "repo");

export function tmpDir(prefix = "retcon-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export async function withTempDir<T>(prefix: string, fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = tmpDir(prefix);
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function withEnv<T>(env: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const prev = new Map(Object.keys(env).map((k) => [k, process.env[k]] as const));
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

export const parseJsonl = (text: string): any[] =>
  text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

export const messagesOf = (lines: any[]): any[] => lines.filter((l) => l.type === "message").map((l) => l.message);

export const piMessages = (jsonl: string): any[] => messagesOf(parseJsonl(jsonl));

export function minimalCheckpoint(files: string[] = [], over: Partial<CuratedCheckpoint> = {}): CuratedCheckpoint {
  return {
    schema_version: 2,
    task: { goal: "Update a.ts" },
    recommended_thinking: "low",
    files,
    closing_anchor: { think: "Context ready.", say: "Context loaded." },
    ...over,
  };
}
