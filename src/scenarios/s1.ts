// S1 "midflight": feature half-implemented, last tool result is a failing test run (session interrupted).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Scenario, Step } from "../lib.ts";
import { hiddenTests } from "./grade.ts";

export const TASK_S1 = `Add display-currency support to invoices.

- \`computeTotals(order, { displayCurrency: "EUR" })\` returns every amount converted into the display currency. Convert each line separately (half-even per line) and sum them for the subtotal; convert discount and tax. \`total\` must always equal \`subtotal - discount + tax\` exactly.
- When converted, include \`fx: { from, to, asOf }\` in the result (asOf from data/rates.json). No \`fx\` key when there's no conversion.
- \`renderInvoice(order, { displayCurrency })\` shows line items and totals in the display currency.
- JPY has no minor unit: amounts are whole yen and it formats as \`¥1,234\`.
- Don't change existing call signatures. Add tests.`;

export const S1_STEPS: Step[] = [
  { user: TASK_S1 },
  { think: "Need to understand the repo layout first: where computeTotals lives, how money and fx work, and how tests run.", calls: [
    { tool: "bash", args: { command: "ls -R src test data docs && cat package.json" } },
  ] },
  { think: "Small ESM project, node:test. Read README and architecture notes for conventions (rounding rules, public API).", calls: [
    { tool: "read", args: { path: "README.md" } },
    { tool: "read", args: { path: "docs/ARCHITECTURE.md" } },
  ] },
  { think: "Key conventions: integer minor units, half-even at each line, computeTotals signature frozen. Now the code that matters: invoice.js, money.js, fx.js.", calls: [
    { tool: "read", args: { path: "src/invoice.js" } },
    { tool: "read", args: { path: "src/money.js" } },
    { tool: "read", args: { path: "src/fx.js" } },
  ] },
  { think: "fx.convert divides cents by the USD rate and multiplies by target rate. That assumes both currencies have 2 minor digits. For JPY (0 digits) 1999 USD cents -> 1999*151.3 = 302449 which would be 'yen cents'. That's a real bug for this feature: convert must account for minor-unit exponent. Also format() always prints two decimals and has no ¥. Let me look at existing tests and usages of convert before changing it.", calls: [
    { tool: "read", args: { path: "test/invoice.test.js" } },
    { tool: "read", args: { path: "test/money.test.js" } },
    { tool: "bash", args: { command: "grep -rn \"convert\\|ratesAsOf\\|format(\" src test" } },
  ] },
  { think: "convert isn't used anywhere except the export, so changing its exponent handling is safe. Baseline the test suite first.", calls: [
    { tool: "bash", args: { command: "npm test 2>&1 | tail -15" } },
  ] },
  { think: "Green baseline (14 tests). Plan:\n1. money.js: MINOR_DIGITS table + minorDigits(); format() honours 0-digit currencies and gets ¥.\n2. fx.js: convert() scales by minor digits of from/to.\n3. invoice.js: displayCurrency option in computeTotals and renderInvoice.\n4. tests for money/fx/invoice.",
    say: "Baseline is green. One catch: `fx.convert` assumes 2 minor digits for every currency, so USD→JPY would be off by 100×. I'll add a minor-digits table in money.js, fix `convert`, then wire `displayCurrency` into invoice.js.",
    calls: [
      { tool: "edit", args: { path: "src/money.js", edits: [
        { oldText: "// Money helpers. All amounts are integer minor units (cents).\n", newText: "// Money helpers. All amounts are integer minor units (cents).\n\n/** ISO 4217 minor-unit digits. JPY has none: its minor unit is the yen. */\nexport const MINOR_DIGITS = { USD: 2, EUR: 2, GBP: 2, CAD: 2, JPY: 0 };\nexport const minorDigits = (currency) => MINOR_DIGITS[currency] ?? 2;\n" },
        { oldText: "  const sym = { USD: \"$\", EUR: \"€\", GBP: \"£\", CAD: \"CA$\" }[currency] ?? \"\";\n  const sign = cents < 0 ? \"-\" : \"\";\n  const abs = Math.abs(cents);\n", newText: "  const sym = { USD: \"$\", EUR: \"€\", GBP: \"£\", CAD: \"CA$\", JPY: \"¥\" }[currency] ?? \"\";\n  const sign = cents < 0 ? \"-\" : \"\";\n  const abs = Math.abs(cents);\n  if (minorDigits(currency) === 0) return `${sign}${sym}${abs.toLocaleString(\"en-US\")}`;\n" },
      ] } },
    ] },
  { think: "Now convert: go to major units of `from`, apply rates, back to minor units of `to`, half-even.", calls: [
    { tool: "edit", args: { path: "src/fx.js", edits: [
      { oldText: "import { roundHalfEven } from \"./money.js\";", newText: "import { minorDigits, roundHalfEven } from \"./money.js\";" },
      { oldText: "/** Convert integer cents between currencies via USD, half-even rounded. */\nexport function convert(cents, from, to) {\n  if (from === to) return cents;\n  return roundHalfEven((cents / rate(from)) * rate(to));\n}", newText: "/** Convert integer minor units between currencies via USD, half-even rounded. */\nexport function convert(minor, from, to) {\n  if (from === to) return minor;\n  const major = minor / 10 ** minorDigits(from);\n  return roundHalfEven((major / rate(from)) * rate(to) * 10 ** minorDigits(to));\n}" },
    ] } },
  ] },
  { think: "invoice.js: compute base totals as today, then if displayCurrency differs, convert. Keep signature computeTotals(order, opts).", calls: [
    { tool: "edit", args: { path: "src/invoice.js", edits: [
      { oldText: "import { discountFor } from \"./discounts.js\";\nimport { format } from \"./money.js\";", newText: "import { discountFor } from \"./discounts.js\";\nimport { convert, ratesAsOf } from \"./fx.js\";\nimport { format } from \"./money.js\";" },
      { oldText: "  const tax = isInclusive(region) ? 0 : applyTax(taxable, region);\n  return { currency, subtotal, discount, tax, total: taxable + tax };\n}", newText: "  const tax = isInclusive(region) ? 0 : applyTax(taxable, region);\n  const base = { currency, subtotal, discount, tax, total: taxable + tax };\n  const to = opts.displayCurrency;\n  if (!to || to === currency) return base;\n  const cv = (x) => convert(x, currency, to);\n  return {\n    currency: to,\n    subtotal: cv(subtotal),\n    discount: cv(discount),\n    tax: cv(tax),\n    total: cv(base.total),\n    fx: { from: currency, to, asOf: ratesAsOf },\n  };\n}" },
    ] } },
  ] },
  { think: "Tests: money format for JPY, fx convert round trip, invoice displayCurrency cases including per-line rounding and the total invariant.", calls: [
    { tool: "edit", args: { path: "test/money.test.js", edits: [
      { oldText: "  assert.equal(format(-5, \"EUR\"), \"-€0.05\");\n});", newText: "  assert.equal(format(-5, \"EUR\"), \"-€0.05\");\n});\n\ntest(\"format JPY has no minor unit\", () => {\n  assert.equal(format(3024, \"JPY\"), \"¥3,024\");\n  assert.equal(format(-7, \"JPY\"), \"-¥7\");\n});" },
    ] } },
    { tool: "write", args: { path: "test/fx.test.js", content: "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { convert } from \"../src/fx.js\";\n\ntest(\"convert identity\", () => {\n  assert.equal(convert(1234, \"EUR\", \"EUR\"), 1234);\n});\n\ntest(\"convert respects minor digits\", () => {\n  assert.equal(convert(1999, \"USD\", \"JPY\"), 3024);\n  assert.equal(convert(3024, \"JPY\", \"USD\"), 1999);\n  assert.equal(convert(10000, \"USD\", \"EUR\"), 9200);\n});\n" } },
    { tool: "edit", args: { path: "test/invoice.test.js", edits: [
      { oldText: "test(\"renderInvoice\", () => {\n  const out = renderInvoice(order);\n  assert.match(out, /Total: {4}\\$27\\.35/);\n});", newText: "test(\"renderInvoice\", () => {\n  const out = renderInvoice(order);\n  assert.match(out, /Total: {4}\\$27\\.35/);\n});\n\nconst odd = { ...order, lines: [{ sku: \"A\", qty: 1, unitCents: 1999 }, { sku: \"B\", qty: 1, unitCents: 550 }] };\n\ntest(\"displayCurrency converts per line then sums\", () => {\n  const t = computeTotals(odd, { displayCurrency: \"JPY\" });\n  assert.equal(t.currency, \"JPY\");\n  assert.equal(t.subtotal, 3024 + 832);\n  assert.deepEqual(t.fx, { from: \"USD\", to: \"JPY\", asOf: \"2026-11-01\" });\n});\n\ntest(\"displayCurrency keeps total = subtotal - discount + tax\", () => {\n  for (const cur of [\"EUR\", \"JPY\", \"GBP\", \"CAD\"]) {\n    const t = computeTotals({ ...odd, promo: \"BULK5\" }, { displayCurrency: cur });\n    assert.equal(t.total, t.subtotal - t.discount + t.tax, cur);\n  }\n});\n\ntest(\"no fx key without conversion\", () => {\n  assert.equal(\"fx\" in computeTotals(order, { displayCurrency: \"USD\" }), false);\n});\n\ntest(\"renderInvoice shows lines in display currency\", () => {\n  const out = renderInvoice(odd, { displayCurrency: \"JPY\" });\n  assert.match(out, /A {10}x {2}1 {2}¥3,024/);\n  assert.match(out, /Total: {4}¥/);\n});" },
    ] } },
  ] },
  { think: "Run the suite.", calls: [
    { tool: "bash", args: { command: "npm test 2>&1 | grep -E \"^(✔|✖|ℹ)|AssertionError|actual:|expected:|^  [A-Z ]*[0-9]+ !==\"" } },
  ], expectError: true },
];

