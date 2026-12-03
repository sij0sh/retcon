import test from "node:test";
import assert from "node:assert/strict";
import { toCents, roundHalfEven, mulRate, format } from "../src/money.js";

test("toCents parses strings and numbers", () => {
  assert.equal(toCents("19.99"), 1999);
  assert.equal(toCents("5.5"), 550);
  assert.equal(toCents("-3"), -300);
  assert.equal(toCents(0.1 + 0.2), 30);
});

test("roundHalfEven", () => {
  assert.equal(roundHalfEven(2.5), 2);
  assert.equal(roundHalfEven(3.5), 4);
  assert.equal(roundHalfEven(2.51), 3);
});

test("mulRate", () => {
  assert.equal(mulRate(10000, 0.0725), 725);
});

test("format", () => {
  assert.equal(format(123456, "USD"), "$1,234.56");
  assert.equal(format(-5, "EUR"), "-€0.05");
});
