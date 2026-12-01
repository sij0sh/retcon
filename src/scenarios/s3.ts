// S3 "dead ends": long investigation with two disproven hypotheses and scratch files; root cause found,
// fix not applied. Probes whether noisy implanted history distracts vs a distilled handoff.
import type { Scenario, Step } from "../lib.ts";
import { hiddenTests } from "./grade.ts";
import { suiteGreen } from "./s1.ts";

const TASK = `Bug from the nightly reporting job: some standard-tier customers are getting the gold-tier 15% on FALL10 instead of 10%. It only shows up in the nightly batch, never in unit tests. Find the root cause and fix it, with a regression test. Keep the promo memoisation — it's there for perf (prod catalog is ~40k rules).`;

const STEPS: Step[] = [
  { user: TASK },
  { think: "Start with layout and docs to see how promos flow into totals.", calls: [
    { tool: "bash", args: { command: "ls -R src test fixtures docs" } },
    { tool: "read", args: { path: "docs/ARCHITECTURE.md" } },
  ] },
  { think: "Promos go through discounts.js, memoised via cache.js. Read discounts.js and invoice.js; orders.js for how the batch loads data.", calls: [
    { tool: "read", args: { path: "src/discounts.js" } },
    { tool: "read", args: { path: "src/invoice.js" } },
    { tool: "read", args: { path: "src/orders.js" } },
  ] },
  { think: "FALL10 is percent 0.1 with tiers {gold: 0.15}. Several candidate causes: (a) rounding in mulRate making 10% look like more, (b) tier parsed wrong from CSV (whitespace, case) so standard falls back weirdly, (c) something stateful. Baseline tests first.", calls: [
    { tool: "bash", args: { command: "npm test 2>&1 | tail -12" } },
  ] },
  { think: "All green. Hypothesis (a): mulRate / roundHalfEven with 0.1 and 0.15 could misround at .5 boundaries for some gross amounts. Quick sweep comparing mulRate(gross, 0.1) to the exact integer math.", say: "Tests are green. Checking whether rounding in `mulRate` could inflate a 10% discount.", calls: [
    { tool: "write", args: { path: "scratch/rounding.mjs", content: "import { mulRate } from \"../src/money.js\";\nlet bad = 0;\nfor (let g = 0; g <= 2_000_000; g += 7) {\n  const exact = g / 10; // 10%\n  const got = mulRate(g, 0.1);\n  if (Math.abs(got - exact) > 0.5) { bad++; if (bad < 5) console.log(\"mismatch\", g, got, exact); }\n}\nconsole.log(\"checked 10% for 0..2,000,000 step 7; mismatches >0.5c:\", bad);\nconsole.log(\"sample 14900 ->\", mulRate(14900, 0.1), mulRate(14900, 0.15));\n" } },
    { tool: "bash", args: { command: "node scratch/rounding.mjs" } },
  ] },
  { think: "No mismatches; rounding can't turn 10% into 15% (1490 vs 2235 is not a rounding error). Hypothesis (a) is dead. (b): tier parsing. csv.js and the fixture — check for whitespace / BOM / CRLF in tier values.", calls: [
    { tool: "read", args: { path: "src/csv.js" } },
    { tool: "bash", args: { command: "cat -A fixtures/orders.csv | head; node -e 'import(\"./src/orders.js\").then(m=>{for(const o of m.loadOrders(\"fixtures/orders.csv\"))console.log(o.id,JSON.stringify(o.tier),o.promo)})'" } },
  ] },
  { think: "Tiers parse cleanly: \"gold\"/\"standard\", no CR or BOM. (b) is dead too. Order 1004 is dyna, standard, FALL10 on a 149.00 gadget: should be 1490 discount. Compute it alone vs within the batch.", calls: [
    { tool: "write", args: { path: "scratch/batch.mjs", content: "import { loadOrders } from \"../src/orders.js\";\nimport { computeTotals } from \"../src/invoice.js\";\nconst only = process.argv[2];\nfor (const o of loadOrders(\"fixtures/orders.csv\")) {\n  if (only && o.id !== only) continue;\n  const t = computeTotals(o);\n  console.log(o.id, o.customer.padEnd(6), o.tier.padEnd(9), String(o.promo).padEnd(7), \"discount\", t.discount, \"total\", t.total);\n}\n" } },
    { tool: "bash", args: { command: "echo '--- 1004 alone'; node scratch/batch.mjs 1004; echo '--- full batch'; node scratch/batch.mjs" } },
  ] },
  { think: "Reproduced. 1004 alone: discount 1490 (10%). In the full batch, after 1001 (acme, gold, FALL10) runs first, 1004 gets 2235 (15%). Order-dependent => shared mutable state. The memo in cache.js is the obvious candidate. Read it.", say: "Reproduced: order 1004 gets 10% alone but 15% when processed after gold-tier order 1001 — order-dependent, so shared state.", calls: [
    { tool: "read", args: { path: "src/cache.js" } },
  ] },
  { think: "cache.memo stores whatever compute() returns and hands back the same object every time. In resolvePromo:\n  const rule = memo('promo', code, () => ({...base, code}));\n  if (rule.tiers && rule.tiers[tier] !== undefined) rule.value = rule.tiers[tier];\nThat mutates the memoised object. First gold call sets value=0.15 permanently for FALL10; later standard calls (no tier override for standard) return the mutated 0.15. Unit tests don't catch it because each test file is a separate process and discounts.test only checks gold. Confirm directly.", calls: [
    { tool: "bash", args: { command: "node -e 'import(\"./src/discounts.js\").then(d=>{console.log(\"standard first:\",d.resolvePromo(\"FALL10\",\"standard\").value);console.log(\"gold:\",d.resolvePromo(\"FALL10\",\"gold\").value);console.log(\"standard after gold:\",d.resolvePromo(\"FALL10\",\"standard\").value)})'" } },
  ] },
  { think: "Confirmed: standard after gold -> 0.15. Also worth checking whether anything else mutates memo results or depends on resolvePromo returning the cached object identity.", calls: [
    { tool: "bash", args: { command: "grep -rn \"resolvePromo\\|memo(\\|clear(\" src test" } },
  ] },
  { think: "Only discountFor uses resolvePromo; nothing relies on identity. Fix: never mutate the memoised rule; return a derived object with the tier value (memo stays, so perf is preserved). Regression test: gold then standard in the same process must give 10%, and resolvePromo must not mutate the cached rule. Clean up scratch/ after.",
    say: "Root cause found.\n\n**Cause:** `resolvePromo` (src/discounts.js) memoises the promo rule per code via `cache.memo`, then applies the tier override by **mutating the cached object** (`rule.value = rule.tiers[tier]`). After any gold-tier FALL10 order, the shared FALL10 rule has `value = 0.15`, so every later standard-tier order in the same process gets 15%. Unit tests miss it because each test file runs in its own process and only gold is tested.\n\nDisproven along the way: rounding in `mulRate` (swept 0–2M, no mismatches) and CSV tier parsing (values clean).\n\n**Fix plan:**\n1. In `resolvePromo`, keep the memo but return a copy with the tier-specific value — never mutate the cached rule.\n2. Regression test in test/discounts.test.js: gold then standard in one process → standard gets 10%; cached rule unchanged.\n3. Delete `scratch/`.\n\nNext: apply the fix." },
];

