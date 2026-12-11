import { RetconError } from "../errors.ts";
import {
  type CuratedCheckpoint,
  type FileSpec,
  type PromptStyle,
  type RepoInfo,
  type RepoMap,
  type ThinkingLevel,
  validateCheckpoint,
} from "../manifest.ts";

export interface ContextRange {
  start: number;
  end: number;
}

export type ContextFileItem =
  | string
  | {
      path: string;
      offset?: number;
      limit?: number;
      symbols?: string[];
      ranges?: Array<ContextRange | [number, number]>;
    };

export interface ContextPacket {
  goal?: string;
  repo?: RepoInfo;
  files?: ContextFileItem[];
  targets?: string[];
  write_paths?: string[];
  repo_map?: RepoMap;
  pitfalls?: Array<string | { text: string; verified?: boolean }>;
  invariants?: Array<string | { text: string; authority?: string }>;
  baseline_cmd?: string;
}

export interface ContextAdapterOptions {
  goal?: string;
  files?: string[];
  baseline?: string;
  thinking?: ThinkingLevel;
  promptStyle?: PromptStyle;
  maxReadBytes?: number;
  maxSingleFileBytes?: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function toFileSpecs(items: unknown, extraFiles: string[] = []): FileSpec[] {
  const out: FileSpec[] = [];
  for (const raw of extraFiles) {
    const p = raw.trim();
    if (p) out.push(p);
  }
  if (!Array.isArray(items)) return out;
  for (const item of items) {
    if (typeof item === "string" && item.trim()) {
      out.push(item.trim());
      continue;
    }
    if (!isObj(item) || typeof item.path !== "string" || !item.path.trim()) continue;
    const path = item.path.trim();
    const symbols = Array.isArray(item.symbols)
      ? item.symbols.filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
      : undefined;
    if (Array.isArray(item.ranges) && item.ranges.length > 0) {
      for (const r of item.ranges) {
        const [start, end] = Array.isArray(r)
          ? [Number(r[0]), Number(r[1])]
          : isObj(r)
            ? [Number(r.start), Number(r.end)]
            : [Number.NaN, Number.NaN];
        if (Number.isInteger(start) && start >= 1 && Number.isInteger(end) && end >= start) {
          out.push({ path, offset: start, limit: end - start + 1, ...(symbols?.length ? { symbols } : {}) });
        }
      }
      continue;
    }
    if (item.offset !== undefined || item.limit !== undefined) {
      out.push({
        path,
        ...(typeof item.offset === "number" ? { offset: item.offset } : {}),
        ...(typeof item.limit === "number" ? { limit: item.limit } : {}),
        ...(symbols?.length ? { symbols } : {}),
      });
    } else {
      out.push(path);
    }
  }
  return out;
}

function extractPitfalls(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) out.push(item.trim());
    else if (isObj(item) && typeof item.text === "string" && item.text.trim() && item.verified !== false) {
      out.push(item.text.trim());
    }
  }
  return [...new Set(out)];
}

function extractInvariants(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) out.push(item.trim());
    else if (
      isObj(item) &&
      typeof item.text === "string" &&
      item.text.trim() &&
      (item.authority === undefined || item.authority === "human")
    ) {
      out.push(item.text.trim());
    }
  }
  return [...new Set(out)];
}

export function contextToCheckpoint(raw: unknown, opts: ContextAdapterOptions = {}): CuratedCheckpoint {
  if (!isObj(raw)) throw new RetconError("INVALID_CONTEXT", "context packet must be a JSON object");
  const goal = (opts.goal ?? (typeof raw.goal === "string" ? raw.goal : "")).trim();
  if (!goal) {
    throw new RetconError("INVALID_CONTEXT", 'context packet has no goal; supply --goal <text> or include "goal"');
  }
  const files = toFileSpecs(raw.files, opts.files);
  const pitfalls = extractPitfalls(raw.pitfalls);
  const invariants = extractInvariants(raw.invariants);
  const targets = Array.isArray(raw.targets)
    ? raw.targets.filter((t): t is string => typeof t === "string" && Boolean(t.trim()))
    : undefined;
  const writePaths = Array.isArray(raw.write_paths)
    ? raw.write_paths.filter((t): t is string => typeof t === "string" && Boolean(t.trim()))
    : undefined;
  const baseline =
    opts.baseline ??
    (typeof raw.baseline_cmd === "string" && raw.baseline_cmd.trim() ? raw.baseline_cmd.trim() : undefined);

  const repoMap = isObj(raw.repo_map)
    ? {
        ...(Array.isArray(raw.repo_map.symbols)
          ? { symbols: raw.repo_map.symbols.filter((x): x is string => typeof x === "string" && Boolean(x.trim())) }
          : {}),
        ...(Array.isArray(raw.repo_map.tree_paths)
          ? {
              tree_paths: raw.repo_map.tree_paths.filter((x): x is string => typeof x === "string" && Boolean(x.trim())),
            }
          : {}),
      }
    : undefined;

  const uniquePaths = [...new Set(files.map((f) => (typeof f === "string" ? f : f.path)))];
  return validateCheckpoint({
    schema_version: 2,
    ...(isObj(raw.repo) ? { repo: raw.repo } : {}),
    task: {
      goal,
      ...(targets?.length ? { targets } : uniquePaths.length ? { targets: uniquePaths.slice(0, 8) } : {}),
      ...(writePaths?.length ? { write_paths: writePaths } : {}),
    },
    recommended_thinking: opts.thinking ?? "low",
    files,
    ...(repoMap && (repoMap.symbols?.length || repoMap.tree_paths?.length) ? { repo_map: repoMap } : {}),
    ...(baseline ? { baseline_cmd: baseline } : {}),
    ...(invariants.length ? { verified_invariants: invariants } : {}),
    ...(pitfalls.length ? { verified_pitfalls: pitfalls } : {}),
    closing_anchor: {
      say: [
        "Context loaded.",
        `- Files read: ${uniquePaths.join(", ") || "(none)"}`,
        ...(pitfalls.length ? [`- Verified pitfalls: ${pitfalls.length}`] : []),
        "",
        `Task: ${goal}`,
        "Next: implement and verify.",
      ].join("\n"),
    },
    options: {
      ...(opts.maxReadBytes ? { maxReadBytes: opts.maxReadBytes } : {}),
      ...(opts.maxSingleFileBytes ? { maxSingleFileBytes: opts.maxSingleFileBytes } : {}),
      ...(opts.promptStyle ? { prompt_style: opts.promptStyle } : {}),
    },
  });
}
