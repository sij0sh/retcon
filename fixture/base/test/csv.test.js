import test from "node:test";
import assert from "node:assert/strict";
import { parseCsv, toCsv } from "../src/csv.js";

test("parseCsv header rows", () => {
  assert.deepEqual(parseCsv("a,b\n1,2\n"), [{ a: "1", b: "2" }]);
});

test("quoted fields", () => {
  assert.deepEqual(parseCsv('a\n"x,""y"""\n', { header: true }), [{ a: 'x,"y"' }]);
});

test("toCsv round trip", () => {
  const rows = [["a", "b"], ["1", "x,y"]];
  assert.deepEqual(parseCsv(toCsv(rows), { header: false }), rows);
});
