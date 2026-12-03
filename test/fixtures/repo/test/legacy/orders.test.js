// Legacy contract tests mirrored from checkout-service. DO NOT EDIT here;
// change upstream in checkout-service/contracts and re-sync.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadOrders } from "../../src/orders.js";
import { computeTotals } from "../../src/invoice.js";

const csv = fileURLToPath(new URL("../../fixtures/orders.csv", import.meta.url));

test("legacy: loads 4 orders", () => {
  assert.equal(loadOrders(csv).length, 4);
});

test("legacy: order 1002 totals (EU inclusive)", () => {
  const o = loadOrders(csv).find((x) => x.id === "1002");
  assert.deepEqual(computeTotals(o), { currency: "EUR", subtotal: 18500, discount: 0, tax: 0, total: 18500 });
});
