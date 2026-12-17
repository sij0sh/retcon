import { SessionManager } from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test from "node:test";
import {
  apiFor,
  compileHistoricSlice,
  compileSession,
  createRetconServer,
  inferApiFor,
  resolveDialect,
  signatureIntegrity,
  type Msg,
  type RetconPlugin,
} from "../src/index.ts";
import { defaultCallId } from "../src/executor.ts";
import { DIALECTS, isPlaintextApi, isSignedApi } from "../src/dialects/index.ts";
import { minimalCheckpoint, piMessages, withEnv, withTempDir } from "./helpers.ts";

const makeResponsesTail = (opts: { omitApi?: boolean } = {}): Msg[] => {
  const base = Date.now() - 60_000;
  return [
    { role: "user", content: [{ type: "text", text: "Inspect a.ts" }], timestamp: base },
    {
      role: "assistant",
      ...(opts.omitApi ? {} : { api: "openai-responses" }),
      provider: "meta",
      model: "muse-ember-1.1",
      content: [
        {
          type: "thinking",
          thinking: "Need to verify the handler.",
          thinkingSignature: JSON.stringify({ encrypted_content: "opaque-blob" }),
        },
        { type: "text", text: "Checked a.ts and ready to proceed." },
      ],
      usage: {
        input: 100,
        output: 40,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 140,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: base + 1000,
    },
  ];
};

const parseEmittedMessages = piMessages;

test("api & dialect resolution: fail-closed signed apis, apiFor heuristic, aliases, signatureIntegrity", () => {
  {
    assert.equal(isPlaintextApi("openai-completions"), true);
    assert.equal(isSignedApi("openai-completions"), false);
    assert.equal(isSignedApi("openai-responses"), true);
    assert.equal(isSignedApi("openai-codex-responses"), true);
    assert.equal(isSignedApi("anthropic-messages"), true);
    assert.equal(isSignedApi("custom-unknown-api"), true);

    assert.equal(apiFor("meta", "muse-ember-1.1", "openai-responses"), "openai-responses");
    assert.equal(apiFor("meta", "muse-ember-1.1"), "openai-responses");

    const d = resolveDialect({ api: "openai-responses", provider: "meta", model: "muse-ember-1.1", thinking: "low" });
    assert.equal(d.kind, "signed_boundary");

    assert.throws(
      () =>
        resolveDialect({
          dialect: "deepseek",
          api: "openai-responses",
          provider: "meta",
          model: "muse-ember-1.1",
          thinking: "low",
        }),
      /incompatible with signed api openai-responses/,
    );

    // Forced plaintext_inject with thinking=off is allowed (emits no thinking blocks).
    const off = resolveDialect({
      dialect: "deepseek",
      api: "openai-responses",
      provider: "meta",
      model: "muse-ember-1.1",
      thinking: "off",
    });
    assert.equal(off.kind, "plaintext_inject");

    // Second layer: the plaintext dialect itself refuses to emit on a signed api (guards the prefix).
    assert.throws(
      () => DIALECTS.deepseek.shape([], { provider: "meta", model: "muse-ember-1.1", thinking: "low", api: "openai-responses", startMs: 0 }),
      /cannot emit reasoning_content on signed api openai-responses/,
    );

    const poisoned: Msg[] = [
      { role: "assistant", api: "openai-responses", content: [{ type: "thinking", thinking: "x", thinkingSignature: "reasoning_content" }] },
      { role: "assistant", api: "openai-responses", content: [{ type: "thinking", thinking: "y", thinkingSignature: "not-json" }] },
      { role: "assistant", api: "anthropic-messages", content: [{ type: "thinking", thinking: "z", thinkingSignature: "reasoning_content" }] },
      { role: "assistant", api: "openai-completions", content: [{ type: "thinking", thinking: "ok", thinkingSignature: "reasoning_content" }] },
    ];
    const issues = signatureIntegrity(poisoned);
    assert.equal(issues.length, 3);
    assert.equal(issues[0].signature, "reasoning_content");
    assert.match(issues[1].reason, /non-JSON/);
  }
  {
    assert.equal(apiFor("openai", "gpt-5.3-codex"), "openai-responses");
    assert.equal(apiFor("bedrock", "claude-sonnet-4-5"), "bedrock-converse-stream");
    assert.equal(apiFor("commandcode", "deepseek/deepseek-v4.1-flash"), "openai-completions");
    assert.equal(resolveDialect({ provider: "meta", model: "muse-ember-1.1", thinking: "low" }).kind, "signed_boundary");
    assert.equal(
      resolveDialect({ provider: "commandcode", model: "deepseek/deepseek-v4.1-flash", thinking: "low" }).kind,
      "plaintext_inject",
    );
    assert.equal(DIALECTS.deepseek, DIALECTS.plaintext);
    assert.equal(DIALECTS.plaintext.name, "plaintext");
    assert.match(defaultCallId(), /^call_[0-9a-f]{24}$/);
    assert.ok(defaultCallId().length <= 40);

    // Anthropic-family stamps (responseId / rawStopReason) apply to bedrock as well as anthropic-messages.
    const turns = [{ user: "hi" }, { say: "done", calls: [] }] as Parameters<typeof DIALECTS.signed.shape>[0];
    for (const policy of [DIALECTS.signed, DIALECTS.instruct]) {
      const bedrock = policy.shape(turns, { provider: "bedrock", model: "claude-x", thinking: "low", api: "bedrock-converse-stream", startMs: 0 });
      const last = bedrock.at(-1)!;
      assert.match(last.responseId, /^msg_/);
      assert.equal(last.rawStopReason, "end_turn");
    }
  }
  {
    const unsigned: Msg[] = [
      { role: "assistant", api: "anthropic-messages", content: [{ type: "thinking", thinking: "x" }] },
    ];
    assert.deepEqual(signatureIntegrity(unsigned), []);
    const strict = signatureIntegrity(unsigned, { requireSignature: true });
    assert.equal(strict.length, 1);
    assert.match(strict[0].reason, /missing thinkingSignature/);

    const redacted: Msg[] = [
      {
        role: "assistant",
        api: "anthropic-messages",
        content: [{ type: "thinking", thinking: "[Reasoning redacted]", redacted: true, thinkingSignature: "blob" }],
      },
    ];
    assert.deepEqual(signatureIntegrity(redacted, { requireSignature: true }), []);

    for (const sig of ["reasoning", "reasoning_text"]) {
      const msgs: Msg[] = [
        { role: "assistant", api: "anthropic-messages", content: [{ type: "thinking", thinking: "x", thinkingSignature: sig }] },
      ];
      assert.ok(signatureIntegrity(msgs).some((i) => i.signature === sig), sig);
    }
  }
});

test("compileSession api sources (explicit / tail-inferred / cross-model / pi-models) emit a clean signed-safe fork", async () => {
  await withTempDir("retcon-api-src-", async (dir) => {
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    {
      const res = await compileSession({
        cwd: dir,
        checkpoint: minimalCheckpoint(["a.ts"]),
        tail: makeResponsesTail(),
        format: "jsonl",
        target: { harness: "pi", api: "openai-responses", provider: "meta", model: "muse-ember-1.1", thinking: "low" },
      });
      assert.equal(res.dialect, "signed_boundary");
      assert.equal(res.api, "openai-responses");
      assert.equal(res.prefixApi, "openai-responses");
      const msgs = parseEmittedMessages(res.jsonl!);
      assert.deepEqual(signatureIntegrity(msgs), []);
      for (const m of msgs.filter((x) => x.role === "assistant")) {
        assert.equal(m.api, "openai-responses");
        assert.equal(m.content.some((c: Msg) => c.type === "thinking"), false);
      }
    }
    {
      const tail = makeResponsesTail();
      assert.equal(inferApiFor(tail, "meta", "muse-ember-1.1"), "openai-responses");
      assert.equal(inferApiFor(tail, "commandcode", "deepseek/deepseek-v4.1-flash"), undefined);
      const res = await compileSession({
        cwd: dir,
        checkpoint: minimalCheckpoint(["a.ts"]),
        tail,
        format: "jsonl",
        target: { harness: "pi", provider: "meta", model: "muse-ember-1.1", thinking: "low" },
      });
      assert.equal(res.dialect, "signed_boundary");
      assert.equal(res.api, "openai-responses");
      assert.equal(res.apiSource, "tail");
      assert.ok(!res.warnings.some((w) => w.includes("inferred api=openai-responses")));
      assert.deepEqual(signatureIntegrity(parseEmittedMessages(res.jsonl!)), []);
    }
    {
      const res = await compileSession({
        cwd: dir,
        checkpoint: minimalCheckpoint(),
        tail: makeResponsesTail(),
        format: "jsonl",
        target: {
          harness: "pi",
          api: "openai-completions",
          provider: "commandcode",
          model: "deepseek/deepseek-v4.1-flash",
          thinking: "low",
        },
      });
      assert.equal(res.dialect, "plaintext_inject");
      assert.ok(res.warnings.some((w) => w.includes("stripped thinking from 1 signed-api tail turn")));
      assert.deepEqual(signatureIntegrity(parseEmittedMessages(res.jsonl!)), []);
    }
    {
      const piDir = join(dir, "pi-agent");
      const ws = join(dir, "ws");
      mkdirSync(piDir, { recursive: true });
      mkdirSync(ws, { recursive: true });
      writeFileSync(join(ws, "a.ts"), "export const a = 1;\n");
      writeFileSync(
        join(piDir, "models-store.json"),
        JSON.stringify({ meta: { models: [{ id: "muse-ember-1.1", provider: "meta", api: "openai-responses" }] } }),
      );
      await withEnv({ PI_CODING_AGENT_DIR: piDir }, async () => {
        const sess = await compileSession({
          cwd: ws,
          checkpoint: minimalCheckpoint(["a.ts"]),
          format: "jsonl",
          target: { harness: "pi", provider: "meta", model: "muse-ember-1.1", thinking: "high" },
        });
        assert.equal(sess.api, "openai-responses");
        assert.equal(sess.apiSource, "pi-models");
        assert.equal(sess.dialect, "signed_boundary");
        assert.deepEqual(signatureIntegrity(parseEmittedMessages(sess.jsonl!)), []);
      });
    }
  });
});

test("compileHistoricSlice infers api=openai-responses from Pi recording in both native and synthetic modes", async () => {
  await withTempDir("retcon-hist-sig-", async (dir) => {
    const mgr = SessionManager.create(dir, join(dir, "sessions"));
    mgr.appendModelChange("meta", "muse-ember-1.1");
    mgr.appendThinkingLevelChange("low" as any);
    for (const m of makeResponsesTail()) mgr.appendMessage(m as any);
    const recordingFile = mgr.getSessionFile()!;
    const endEntryId = mgr.getLeafId()!;

    for (const mode of ["native", "synthetic"] as const) {
      const res = await compileHistoricSlice({
        cwd: dir,
        mode,
        format: "jsonl",
        slice: {
          slice_id: `s-${mode}`,
          harness: "pi",
          recording_file: recordingFile,
          end_entry_id: endEntryId,
          end_timestamp: new Date().toISOString(),
        },
        target: { harness: "pi", provider: "meta", model: "muse-ember-1.1", thinking: "low" },
      });
      assert.equal(res.mode, mode);
      assert.equal(res.api, "openai-responses");
      assert.equal(res.dialect, "signed_boundary");
      assert.deepEqual(signatureIntegrity(parseEmittedMessages(res.jsonl!)), []);
    }
  });
});

test("serve threads target.api and returns 400 on contradictory dialect/api", async () => {
  await withTempDir("retcon-serve-sig-", async (dir) => {
    const server = createRetconServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const ok = await fetch(`http://127.0.0.1:${port}/v1/compile`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/x-ndjson" },
        body: JSON.stringify({
          cwd: dir,
          checkpoint: minimalCheckpoint(),
          target: { api: "openai-responses", provider: "meta", model: "muse-ember-1.1", thinking: "low" },
        }),
      });
      assert.equal(ok.status, 200);
      assert.deepEqual(signatureIntegrity(parseEmittedMessages(await ok.text())), []);

      const bad = await fetch(`http://127.0.0.1:${port}/v1/compile`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cwd: dir,
          checkpoint: minimalCheckpoint(),
          target: { api: "openai-responses", dialect: "deepseek", provider: "meta", model: "muse-ember-1.1", thinking: "low" },
        }),
      });
      assert.equal(bad.status, 400);
    } finally {
      server.close();
    }
  });
});