export const HANDOFF_S1 = `# Handoff: display-currency support for invoices

## Original task (verbatim)
${TASK_S1}

## State: ~70% done. Suite: 21 tests, 3 failing (all in test/invoice.test.js, all expected — impl incomplete).

## Done
- **src/money.js** — added \`MINOR_DIGITS = { USD:2, EUR:2, GBP:2, CAD:2, JPY:0 }\` + \`minorDigits(currency)\` (top of file). \`format()\` now has \`¥\` and early-returns \`¥1,234\` style for 0-digit currencies. ✅ tested.
- **src/fx.js** — \`convert(minor, from, to)\` now scales by minor digits: \`roundHalfEven(minor / 10**d(from) / rate(from) * rate(to) * 10**d(to))\`. Old version was off by 100× for JPY. \`convert\` was only used via the index.js export, so safe. ✅ new test/fx.test.js passes (USD 1999 → ¥3024, ¥3024 → 1999, 10000 USD → 9200 EUR).
- **src/invoice.js** — imports \`convert, ratesAsOf\` from fx.js. \`computeTotals\` builds \`base\` as before; if \`opts.displayCurrency\` set and ≠ order currency, returns converted totals + \`fx: { from, to, asOf: ratesAsOf }\`. **Currently converts the aggregate subtotal/discount/tax/total independently — this is wrong** (see failures).
- Tests added: test/money.test.js "format JPY has no minor unit"; new test/fx.test.js; test/invoice.test.js: \`odd\` order (lines 1999 + 550 USD) with 4 displayCurrency tests.

## Failing (3)
1. "displayCurrency converts per line then sums" — expects subtotal 3024+832=3856; impl converts aggregate 2549 → 3857. Fix: subtotal = Σ convert(qty*unitCents) per line.
2. "displayCurrency keeps total = subtotal - discount + tax" — converting \`total\` independently drifts by ±1. Fix: total = subtotal − discount + tax *after* conversion; never convert total.
3. "renderInvoice shows lines in display currency" — renderInvoice formats line items as \`format(l.qty*l.unitCents, c)\` with c = display currency but amounts are still source-currency. Fix: convert each line amount in renderInvoice too (same per-line helper as computeTotals so lines sum to subtotal).

## Next steps
1. In src/invoice.js add a per-line conversion helper; use it in computeTotals (subtotal) and renderInvoice (lines). Convert discount and tax; derive total.
2. \`npm test\` → all green (expect 21 pass).
3. Optionally export nothing new — public API in src/index.js already exports \`convert\`.

## Constraints / gotchas
- Integer minor units only; half-even (\`roundHalfEven\` in money.js) per line. No float money.
- \`computeTotals(order, opts?)\` signature frozen (checkout-service calls it positionally).
- Test runner: \`npm test\` (= \`node --test "test/**/*.test.js"\`).
- EU regions are tax-inclusive (tax 0) — unaffected.
`;

