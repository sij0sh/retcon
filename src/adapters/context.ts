import { RetconError } from "../errors.ts";
import {
  type BaselineRecorded,
  type CuratedCheckpoint,
  type FileSpec,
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
  /** Pre-captured baseline run (wins over `baseline_cmd`); content is tail-trimmed to `maxBaselineBytes`. */
  baseline_recorded?: BaselineRecorded;
}

export interface ContextAdapterOptions {
  goal?: string;
  files?: string[];
  /** Explicit baseline command; beats the packet's baseline fields. */
  baseline?: string;
  /** Explicit recorded baseline; beats `baseline` and the packet's baseline fields. */
  baselineRecorded?: BaselineRecorded;
  /** Tail-trim cap for recorded baseline content (default 16_000 UTF-8 bytes). */
  maxBaselineBytes?: number;
  thinking?: ThinkingLevel;
  maxReadBytes?: number;
  maxSingleFileBytes?: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const DEFAULT_BASELINE_TAIL_BYTES = 16_000;

/**
 * Keep the last `maxBytes` UTF-8 bytes of a baseline log (failures and summaries sit at the end),
 * behind a `[… N earlier bytes omitted]` line counted inside the cap. Never splits a code point.
 */
export function trimBaselineTail(content: string, maxBytes = DEFAULT_BASELINE_TAIL_BYTES): string {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new RetconError("INVALID_INPUT", "trimBaselineTail: maxBytes must be a positive integer");
  }
  const buf = Buffer.from(content, "utf8");
  if (buf.length <= maxBytes) return content;
  const note = (n: number) => `[… ${n} earlier bytes omitted]\n`;
  const banner = Buffer.byteLength(note(buf.length));
  // Cap smaller than the banner: raw tail only, so the result never exceeds maxBytes.
  let start = buf.length - (banner >= maxBytes ? maxBytes : maxBytes - banner);
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  const tail = buf.subarray(start).toString("utf8");
  return banner >= maxBytes ? tail : note(start) + tail;
}

/** Tolerant read of a packet's `baseline_recorded`: needs a non-empty command and string content. */
function packetRecorded(raw: unknown): BaselineRecorded | undefined {
  if (!isObj(raw) || typeof raw.command !== "string" || !raw.command.trim() || typeof raw.content !== "string") {
    return undefined;
  }
  return {
    command: raw.command.trim(),
    content: raw.content,
    ...(typeof raw.isError === "boolean" ? { isError: raw.isError } : {}),
    ...(Number.isInteger(raw.exitCode) ? { exitCode: raw.exitCode as number } : {}),
  };
}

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
  // Baseline precedence: explicit option > packet; recorded > cmd at the same level; never both.
  const packetCmd = typeof raw.baseline_cmd === "string" && raw.baseline_cmd.trim() ? raw.baseline_cmd.trim() : undefined;
  const explicit = opts.baselineRecorded !== undefined || opts.baseline !== undefined;
  let recorded = explicit ? opts.baselineRecorded : packetRecorded(raw.baseline_recorded);
  const baseline = recorded ? undefined : explicit ? opts.baseline : packetCmd;
  if (recorded && typeof recorded.content === "string") {
    recorded = { ...recorded, content: trimBaselineTail(recorded.content, opts.maxBaselineBytes) };
  }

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
    ...(recorded ? { baseline_recorded: recorded } : {}),
    ...(invariants.length ? { verified_invariants: invariants } : {}),
    ...(pitfalls.length ? { verified_pitfalls: pitfalls } : {}),
    closing_anchor: {
      say: [
        "Context loaded.",
        ...(pitfalls.length ? [`- Verified pitfalls: ${pitfalls.length}`] : []),
        "",
        `Task: ${goal}`,
        "Next: implement and verify.",
      ].join("\n"),
    },
    options: {
      ...(opts.maxReadBytes ? { maxReadBytes: opts.maxReadBytes } : {}),
      ...(opts.maxSingleFileBytes ? { maxSingleFileBytes: opts.maxSingleFileBytes } : {}),
    },
  });
}
