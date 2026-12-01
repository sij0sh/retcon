import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { compileCheckpoint } from "../src/compile.ts";
import {
  narrowManifest,
  renderCites,
  renderShow,
  selectFiles,
  type CheckpointManifest,
} from "../src/manifest.ts";
import {
  dropPairs,
  errorRetryIds,
  loadPiMessages,
  pairs,
  refreshReads,
  supersededIds,
  uncitedIds,
  type Msg,
} from "../src/prune.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURE = join(ROOT, "fixture", "base");
const BIN = join(ROOT, "bin", "retcon");

function mkTmp(prefix = "retcon-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeCall(id: string, name: string, args: Record<string, unknown>, isError = false, text = "ok"): Msg[] {
  return [
    {
      role: "assistant",
      content: [{ type: "toolCall", id, name, arguments: args }],
      stopReason: "toolUse",
    },
    {
      role: "toolResult",
      toolCallId: id,
      toolName: name,
      content: [{ type: "text", text }],
      isError,
    },
  ];
}

test("manifest: narrowManifest filters short/env failures and sorts by kind", () => {
  const now = Date.now();
  const m: CheckpointManifest = {
    schema_version: 1,
    task: { goal: "Fix cache" },
    files: [],
    cites: [
      {
        id: "C1",
        kind: "failure",
        ref: "r1",
        ts: now,
        score: 10,
        text: "ENOENT: no such file or directory when running npm test in container",
        evidence: "tool",
        paths: [],
      },
      {
        id: "C2",
        kind: "pitfall",
        ref: "r2",
        ts: now - 1000,
        score: 1,
        text: "too short",
        evidence: "assistant",
        paths: [],
      },
      {
        id: "C3",
        kind: "prior_work",
        ref: "abcdef1234567890",
        ts: now - 72 * 3600e3,
        score: 2,
        text: "Refactored discount calculation pipeline to separate tax and promo logic cleanly",
        evidence: "git",
        paths: ["src/discounts.js"],
      },
      {
        id: "C4",
        kind: "invariant",
        ref: "r4",
        ts: now - 1000,
        score: 1,
        text: "Never mutate the shared promo cache object returned by getPromo() in place",
        evidence: "human",
        paths: ["src/cache.js"],
      },
    ],
  };

  const narrowed = narrowManifest(m, 6);
  assert.equal(narrowed.cites?.length, 2);
  assert.equal(narrowed.cites?.[0].id, "C4");
  assert.equal(narrowed.cites?.[1].id, "C3");
});

test("manifest: selectFiles enforces budget, deduplicates, and preserves up to 2 targets", () => {
  const { selected, omitted, bytes } = selectFiles(
    FIXTURE,
    [
      { path: "src/discounts.js", reason: "target" },
      { path: "src/discounts.js", reason: "target" },
      { path: "src/cache.js", reason: "target" },
      { path: "src/nonexistent.js", reason: "dependency" },
      { path: "src/invoice.js", reason: "dependency" },
    ],
    10, // tiny budget: 2 targets must still be kept, dependency omitted
  );

  assert.deepEqual(
    selected.map((f) => f.path),
    ["src/discounts.js", "src/cache.js"],
  );
  assert.ok(omitted.includes("src/nonexistent.js"));
  assert.ok(omitted.includes("src/invoice.js"));
  assert.ok(bytes > 0);
});

