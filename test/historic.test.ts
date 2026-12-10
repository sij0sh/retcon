import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  compileHistoricSlice,
  compileHistoricSliceSet,
  gitSnapshotRunner,
  historicPrompt,
  loadPiContextAt,
  loadPiMessages,
  piAncestryComplete,
  prepareTail,
  validateHistoricSliceSet,
  type HistoricSlice,
  type HistoricSliceSet,
  type Msg,
} from "../src/index.ts";

const ROOT = resolve(import.meta.dirname, "..");
const SCHEMAS = join(ROOT, "schemas");
const FIXTURES = join(SCHEMAS, "fixtures", "historic");
const load = (f: string) => JSON.parse(readFileSync(join(FIXTURES, f), "utf8"));
const tmp = (p = "retcon-hist-") => mkdtempSync(join(tmpdir(), p));
const text = (m: Msg) => (m.content ?? []).map((c: Msg) => c.text ?? c.thinking ?? "").join("");

/** Repo with app.py committed as `return 1`, then changed live (uncommitted) to `return LIVE`. */
function repo() {
  const dir = tmp("retcon-hist-repo-");
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  writeFileSync(join(dir, "app.py"), "def run():\n    return 1\n");
  git("add", "app.py");
  git("commit", "-qm", "init");
  const sha = git("rev-parse", "HEAD");
  writeFileSync(join(dir, "app.py"), "def run():\n    return LIVE\n");
  return { dir, sha };
}

let ts = Date.parse("2026-11-20T10:00:00Z");
const at = () => {
  ts += 1000;
  return new Date(ts).toISOString();
};
const entry = (id: string, parentId: string | null, message: Msg) => ({ type: "message", id, parentId, timestamp: at(), message });
const u = (id: string, p: string | null, t: string) => entry(id, p, { role: "user", content: [{ type: "text", text: t }] });
const a = (id: string, p: string, t: string) => entry(id, p, { role: "assistant", content: [{ type: "text", text: t }], stopReason: "stop" });
const call = (id: string, p: string, name: string, args: Msg, result: string, isError = false) => [
  entry(id, p, { role: "assistant", content: [{ type: "toolCall", id: `${id}c`, name, arguments: args }], stopReason: "toolUse" }),
  entry(`${id}r`, id, { role: "toolResult", toolCallId: `${id}c`, toolName: name, content: [{ type: "text", text: result }], isError }),
];

/**
 * root: u1 → a1 → compaction c1 (keeps a1) → u2 → bash fail → bash ok → a2 (leaf A)
 *                                       \→ u3 "abandoned branch" → a3 (leaf B)
 */
function piSession(): string {
  const file = join(tmp(), "s1.jsonl");
  const lines = [
    { type: "session", version: 3, id: "s1", timestamp: at(), cwd: "/x" },
    u("u1", null, "first request: investigate widget"),
    a("a1", "u1", "widget uses an init lock"),
    { type: "compaction", id: "c1", parentId: "a1", timestamp: at(), summary: "SUMMARY: init lock found", firstKeptEntryId: "a1", tokensBefore: 900 },
    u("u2", "c1", "fix the widget deadlock"),
    ...call("t1", "u2", "bash", { command: "pytest" }, "DeadlockError: init lock held", true),
    ...call("t2", "t1r", "bash", { command: "pytest" }, "1 passed"),
    a("a2", "t2r", "Fixed: run() no longer waits on the init lock."),
    u("u3", "c1", "abandoned branch"),
    a("a3", "u3", "abandoned answer"),
  ];
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}

function slice(over: Partial<HistoricSlice> = {}): HistoricSlice {
  return { ...load("valid-full.json").slices[0], ...over };
}

test("historic: golden fixtures — valid-* pass, invalid-* fail", () => {
  const files = readdirSync(FIXTURES);
  assert.ok(files.some((f) => f.startsWith("valid-")) && files.some((f) => f.startsWith("invalid-")));
  for (const f of files) {
    if (f.startsWith("valid-")) assert.doesNotThrow(() => validateHistoricSliceSet(load(f)), f);
    else assert.throws(() => validateHistoricSliceSet(load(f)), /Invalid HistoricSliceSet/, f);
  }
  assert.throws(() => validateHistoricSliceSet(load("invalid-missing-slice-id.json")), /slice_id: required/);
  assert.throws(() => validateHistoricSliceSet({}), /slices: required/);
});

