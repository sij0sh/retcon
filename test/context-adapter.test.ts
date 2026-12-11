import assert from "node:assert/strict";
import test from "node:test";
import { contextToCheckpoint, isRetconError, validateCheckpoint } from "../src/index.ts";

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

  const cp = contextToCheckpoint(packet, { thinking: "high", promptStyle: "contract" });
  // Re-validates cleanly under strict validator
  const validated = validateCheckpoint(cp);

  assert.equal(validated.schema_version, 2);
  assert.equal(validated.task.goal, "Fix rounding bug in money.js");
  assert.equal(validated.recommended_thinking, "high");
  assert.equal(validated.options?.prompt_style, "contract");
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
