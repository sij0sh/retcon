import { SessionManager } from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  apiFor,
  compileHistoricSlice,
  compileSession,
  compileSteps,
  createRetconServer,
  defaultCallId,
  DIALECTS,
  inferApiFor,
  isPlaintextApi,
  isSignedApi,
  prepareTail,
  resolveDialect,
  signatureIntegrity,
  type CuratedCheckpoint,
  type Msg,
} from "../src/index.ts";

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

const minimalCheckpoint = (files: string[] = []): CuratedCheckpoint => ({
  schema_version: 2,
  task: { goal: "Update a.ts" },
  recommended_thinking: "low",
  files,
  closing_anchor: { think: "Context ready.", say: "Context loaded." },
});

const parseEmittedMessages = (jsonl: string): Msg[] =>
  jsonl
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((e) => e.type === "message")
    .map((e) => e.message);

test("dialect & api helpers: allowlist openai-completions, fail closed on signed/unknown apis", () => {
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

  // signatureIntegrity flags poisoned turns (so compile paths can fail closed on any source).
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
});

test("prepareTail strips thinking on signed-api turns under plaintext_inject (no reasoning_content poisoning)", () => {
  const { messages, report } = prepareTail(makeResponsesTail(), {
    dialect: "plaintext_inject",
    closingIdentity: { api: "openai-completions", provider: "commandcode", model: "deepseek/deepseek-v4.1-flash" },
  });
  assert.equal(report.strippedThinking, 1);
  assert.equal(report.strippedSignedThinking, 1);
  assert.deepEqual(signatureIntegrity(messages), []);

  const asst = messages.find((m) => m.role === "assistant")!;
  assert.equal(asst.api, "openai-responses");
  assert.equal(asst.content.some((c: Msg) => c.type === "thinking"), false);
});

test("prepareTail prevents normalizeAssistants backfill race when m.api is omitted", () => {
  const { messages, report } = prepareTail(makeResponsesTail({ omitApi: true }), {
    dialect: "plaintext_inject",
    closingIdentity: { api: "openai-responses", provider: "meta", model: "muse-ember-1.1" },
  });
  assert.equal(report.strippedThinking, 1);
  assert.equal(report.strippedSignedThinking, 1);
  assert.deepEqual(signatureIntegrity(messages), []);
  const asst = messages.find((m) => m.role === "assistant")!;
  assert.equal(asst.api, "openai-responses");
  assert.equal(asst.content.some((c: Msg) => c.type === "thinking"), false);
});