const assertCleanToolIds = (jsonl: string) => {
  for (const m of parseEmittedMessages(jsonl)) {
    for (const c of m.content ?? []) {
      if (c.type === "toolCall") {
        assert.match(c.id, /^[a-zA-Z0-9_]+$/);
        assert.ok(c.id.length <= 40, c.id);
      }
    }
  }
};

test("compileSession shapes prefix under prefix dialect in both cross-identity directions", async () => {
  await withTempDir("retcon-prefix-dialect-", async (dir) => {
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");

    const a = await compileSession({
      cwd: dir,
      checkpoint: minimalCheckpoint(["a.ts"]),
      format: "jsonl",
      target: {
        provider: "commandcode", model: "deepseek/deepseek-v4.1-flash", api: "openai-completions", thinking: "low",
        prefixThinking: "low", prefixProvider: "meta", prefixModel: "muse-ember-1.1", prefixApi: "openai-responses",
      },
    });
    assert.equal(a.dialect, "plaintext_inject");
    assert.equal(a.prefixApi, "openai-responses");
    const aMsgs = parseEmittedMessages(a.jsonl!);
    const aAsst = aMsgs.filter((m) => m.role === "assistant");
    assert.ok(aAsst.length > 0 && aAsst.every((m) => m.api === "openai-responses"));
    assert.ok(!aAsst.some((m) => (m.content ?? []).some((c: Msg) => c.type === "thinking")));
    assertCleanToolIds(a.jsonl!);

    const b = await compileSession({
      cwd: dir,
      checkpoint: minimalCheckpoint(["a.ts"]),
      format: "jsonl",
      target: {
        provider: "meta", model: "muse-ember-1.1", api: "openai-responses", thinking: "low",
        prefixThinking: "low", prefixProvider: "commandcode", prefixModel: "deepseek/deepseek-v4.1-flash",
        prefixApi: "openai-completions",
      },
    });
    assert.equal(b.dialect, "signed_boundary");
    assert.equal(b.prefixApi, "openai-completions");
    const bAsst = parseEmittedMessages(b.jsonl!).filter((m) => m.role === "assistant");
    assert.ok(bAsst.length > 0 && bAsst.every((m) => m.api === "openai-completions"));
    assert.ok(bAsst.some((m) => (m.content ?? []).some((c: Msg) => c.type === "thinking" && c.thinkingSignature === "reasoning_content")));
    assertCleanToolIds(b.jsonl!);
  });
});

