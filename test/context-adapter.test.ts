import assert from "node:assert/strict";
import test from "node:test";
import { contextToCheckpoint, isRetconError, mergeContextPackets, trimBaselineTail, validateCheckpoint } from "../src/index.ts";

test("contextToCheckpoint converts remember-shaped packet into valid CuratedCheckpoint v2", () => {
  const packet = {
    goal: "Fix rounding bug in money.js",
    extra_upstream_telemetry: { score: 0.98 },
    files: [
      "src/money.js",
      {
        path: "src/calc.js",
        ranges: [
          { start: 10, end: 25 },
          [40, 45],
        ],
        symbols: ["roundCents"],
      },
      { path: "src/util.js", offset: 1, limit: 30 },
    ],
    pitfalls: [
      { text: "Never use floating-point division for cents", verified: true },
      { text: "Unverified hunch about caching", verified: false },
      "Keep zero-dependency runtime",
    ],
    invariants: [
      { text: "All amounts are integer cents", authority: "human" },
      { text: "Model guess", authority: "assistant" },
    ],
    repo_map: {
      symbols: ["src/money.js: add(L1-L10)"],
      tree_paths: ["src/"],
    },
    baseline_cmd: "npm test",
  };

  const cp = contextToCheckpoint(packet, { thinking: "high" });
  // Re-validates cleanly under strict validator
  const validated = validateCheckpoint(cp);

  assert.equal(validated.schema_version, 2);
  assert.equal(validated.task.goal, "Fix rounding bug in money.js");
  assert.equal(validated.recommended_thinking, "high");
  assert.deepEqual(validated.options, {});
  assert.deepEqual(validated.files, [
    "src/money.js",
    { path: "src/calc.js", offset: 10, limit: 16, symbols: ["roundCents"] },
    { path: "src/calc.js", offset: 40, limit: 6, symbols: ["roundCents"] },
    { path: "src/util.js", offset: 1, limit: 30 },
  ]);
  assert.deepEqual(validated.verified_pitfalls, [
    "Never use floating-point division for cents",
    "Keep zero-dependency runtime",
  ]);
  assert.deepEqual(validated.verified_invariants, ["All amounts are integer cents"]);
  assert.equal(validated.baseline_cmd, "npm test");
  assert.ok(validated.closing_anchor.say.includes("Verified pitfalls: 2"));
});

test("contextToCheckpoint rejects missing goal or non-object packet with INVALID_CONTEXT", () => {
  assert.throws(
    () => contextToCheckpoint(null),
    (err: unknown) => isRetconError(err) && err.code === "INVALID_CONTEXT",
  );
  assert.throws(
    () => contextToCheckpoint({ files: ["a.ts"] }),
    (err: unknown) => isRetconError(err) && err.code === "INVALID_CONTEXT",
  );
});