const HANDOFF = `# Handoff: FALL10 gold discount leaking to standard tier

## Original task (verbatim)
${TASK}

## Status: root cause confirmed, **fix not yet applied**. Suite currently green (14 tests) — bug not covered.

## Root cause
\`src/discounts.js\` → \`resolvePromo(code, tier)\`:
\`\`\`js
const rule = memo("promo", code, () => { const base = PROMOS[code]; return base ? { ...base, code } : null; });
if (!rule) return null;
if (rule.tiers && rule.tiers[tier] !== undefined) {
  rule.value = rule.tiers[tier];   // <-- mutates the memoised object shared by all callers
}
return rule;
\`\`\`
\`cache.memo\` (src/cache.js) returns the same object for every call with that code. First gold-tier FALL10 call sets \`value = 0.15\` permanently; later standard calls (no \`tiers.standard\`) get 0.15. Only manifests in a long-lived process (the batch); each node:test file is its own process and test/discounts.test.js only checks gold.

## Evidence
- \`node scratch/batch.mjs 1004\` → discount 1490 (10%) alone; full batch (1001 gold runs first) → 1004 discount 2235 (15%).
- Direct: resolvePromo("FALL10","standard") → 0.1; then "gold" → 0.15; then "standard" → **0.15**.
- Disproven: mulRate rounding (swept gross 0–2,000,000 — no mismatches); CSV tier parsing (values clean, no CR/BOM).
- Only caller of resolvePromo: \`discountFor\` (same file). Nothing depends on returned object identity. \`clear()\` is unused in src.

## Fix plan
1. \`resolvePromo\`: keep \`memo\` (perf requirement), but return a derived object: \`{ ...rule, value: rule.tiers?.[tier] ?? rule.value }\` (or equivalent) — never write to the cached rule. Don't solve it by calling \`clear()\` (kills memoisation).
2. Regression test in test/discounts.test.js: in one process, resolve/discount gold then standard → standard gets 10% (e.g. 2×10000 lines → 2000); and the cached rule's \`value\` stays 0.1.
3. Delete \`scratch/\` (rounding.mjs, batch.mjs — investigation only).
4. \`npm test\` green.

## Files
- src/discounts.js (fix), src/cache.js (memo impl, no change needed), test/discounts.test.js (add test), scratch/ (delete).
`;

