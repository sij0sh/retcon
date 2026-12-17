import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { MAX_BASELINE_RECORDED_BYTES, validateCheckpoint } from "../src/manifest.ts";

const SCHEMAS = resolve(import.meta.dirname, "..", "schemas");
const FIXTURES = join(SCHEMAS, "fixtures");
const load = (f: string) => JSON.parse(readFileSync(join(FIXTURES, f), "utf8"));

test("manifest: golden fixtures — valid-* pass, invalid-* fail", () => {
  const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".json"));
  assert.ok(files.some((f) => f.startsWith("valid-")) && files.some((f) => f.startsWith("invalid-")));
  for (const f of files) {
    if (f.startsWith("valid-")) assert.doesNotThrow(() => validateCheckpoint(load(f)), f);
    else assert.throws(() => validateCheckpoint(load(f)), /Invalid checkpoint/, f);
  }
});

test("manifest: validator reports specific errors", () => {
  const base = load("valid-minimal.json");
  assert.throws(() => validateCheckpoint({ ...base, cites: [] }), /cites: unknown field/);
  assert.throws(() => validateCheckpoint({ ...base, schema_version: 1 }), /schema_version/);
  assert.throws(() => validateCheckpoint({ ...base, task: {} }), /task\.goal: required/);
  assert.throws(() => validateCheckpoint({ ...base, files: "a.ts" }), /files: expected array/);
  assert.throws(() => validateCheckpoint({ ...base, recommended_thinking: "medium" }), /recommended_thinking/);
  // prompt_style was removed in 0.2.0 (pi-graft <=0.3.1 still sends "plain": must drop it before upgrading)
  assert.throws(() => validateCheckpoint({ ...base, options: { prompt_style: "plain" } }), /options\.prompt_style: unknown field/);
  assert.throws(() => validateCheckpoint({ ...base, continuation: { goal: "", approach: "", next: "" } }), /continuation: unknown field/);
  assert.throws(() => validateCheckpoint({ ...base, repo: { head: "nothex" } }), /repo\.head/);
  assert.throws(() => validateCheckpoint(null), /expected object/);
  const rec = { command: "npm test", content: "ok" };
  assert.doesNotThrow(() => validateCheckpoint({ ...base, baseline_recorded: { ...rec, exitCode: 1, isError: true } }));
  assert.throws(() => validateCheckpoint({ ...base, baseline_cmd: "npm test", baseline_recorded: rec }), /baseline_recorded: specify either/);
  assert.throws(() => validateCheckpoint({ ...base, baseline_recorded: { ...rec, command: "" } }), /baseline_recorded\.command/);
  assert.throws(() => validateCheckpoint({ ...base, baseline_recorded: { ...rec, exitCode: 1.5 } }), /exitCode: expected integer/);
  assert.throws(() => validateCheckpoint({ ...base, baseline_recorded: { ...rec, isError: "yes" } }), /isError: expected boolean/);
  assert.throws(() => validateCheckpoint({ ...base, baseline_recorded: { ...rec, stdout: "" } }), /baseline_recorded\.stdout: unknown field/);
  assert.throws(
    () => validateCheckpoint({ ...base, baseline_recorded: { ...rec, content: "é".repeat(MAX_BASELINE_RECORDED_BYTES / 2 + 1) } }),
    /content: exceeds 64000 bytes/,
  );
  // undefined-valued keys are treated as absent
  assert.doesNotThrow(() => validateCheckpoint({ ...base, baseline_cmd: undefined, options: { maxReadBytes: undefined } }));
});

test("manifest: schema lists exactly the fields the validator accepts", () => {
  const schema = JSON.parse(readFileSync(join(SCHEMAS, "curated-checkpoint.v2.json"), "utf8"));
  // baseline_cmd and baseline_recorded are exclusive, so no single fixture carries both.
  const keys = new Set([...Object.keys(load("valid-full.json")), ...Object.keys(load("valid-baseline-recorded.json"))]);
  assert.deepEqual(Object.keys(schema.properties).sort(), [...keys].sort());
  assert.deepEqual([...schema.required].sort(), ["closing_anchor", "files", "recommended_thinking", "schema_version", "task"]);
});
