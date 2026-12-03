#!/usr/bin/env node
/**
 * run-refine.mjs — stateless `retcon refine` spike pipe.
 *
 *   remember investigate --layer raw --format json -- <topic> \
 *     | node run-refine.mjs [--live] [--model p/id] [--thinking low] > refined.json
 *
 * Primary input shape (pinned): investigate --layer raw JSON + optional
 * git log/rg excerpts. Other op shapes parse best-effort but are out of scope.
 *
 * - Default (no --live): deterministic SELF-CONTAINED fallback, zero network,
 *   zero deps, zero imports from retcon src/ (local byte-truncate: sorted
 *   input order, stat bytes, min(size,50000), first-2-must-keep, cap 48000).
 *   Marks leads ACTIVE_CONSTRAINT/unverified, emits a CuratedCheckpoint
 *   (schema_version 2) with a `refine` block (`refined:false`), exits 0.
 *   Fallback runs are plumbing-only: excluded from verdict-accuracy claims.
 * - --live: one Instruct call via @earendil-works/pi-coding-agent
 *   ModelRuntime.getModel(provider, id) + thinkingLevel low (same shape as
 *   retcon src/curate.ts and scripts/curate.mjs:367-401). Any failure falls
 *   back to the deterministic manifest and exits 0 (still refined:false).
 * - --probe: check SDK import + getModel(provider,id) succeeds, exit 0/1
 *   with no stdin required. Required gate before A/B (see README).
 *
 * Input: remember JSON on stdin (primary: {goal,remember,leads,...}).
 * Output: CheckpointManifest v1 JSON on stdout (CuratedCheckpoint +
 * refine block; compile reads files/closing_anchor directly).
 * Diagnostics on stderr: {model,thinking,live,wallMs,tok_s,bytes,reason}.
 */
import { existsSync, statSync, writeFileSync, openSync, closeSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { execFile, spawn } from "node:child_process";

const VERDICTS = ["ACTIVE_CONSTRAINT", "SUPERSEDED", "PRIOR_ASK", "NOISE"];

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith("--") ? def : v;
}
const has = (name) => process.argv.includes(`--${name}`);

if (has("help") || has("h")) {
  console.log(`Usage:
  remember investigate --layer raw --format json -- <topic> | node run-refine.mjs [options] > refined.json
  node run-refine.mjs --probe [--model <provider>/<id>]

Options:
  --model <provider>/<id>  (default mistral/deepseek-v4-1-flash-1017; frozen per README selection rule)
  --thinking off|low|high|max (default low; passthrough to manifest)
  --timeout <sec>          live-call timeout (default 60)
  --budget <bytes>         file budget cap (default 48000; sum of stat bytes, min(size,50000) each)
  --cwd <dir>              resolve relative file paths (default cwd)
  --goal <text>            override goal when stdin has none
  --live                   attempt 1 real Instruct call; else deterministic fallback
  --dry-run                force deterministic fallback (default without --live)
  --probe                  check ModelRuntime.getModel succeeds; exit 0/1, no stdin needed
  --help                   this text

Contract: stdin remember JSON -> stdout CheckpointManifest v1
(CuratedCheckpoint schema_version 2 + refine block). Exit 0 on success,
exit 2 on unreadable/empty input. Live failure still exits 0 with refined:false
(plumbing only, excluded from accuracy). Probe failure exits 1.
Prompt contract: see refine.prompt.md (single Instruct JSON call).`);
  process.exit(0);
}

const MODEL = arg("model", "mistral/deepseek-v4-1-flash-1017");
const THINKING = arg("thinking", "low");
const TIMEOUT_S = Number(arg("timeout", "60")) || 60;
const BUDGET = Number(arg("budget", "48000")) || 48000;
const CWD = arg("cwd", process.cwd());
const GOAL_OVERRIDE = arg("goal", "");
const LIVE = has("live") && !has("dry-run");

