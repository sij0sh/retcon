# tallyho

Order totals, promotions, tax and invoice rendering for the Tallyho storefront.
All money is integer **minor units** (cents). Never use floats for money.

- `npm test` — runs `node --test "test/**/*.test.js"`
- Public API: `src/index.js` (consumed by checkout-service and the reporting job)

See `docs/ARCHITECTURE.md`.
