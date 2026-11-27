# AIA G702/G703 Retainage Calculator

Zero-dependency ESM for G702/G703-style construction progress billing. Roll up approved change orders, reconcile the Schedule of Values (SOV), and calculate the current payment due in exact cents. [Interactive GitHub Pages demo](https://shihaowei49-cloud.github.io/aia-g702-retainage-calculator/)

## Usage

Copy `src/index.js` into an ESM project or install a local checkout with `npm install /path/to/aia-g702-retainage-calculator` and import the package by name.

```js
import { calculatePayApplication } from './src/index.js';

const application = calculatePayApplication({
  originalContractCents: 9_500_000,
  priorCertificatesCents: 4_050_000,
  changeOrders: [
    { id: 'CO-1', status: 'approved', amountCents: 750_000 },
    { id: 'CO-2', status: 'approved', amountCents: -250_000 },
    { id: 'CO-3', status: 'pending', amountCents: 100_000 },
  ],
  retainage: {
    workBps: 1_000, storedBps: 500,
    stepDown: { workBps: 500, storedBps: 250 },
  },
  lines: [
    {
      id: 'Shell', scheduledCents: 6_000_000, previousWorkCents: 3_000_000,
      currentWorkCents: 250_000, storedMaterialsCents: 500_000,
    },
    {
      id: 'Fit-out', scheduledCents: 4_000_000, previousWorkCents: 1_500_000,
      currentWorkCents: 250_000, storedMaterialsCents: 250_000,
    },
  ],
});

console.log(application.rates.stepDownApplied); // true
console.log(application.totals.currentPaymentDueCents); // 1431250n
```

## Calculation rules

- Inputs ending in `Cents` accept safe integers or `BigInt`. Results ending in `Cents` are `BigInt`. Rates use integer basis points from 0 to 10,000. One percent equals 100 basis points.
- Provide `originalContractCents` and `lines`. Each line needs a unique, trimmed `id` and `scheduledCents`. Prior certificates, omitted line amounts, and omitted base rates default to zero. Change orders default to an empty array.
- A change order needs a unique, trimmed `id`, a signed `amountCents` and an explicit `status` of `approved`, `pending` or `rejected`. The revised contract equals the original plus net approved changes. Approved deductions are reported as a positive magnitude. Enter scheduled line values inclusive of applicable approved changes.
- Each line's gross to date equals previous installed work plus current installed work plus the value of materials still in storage. When stored material moves into current work, remove its value from the stored balance and include it in installed work. A negative current-work adjustment is allowed if cumulative installed work stays nonnegative.
- If you supply `retainage.stepDown`, the lower rates apply to the full cumulative balances once installed work reaches 50% of the revised contract. Stored materials are excluded from that threshold. Set `stepDown.workBps` and optionally `stepDown.storedBps`. An omitted reduced stored rate uses the base stored rate. Set the policy to match the billing agreement.
- Round retainage half up to the cent per line and per category before totaling it. Current payment due equals gross to date minus retainage minus prior certificates. A negative due represents a net reversal. Balance to finish equals the revised contract minus earned less retainage.
- Line completion includes stored materials. Project installed completion uses installed work alone. The percentage fields `completionBps` and `installedCompletionBps` are floored `BigInt` basis points or `null` for a zero denominator. The threshold uses the exact ratio.

Results include `totals`, calculated `lines`, applied `rates`, a `changeOrders` rollup, and `issues`. Review an overbilled line or an SOV total that differs from the revised contract before using the computed amount. Invalid or ambiguous inputs throw. For JSON export, serialize `BigInt` amounts as decimal strings, then parse them back to `BigInt` at your import boundary.

## Run locally

Use Node.js 20 or later. Run `node --test` from the package root. For the demo, serve the `docs/` directory over HTTP or select it as the GitHub Pages source. When editing the engine, run `cp src/index.js docs/lib.js` to refresh the standalone demo module.

[Progress billing](https://payapp.shihaoeth.site/?utm_source=github_oss&utm_medium=repo_pages&utm_campaign=quality_wave_4) · [Change orders](https://changeorder.shihaoeth.site/?utm_source=github_oss&utm_medium=repo_pages&utm_campaign=quality_wave_4)

## License

[MIT](LICENSE)
