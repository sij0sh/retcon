import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  compileSession,
  executeSteps,
  isRetconError,
  type CuratedCheckpoint,
  type WorkspaceRunner,
} from "../src/index.ts";

test("pre-aborted AbortSignal fails fast with ABORTED before invoking runner", async () => {
  const ac = new AbortController();
  ac.abort(new Error("user cancelled"));
  let called = 0;
  const runner: WorkspaceRunner = {
    async execute() {
      called++;
      return { content: [{ type: "text", text: "ok" }], isError: false };
    },
  };

  await assert.rejects(
    () =>
      executeSteps(
        [{ user: "hi" }, { calls: [{ tool: "bash", args: { command: "echo hi" } }] }, { say: "done" }],
        runner,
        { signal: ac.signal },
      ),
    (err: unknown) => isRetconError(err) && err.code === "ABORTED" && err.exitCode === 1,
  );
  assert.equal(called, 0);
});

test("slow bash command with short commandTimeoutMs rejects with TIMEOUT", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "retcon-timeout-"));
  try {
    const cp: CuratedCheckpoint = {
      schema_version: 2,
      task: { goal: "Run slow command" },
      recommended_thinking: "off",
      files: [],
      baseline_cmd: "sleep 5",
      closing_anchor: { say: "Done." },
    };
    await assert.rejects(
      () =>
        compileSession({
          cwd,
          checkpoint: cp,
          format: "jsonl",
          commandTimeoutMs: 150,
          target: { harness: "messages", thinking: "off" },
        }),
      (err: unknown) => isRetconError(err) && err.code === "TIMEOUT" && err.httpStatus === 504,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