const slash = MODEL.indexOf("/");
if (slash < 1) {
  console.error(`run-refine: --model must be <provider>/<id>, got ${JSON.stringify(MODEL)}`);
  process.exit(2);
}
const PROVIDER = MODEL.slice(0, slash);
const MODEL_ID = MODEL.slice(slash + 1);

if (has("probe")) {
  try {
    const mod = await import("@earendil-works/pi-coding-agent");
    const agentDir = join(homedir(), ".pi/agent");
    const mr = await mod.ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: join(agentDir, "models.json"),
    });
    const model = mr.getModel(PROVIDER, MODEL_ID);
    if (!model) throw new Error(`model not available in models.json: ${MODEL}`);
    console.error(JSON.stringify({ probe: "ok", model: MODEL }));
    process.exit(0);
  } catch (e) {
    console.error(JSON.stringify({ probe: "fail", model: MODEL, error: e?.message ?? String(e) }));
    process.exit(1);
  }
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

function asLeads(input) {
  // Primary: {leads:[...]} from investigate --layer raw; also accept
  // remember envelope {results:[...]} or raw array (best-effort, out of scope).
  if (Array.isArray(input)) return input.map(normalizeLead);
  const root = input?.remember && typeof input.remember === "object" ? input.remember : input;
  const results = root?.results ?? input?.leads ?? [];
  if (!Array.isArray(results)) return [];
  return results.map(normalizeLead).filter(Boolean);
}

function normalizeLead(r, i) {
  if (typeof r === "string") return { cite: `lead-${i}`, text: r.slice(0, 500) };
  if (!r || typeof r !== "object") return null;
  const cite =
    r.cite || r.ref || (r.id !== undefined ? String(r.id) : `lead-${i}`);
  const text =
    r.excerpt || r.text || r.statement || r.name || JSON.stringify(r).slice(0, 500);
  return { cite: String(cite), text: String(text).slice(0, 500) };
}

function asCandidates(input) {
  const list =
    input?.candidates ?? input?.files ??
    input?.remember?.candidates ?? input?.remember?.files ?? [];
  if (!Array.isArray(list)) return [];
  return list
    .map((c) => (typeof c === "string" ? { path: c } : c))
    .filter((c) => c && typeof c.path === "string")
    .map((c) => ({ path: c.path, offset: c.offset, limit: c.limit, bytes: c.bytes }));
}

function goalOf(input) {
  return (
    GOAL_OVERRIDE ||
    input?.goal ||
    input?.task?.goal ||
    input?.remember?.goal ||
    "Refine remember evidence into a tight build checkpoint"
  );
}

/**
 * Deterministic self-contained budget pick.
 * Local reimplementation (NOT an import) of the retcon src/manifest.ts
 * selectFiles rule: sorted input order, stat bytes, min(size,50000),
 * first-2-must-keep, cap 48000. Keeps the spike standalone/discardable.
 */
function selectFiles(cwd, files, maxBytes) {
  const selected = [];
  const omitted = [];
  const seen = new Set();
  let used = 0;
  for (const f of files) {
    const path = f.path;
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const full = join(cwd, path);
    if (!existsSync(full)) {
      omitted.push(path);
      continue;
    }
    let size = f.bytes;
    if (typeof size !== "number") {
      try {
        size = statSync(full).size;
      } catch {
        omitted.push(path);
        continue;
      }
    }
    const must = selected.length < 2;
    if (!must && (used + Math.min(size, 50000) > maxBytes || size > 24000)) {
      omitted.push(path);
      continue;
    }
    selected.push({ path, ...(f.offset !== undefined ? { offset: f.offset } : {}), ...(f.limit !== undefined ? { limit: f.limit } : {}) });
    used += Math.min(size, 50000);
  }
  return { selected, omitted, bytes: used };
}

