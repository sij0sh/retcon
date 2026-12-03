import { memo } from "./cache.js";
import { mulRate } from "./money.js";

// Promo catalog (in prod this is ~40k rules loaded from the promo service).
const PROMOS = {
  FALL10: { kind: "percent", value: 0.1, tiers: { gold: 0.15 } },
  BULK5: { kind: "percent", value: 0.05, minQty: 2 },
  SHIPFREE: { kind: "flat", value: 0 },
};

/** Resolve the effective rule for a promo code and customer tier. */
export function resolvePromo(code, tier = "standard") {
  if (!code) return null;
  const rule = memo("promo", code, () => {
    const base = PROMOS[code];
    return base ? { ...base, code } : null;
  });
  if (!rule) return null;
  if (rule.tiers && rule.tiers[tier] !== undefined) {
    rule.value = rule.tiers[tier];
  }
  return rule;
}

/** Discount in cents for a set of lines under a promo. */
export function discountFor(lines, code, tier) {
  const rule = resolvePromo(code, tier);
  if (!rule) return 0;
  const qty = lines.reduce((n, l) => n + l.qty, 0);
  if (rule.minQty && qty < rule.minQty) return 0;
  const gross = lines.reduce((s, l) => s + l.qty * l.unitCents, 0);
  if (rule.kind === "flat") return Math.min(rule.value, gross);
  return mulRate(gross, rule.value);
}