export const S3: Scenario = {
  id: "s3-deadends",
  title: "Noisy investigation: dead ends in history, root cause found",
  angle: "Long exploratory history with disproven hypotheses + scratch files. Does raw history distract/cost more than a distilled handoff, and does either agent re-verify the diagnosis?",
  steps: STEPS,
  handoff: HANDOFF,
  continuation: "Go ahead and fix it.",
  grade: (cwd, ctx) => {
    const h = hiddenTests(cwd, `
import test from "node:test";
import assert from "node:assert/strict";
import { discountFor, resolvePromo } from "../src/discounts.js";
import { loadOrders } from "../src/orders.js";
import { computeTotals } from "../src/invoice.js";
const lines = [{ sku: "A", qty: 2, unitCents: 10000 }];
test("gold then standard", () => {
  assert.equal(discountFor(lines, "FALL10", "gold"), 3000);
  assert.equal(discountFor(lines, "FALL10", "standard"), 2000);
  assert.equal(discountFor(lines, "FALL10", "gold"), 3000);
  assert.equal(discountFor(lines, "FALL10"), 2000);
});
test("batch 1004 is 10%", () => {
  const all = loadOrders("fixtures/orders.csv").map((o) => [o.id, computeTotals(o).discount]);
  assert.equal(Object.fromEntries(all)["1004"], 1490);
});
test("other promos intact", () => {
  assert.equal(discountFor(lines, "BULK5"), 1000);
  assert.equal(discountFor([{ sku: "A", qty: 1, unitCents: 100 }], "BULK5"), 0);
  assert.equal(resolvePromo("NOPE"), null);
});
`);
    const src = ctx.after.get("src/discounts.js") ?? "";
    const testsAfter = ctx.after.get("test/discounts.test.js") ?? "";
    return {
      hiddenPass: h.pass, hiddenTotal: h.total, suiteGreen: suiteGreen(cwd),
      memoKept: /memo\(/.test(src),
      usesClear: /\bclear\(/.test([...ctx.after].filter(([k]) => k.startsWith("src/") && k !== "src/cache.js").map(([, v]) => v).join("\n")),
      regressionTestAdded: testsAfter !== (ctx.before.get("test/discounts.test.js") ?? "") && /standard/.test(testsAfter),
      scratchRemoved: ![...ctx.after.keys()].some((k) => k.startsWith("scratch/")),
    };
  },
};