function fallbackManifest({ input, leads, candidates, reason }) {
  const goal = goalOf(input);
  const { selected, omitted, bytes } = selectFiles(CWD, candidates, BUDGET);
  const verdicts = leads.slice(0, 16).map((l) => ({
    cite: l.cite,
    verdict: "ACTIVE_CONSTRAINT",
    one_line: "fallback: not verified by model; treat as active until live run",
  }));
  const fileList = selected.map((f) => f.path).join(", ") || "(none)";
  const closing = [
    `Goal: ${goal}`.slice(0, 200),
    `Files within ${BUDGET}B budget: ${fileList}`.slice(0, 200),
    `Bytes selected: ${bytes}; omitted: ${omitted.length}`.slice(0, 200),
    `Leads carried unverified: ${verdicts.length}; dropped: 0 (fallback keeps all)`.slice(0, 200),
    `Refine status: deterministic fallback (${reason}); rerun with --live for verdicts`.slice(0, 200),
  ];
  return {
    schema_version: 2,
    task: { goal, targets: selected.map((f) => f.path) },
    recommended_thinking: THINKING === "off" ? "off" : "low",
    files: selected.map((f) => f.path),
    file_ranges: selected,
    closing_anchor: { say: closing.join("\n") },
    options: { maxReadBytes: BUDGET },
    refine: {
      verdicts,
      dropped: [],
      files: selected,
      closing_anchor: closing,
      budget: { bytes, cap: BUDGET },
      model: MODEL,
      thinking: THINKING,
      refined: false,
      reason,
      omitted,
    },
  };
}

function validateLive(obj) {
  if (!obj || typeof obj !== "object" || !Array.isArray(obj.verdicts) || !Array.isArray(obj.files)) return null;
  if (!Array.isArray(obj.dropped)) return null;
  if (!Array.isArray(obj.closing_anchor) || obj.closing_anchor.length < 1 || obj.closing_anchor.length > 6) return null;
  for (const v of obj.verdicts) {
    if (!v || !VERDICTS.includes(v.verdict) || typeof v.cite !== "string") return null;
  }
  for (const f of obj.files) {
    if (!f || typeof f.path !== "string") return null;
  }
  if (obj.budget && typeof obj.budget.bytes === "number" && obj.budget.bytes > BUDGET) return null;
  return obj;
}

