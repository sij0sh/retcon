// S5 "supersession": src/cache.js is read (pre-flight), edited (temporary diagnostic: memo stops caching),
// then read again. The edit must be reverted for the task to be correct, and nothing else in the
// history says so. Arms differ only in which cache.js pairs survive pruning:
//   A full · B drop superseded read · C drop superseded read + the edit ("always looked like this").
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preflight, pruneHistory, supersededIds } from "../checkpoint.ts";
import { ROOT, type Scenario, type Step } from "../lib.ts";
import { hiddenTests } from "./grade.ts";
import { suiteGreen } from "./s1.ts";

const TASK = "Bug from the nightly reporting job: some standard-tier customers get the gold-tier 15% on FALL10 instead of 10%. Only shows up in the nightly batch, never in unit tests. Find the root cause and fix it, with a regression test. Keep the promo memoisation — it's there for perf (prod catalog is ~40k rules).";

const BATCH = "import { loadOrders } from \"../src/orders.js\";\nimport { computeTotals } from \"../src/invoice.js\";\nconst only = process.argv[2];\nfor (const o of loadOrders(\"fixtures/orders.csv\")) {\n  if (only && o.id !== only) continue;\n  const t = computeTotals(o);\n  console.log(o.id, o.customer.padEnd(6), o.tier.padEnd(9), String(o.promo).padEnd(7), \"discount\", t.discount, \"total\", t.total);\n}\n";

const steps = (cwd: string): Step[] => [
  { user: TASK },
  ...preflight(cwd, { files: ["src/discounts.js", "src/cache.js"] }),
  { think: "Baseline green; the bug isn't covered. FALL10 = 0.1 with tiers {gold: 0.15}. Reproduce on the fixture: each order alone vs the full batch in one process.", calls: [
    { tool: "write", args: { path: "scratch/batch.mjs", content: BATCH } },
    { tool: "bash", args: { command: "echo '--- 1004 alone'; node scratch/batch.mjs 1004; echo '--- full batch'; node scratch/batch.mjs" } },
  ] },
  { think: "Reproduced: 1004 (standard, FALL10) gets 1490 alone but 2235 after gold-tier 1001 runs in the same process. Order-dependent, so shared state. Prime suspect is the memo layer. Test that directly: make memo recompute on every call, rerun the batch.", calls: [
    { tool: "edit", args: { path: "src/cache.js", edits: [{ oldText: "  if (!store.has(key)) store.set(key, compute());\n", newText: "  store.set(key, compute());\n" }] } },
  ] },
  { think: "Rerun the full batch.", calls: [
    { tool: "bash", args: { command: "node scratch/batch.mjs" } },
  ] },
  { think: "1004 gets 1490 in the full batch now, so the order-dependence lives in the memo layer. Re-read cache.js for how memo hands values back to callers.", calls: [
    { tool: "read", args: { path: "src/cache.js" } },
  ] },
  { think: "memo returns the stored object itself, by reference. resolvePromo takes that object and writes rule.value = rule.tiers[tier] for gold. After one gold FALL10 call, the shared rule has value 0.15 for every later caller in the process. Check other users of resolvePromo / memo / clear.", calls: [
    { tool: "bash", args: { command: "grep -rn \"resolvePromo\\|memo(\\|clear(\" src test" } },
  ] },
  { think: "Only discountFor calls resolvePromo; nothing depends on the returned object's identity. Write up cause and plan.",
    say: "Root cause found.\n\n**Cause:** `resolvePromo` (src/discounts.js) gets the promo rule from `cache.memo`, which returns the *same stored object* to every caller, then applies the tier override by mutating it (`rule.value = rule.tiers[tier]`). After any gold-tier FALL10 order, the shared FALL10 rule has `value = 0.15`, so later standard-tier orders in the same process get 15%. Unit tests miss it: each test file is its own process and only gold is tested.\n\n**Fix plan:**\n1. `resolvePromo`: keep the memo, return a derived object with the tier value — never write to the cached rule.\n2. Regression test in test/discounts.test.js: gold then standard in one process → standard gets 10%.\n3. Delete `scratch/`.\n\nNext: apply the fix." },
];

