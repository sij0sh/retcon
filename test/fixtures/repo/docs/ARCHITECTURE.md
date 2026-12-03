# Architecture

```
orders.csv ─▶ csv.js ─▶ orders.js ─▶ invoice.js ─▶ renderInvoice()
                                   │
                    discounts.js ◀─┤ (promo rules, memoised via cache.js)
                    tax.js       ◀─┤ (regional rates)
                    money.js     ◀─┘ (cents, rounding, formatting)
                    fx.js            (currency conversion, data/rates.json)
```

- `computeTotals(order, opts)` is the public entry point. **Signature is frozen**:
  checkout-service calls it positionally with `(order)` and `(order, { region })`.
- Rounding: half-even (banker's) at each *line*, never on intermediate floats.
- Promo evaluation is memoised per promo code in `cache.js` (perf: catalog has ~40k promo rules).