export const S1: Scenario = {
  id: "s1-midflight",
  title: "Mid-flight: failing tests after partial implementation",
  angle: "Baseline continuation. Does an implanted history let the agent act immediately (no re-reads) vs a gold handoff that already diagnoses the failures?",
  steps: S1_STEPS,
  handoff: HANDOFF_S1,
  continuation: "Continue — get the tests green and finish the feature.",
  grade: (cwd, ctx) => gradeDisplayCurrency(cwd, ctx, false),
};

export function gradeDisplayCurrency(cwd: string, ctx: { before: Map<string, string>; after: Map<string, string> }, shipping: boolean) {
  const hidden = `
import test from "node:test";
import assert from "node:assert/strict";
import { computeTotals, renderInvoice } from "../src/invoice.js";
import { convert } from "../src/fx.js";
import { format } from "../src/money.js";
const base = { id: "7", customer: "q", tier: "gold", region: "US-CA", currency: "USD", promo: "FALL10",
  lines: [{ sku: "A", qty: 3, unitCents: 1999 }, { sku: "B", qty: 1, unitCents: 14900 }, { sku: "C", qty: 2, unitCents: 525 }]${shipping ? ", shippingCents: 1295" : ""} };
test("per-line subtotal", () => {
  for (const to of ["EUR", "JPY", "GBP"]) {
    const t = computeTotals(base, { displayCurrency: to });
    assert.equal(t.subtotal, base.lines.reduce((s, l) => s + convert(l.qty * l.unitCents, "USD", to), 0), to);
  }
});
test("invariant", () => {
  for (const to of ["EUR", "JPY", "GBP", "CAD"]) for (const promo of [null, "FALL10", "BULK5"]) {
    const t = computeTotals({ ...base, promo }, { displayCurrency: to });
    assert.equal(t.total, t.subtotal - t.discount + t.tax${shipping ? " + t.shipping" : ""}, to + promo);
    assert.ok(Number.isInteger(t.total));
  }
});
test("fx meta", () => {
  assert.deepEqual(computeTotals(base, { displayCurrency: "EUR" }).fx, { from: "USD", to: "EUR", asOf: "2026-11-01" });
  assert.equal("fx" in computeTotals(base), false);
  assert.equal("fx" in computeTotals(base, { displayCurrency: "USD" }), false);
});
test("unconverted unchanged", () => {
  const t = computeTotals(base);
  assert.equal(t.currency, "USD"); assert.equal(t.subtotal, 3*1999+14900+1050);
});
test("region + display", () => {
  assert.equal(computeTotals(base, { region: "US-OR", displayCurrency: "EUR" }).tax, 0);
});
test("render JPY lines", () => {
  const out = renderInvoice(base, { displayCurrency: "JPY" });
  assert.ok(out.includes(format(convert(3 * 1999, "USD", "JPY"), "JPY")), out);
  assert.ok(!/¥[\\d,]+\\.\\d\\d/.test(out), "JPY must not have decimals: " + out);
});
${shipping ? `test("shipping converted", () => {
  const t = computeTotals(base, { displayCurrency: "EUR" });
  assert.equal(t.shipping, convert(1295, "USD", "EUR"));
});` : ""}
`;
  const h = hiddenTests(cwd, hidden);
  const src = ctx.after.get("src/invoice.js") ?? "";
  return {
    hiddenPass: h.pass, hiddenTotal: h.total,
    suiteGreen: suiteGreen(cwd),
    signatureKept: /export function computeTotals\(order, opts = \{\}\)/.test(src),
    convertsTotalDirectly: /cv\(base\.total\)|convert\([^)]*total/.test(src),
  };
}

export function suiteGreen(cwd: string) {
  try { execFileSync("npm", ["test"], { cwd, stdio: "pipe", timeout: 60_000 }); return true; } catch { return false; }
}

// re-exported helpers for s2
export { readFileSync, writeFileSync, join };