test("baseline_recorded: trimBaselineTail keeps the UTF-8-safe tail; adapter precedence; mergeContextPackets unions", () => {
  // Tail trim: within cap untouched; over cap keeps the end, notes omitted bytes, never splits a code point.
  assert.equal(trimBaselineTail("short", 100), "short");
  const log = `${"é".repeat(50)}\nFAIL money.test.js`;
  const trimmed = trimBaselineTail(log, 60);
  assert.ok(Buffer.byteLength(trimmed) <= 60, trimmed);
  assert.match(trimmed, /^\[… \d+ earlier bytes omitted\]\né+\nFAIL money\.test\.js$/);
  assert.ok(!trimmed.includes("\uFFFD"));
  assert.throws(() => trimBaselineTail("x", 0), /positive integer/);

  // Precedence: explicit option > packet; recorded > cmd at the same level; never both; content trimmed.
  const rec = { command: "npm test", content: `${"x".repeat(20_000)}\nnot ok 1`, exitCode: 1 };
  const packet = { goal: "Fix rounding", baseline_cmd: "make test", baseline_recorded: rec };
  const fromPacket = contextToCheckpoint(packet);
  assert.equal(fromPacket.baseline_cmd, undefined);
  assert.equal(fromPacket.baseline_recorded?.command, "npm test");
  assert.ok(Buffer.byteLength(fromPacket.baseline_recorded?.content ?? "") <= 16_000);
  assert.ok(fromPacket.baseline_recorded?.content.endsWith("not ok 1"));
  assert.equal(Buffer.byteLength(contextToCheckpoint(packet, { maxBaselineBytes: 100 }).baseline_recorded?.content ?? ""), 100);
  const explicitCmd = contextToCheckpoint(packet, { baseline: "pytest" });
  assert.deepEqual([explicitCmd.baseline_cmd, explicitCmd.baseline_recorded], ["pytest", undefined]);
  const explicitRec = contextToCheckpoint(packet, { baseline: "pytest", baselineRecorded: { command: "go test", content: "PASS" } });
  assert.deepEqual([explicitRec.baseline_cmd, explicitRec.baseline_recorded?.command], [undefined, "go test"]);
  assert.equal(contextToCheckpoint({ ...packet, baseline_recorded: { command: "" } }).baseline_cmd, "make test");

  // Merge: whole read subsumes slices; ranges/offset/limit coalesce within gap; symbols, targets, maps union;
  // exact duplicate notes dropped (filtering stays in the adapter); last goal/repo; last recorded beats cmd.
  const merged = mergeContextPackets([
    {
      goal: "first",
      files: ["./src/a.js", { path: "src/b.js", ranges: [[10, 20]], symbols: ["f"] }, { path: "src/c.js", offset: 50 }],
      targets: ["src/a.js"],
      pitfalls: ["p1", { text: "p2", verified: false }],
      invariants: [{ text: "i1", authority: "human" }],
      repo_map: { symbols: ["S"], tree_paths: ["src/"] },
      baseline_recorded: { command: "npm test", content: "old" },
    },
    {
      goal: "second",
      files: [{ path: "src/a.js", offset: 1, limit: 5 }, { path: "src/b.js", offset: 24, limit: 10, symbols: ["g", "f"] }, { path: "src/b.js", ranges: [{ start: 60, end: 70 }] }],
      targets: ["./src/a.js", "src/b.js"],
      write_paths: ["src/b.js"],
      pitfalls: ["p1", { text: "p2", verified: true }],
      invariants: [{ text: "i1", authority: "human" }],
      repo_map: { symbols: ["S", "T"] },
      baseline_cmd: "make test",
    },
  ]);
  assert.equal(merged.goal, "second");
  assert.deepEqual(merged.files, [
    "src/a.js",
    { path: "src/b.js", ranges: [{ start: 10, end: 33 }, { start: 60, end: 70 }], symbols: ["f", "g"] },
    { path: "src/c.js", offset: 50 },
  ]);
  assert.deepEqual(merged.targets, ["src/a.js", "src/b.js"]);
  assert.deepEqual(merged.write_paths, ["src/b.js"]);
  assert.deepEqual(merged.repo_map, { symbols: ["S", "T"], tree_paths: ["src/"] });
  assert.deepEqual(merged.pitfalls, ["p1", { text: "p2", verified: false }, { text: "p2", verified: true }]);
  assert.equal(merged.invariants?.length, 1);
  assert.deepEqual([merged.baseline_recorded?.content, merged.baseline_cmd], ["old", undefined]);
  assert.equal(mergeContextPackets([{ baseline_cmd: "a" }, { baseline_cmd: "b" }]).baseline_cmd, "b");
  const withGap = (rangeGap: number) =>
    mergeContextPackets([{ files: [{ path: "x", ranges: [[1, 2]] }] }, { files: [{ path: "x", ranges: [[4, 4]] }] }], { rangeGap }).files;
  assert.deepEqual(withGap(1), [{ path: "x", ranges: [{ start: 1, end: 4 }] }]);
  assert.deepEqual(withGap(0), [{ path: "x", ranges: [{ start: 1, end: 2 }, { start: 4, end: 4 }] }]);
  const cp = contextToCheckpoint(merged);
  assert.deepEqual(cp.verified_pitfalls, ["p1", "p2"]);
  assert.throws(() => mergeContextPackets([null]), (e: unknown) => isRetconError(e) && e.code === "INVALID_CONTEXT");
});

test("mergeContextPackets: backslash paths, string/object dedup parity, invalid baseline_recorded ignored", () => {
  const m = mergeContextPackets([
    { files: ["src\\a.ts"], pitfalls: ["foo"], invariants: ["inv"], baseline_recorded: { command: "npm test", content: "ok" } },
    {
      files: ["src/a.ts"],
      pitfalls: [{ text: "foo", verified: true }],
      invariants: [{ text: "inv", authority: "human" }, { text: "inv" }],
      baseline_recorded: {},
    },
  ]);
  assert.deepEqual(m.files, ["src/a.ts"]);
  assert.deepEqual(m.pitfalls, ["foo"]);
  assert.deepEqual(m.invariants, ["inv"]);
  assert.deepEqual(m.baseline_recorded, { command: "npm test", content: "ok" });
});

test("trimBaselineTail: cap below banner size never exceeds maxBytes or splits a code point", () => {
  const ascii = trimBaselineTail("a".repeat(100), 10);
  assert.ok(Buffer.byteLength(ascii) <= 10);
  assert.equal(ascii, "a".repeat(10));
  const multi = trimBaselineTail("é".repeat(50), 9);
  assert.ok(Buffer.byteLength(multi) <= 9);
  assert.equal(multi, "é".repeat(4));
});