test("compileSession with explicit api=openai-responses resolves signed_boundary and emits clean fork", async () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-sig-"));
  try {
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    const res = await compileSession({
      cwd: dir,
      checkpoint: minimalCheckpoint(["a.ts"]),
      tail: makeResponsesTail(),
      format: "jsonl",
      target: {
        harness: "pi",
        api: "openai-responses",
        provider: "meta",
        model: "muse-ember-1.1",
        thinking: "low",
      },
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compileSession infers api=openai-responses from tail when target.api is omitted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-infer-"));
  try {
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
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
    // Heuristic now agrees with the tail, so no divergence warning is emitted.
    assert.ok(!res.warnings.some((w) => w.includes("inferred api=openai-responses")));
    assert.deepEqual(signatureIntegrity(parseEmittedMessages(res.jsonl!)), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compileSession rejects contradictory api=openai-responses + dialect=deepseek", async () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-contradict-"));
  try {
    await assert.rejects(
      () =>
        compileSession({
          cwd: dir,
          checkpoint: minimalCheckpoint(),
          format: "jsonl",
          target: {
            harness: "pi",
            api: "openai-responses",
            dialect: "deepseek",
            provider: "meta",
            model: "muse-ember-1.1",
            thinking: "low",
          },
        }),
      /incompatible with signed api openai-responses/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compileSession allows cross-model fork (responses tail -> deepseek target) by stripping only signed turns", async () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-xmodel-"));
  try {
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compileHistoricSlice infers api=openai-responses from Pi recording in both native and synthetic modes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-hist-sig-"));
  try {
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("serve.ts threads x-retcon-api and returns 400 on contradictory dialect/api", async () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-serve-sig-"));
  const server = createRetconServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const ok = await fetch(`http://127.0.0.1:${port}/v1/compile`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/x-ndjson",
        "x-retcon-cwd": dir,
        "x-retcon-api": "openai-responses",
        "x-retcon-provider": "meta",
        "x-retcon-model": "muse-ember-1.1",
        "x-retcon-thinking": "low",
      },
      body: JSON.stringify(minimalCheckpoint()),
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(signatureIntegrity(parseEmittedMessages(await ok.text())), []);

    const bad = await fetch(`http://127.0.0.1:${port}/v1/compile`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-retcon-cwd": dir,
        "x-retcon-api": "openai-responses",
        "x-retcon-dialect": "deepseek",
        "x-retcon-provider": "meta",
        "x-retcon-model": "muse-ember-1.1",
        "x-retcon-thinking": "low",
      },
      body: JSON.stringify(minimalCheckpoint()),
    });
    assert.equal(bad.status, 400);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compileSession and compileHistoricSlice auto-resolve api from Pi models-store.json without --api or tail", async () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-pi-auto-"));
  const piDir = join(dir, "pi-agent");
  const prevPiDir = process.env.PI_CODING_AGENT_DIR;
  try {
    const ws = join(dir, "ws");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(piDir, { recursive: true });
    mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, "a.ts"), "export const a = 1;\n");
    writeFileSync(
      join(piDir, "models-store.json"),
      JSON.stringify({ meta: { models: [{ id: "muse-ember-1.1", provider: "meta", api: "openai-responses" }] } }),
    );
    process.env.PI_CODING_AGENT_DIR = piDir;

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

    const hist = await compileHistoricSlice({
      cwd: ws,
      mode: "synthetic",
      format: "jsonl",
      slice: {
        slice_id: "s-auto",
        harness: "pi",
        summary: "Decided X because Y.",
        end_timestamp: new Date().toISOString(),
      },
      target: { harness: "pi", provider: "meta", model: "muse-ember-1.1", thinking: "high" },
    });
    assert.equal(hist.api, "openai-responses");
    assert.equal(hist.apiSource, "pi-models");
    assert.equal(hist.dialect, "signed_boundary");
    assert.deepEqual(signatureIntegrity(parseEmittedMessages(hist.jsonl!)), []);
  } finally {
    if (prevPiDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevPiDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dialect refactor: apiFor heuristic fails closed, aliases, and safe call ids", () => {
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
});

test("signatureIntegrity: requireSignature is opt-in; plaintext literals and redacted handled", () => {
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
});

test("prepareTail strips Pi-format redacted:true thinking under plaintext_inject", () => {
  const raw: Msg[] = [
    { role: "user", content: [{ type: "text", text: "Go" }], timestamp: 1 },
    {
      role: "assistant",
      api: "openai-completions",
      provider: "commandcode",
      model: "deepseek/deepseek-v4.1-flash",
      content: [
        { type: "thinking", thinking: "[Reasoning redacted]", redacted: true, thinkingSignature: "blob" },
        { type: "text", text: "done" },
      ],
      stopReason: "stop",
      timestamp: 2,
    },
  ];
  const { messages, report } = prepareTail(raw, { dialect: "plaintext_inject" });
  assert.ok(report.strippedThinking >= 1);
  const asst = messages.find((m) => m.role === "assistant")!;
  assert.ok(!asst.content.some((c: Msg) => c.type === "thinking"));
  assert.ok(asst.content.some((c: Msg) => c.type === "text" && c.text === "done"));
});

test("ir: baseline (Turn 3) step carries think when thinking is on, not when off", () => {
  const repo = { repo: false, head: "", branch: "", dirty: false };
  const cp = { ...minimalCheckpoint([]), baseline_cmd: "npm test" };
  const on = compileSteps(cp, repo, "low");
  const baselineOn = on.find((s) => "calls" in s && s.calls?.some((c) => c.tool === "bash"))!;
  assert.equal((baselineOn as { think?: string }).think, "Running the baseline verification command.");
  const off = compileSteps(cp, repo, "off");
  const baselineOff = off.find((s) => "calls" in s && s.calls?.some((c) => c.tool === "bash"))!;
  assert.equal((baselineOff as { think?: string }).think, undefined);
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
  const dir = mkdtempSync(join(tmpdir(), "retcon-prefix-dialect-"));
  try {
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");

    // Live plaintext (DeepSeek) + signed prefix (Muse/Responses): previously threw DIALECT_INCOMPATIBLE.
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

    // Live signed (Muse/Responses) + plaintext prefix (DeepSeek): prefix thinking now preserved.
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compileSession warnings: always-on thinking=off, thinkingless prefix (DeepSeek only), Gemini signed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-warnings-"));
  try {
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    const museOff = await compileSession({
      cwd: dir,
      checkpoint: minimalCheckpoint(["a.ts"]),
      format: "jsonl",
      target: { provider: "meta", model: "muse-ember-1.1", thinking: "off" },
    });
    assert.ok(museOff.warnings.some((w) => w.includes("thinking=off requested")));

    const geminiOff = await compileSession({
      cwd: dir,
      checkpoint: minimalCheckpoint(["a.ts"]),
      format: "jsonl",
      target: { provider: "google", model: "gemini-3-pro", api: "google-generative-ai", thinking: "off" },
    });
    assert.ok(geminiOff.warnings.some((w) => w.includes("thinking=off requested")));

    const qwen = await compileSession({
      cwd: dir,
      checkpoint: minimalCheckpoint(["a.ts"]),
      format: "jsonl",
      target: { provider: "qwen", model: "qwen3-coder", api: "openai-completions", thinking: "low", prefixThinking: "off" },
    });
    assert.ok(!qwen.warnings.some((w) => w.includes("prefixThinking=off")));

    const geminiSigned = await compileSession({
      cwd: dir,
      checkpoint: minimalCheckpoint(["a.ts"]),
      format: "jsonl",
      target: { provider: "google", model: "gemini-3-pro", api: "google-generative-ai", thinking: "low" },
    });
    assert.equal(geminiSigned.dialect, "signed_boundary");
    assert.ok(geminiSigned.warnings.some((w) => w.includes("thoughtSignature")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
