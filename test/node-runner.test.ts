import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { executeSteps, isRetconError, type WorkspaceRunner } from "../src/index.ts";
import { formatReadWindow, nodeRunner } from "../src/node-runner.ts";

const text = (r: { content: { text?: string }[] }) => r.content.map((c) => c.text ?? "").join("");

test("node-runner: formatReadWindow raw windowing, truncation notes, numbered style", () => {
  const raw = "1\n2\n3\n4\n5";
  assert.match(formatReadWindow(raw, { offset: 2, limit: 2 }), /^2\n3\n\n\[Showing lines 2-3 of 5\. Use offset=4 to continue\.\]$/);
  assert.match(formatReadWindow(raw, { offset: 4 }), /^4\n5$/);
  assert.match(formatReadWindow(raw, { offset: 9 }), /^\(offset 9 exceeds file length of 5 lines\)$/);
  assert.match(formatReadWindow(raw, { readStyle: "numbered", limit: 2 }), /^ {5}1→1\n {5}2→2\n/);
  // Byte cap: first line always kept, later lines dropped with a continuation note.
  assert.match(formatReadWindow("aaaa\nbbbb\ncccc", { maxBytes: 6 }), /^aaaa\n\n\[Showing lines 1-1 of 3\./);
});

test("node-runner: read raw/numbered, missing and binary files, PATH_ESCAPE", async () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-node-"));
  try {
    writeFileSync(join(dir, "a.txt"), "alpha\nbeta\ngamma\n");
    writeFileSync(join(dir, "bin.dat"), Buffer.from([0x00, 0x01, 0x02]));
    const raw = nodeRunner(dir);
    const numbered = nodeRunner(dir, { readStyle: "numbered" });

    const whole = await raw.execute({ tool: "read", args: { path: "a.txt" } }, "1");
    assert.equal(whole.isError, false);
    assert.match(text(whole), /^alpha\nbeta\ngamma\n$/);

    const windowed = await raw.execute({ tool: "read", args: { path: "a.txt", offset: 2, limit: 1 } }, "2");
    assert.match(text(windowed), /^beta\n/);

    const num = await numbered.execute({ tool: "read", args: { path: "a.txt", limit: 2 } }, "3");
    assert.match(text(num), /^ {5}1→alpha\n {5}2→beta\n/);

    const missing = await raw.execute({ tool: "read", args: { path: "nope.txt" } }, "4");
    assert.equal(missing.isError, true);
    assert.match(text(missing), /File not found: nope\.txt/);

    const binary = await raw.execute({ tool: "read", args: { path: "bin.dat" } }, "5");
    assert.equal(binary.isError, true);
    assert.match(text(binary), /Cannot read binary file: bin\.dat/);

    mkdirSync(join(dir, "subdir"));
    const dirRead = await raw.execute({ tool: "read", args: { path: "subdir" } }, "7");
    assert.equal(dirRead.isError, true);

    await assert.rejects(
      () => raw.execute({ tool: "read", args: { path: "../outside.txt" } }, "6"),
      (err: unknown) => isRetconError(err) && err.code === "PATH_ESCAPE",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("node-runner: bash output, non-zero exit, truncation cap, timeout and abort", async () => {
  const dir = mkdtempSync(join(tmpdir(), "retcon-node-bash-"));
  try {
    const r = nodeRunner(dir);
    const ok = await r.execute({ tool: "bash", args: { command: "echo hello" } }, "1");
    assert.equal(ok.isError, false);
    assert.equal(text(ok), "hello");

    const bad = await r.execute({ tool: "bash", args: { command: "echo oops >&2; exit 3" } }, "2");
    assert.equal(bad.isError, true);
    assert.match(text(bad), /oops/);

    const capped = nodeRunner(dir, { maxBashBytes: 8 });
    const big = await capped.execute({ tool: "bash", args: { command: "python3 -c \"print('x' * 100)\"" } }, "3");
    assert.match(text(big), /\[Output truncated at 8 bytes\]/);
    assert.ok(text(big).length < 100);

    await assert.rejects(
      () => nodeRunner(dir, { commandTimeoutMs: 150 }).execute({ tool: "bash", args: { command: "sleep 5" } }, "4"),
      (err: unknown) => isRetconError(err) && err.code === "TIMEOUT" && err.httpStatus === 504,
    );

    const ac = new AbortController();
    ac.abort(new Error("user cancelled"));
    await assert.rejects(
      () => r.execute({ tool: "bash", args: { command: "echo hi" } }, "5", ac.signal),
      (err: unknown) => isRetconError(err) && err.code === "ABORTED",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("executor: pre-aborted AbortSignal fails fast with ABORTED before invoking runner", async () => {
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
