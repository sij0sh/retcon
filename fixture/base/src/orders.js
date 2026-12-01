import { readFileSync } from "node:fs";
import { parseCsv } from "./csv.js";
import { toCents } from "./money.js";

/** Load orders from a CSV export, grouping line rows by order id. */
export function loadOrders(path, opts = {}) {
  const rows = parseCsv(readFileSync(path, "utf8"), { delimiter: opts.delimiter ?? ";" });
  const byId = new Map();
  for (const r of rows) {
    let o = byId.get(r.id);
    if (!o) {
      o = { id: r.id, customer: r.customer, tier: r.tier, region: r.region, currency: r.currency, promo: r.promo || null, lines: [] };
      byId.set(r.id, o);
    }
    o.lines.push({ sku: r.sku, qty: Number(r.qty), unitCents: toCents(r.unit_price) });
  }
  return [...byId.values()];
}