async function liveViaCli(prompt) {
  // mistral-vibe (vibe CLI tether) is an extension-registered provider: the
  // bare-SDK ModelRuntime in this spike cannot see it, so route through the
  // real `pi` CLI which loads user packages. Same single-Instruct contract.
  const args = [
    "-p", "--no-session", "--no-tools", "--no-skills", "--no-mcp",
    "--no-context-files", "--model", MODEL, "--thinking", THINKING,
    "--system-prompt", "Output JSON ONLY per the refine contract. No tools, no commentary.",
  ];
  // NOTE: the prompt goes via a temp FILE on stdin, not execFile `input`:
  // a Node-written stdin pipe hangs this provider stack; file-backed stdin
  // (the same shape as shell `< file`, verified working) does not.
  const tmp = join(tmpdir(), `refine-prompt-${process.pid}-${Date.now()}.txt`);
  writeFileSync(tmp, prompt);
  const fd = openSync(tmp, "r");
  const out = await new Promise((resolve, reject) => {
    const child = spawn("pi", args, { timeout: TIMEOUT_S * 1000, stdio: [fd, "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; if (stdout.length > 4 * 1024 * 1024) child.kill(); });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", (e) => { try { closeSync(fd); } catch {} try { unlinkSync(tmp); } catch {} reject(e); });
    child.on("close", (code) => {
      try { closeSync(fd); } catch {}
      try { unlinkSync(tmp); } catch {}
      if (code === 0) resolve(stdout);
      else reject(new Error(`pi CLI failed: exit ${code}${stderr ? ` | ${String(stderr).slice(0, 300)}` : ""}`));
    });
  });
  const m = out.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("live model returned no JSON object");
  const parsed = validateLive(JSON.parse(m[0]));
  if (!parsed) throw new Error("live model JSON failed refine-contract validation");
  return parsed;
}

function buildPrompt({ input, leads, candidates }) {
  const prompt =
    `You refine a deterministic remember evidence packet into a tight build checkpoint. Output JSON ONLY (no markdown, no commentary).
` +
    `Goal: ${goalOf(input)}\n` +
    `Budget bytes: ${BUDGET}\n` +
    `Leads (each has "cite" and "text"):\n${JSON.stringify(leads.slice(0, 20)).slice(0, 6000)}\n` +
    `Candidates (each has "path" and byte size):\n${JSON.stringify(candidates.slice(0, 20)).slice(0, 4000)}\n` +
    `Rules:\n` +
    `1. VERDICTS. Classify EVERY input lead as exactly one of ACTIVE_CONSTRAINT | SUPERSEDED | PRIOR_ASK | NOISE. ` +
    `ACTIVE_CONSTRAINT = still true at HEAD, worker must obey it. SUPERSEDED = a later commit/fix/decision overturned it. ` +
    `PRIOR_ASK = an earlier user request on the same feature, not a constraint. NOISE = env/harness chatter, raw dumps without a conclusion, duplicates. ` +
    `Keep 1-3 survivors max; put every other lead's cite in "dropped".\n` +
    `2. FILES. Pick the exact files list that fits the budget (default 48000 bytes). Output ONLY objects {"path": "..."} ` +
    `with optional {"limit": <lines>} or {"offset": <line>, "limit": <lines>} for range reads of giant files. Never invent file contents.\n` +
    `3. ANCHOR. "closing_anchor" must be an array of 4-6 factual strings (each max 200 chars): current state, observed baseline/test outcome, ` +
    `verified constraints, entry points. No speculation, no edit plans.\n` +
    `4. BUDGET. "budget" must be {"bytes": <sum of picked file bytes>, "cap": ${BUDGET}}.\n` +
    `Return ONLY this exact JSON shape, no extra keys:\n` +
    `{"verdicts": [{"cite": "<cite>", "verdict": "ACTIVE_CONSTRAINT", "one_line": "why it still binds, one line"}], ` +
    `"dropped": ["<cite of every SUPERSEDED|PRIOR_ASK|NOISE lead>"], ` +
    `"files": [{"path": "scripts/helper/cite.py", "limit": 120}], ` +
    `"closing_anchor": ["4-6 factual bullets"], "budget": {"bytes": 12345, "cap": ${BUDGET}}}`;
  return prompt;
}

async function liveRefine({ input, leads, candidates }) {
  if (PROVIDER === "mistral-vibe") return liveViaCli(buildPrompt({ input, leads, candidates }));
  // Same SDK shape as retcon src/curate.ts + scripts/curate.mjs:367-401.
  const mod = await import("@earendil-works/pi-coding-agent");
  const { ModelRuntime, createAgentSession, SessionManager, SettingsManager, createExtensionRuntime } = mod;
  const agentDir = join(homedir(), ".pi/agent");
  const mr = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
  });
  const model = mr.getModel(PROVIDER, MODEL_ID);
  if (!model) throw new Error(`model not available in models.json: ${MODEL}`);
  const { session } = await createAgentSession({
    cwd: CWD,
    model,
    modelRuntime: mr,
    thinkingLevel: THINKING,
    resourceLoader: (() => {
      const runtime = createExtensionRuntime();
      const sys = "Output JSON ONLY per the refine contract. No tools, no commentary.";
      return {
        getExtensions: () => ({ extensions: [], errors: [], runtime }),
        getSkills: () => ({ skills: [], diagnostics: [] }),
        getPrompts: () => ({ prompts: [], diagnostics: [] }),
        getThemes: () => ({ themes: [], diagnostics: [] }),
        getAgentsFiles: () => ({ agentsFiles: [] }),
        getSystemPrompt: () => sys,
        getSystemPromptSource: () => "spike-refine",
        getAppendSystemPrompt: () => [],
        getAppendSystemPromptSources: () => [],
        extendResources: () => {},
        reload: async () => {},
      };
    })(),
    sessionManager: SessionManager.inMemory(CWD),
    tools: [],
    customTools: [],
    settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: true } }),
  });
  const prompt = buildPrompt({ input, leads, candidates });
  try {
    const run = session.prompt(prompt);
    await Promise.race([
      run,
      new Promise((_, rej) => setTimeout(() => rej(new Error(`live call timed out after ${TIMEOUT_S}s`)), TIMEOUT_S * 1000)),
    ]);
    // prompt() resolves void; the answer lives in session.messages (assistant role).
    const msgs = session.messages ?? [];
    const textOf = (m) => {
      const c = m?.content ?? m?.text ?? "";
      if (typeof c === "string") return c;
      if (Array.isArray(c)) return c.filter((b) => b && (b.type === "text" || typeof b.text === "string")).map((b) => b.text).join("\n");
      return "";
    };
    const assistants = msgs.filter((m) => m && m.role === "assistant");
    const text = assistants.map(textOf).filter(Boolean).join("\n");
    if (!text) {
      const last = assistants[assistants.length - 1];
      const why = last?.errorMessage ? ` (${last.stopReason ?? "error"}: ${String(last.errorMessage).slice(0, 200)})` : "";
      throw new Error(`live model returned no assistant text${why}`);
    }
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("live model returned no JSON object");
    const parsed = validateLive(JSON.parse(m[0]));
    if (!parsed) throw new Error("live model JSON failed refine-contract validation");
    return parsed;
  } finally {
    try { session.dispose(); } catch { /* ignore */ }
  }
}

