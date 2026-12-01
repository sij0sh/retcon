import { readFileSync } from "node:fs";
import { roundHalfEven } from "./money.js";

const table = JSON.parse(readFileSync(new URL("../data/rates.json", import.meta.url), "utf8"));

/** Units of `currency` per 1 USD. */
export function rate(currency) {
  const r = table.rates[currency];
  if (r === undefined) throw new RangeError(`fx: unknown currency ${currency}`);
  return r;
}

/** Convert integer cents between currencies via USD, half-even rounded. */
export function convert(cents, from, to) {
  if (from === to) return cents;
  return roundHalfEven((cents / rate(from)) * rate(to));
}

export const ratesAsOf = table.asOf;