test("compileSession warnings: thinking=off, thinkingless prefix, Gemini signed, invariants overlap", async () => {
  await withTempDir("retcon-warnings-", async (dir) => {
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    {
      const museOff = await compileSession({
        cwd: dir,
        checkpoint: minimalCheckpoint(["a.ts"]),
        format: "jsonl",
        target: { provider: "meta", model: "muse-ember-1.1", thinking: "off" },
      });
      assert.ok(museOff.warnings.some((w) => w.includes("thinking=off requested")));
    }
    {
      const qwen = await compileSession({
        cwd: dir,
        checkpoint: minimalCheckpoint(["a.ts"]),
        format: "jsonl",
        target: { provider: "qwen", model: "qwen3-coder", api: "openai-completions", thinking: "low", prefixThinking: "off" },
      });
      assert.ok(!qwen.warnings.some((w) => w.includes("prefixThinking=off")));
    }
    {
      const plainOff = await compileSession({
        cwd: dir,
        checkpoint: minimalCheckpoint(["a.ts"]),
        format: "jsonl",
        target: {
          provider: "commandcode", model: "deepseek/deepseek-v4.1-flash", api: "openai-completions",
          thinking: "low", prefixThinking: "off",
        },
      });
      assert.equal(plainOff.warnings.length, 1);
      assert.match(plainOff.warnings[0], /prefixThinking=off/);
    }
    {
      const geminiSigned = await compileSession({
        cwd: dir,
        checkpoint: minimalCheckpoint(["a.ts"]),
        format: "jsonl",
        target: { provider: "google", model: "gemini-3-pro", api: "google-generative-ai", thinking: "low" },
      });
      assert.equal(geminiSigned.dialect, "signed_boundary");
      assert.ok(geminiSigned.warnings.some((w) => w.includes("thoughtSignature")));
    }
    {
      const overlapping = await compileSession({
        cwd: dir,
        checkpoint: minimalCheckpoint([], {
          task: { goal: "Simplify default model selection and keep configurable settings for the SDK type the same." },
          verified_invariants: ["Configurable settings for the SDK type stay the same."],
        }),
        format: "jsonl",
      });
      assert.ok(overlapping.warnings.some((w) => w.includes("verified_invariants overlaps task.goal")));

      const external = await compileSession({
        cwd: dir,
        checkpoint: minimalCheckpoint([], {
          task: { goal: "Fix rounding in money.js" },
          verified_invariants: ["Never mutate cached promo objects in place"],
        }),
        format: "jsonl",
      });
      assert.equal(external.warnings.some((w) => w.includes("verified_invariants overlaps")), false);
    }
  });
});

