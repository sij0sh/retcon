import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { renderTurn1 } from "../src/ir.ts";
import type { CuratedCheckpoint } from "../src/manifest.ts";
import { loadPiMessages } from "../src/pi-loader.ts";
import {
  dropPairs,
  errorRetryIds,
  pairs,
  supersededIds,
  uncitedIds,
  type Msg,
} from "../src/prune.ts";
import { compileSession } from "../src/session.ts";
import { refreshReads } from "../src/splice.ts";
import { FIXTURE, tmpDir, withTempDir } from "./helpers.ts";

const ROOT = resolve(import.meta.dirname, "..");
const BIN = join(ROOT, "bin", "retcon");

const forkOf = (r: { fork?: string }): string => {
  assert.ok(r.fork, "expected a fork path");
  return r.fork;
};

function mkTmp(prefix = "retcon-test-"): string {
  return tmpDir(prefix);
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

test("prune: supersededIds drops earlier reads but never edit/write pairs; errorRetryIds and uncitedIds", () => {
  {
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
  }
  {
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
  }
});

test("refreshReads: default Pi runner re-reads stale toolResult content from live disk", async () => {
  await withTempDir("retcon-refresh-", async (tmp) => {
    mkdirSync(join(tmp, "src"), { recursive: true });
    writeFileSync(join(tmp, "src", "cache.js"), "REAL_CACHE_LINE\nsecond line\n");
    const msgs: Msg[] = makeCall("r1", "read", { path: "src/cache.js" }, false, "STALE_CONTENT");
    const { messages, changed } = await refreshReads(msgs, { cwd: tmp });
    assert.deepEqual(changed, ["src/cache.js"]);
    const resultMsg = messages.find((m) => m.role === "toolResult");
    assert.ok(resultMsg?.content[0].text.includes("REAL_CACHE_LINE"));
  });
});

test("compile: compileSession produces valid forked Pi session with v2 fields", async () => {
  const outDir = mkTmp("retcon-compile-");
  try {
    const res = await compileSession({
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

    assert.ok(existsSync(forkOf(res)));
    assert.ok(res.source && existsSync(res.source));
    assert.equal(res.thinking, "low");
    assert.deepEqual(res.files, ["src/discounts.js", "src/cache.js"]);
    assert.equal(typeof res.gitRepo, "boolean");

    const msgs = loadPiMessages(forkOf(res));
    assert.ok(msgs.length >= 4);
    assert.equal(msgs[0].role, "user");
    const userText = msgs[0].content.find((c: Msg) => c.type === "text").text;
    assert.match(userText, /Verified invariants:\n- Never mutate cached promo objects in place/);
    assert.match(userText, /Verified notes:\n- discount tiers clone shallowly/);
    assert.equal(msgs[msgs.length - 1].role, "assistant");
    assert.match(msgs[msgs.length - 1].content.find((c: Msg) => c.type === "text").text, /Context loaded\./);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("cli: prune --refresh via BIN updates a compiled session", async () => {
  const srcDir = mkTmp("retcon-cli-src-");
  const out3 = mkTmp("retcon-cli-prune-");
  try {
    const compiled = await compileSession({
      cwd: FIXTURE,
      outDir: srcDir,
      checkpoint: {
        schema_version: 2,
        task: { goal: "Stdin goal" },
        recommended_thinking: "low",
        files: ["src/cache.js"],
        closing_anchor: { say: "Context loaded." },
      },
    });
    const pruneJson = execFileSync(
      BIN,
      ["prune", forkOf(compiled), "--cwd", FIXTURE, "--out-dir", out3, "--refresh", "--json"],
      { encoding: "utf8" },
    );
    const parsedPrune = JSON.parse(pruneJson);
    assert.ok(existsSync(parsedPrune.fork));
    assert.equal(typeof parsedPrune.tokensBefore, "number");
    assert.equal(typeof parsedPrune.tokensAfter, "number");
  } finally {
    rmSync(srcDir, { recursive: true, force: true });
    rmSync(out3, { recursive: true, force: true });
  }
});

const firstUserText = (fork: string): string =>
  loadPiMessages(fork)[0].content.find((c: Msg) => c.type === "text").text;

const PLAIN_BASE: CuratedCheckpoint = {
  schema_version: 2,
  task: { goal: "Fix promo cache mutation" },
  recommended_thinking: "low",
  files: ["src/discounts.js", "src/cache.js"],
  verified_invariants: ["Never mutate cached promo objects in place"],
  verified_pitfalls: ["discount tiers clone shallowly"],
  closing_anchor: { say: "Ready." },
};

test("compile: write_paths adds a Turn-1 Write scope line; payload hash independent of Turn 1", async () => {
  const plainDir = mkTmp("retcon-plain-");
  const scopedDir = mkTmp("retcon-scoped-");
  try {
    const plain = await compileSession({ cwd: FIXTURE, outDir: plainDir, checkpoint: PLAIN_BASE });
    const scoped = await compileSession({
      cwd: FIXTURE,
      outDir: scopedDir,
      checkpoint: { ...PLAIN_BASE, task: { ...PLAIN_BASE.task, write_paths: ["src/", "test/"] } },
    });
    const plainText = firstUserText(forkOf(plain));
    const scopedText = firstUserText(forkOf(scoped));
    assert.doesNotMatch(plainText, /Write scope/);
    assert.equal(
      scopedText,
      plainText.replace("Fix promo cache mutation", "Fix promo cache mutation\n\nWrite scope: restrict edits to src/, test/."),
    );
    assert.equal(scoped.payloadSha256, plain.payloadSha256);
    assert.notEqual(scoped.turn1Sha256, plain.turn1Sha256);
    assert.equal(scoped.turn1Sha256, createHash("sha256").update(scopedText).digest("hex"));
    assert.equal(scoped.turn1Chars, scopedText.length);
  } finally {
    rmSync(plainDir, { recursive: true, force: true });
    rmSync(scopedDir, { recursive: true, force: true });
  }
});

test("compile: rendered Turn 1 exposes no harness seams", () => {
  const seams = /retcon|checkpoint|benchmark|bench|eval|hidden test|synthetic|harness/i;
  const text = renderTurn1({ ...PLAIN_BASE, task: { ...PLAIN_BASE.task, write_paths: ["src/"] } });
  assert.ok(text.length > 0);
  assert.doesNotMatch(text, seams);
});