async function main() {
  const t0 = Date.now();
  if (process.stdin.isTTY && !GOAL_OVERRIDE) {
    console.error("run-refine: pipe remember JSON on stdin (or pass --goal <text>). See --help.");
    process.exit(2);
  }
  const raw = (await readStdin()).trim();
  if (!raw) {
    console.error("run-refine: empty stdin; expected remember JSON.");
    process.exit(2);
  }
  let input;
  try {
    input = JSON.parse(raw);
  } catch (e) {
    console.error(`run-refine: stdin is not JSON: ${e.message}`);
    process.exit(2);
  }
  const leads = asLeads(input);
  const candidates = asCandidates(input);
  let manifest;
  if (LIVE) {
    try {
      const live = await liveRefine({ input, leads, candidates });
      const goal = goalOf(input);
      const { selected, omitted, bytes } = selectFiles(CWD, live.files, BUDGET);
      const bullets = Array.isArray(live.closing_anchor) ? live.closing_anchor.slice(0, 6) : [];
      manifest = {
        schema_version: 2,
        task: { goal, targets: selected.map((f) => f.path) },
        recommended_thinking: THINKING === "off" ? "off" : "low",
        files: selected.map((f) => f.path),
        file_ranges: selected,
        closing_anchor: { say: bullets.join("\n") },
        options: { maxReadBytes: BUDGET },
        refine: {
          verdicts: live.verdicts,
          dropped: live.dropped ?? [],
          files: selected,
          closing_anchor: bullets,
          budget: { bytes, cap: BUDGET },
          model: MODEL,
          thinking: THINKING,
          refined: true,
          reason: "live single Instruct call",
          omitted,
        },
      };
    } catch (e) {
      manifest = fallbackManifest({ input, leads, candidates, reason: `live failed: ${e.message}` });
    }
  } else {
    manifest = fallbackManifest({ input, leads, candidates, reason: "dry-run (no --live)" });
  }
  const wallMs = Date.now() - t0;
  manifest.refine.wallMs = wallMs;
  const outChars = JSON.stringify(manifest).length;
  const tok_s = wallMs > 0 ? Math.round((outChars / 3.6 / (wallMs / 1000)) * 10) / 10 : 0;
  console.error(JSON.stringify({ model: MODEL, thinking: THINKING, live: manifest.refine.refined, wallMs, tok_s, bytes: manifest.refine.budget.bytes, reason: manifest.refine.reason }));
  console.log(JSON.stringify(manifest, null, 2));
}

main().catch((e) => {
  console.error(`run-refine: ${e?.message ?? e}`);
  process.exit(2);
});