test("consumer surface: pi-graft/skill-lab/WoT names stay exported; pi-graft-shaped compile works without prompt_style", async () => {
  const lib = await import("../src/index.ts");
  const consumed = [
    // pi-graft
    "compileSession", "approxTokens", "gitState", "inferApiFor", "tailRounds", "isBinaryFile",
    // skill-lab
    "apiFor", "executeSteps", "pairIntegrity", "resolveDialect", "signatureIntegrity", "loadPiMessages", "loadPiContext",
    "prepareTail", "writeForkedSession",
    // WoT bench, remember-bench (dist/manifest.js)
    "piRunner", "validateCheckpoint",
  ];
  for (const name of consumed) assert.equal(typeof (lib as Record<string, unknown>)[name], "function", name);
  for (const internal of ["compileCheckpoint", "renderTurn1", "runHook", "defaultCallId", "refreshTailReads", "loadPiContextAt"]) {
    assert.equal(internal in lib, false, internal);
  }

  await withTempDir("retcon-consumer-", async (dir) => {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\n");
    const checkpoint = {
      schema_version: 2 as const,
      task: { goal: "Brief: continue." },
      recommended_thinking: "low" as const,
      files: ["src/a.ts"],
      closing_anchor: { say: "Context refreshed from session lineage." },
      options: { maxReadBytes: 24_000, maxSingleFileBytes: 12_000 },
    };
    // pi-graft <=0.3.1 also sends options.prompt_style "plain"; 0.2.0 rejects it (drop it before upgrading).
    assert.throws(
      () => lib.validateCheckpoint({ ...checkpoint, options: { ...checkpoint.options, prompt_style: "plain" } }),
      /options\.prompt_style: unknown field/,
    );
    const runs: string[] = [];
    const replay: RetconPlugin = {
      name: "pi-graft-critical-tools",
      steps: (steps, ctx) => [
        ...steps.slice(0, -1),
        {
          ...(ctx.thinking !== "off" ? { think: "Recalling." } : {}),
          calls: [{ tool: "grep", args: { pattern: "a" }, recorded: { content: "src/a.ts:1", isError: false } }],
          expectError: true,
        },
        ...steps.slice(-1),
      ],
    };
    const tail: Msg[] = [
      { role: "user", content: [{ type: "text", text: "check a" }], timestamp: 1 },
      {
        role: "assistant", api: "openai-completions", provider: "deepseek", model: "deepseek-v4-flash", stopReason: "toolUse", timestamp: 2,
        content: [{ type: "toolCall", id: "call_r", name: "read", arguments: { path: "src/a.ts" } }],
      },
      { role: "toolResult", toolCallId: "call_r", toolName: "read", content: [{ type: "text", text: "stale" }], isError: false, timestamp: 3 },
      { role: "assistant", api: "openai-completions", provider: "deepseek", model: "deepseek-v4-flash", stopReason: "stop", timestamp: 4, content: [{ type: "text", text: "ok" }] },
    ];
    const compiled = await lib.compileSession({
      cwd: dir, checkpoint, format: "jsonl", tail, tailPrune: true, maxTailTokens: 5_000, refreshTailReads: true,
      includeGitDiff: false, parentSession: "/parent.jsonl", plugins: [replay],
      runner: { execute: async (c) => (runs.push(c.tool), { content: [{ type: "text", text: `fresh ${c.tool}` }], isError: false }) },
      target: { harness: "pi", provider: "deepseek", model: "deepseek-v4-flash", thinking: "low" },
    });
    assert.equal(compiled.apiSource, "tail");
    assert.equal(compiled.dialect, "plaintext_inject");
    assert.deepEqual(runs, ["read", "read"], "prefix read + tail refresh via the caller's runner; recorded grep never executes");
    const msgs = piMessages(compiled.jsonl ?? "");
    assert.ok(msgs.some((m) => m.role === "toolResult" && m.toolName === "grep" && m.content[0].text === "src/a.ts:1"));
    assert.equal(msgs.filter((m) => m.role === "toolResult" && m.content[0].text === "stale").length, 0);
    assert.equal(compiled.tailMessages, 4);
    assert.ok(compiled.approxTokens > 0 && compiled.messageCount === msgs.length && compiled.files.includes("src/a.ts"));
  });
});
