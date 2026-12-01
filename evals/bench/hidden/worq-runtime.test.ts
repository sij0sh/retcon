// Hidden behavioral grader for worq-runtime-defaults. Uses only APIs present at the base commit
// (createDriver, loadConfig, Conversation, tool, thinkingLevels), driving a real Pi session with a fake transport.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { isModelType } from "@earendil-works/pi-ai/models";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { obj, text } from "../src/contracts.ts";
import { loadConfig } from "../src/runtime/config.ts";
import { tool } from "../src/sdk/contract.ts";
import { createDriver } from "../src/sdk/registry.ts";
import { thinkingLevels } from "../src/sdk/pi.ts";
import { Conversation } from "../src/session.ts";

const finish = { name: "submit", description: "Submit.", schema: obj({ value: text(100) }) };
async function until(check: () => boolean, deadline = 5000) {
  const end = Date.now() + deadline;
  while (!check()) { if (Date.now() > end) throw new Error("timed out"); await sleep(5); }
}
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

async function rig(t: any, hostThinking: string, firstTool: (n: number) => string) {
  const cwd = await mkdtemp(join(tmpdir(), "worq-hidden-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const mr = await ModelRuntime.create({ refreshOnCreate: false, authPath: join(cwd, "auth.json"), modelsPath: join(cwd, "models.json") });
  const [first, second] = mr.getAllModels().filter((m: any) => isModelType(m, "chat"))
    .filter((m: any) => m.provider === "openai" && ["low", "medium", "high"].every((l) => thinkingLevels(m).includes(l)));
  assert.ok(first && second);
  await mr.setRuntimeApiKey("openai", "test-transport-only");
  const registry = { runtime: mr, find: (p: string, id: string) => [first, second].find((m: any) => m.provider === p && m.id === id), getAvailable: () => [first, second] };
  const driver = await createDriver({ pi: { model: first, modelRegistry: registry as any, thinkingLevel: hostThinking, agentDir: cwd } as any }, loadConfig(cwd));
  const requests: { model: string; thinking?: string; roles: string[] }[] = [];
  (mr as any).streamSimple = (model: any, { messages }: any, options: any) => {
    requests.push({ model: model.id, thinking: options?.reasoning, roles: messages.map((m: any) => m.role) });
    const name = firstTool(requests.length);
    const stream = createAssistantMessageEventStream();
    stream.push({ type: "done", reason: "toolUse", message: {
      role: "assistant", api: model.api, provider: model.provider, model: model.id, usage, timestamp: Date.now(), stopReason: "toolUse",
      content: [{ type: "toolCall", id: `call_${requests.length}`, name, arguments: name === "submit" ? { value: "done" } : {} }],
    } } as any);
    return stream;
  };
  return { cwd, driver, requests, first, second };
}

test("hidden: unconfigured spawn inherits the Pi session's model and thinking", { timeout: 10_000 }, async (t) => {
  const { cwd, driver, requests, first } = await rig(t, "high", () => "submit");
  const c = new Conversation({ driver, finish, signal: new AbortController().signal, turns: 4, minutes: 1, spec: { name: "agent.plan", cwd, system: "S", tools: [], log() {} } } as any);
  try {
    assert.deepEqual(await c.run("go"), { value: "done" });
    assert.equal(requests[0].model, first.id);
    assert.equal(requests[0].thinking, "high", "thinking comes from the Pi session");
  } finally { c.dispose(); }
});

test("hidden: a queued midflight model+thinking change fires at the next request in the same prompt", { timeout: 10_000 }, async (t) => {
  const { cwd, driver, requests, second } = await rig(t, "medium", (n) => (n === 1 ? "hold" : "submit"));
  let release: (() => void) | undefined;
  const hold = tool("hold", "Wait.", obj({}), () => new Promise<string>((r) => { release = () => r("tool finished"); }));
  const c = new Conversation({ driver, finish, signal: new AbortController().signal, turns: 4, minutes: 1, spec: { name: "agent.plan", cwd, system: "S", tools: [hold], log() {} } } as any);
  const done = c.run("go"); void done.catch(() => {});
  try {
    await until(() => release !== undefined);
    assert.equal(await c.configure({ model: `openai/${second.id}`, thinking: "high" }), "queued");
    assert.equal(requests.length, 1, "running tool not interrupted");
    release!();
    assert.deepEqual(await done, { value: "done" });
    assert.deepEqual(requests.map((r) => [r.model, r.thinking]).slice(1, 2), [[second.id, "high"]], "queued change applied to the next request");
    assert.equal((c as any).pendingChange, undefined);
  } finally { release?.(); c.dispose(); }
});
