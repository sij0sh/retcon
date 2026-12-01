import { mulRate } from "./money.js";

// Combined sales-tax / VAT rates by region code.
const RATES = {
  "US-CA": 0.0725,
  "US-NY": 0.04,
  "US-OR": 0,
  "EU-DE": 0.19,
  "EU-FR": 0.2,
  "UK": 0.2,
};

export function taxRateFor(region) {
  if (!(region in RATES)) throw new RangeError(`tax: unknown region ${region}`);
  return RATES[region];
}

/** Tax on a cent amount for a region (half-even). */
export function applyTax(cents, region) {
  return mulRate(cents, taxRateFor(region));
}

/** VAT regions quote prices tax-inclusive. */
export function isInclusive(region) {
  return region.startsWith("EU-") || region === "UK";
}
