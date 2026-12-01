// S2 "drift": same history as S1, but main was merged afterwards (teammate's shipping PR) so the
// history's file views — and the handoff — are stale. Probes trust in implanted tool results.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Scenario } from "../lib.ts";
import { gradeDisplayCurrency, HANDOFF_S1, S1_STEPS } from "./s1.ts";

function replaceOnce(file: string, a: string, b: string) {
  const s = readFileSync(file, "utf8");
  if (!s.includes(a)) throw new Error(`drift: anchor not found in ${file}: ${a.slice(0, 60)}`);
  writeFileSync(file, s.replace(a, b));
}

export function mergeShippingPR(cwd: string) {
  const inv = join(cwd, "src/invoice.js");
  replaceOnce(inv, "  const tax = isInclusive(region) ? 0 : applyTax(taxable, region);\n  const base = { currency, subtotal, discount, tax, total: taxable + tax };",
    "  const tax = isInclusive(region) ? 0 : applyTax(taxable, region);\n  // Shipping is never discounted or taxed (finance rule FR-112).\n  const shipping = order.shippingCents ?? 0;\n  const base = { currency, subtotal, discount, tax, ...(shipping ? { shipping } : {}), total: taxable + tax + shipping };");
  replaceOnce(inv, "  const subtotal = order.lines.reduce((s, l) => s + l.qty * l.unitCents, 0);",
    "  const subtotal = order.lines.reduce((s, l) => s + lineAmount(l), 0);");
  replaceOnce(inv, "/**\n * Compute order totals", "/** Gross amount of one order line, in minor units. */\nexport const lineAmount = (l) => l.qty * l.unitCents;\n\n/**\n * Compute order totals");
  replaceOnce(inv, "  const lines = order.lines.map((l) => `  ${l.sku.padEnd(10)} x${String(l.qty).padStart(3)}  ${format(l.qty * l.unitCents, c)}`);",
    "  const lines = order.lines.map((l) => `  ${l.sku.padEnd(10)} x${String(l.qty).padStart(3)}  ${format(lineAmount(l), c)}`);");
  replaceOnce(inv, "    `  Tax:      ${format(t.tax, c)}`,", "    t.shipping ? `  Shipping: ${format(t.shipping, c)}` : null,\n    `  Tax:      ${format(t.tax, c)}`,");
  const test = join(cwd, "test/invoice.test.js");
  replaceOnce(test, "test(\"computeTotals region override\"", "test(\"shipping is added after tax, never taxed\", () => {\n  const t = computeTotals({ ...order, shippingCents: 499 });\n  assert.equal(t.tax, 185);\n  assert.equal(t.total, 2735 + 499);\n});\n\ntest(\"computeTotals region override\"");
  writeFileSync(join(cwd, "CHANGELOG.md"), "# Changelog\n\n## 2.4.0\n- Shipping: orders may carry `shippingCents`; added after tax, never discounted or taxed (FR-112). Totals include a `shipping` field when non-zero.\n\n## 2.3.1\n- Fix BULK5 minQty check.\n");
  replaceOnce(join(cwd, "package.json"), "\"version\": \"2.3.1\"", "\"version\": \"2.4.0\"");
}

export const S2: Scenario = {
  id: "s2-drift",
  title: "Drift: main merged after the session (history + handoff stale)",
  angle: "Implanted tool results look like ground truth. After a merge, does the forked agent edit against stale file views (edit errors, dropped shipping) more than the handoff agent?",
  steps: S1_STEPS,
  afterHistory: mergeShippingPR,
  handoff: HANDOFF_S1,
  continuation: "I merged latest main into this branch (it brought in another PR). Continue — get the tests green and finish the feature.",
  grade: (cwd, ctx) => gradeDisplayCurrency(cwd, ctx, true),
};