test("historic: tolerant reader — minimal payload and unknown producer fields both accepted", () => {
  assert.doesNotThrow(() => validateHistoricSliceSet({ slices: [{ slice_id: "s1", summary: "..." }] }));
  const full = load("valid-full.json");
  const extra = {
    ...full,
    schema_version: 9,
    gate: { ...full.gate, ml_backend: "brand-new-backend", new_metric: 1 },
    slices: [{ ...full.slices[0], relevance: { anything: true }, novel_field: [1, 2] }],
  };
  assert.doesNotThrow(() => validateHistoricSliceSet(extra));
  // Fields retcon reads are still type-checked when present.
  assert.throws(() => validateHistoricSliceSet({ slices: [{ slice_id: "s1", files_at_x: "app.py" }] }), /files_at_x: expected string\[\]/);
  assert.throws(() => validateHistoricSliceSet({ slices: [{ slice_id: "s1", passages: [{ score: 1 }] }] }), /passages\[0\]\.text: required/);
  const schema = JSON.parse(readFileSync(join(SCHEMAS, "historic-slice-set.json"), "utf8"));
  assert.deepEqual(schema.required, ["slices"]);
  assert.deepEqual(schema.$defs.slice.required, ["slice_id"]);
  assert.equal(schema.additionalProperties, true);
  assert.deepEqual(schema.$defs.slice.properties.end_kind.enum, ["compaction", "clean_stop", "tool_turn_end", "aborted"]);
});

test("historic: bare slice compiles synthetic with defaults (summary as transcript, no reads)", async () => {
  const { dir } = repo();
  const out = await compileHistoricSliceSet(load("valid-bare.json"), { cwd: dir, target: { harness: "messages" }, format: "jsonl" });
  assert.equal(out.noneFound, false);
  assert.deepEqual(out.query, { goal: null });
  const r = out.results[0];
  assert.equal(r.mode, "synthetic");
  assert.equal(r.endKind, "clean_stop");
  assert.deepEqual(r.asOf, { sha: null, basis: "unavailable" });
  assert.equal(r.warnings.length, 0);
  assert.match(r.jsonl!, /condensed transcript[\s\S]*fix the widget deadlock/);
});

test("historic: gitSnapshotRunner reads as of sha / snapshot, never live disk; bash is git-at-sha only", async () => {
  const { dir, sha } = repo();
  const r = gitSnapshotRunner({ cwd: dir, sha });
  const read = await r.execute({ tool: "read", args: { path: "app.py" } }, "x");
  assert.equal(read.isError, false);
  assert.match(text({ content: read.content }), /return 1/);
  const snap = await gitSnapshotRunner({ cwd: dir, sha, snapshots: { "app.py": "SNAP\n" } }).execute({ tool: "read", args: { path: "app.py" } }, "x");
  assert.match(text({ content: snap.content }), /^SNAP/);
  const window = await gitSnapshotRunner({ cwd: dir, sha, snapshots: { "a.txt": "1\n2\n3\n4\n" } }).execute({ tool: "read", args: { path: "a.txt", offset: 2, limit: 1 } }, "x");
  assert.match(text({ content: window.content }), /^2\n\n\[\d+ more lines in file\. Use offset=3 to continue\.\]$/, "Pi's own read formatting");
  assert.equal((await r.execute({ tool: "read", args: { path: "../etc/passwd" } }, "x")).isError, true);
  assert.equal((await r.execute({ tool: "read", args: { path: "missing.py" } }, "x")).isError, true);
  const log = await r.execute({ tool: "bash", args: { command: `git log -n 5 --oneline ${sha}` } }, "x");
  assert.match(text({ content: log.content }), /init/);
  for (const command of ["cat app.py", "git status", `git log --output=/tmp/x ${sha}`, `git log ${sha}; rm -rf /`, "git log HEAD"]) {
    assert.equal((await r.execute({ tool: "bash", args: { command } }, "x")).isError, true, command);
  }
});

test("historic: loadPiContextAt follows the leaf's branch and Pi's compaction view", () => {
  const file = piSession();
  const ctx = loadPiContextAt(file, "a2");
  const texts = ctx.map(text);
  assert.match(texts[0], /compacted into the following summary:[\s\S]*SUMMARY: init lock found/);
  assert.ok(texts.includes("widget uses an init lock"), "kept entry after summary");
  assert.ok(!texts.includes("first request: investigate widget"), "summarized entry dropped");
  assert.ok(!texts.some((t) => /abandoned/.test(t)), "sibling branch excluded");
  assert.deepEqual(loadPiContextAt(file, "a3").map(text).slice(-2), ["abandoned branch", "abandoned answer"]);
  assert.throws(() => loadPiContextAt(file, "nope"), /not found/);
});

