import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { compileCheckpoint } from "../src/compile.ts";
import { curateCheckpoint } from "../src/curate.ts";
import { selectFiles, type CuratedCheckpoint } from "../src/manifest.ts";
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

test("manifest: selectFiles enforces budget, deduplicates, and preserves up to 2 targets", () => {
  const { selected, omitted, bytes } = selectFiles(
    FIXTURE,
    [
      "src/discounts.js",
      "src/discounts.js",
      "src/cache.js",
      "src/nonexistent.js",
      "src/invoice.js",
    ],
    10, // tiny budget: first 2 existing files must still be kept, others omitted
  );

  assert.deepEqual(selected, ["src/discounts.js", "src/cache.js"]);
  assert.ok(omitted.includes("src/nonexistent.js"));
  assert.ok(omitted.includes("src/invoice.js"));
  assert.ok(bytes > 0);
});

test("curate: module loads and exports curateCheckpoint", () => {
  assert.equal(typeof curateCheckpoint, "function");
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

test("compile: compileCheckpoint produces valid forked Pi session with v2 fields", async () => {
  const outDir = mkTmp("retcon-compile-");
  try {
    const res = await compileCheckpoint({
      cwd: FIXTURE,
      outDir,
      checkpoint: {
        schema_version: 2,
        task: { goal: "Fix promo cache mutation", targets: ["src/discounts.js"] },
        recommended_thinking: "low",
        files: ["src/discounts.js", "src/cache.js"],
        verified_invariants: ["Never mutate cached promo objects in place"],
        verified_pitfalls: ["discount tiers clone shallowly"],
        orient_think: "Check git state and read discounts + cache.",
        closing_anchor: {
          think: "Context loaded, ready to edit.",
          say: "Context loaded.\nTask: Fix promo cache mutation",
        },
      },
    });

    assert.ok(existsSync(res.fork));
    assert.ok(existsSync(res.source));
    assert.equal(res.thinking, "low");
    assert.deepEqual(res.files, ["src/discounts.js", "src/cache.js"]);
    assert.equal(typeof res.gitRepo, "boolean");

    const msgs = loadPiMessages(res.fork);
    assert.ok(msgs.length >= 4);
    assert.equal(msgs[0].role, "user");
    const userText = msgs[0].content.find((c: Msg) => c.type === "text").text;
    assert.match(userText, /Hard constraints:\n- Never mutate cached promo objects in place/);
    assert.match(userText, /Verified notes:\n- discount tiers clone shallowly/);
    assert.equal(msgs[msgs.length - 1].role, "assistant");
    assert.match(msgs[msgs.length - 1].content.find((c: Msg) => c.type === "text").text, /Context loaded\./);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("compile: thinking === 'off' omits all thinking blocks", async () => {
  const outDir = mkTmp("retcon-off-");
  try {
    const res = await compileCheckpoint({
      cwd: FIXTURE,
      outDir,
      checkpoint: {
        schema_version: 2,
        task: { goal: "Fix promo cache mutation" },
        recommended_thinking: "off",
        files: ["src/discounts.js"],
        orient_think: "Should be omitted",
        closing_anchor: {
          think: "Should also be omitted",
          say: "Ready.",
        },
      },
    });

    assert.equal(res.thinking, "off");
    const msgs = loadPiMessages(res.fork);
    const thinkingBlocks = msgs
      .filter((m) => m.role === "assistant")
      .flatMap((m) => m.content.filter((c: Msg) => c.type === "thinking"));
    assert.equal(thinkingBlocks.length, 0);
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

    const checkpoint: CuratedCheckpoint = {
      schema_version: 2,
      task: { goal: "Stdin goal" },
      recommended_thinking: "low",
      files: ["src/cache.js"],
      closing_anchor: { say: "Context loaded." },
    };
    const stdinJson = execFileSync(BIN, ["compile", "--cwd", FIXTURE, "--out-dir", out2, "--json"], {
      input: JSON.stringify(checkpoint),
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
