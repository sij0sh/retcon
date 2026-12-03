import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { compileSession, createRetconServer, resolveDialect, type CuratedCheckpoint } from "../src/index.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURE = join(ROOT, "test", "fixtures", "repo");
const BIN = join(ROOT, "bin", "retcon");
const tmp = (p = "retcon-pipe-") => mkdtempSync(join(tmpdir(), p));

const CP: CuratedCheckpoint = {
  schema_version: 2,
  task: { goal: "Fix rounding in money.js" },
  recommended_thinking: "low",
  files: ["src/money.js", "src/tax.js"],
  baseline_cmd: "true",
  orient_think: "Read money first.",
  closing_anchor: { think: "Loaded.", say: "Context loaded. Next: implement." },
};

const thinkingBlocks = (lines: any[]) =>
  lines.filter((l) => l.type === "message").flatMap((l) => l.message.content ?? []).filter((c: any) => c.type === "thinking");

test("pipeline: compile --stdout emits a valid Pi session JSONL", () => {
  const out = execFileSync(BIN, ["compile", "--cwd", FIXTURE, "--stdout"], {
    input: JSON.stringify(CP),
    encoding: "utf8",
  });
  const lines = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines[0].type, "session");
  const roles = lines.filter((l) => l.type === "message").map((l) => l.message.role);
  assert.equal(roles[0], "user");
  assert.equal(roles.at(-1), "assistant");
  assert.ok(roles.includes("toolResult"));
  assert.ok(thinkingBlocks(lines).length > 0, "deepseek dialect injects thinking");
});

test("pipeline: signed_boundary emits zero thinking and ends on a completed assistant turn", async () => {
  for (const target of [{ dialect: "signed" }, { provider: "anthropic", model: "claude-opus-5-5" }]) {
    const r = await compileSession({ cwd: FIXTURE, checkpoint: CP, target, format: "jsonl" });
    assert.equal(r.dialect, "signed_boundary");
    const lines = r.jsonl!.trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(thinkingBlocks(lines).length, 0);
    const last = lines.filter((l) => l.type === "message").at(-1).message;
    assert.equal(last.role, "assistant");
    assert.equal(last.stopReason, "stop");
    if (target.provider) assert.equal(last.api, "anthropic-messages");
  }
});

test("pipeline: none dialect strips thinking metadata; thinking off resolves to none", async () => {
  assert.equal(resolveDialect({ provider: "commandcode", model: "x", thinking: "off" }).kind, "none");
  const r = await compileSession({ cwd: FIXTURE, checkpoint: CP, target: { dialect: "none" }, format: "jsonl" });
  assert.equal(r.dialect, "none");
  assert.equal(thinkingBlocks(r.jsonl!.trim().split("\n").map((l) => JSON.parse(l))).length, 0);
  assert.ok(!r.jsonl!.includes("thinkingSignature"));
});

test("pipeline: messages emitter writes OpenAI-style chat messages", async () => {
  const outDir = tmp();
  const r = await compileSession({ cwd: FIXTURE, checkpoint: CP, outDir, target: { harness: "messages" }, format: "jsonl" });
  assert.equal(r.harness, "messages");
  assert.equal(r.path, join(outDir, "messages.jsonl"));
  assert.equal(readFileSync(r.path!, "utf8"), r.jsonl);
  const msgs = r.jsonl!.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(msgs[0].role, "user");
  const withCalls = msgs.find((m) => m.tool_calls);
  assert.equal(withCalls.tool_calls[0].type, "function");
  assert.equal(typeof withCalls.tool_calls[0].function.arguments, "string");
  assert.ok(withCalls.reasoning_content);
  const tool = msgs.find((m) => m.role === "tool");
  assert.ok(msgs.some((m) => m.tool_calls?.some((c: any) => c.id === tool.tool_call_id)));
});

test("pipeline: concurrent compiles in different cwds do not interfere", async () => {
  const a = tmp();
  const b = tmp();
  cpSync(FIXTURE, a, { recursive: true });
  cpSync(FIXTURE, b, { recursive: true });
  writeFileSync(join(b, "src", "money.js"), "// changed in b\n");
  const envBefore = JSON.stringify(process.env);
  const cwdBefore = process.cwd();
  const [ra, rb] = await Promise.all([
    compileSession({ cwd: a, checkpoint: CP, format: "jsonl" }),
    compileSession({ cwd: b, checkpoint: CP, format: "jsonl" }),
  ]);
  assert.notEqual(ra.payloadSha256, rb.payloadSha256);
  assert.ok(rb.jsonl!.includes("changed in b"));
  assert.ok(!ra.jsonl!.includes("changed in b"));
  assert.equal(JSON.stringify(process.env), envBefore);
  assert.equal(process.cwd(), cwdBefore);
});

test("pipeline: serve POST /v1/compile returns NDJSON and JSON meta", async () => {
  const server = createRetconServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const nd = await fetch(`${base}/v1/compile`, {
      method: "POST",
      headers: { accept: "application/x-ndjson", "x-retcon-cwd": FIXTURE },
      body: JSON.stringify(CP),
    });
    assert.equal(nd.status, 200);
    assert.match(nd.headers.get("content-type") ?? "", /x-ndjson/);
    const lines = (await nd.text()).trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines[0].type, "session");

    const outDir = tmp();
    const js = await fetch(`${base}/v1/compile`, {
      method: "POST",
      body: JSON.stringify({ cwd: FIXTURE, checkpoint: CP, outDir }),
    });
    const body = await js.json();
    assert.equal(js.status, 200);
    assert.ok(body.fork.startsWith(outDir));
    assert.equal(body.meta.dialect, "plaintext_inject");

    const bad = await fetch(`${base}/v1/compile`, {
      method: "POST",
      body: JSON.stringify({ cwd: FIXTURE, checkpoint: { ...CP, cites: [] } }),
    });
    assert.equal(bad.status, 400);
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
  } finally {
    server.close();
  }
});

test("boundary: src/ is zero-LLM and never imports bench/fixture code", () => {
  const files = readdirSync(join(ROOT, "src"), { recursive: true }).filter((f) => String(f).endsWith(".ts"));
  for (const f of files) {
    const s = readFileSync(join(ROOT, "src", String(f)), "utf8");
    assert.ok(!/from ["'][^"']*(evals|fixture|curate)/.test(s), `${f} imports bench/curate code`);
    assert.ok(!/createAgentSession|ModelRuntime/.test(s), `${f} makes LLM calls`);
  }
});