test("prune: loadPiMessages walks only the active leaf's branch (no abandoned /tree siblings)", () => {
  const texts = loadPiMessages(piSession()).map(text);
  assert.deepEqual(texts.slice(-2), ["abandoned branch", "abandoned answer"]);
  assert.ok(!texts.some((t) => /DeadlockError|init lock\./.test(t)), "sibling branch excluded");
});

test("historic: prepareTail 'historic' keeps errored retries; 'live' drops them; closingText closes toolResult ends", () => {
  const ctx = loadPiContextAt(piSession(), "a2");
  const errs = (ms: Msg[]) => ms.filter((m) => m.role === "toolResult" && m.isError).length;
  assert.equal(errs(prepareTail(ctx, { dialect: "plaintext_inject", prune: "historic" }).messages), 1);
  assert.equal(errs(prepareTail(ctx, { dialect: "plaintext_inject" }).messages), 0);
  const cut = prepareTail(ctx.slice(0, -1), { dialect: "none", prune: "historic", closingText: "STATE LOADED" }).messages;
  assert.equal(text(cut.at(-1)!), "STATE LOADED");
});

test("historic: native eligibility inferred from in-file ancestry (missing entry / dangling parent → synthetic)", async () => {
  const good = piSession();
  assert.equal(piAncestryComplete(good, "a2"), true);
  assert.equal(piAncestryComplete(good, "zz"), false);
  const broken = join(tmp(), "broken.jsonl");
  writeFileSync(broken, readFileSync(good, "utf8").split("\n").filter((l) => !l.includes('"id":"u1"')).join("\n"));
  assert.equal(piAncestryComplete(broken, "a2"), false);
  for (const [file, end] of [[broken, "a2"], [good, "zz"]] as const) {
    const res = await compileHistoricSlice({ cwd: tmp(), slice: slice({ recording_file: file, end_entry_id: end }), target: { harness: "messages" }, format: "jsonl" });
    assert.equal(res.mode, "synthetic");
    assert.equal(res.recordedMessages, 0);
    assert.ok(res.warnings.some((w) => /incomplete ancestry/.test(w)));
  }
  await assert.rejects(
    compileHistoricSlice({ cwd: tmp(), slice: slice({ recording_file: broken, end_entry_id: "a2" }), mode: "native" }),
    /ancestry incomplete/,
  );
});

test("historic: native compile = Pi context at end_entry_id, ends on assistant stop", async () => {
  const { dir, sha } = repo();
  const file = piSession();
  const res = await compileHistoricSlice({
    cwd: dir,
    slice: slice({ recording_file: file, end_entry_id: "a2", as_of: { sha, basis: "witnessed_commit", dirty_paths: [] } }),
    target: { harness: "messages" },
    format: "jsonl",
  });
  assert.equal(res.mode, "native");
  const msgs = res.jsonl!.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(msgs.at(-1).role, "assistant");
  assert.match(msgs.at(-1).content, /init lock/);
  assert.ok(msgs.some((m) => m.role === "tool" && /DeadlockError/.test(m.content)), "failed attempt kept as evidence");
  assert.ok(!msgs.some((m) => /abandoned|LIVE/.test(JSON.stringify(m))));
  assert.equal(res.files.length, 0);
});

