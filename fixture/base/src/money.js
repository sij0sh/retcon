// Money helpers. All amounts are integer minor units (cents).

/** Parse a decimal string or number into integer cents ("19.99" -> 1999). */
export function toCents(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`toCents: not finite: ${value}`);
    return Math.round(value * 100);
  }
  const s = String(value).trim();
  const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new TypeError(`toCents: bad amount ${JSON.stringify(value)}`);
  const cents = Number(m[2]) * 100 + Number((m[3] ?? "0").padEnd(2, "0"));
  return m[1] ? -cents : cents;
}

/** Banker's rounding (half to even) of a possibly fractional cent amount. */
export function roundHalfEven(x) {
  const floor = Math.floor(x);
  const diff = x - floor;
  const EPS = 1e-9;
  if (diff > 0.5 + EPS) return floor + 1;
  if (diff < 0.5 - EPS) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** Multiply cents by a rate (e.g. tax 0.0725) with half-even rounding. */
export function mulRate(cents, rate) {
  return roundHalfEven(cents * rate);
}

/** Format cents as a display string: format(1999, "USD") -> "$19.99". */
export function format(cents, currency = "USD") {
  const sym = { USD: "$", EUR: "€", GBP: "£", CAD: "CA$" }[currency] ?? "";
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  const frac = String(abs % 100).padStart(2, "0");
  return `${sign}${sym}${whole}.${frac}`;
}