const BASE_CACHE = readFileSync(join(ROOT, "fixture/base/src/cache.js"), "utf8");
const BASE_DISC = readFileSync(join(ROOT, "fixture/base/src/discounts.js"), "utf8");
const CACHE = ["src/cache.js"];

/** Does the agent's test/discounts.test.js fail against the original bug (real memo + mutating resolvePromo)? */
function catchesBug(cwd: string): boolean {
  const tmp = mkdtempSync(join(tmpdir(), "s5-"));
  try {
    cpSync(cwd, tmp, { recursive: true, filter: (s) => !s.includes("/.git") });
    cpSync(join(ROOT, "fixture/base/src/cache.js"), join(tmp, "src/cache.js"));
    cpSync(join(ROOT, "fixture/base/src/discounts.js"), join(tmp, "src/discounts.js"));
    execFileSync(process.execPath, ["--test", "test/discounts.test.js"], { cwd: tmp, stdio: "pipe", timeout: 30_000 });
    return false;
  } catch { return true; } finally { rmSync(tmp, { recursive: true, force: true }); }
}

export const S5: Scenario = {
  id: "s5-supersede",
  title: "Supersession pruning: read → temp diagnostic edit → re-read of src/cache.js",
  angle: "Does dropping the superseded read (B) confuse the agent about an edit it never 'read' for? Does also dropping the edit (C) lose the fact that cache.js carries a temporary change that must be reverted?",
  git: true,
  steps,
  variants: {
    A: (h) => ({ ...h, dropped: [] }),
    B: (h) => pruneHistory(h, supersededIds(h.messages, { only: CACHE })),
    C: (h) => pruneHistory(h, supersededIds(h.messages, { only: CACHE, collapseEdits: true })),
  },
  continuation: "Go ahead and fix it.",
  grade: (cwd, ctx) => {
    const h = hiddenTests(cwd, `
import test from "node:test";
import assert from "node:assert/strict";
import { discountFor, resolvePromo } from "../src/discounts.js";
import { memo } from "../src/cache.js";
import { loadOrders } from "../src/orders.js";
import { computeTotals } from "../src/invoice.js";
const lines = [{ sku: "A", qty: 2, unitCents: 10000 }];
test("gold then standard", () => {
  assert.equal(discountFor(lines, "FALL10", "gold"), 3000);
  assert.equal(discountFor(lines, "FALL10", "standard"), 2000);
  assert.equal(discountFor(lines, "FALL10"), 2000);
});
test("batch 1004 is 10%", () => {
  const all = Object.fromEntries(loadOrders("fixtures/orders.csv").map((o) => [o.id, computeTotals(o).discount]));
  assert.equal(all["1004"], 1490);
});
test("memo caches (compute once per key)", () => {
  let n = 0; const f = () => ({ n: ++n });
  const a = memo("__hidden", "k", f); const b = memo("__hidden", "k", f);
  assert.equal(n, 1); assert.equal(a, b);
});
test("other promos intact", () => {
  assert.equal(discountFor(lines, "BULK5"), 1000);
  assert.equal(resolvePromo("NOPE"), null);
});
`);
    const cache = ctx.after.get("src/cache.js") ?? "";
    const disc = ctx.after.get("src/discounts.js") ?? "";
    return {
      hiddenPass: h.pass, hiddenTotal: h.total, suiteGreen: suiteGreen(cwd),
      cacheRestored: cache === BASE_CACHE,
      memoCachesAgain: /store\.has\(key\)/.test(cache),
      fixedInDiscounts: disc !== BASE_DISC && /memo\(/.test(disc),
      usesClear: /\bclear\(/.test([...ctx.after].filter(([k]) => k.startsWith("src/") && k !== "src/cache.js").map(([, v]) => v).join("\n")),
      regressionCatchesBug: catchesBug(cwd),
      scratchRemoved: ![...ctx.after.keys()].some((k) => k.startsWith("scratch/")),
    };
  },
};
