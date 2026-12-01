import test from "node:test";
import assert from "node:assert/strict";
import { discountFor } from "../src/discounts.js";

const lines = [{ sku: "A", qty: 2, unitCents: 10000 }];

test("FALL10 gold gets 15%", () => {
  assert.equal(discountFor(lines, "FALL10", "gold"), 3000);
});

test("BULK5 requires minQty", () => {
  assert.equal(discountFor([{ sku: "A", qty: 1, unitCents: 100 }], "BULK5"), 0);
  assert.equal(discountFor(lines, "BULK5"), 1000);
});
