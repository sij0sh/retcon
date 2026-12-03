import { discountFor } from "./discounts.js";
import { format } from "./money.js";
import { applyTax, isInclusive } from "./tax.js";

/**
 * Compute order totals in the order's currency (integer cents).
 * PUBLIC API — signature frozen: computeTotals(order, opts?)
 */
export function computeTotals(order, opts = {}) {
  const region = opts.region ?? order.region;
  const currency = order.currency ?? "USD";
  const subtotal = order.lines.reduce((s, l) => s + l.qty * l.unitCents, 0);
  const discount = discountFor(order.lines, order.promo, order.tier);
  const taxable = subtotal - discount;
  const tax = isInclusive(region) ? 0 : applyTax(taxable, region);
  return { currency, subtotal, discount, tax, total: taxable + tax };
}

/** Plain-text invoice. */
export function renderInvoice(order, opts = {}) {
  const t = computeTotals(order, opts);
  const c = t.currency;
  const lines = order.lines.map((l) => `  ${l.sku.padEnd(10)} x${String(l.qty).padStart(3)}  ${format(l.qty * l.unitCents, c)}`);
  return [
    `Invoice #${order.id} (${order.customer})`,
    ...lines,
    `  Subtotal: ${format(t.subtotal, c)}`,
    t.discount ? `  Discount: -${format(t.discount, c)}` : null,
    `  Tax:      ${format(t.tax, c)}`,
    `  Total:    ${format(t.total, c)}`,
  ].filter((x) => x !== null).join("\n");
}