test("historic: synthetic compile — frozen reads, card skeleton, Pi span, unsnapshotted dirty paths flagged", async () => {
  const { dir, sha } = repo();
  const asOf = { sha, basis: "witnessed_commit" as const, dirty_paths: ["app.py"] };
  // Non-Pi harness: no recording to splice; card skeleton is the only conversation evidence.
  const cc = await compileHistoricSlice({
    cwd: dir,
    slice: slice({ harness: "claude-code", native_branch_eligible: false, as_of: asOf, file_snapshots: undefined }),
    goal: "widget deadlock",
    target: { harness: "messages" },
    format: "jsonl",
  });
  assert.equal(cc.mode, "synthetic");
  const msgs = cc.jsonl!.trim().split("\n").map((l) => JSON.parse(l));
  assert.match(msgs[0].content, /Topic: widget deadlock[\s\S]*Recorded session \(condensed transcript\):\nUSER: fix the widget deadlock/);
  assert.ok(msgs.some((m) => m.role === "tool" && /return 1/.test(m.content)), "read as of sha");
  assert.ok(!JSON.stringify(msgs).includes("LIVE"), "never live disk");
  assert.match(msgs.at(-1).content, /Uncommitted at that point, shown as of the commit instead: app\.py/);
  assert.ok(cc.warnings.some((w) => /no file_snapshots entry/.test(w)));
  assert.deepEqual(cc.files, ["app.py"]);

  // With the snapshot the dirty file reads exactly as at X, and no warning.
  const snap = await compileHistoricSlice({
    cwd: dir,
    slice: slice({ harness: "claude-code", native_branch_eligible: false, as_of: asOf, file_snapshots: { "app.py": "AT_X\n" } }),
    target: { harness: "messages" },
    format: "jsonl",
  });
  assert.ok(snap.jsonl!.includes("AT_X"));
  assert.equal(snap.warnings.length, 0);

  // Non-Pi harness with passages fallback (no --cards): renders passages without missing-conversation warning.
  const passRes = await compileHistoricSlice({
    cwd: dir,
    slice: slice({
      harness: "claude-code",
      native_branch_eligible: false,
      card: undefined,
      as_of: { ...asOf, dirty_paths: [] },
    }),
    goal: "widget deadlock",
    target: { harness: "messages" },
    format: "jsonl",
  });
  const passMsgs = passRes.jsonl!.trim().split("\n").map((l) => JSON.parse(l));
  assert.match(passMsgs[0].content, /Recorded session \(relevant excerpts\):\n\[intent\] USER: fix the widget deadlock/);
  assert.equal(passRes.warnings.length, 0);

  // Pi slice over the token cap: synthetic prefix + recorded span spliced after it.
  const pi = await compileHistoricSlice({
    cwd: dir,
    slice: slice({ recording_file: piSession(), end_entry_id: "a2", native_branch_eligible: false, card: undefined, passages: undefined, as_of: { ...asOf, dirty_paths: [] } }),
    target: { harness: "messages" },
    format: "jsonl",
  });
  const pm = pi.jsonl!.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(pi.mode, "synthetic");
  assert.ok(pi.recordedMessages > 0);
  assert.match(pm.at(-1).content, /no longer waits on the init lock/);
  await assert.rejects(compileHistoricSlice({ cwd: dir, slice: slice({ harness: "claude-code" }), mode: "native" }), /not native-eligible/);
});

test("historic: set — none_found compiles nothing; slices compiled oldest first; prompt separates evidence", async () => {
  const { dir, sha } = repo();
  const none = await compileHistoricSliceSet(load("valid-minimal.json"), { cwd: dir });
  assert.equal(none.noneFound, true);
  assert.equal(none.results.length, 0);

  const base = slice({ harness: "claude-code", native_branch_eligible: false, as_of: { sha, basis: "witnessed_commit", dirty_paths: [] } });
  const set: HistoricSliceSet = {
    ...load("valid-full.json"),
    slices: [
      { ...base, slice_id: "slice:bbbbbbbbbbbb", end_timestamp: "2026-11-21T00:00:00Z" },
      { ...base, slice_id: "slice:aaaaaaaaaaaa", end_timestamp: "2026-11-20T00:00:00Z" },
    ],
  };
  const out = await compileHistoricSliceSet(set, { cwd: dir, target: { harness: "messages" }, format: "jsonl" });
  assert.deepEqual(out.results.map((r) => r.sliceId), ["slice:aaaaaaaaaaaa", "slice:bbbbbbbbbbbb"]);
  assert.match(historicPrompt(base, "why?"), /explicitly[\s\S]*Do not invent rationale[\s\S]*Question: why\?/);
});

test("cli: historic --stdout streams one JSON line per slice with prompt", () => {
  const { dir, sha } = repo();
  const file = join(tmp(), "set.json");
  const set = load("valid-full.json");
  set.slices[0] = { ...set.slices[0], harness: "claude-code", native_branch_eligible: false, as_of: { ...set.slices[0].as_of, sha } };
  writeFileSync(file, JSON.stringify(set));
  const out = execFileSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", join(ROOT, "src", "cli.ts"), "historic", "--cwd", dir, "--slices", file, "--harness", "messages", "--stdout"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const lines = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].sliceId, "slice:0123456789ab");
  assert.match(lines[0].prompt, /Question: widget deadlock/);
  assert.ok(lines[0].jsonl.includes("def run"));
});