test("manifest: renderCites and renderShow format leads and contexts", () => {
  const m: CheckpointManifest = {
    schema_version: 1,
    task: { goal: "Test" },
    files: [],
    cites: [
      {
        id: "C1",
        kind: "invariant",
        ref: "sess-1#4",
        ts: Date.UTC(2026, 10, 15),
        text: "Always clone promo objects before applying tier overrides in discounts",
        evidence: "human",
        paths: ["src/discounts.js"],
        context: "human: Always clone promo objects\nassistant: Understood.",
      },
    ],
  };

  const citesTxt = renderCites(m);
  assert.match(citesTxt, /## invariant/);
  assert.match(citesTxt, /C1 \[human 2026-11-15 sess-1#4\]/);
  assert.equal(renderShow(m, "C1"), "human: Always clone promo objects\nassistant: Understood.");
  assert.equal(renderShow(m, "missing"), "unknown cite missing");
});

test("prune: supersededIds drops earlier reads but never drops edit/write pairs", () => {
  const msgs: Msg[] = [
    { role: "user", content: [{ type: "text", text: "Fix discounts" }] },
    ...makeCall("r1", "read", { path: "./src/discounts.js" }),
    ...makeCall("e1", "edit", { path: "src/discounts.js", oldText: "a", newText: "b" }),
    ...makeCall("w1", "write", { path: "src/new.js", content: "hi" }),
    ...makeCall("r2", "read", { path: "src/discounts.js" }),
  ];

  const drop = supersededIds(msgs);
  assert.deepEqual([...drop], ["r1"]);
  assert.ok(!drop.has("e1"));
  assert.ok(!drop.has("w1"));

  const pruned = dropPairs(msgs, drop);
  const remaining = pairs(pruned).map((p) => p.id);
  assert.deepEqual(remaining, ["e1", "w1", "r2"]);
});

test("prune: errorRetryIds and uncitedIds", () => {
  const msgs: Msg[] = [
    ...makeCall("err_read", "read", { path: "src/typo.js" }, true, "ENOENT"),
    ...makeCall("ok_read", "read", { path: "src/typo.js" }, false, "contents"),
    ...makeCall("err_bash", "bash", { command: "npm test" }, true, "failed"),
    ...makeCall("ok_bash", "bash", { command: "npm test" }, false, "passed"),
    ...makeCall("other_read", "read", { path: "src/other.js" }, false, "other"),
  ];

  const retries = errorRetryIds(msgs);
  assert.ok(retries.has("err_read"));
  assert.ok(retries.has("err_bash"));
  assert.ok(!retries.has("ok_read"));

  const uncited = uncitedIds(msgs, ["src/typo.js"]);
  assert.ok(uncited.has("other_read"));
  assert.ok(!uncited.has("ok_read"));
});

test("prune: refreshReads updates stale toolResult content from live disk", async () => {
  const tmp = mkTmp("retcon-refresh-");
  try {
    cpSync(FIXTURE, tmp, { recursive: true });
    const msgs: Msg[] = makeCall("r1", "read", { path: "src/cache.js" }, false, "STALE_CONTENT");
    const { messages, changed } = await refreshReads(tmp, msgs);
    assert.deepEqual(changed, ["src/cache.js"]);
    const resultMsg = messages.find((m) => m.role === "toolResult");
    const realContent = readFileSync(join(tmp, "src/cache.js"), "utf8");
    assert.ok(resultMsg.content[0].text.includes(realContent.trim().split("\n")[0]));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("compile: compileCheckpoint without cites produces valid forked Pi session", async () => {
  const outDir = mkTmp("retcon-compile-");
  try {
    const res = await compileCheckpoint({
      cwd: FIXTURE,
      outDir,
      manifest: {
        schema_version: 1,
        task: { goal: "Fix promo cache mutation", targets: ["src/discounts.js"] },
        files: [
          { path: "src/discounts.js", reason: "target" },
          { path: "src/cache.js", reason: "dependency" },
        ],
      },
    });

    assert.ok(existsSync(res.fork));
    assert.ok(existsSync(res.source));
    assert.equal(res.bakedDir, undefined);
    assert.deepEqual(res.files, ["src/discounts.js", "src/cache.js"]);
    assert.equal(typeof res.gitRepo, "boolean");

    const msgs = loadPiMessages(res.fork);
    assert.ok(msgs.length >= 4);
    assert.equal(msgs[0].role, "user");
    assert.equal(msgs[msgs.length - 1].role, "assistant");
    assert.match(msgs[msgs.length - 1].content.find((c: Msg) => c.type === "text").text, /Context loaded\./);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("compile: compileCheckpoint with cites bakes shim and executes retcon cites/show", async () => {
  const outDir = mkTmp("retcon-cites-");
  try {
    const res = await compileCheckpoint({
      cwd: FIXTURE,
      outDir,
      manifest: {
        schema_version: 1,
        task: { goal: "Fix promo cache mutation", targets: ["src/discounts.js"] },
        files: [{ path: "src/discounts.js", reason: "target" }],
        cites: [
          {
            id: "C1",
            kind: "invariant",
            ref: "sess-1#2",
            ts: Date.now() - 3600e3,
            text: "Never mutate cached promo objects returned by cache.get in place",
            evidence: "human",
            paths: ["src/cache.js", "src/discounts.js"],
            context: "human: Never mutate cached promo objects.\nassistant: Will clone before returning.",
          },
        ],
      },
    });

    assert.ok(res.bakedDir);
    assert.ok(existsSync(join(res.bakedDir!, "bin", "retcon")));
    const msgs = loadPiMessages(res.fork);
    const toolResults = msgs.filter((m) => m.role === "toolResult");
    const citesResult = toolResults.find((m) =>
      m.content.some((c: Msg) => String(c.text).includes("Never mutate cached promo objects")),
    );
    assert.ok(citesResult, "expected real bash execution of baked `retcon cites` / `retcon show`");
    assert.equal(citesResult.isError, false);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("cli: compile via flags, compile via stdin, and prune --refresh", () => {
  const out1 = mkTmp("retcon-cli-1-");
  const out2 = mkTmp("retcon-cli-2-");
  const out3 = mkTmp("retcon-cli-3-");
  try {
    const flagJson = execFileSync(
      BIN,
      [
        "compile",
        "--cwd",
        FIXTURE,
        "--goal",
        "Fix promo cache mutation",
        "--files",
        "src/discounts.js,src/cache.js",
        "--out-dir",
        out1,
        "--json",
      ],
      { encoding: "utf8" },
    );
    const parsed1 = JSON.parse(flagJson);
    assert.ok(existsSync(parsed1.fork));

    const manifest: CheckpointManifest = {
      schema_version: 1,
      task: { goal: "Stdin goal" },
      files: [{ path: "src/cache.js", reason: "target" }],
    };
    const stdinJson = execFileSync(BIN, ["compile", "--cwd", FIXTURE, "--out-dir", out2, "--json"], {
      input: JSON.stringify(manifest),
      encoding: "utf8",
    });
    const parsed2 = JSON.parse(stdinJson);
    assert.ok(existsSync(parsed2.fork));

    // Prune with --refresh on the compiled session
    const pruneJson = execFileSync(
      BIN,
      ["prune", parsed1.fork, "--cwd", FIXTURE, "--out-dir", out3, "--refresh", "--json"],
      { encoding: "utf8" },
    );
    const parsedPrune = JSON.parse(pruneJson);
    assert.ok(existsSync(parsedPrune.fork));
    assert.equal(typeof parsedPrune.tokensBefore, "number");
    assert.equal(typeof parsedPrune.tokensAfter, "number");
  } finally {
    rmSync(out1, { recursive: true, force: true });
    rmSync(out2, { recursive: true, force: true });
    rmSync(out3, { recursive: true, force: true });
  }
});
