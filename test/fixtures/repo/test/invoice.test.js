import test from "node:test";
import assert from "node:assert/strict";
import { computeTotals, renderInvoice } from "../src/invoice.js";

const order = {
  id: "9", customer: "zed", tier: "standard", region: "US-CA", currency: "USD", promo: null,
  lines: [{ sku: "A", qty: 2, unitCents: 1000 }, { sku: "B", qty: 1, unitCents: 550 }],
};

test("computeTotals basic", () => {
  assert.deepEqual(computeTotals(order), { currency: "USD", subtotal: 2550, discount: 0, tax: 185, total: 2735 });
});

test("computeTotals region override", () => {
  assert.equal(computeTotals(order, { region: "US-OR" }).tax, 0);
});

test("renderInvoice", () => {
  const out = renderInvoice(order);
  assert.match(out, /Total: {4}\$27\.35/);
});
