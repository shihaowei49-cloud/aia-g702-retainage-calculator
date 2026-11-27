import assert from 'node:assert/strict';
import test from 'node:test';
import { calculatePayApplication } from '../src/index.js';

function fixture() {
  return {
    originalContractCents: 9_500_000,
    priorCertificatesCents: 4_050_000,
    changeOrders: [
      { id: 'CO-1', status: 'approved', amountCents: 750_000 },
      { id: 'CO-2', status: 'approved', amountCents: -250_000 },
      { id: 'CO-3', status: 'pending', amountCents: 100_000 },
      { id: 'CO-4', status: 'rejected', amountCents: -200_000 },
    ],
    retainage: {
      workBps: 1_000, storedBps: 500,
      stepDown: { workBps: 500, storedBps: 250 },
    },
    lines: [
      { id: 'Shell', scheduledCents: 6_000_000, previousWorkCents: 3_000_000,
        currentWorkCents: 250_000, storedMaterialsCents: 500_000 },
      { id: 'Fit-out', scheduledCents: 4_000_000, previousWorkCents: 1_500_000,
        currentWorkCents: 250_000, storedMaterialsCents: 250_000 },
    ],
  };
}

test('rolls up approved additions and deductions and exposes excluded changes', () => {
  const result = calculatePayApplication(fixture());
  assert.deepEqual(result.changeOrders, {
    approvedAdditionsCents: 750_000n,
    approvedDeductionsCents: 250_000n,
    netApprovedCents: 500_000n,
    pendingNetCents: 100_000n,
    rejectedNetCents: -200_000n,
  });
  assert.equal(result.totals.revisedContractCents, 10_000_000n);
  assert.equal(result.totals.scheduledCents, 10_000_000n);
});

test('applies step-down at exactly 50% on cumulative work and stored materials', () => {
  const { rates, lines, totals, issues } = calculatePayApplication(fixture());
  assert.deepEqual(rates, { workBps: 500, storedBps: 250, stepDownApplied: true });
  assert.equal(lines[0].completedWorkCents, 3_250_000n);
  assert.equal(lines[0].grossToDateCents, 3_750_000n);
  assert.equal(lines[0].completionBps, 6_250n);
  assert.equal(lines[0].workRetainageCents, 162_500n);
  assert.equal(lines[0].storedRetainageCents, 12_500n);
  assert.equal(lines[0].remainingScheduledCents, 2_250_000n);
  assert.equal(totals.installedCompletionBps, 5_000n);
  assert.equal(totals.grossToDateCents, 5_750_000n);
  assert.equal(totals.retainageCents, 268_750n);
  assert.equal(totals.earnedLessRetainageCents, 5_481_250n);
  assert.equal(totals.currentPaymentDueCents, 1_431_250n);
  assert.equal(totals.balanceToFinishCents, 4_518_750n);
  assert.deepEqual(issues, []);
});

test('one cent below 50% keeps base rates even when gross billings exceed 50%', () => {
  const input = fixture();
  input.lines[0].currentWorkCents--;
  const { rates, totals } = calculatePayApplication(input);
  assert.deepEqual(rates, { workBps: 1_000, storedBps: 500, stepDownApplied: false });
  assert.equal(totals.installedCompletionBps, 4_999n);
  assert.equal(totals.currentPaymentDueCents, 1_162_499n);
});

test('supports a work-only step-down and leaves the stored rate at its base value', () => {
  const input = fixture();
  delete input.retainage.stepDown.storedBps;
  assert.deepEqual(calculatePayApplication(input).rates,
    { workBps: 500, storedBps: 500, stepDownApplied: true });
});

test('reclassifies stored material as installed without double counting it', () => {
  const input = fixture();
  const before = calculatePayApplication(input).totals.grossToDateCents;
  input.lines[0].storedMaterialsCents -= 50_000;
  input.lines[0].currentWorkCents += 50_000;
  const { totals } = calculatePayApplication(input);
  assert.equal(totals.grossToDateCents, before);
  assert.equal(totals.retainageCents, 270_000n);
});

test('rounds half cents up for each line and each retainage bucket', () => {
  const { totals } = calculatePayApplication({
    originalContractCents: 4,
    retainage: { workBps: 5_000, storedBps: 5_000 },
    lines: ['A', 'B'].map(id => ({
      id, scheduledCents: 2, currentWorkCents: 1, storedMaterialsCents: 1,
    })),
  });
  assert.equal(totals.retainageCents, 4n);
  assert.equal(totals.currentPaymentDueCents, 0n);
});

test('reports a negative current payment for a reversal and preserves SOV issues', () => {
  const { totals, issues } = calculatePayApplication({
    originalContractCents: 5000, priorCertificatesCents: 5000,
    lines: [{ id: 'A', scheduledCents: 1000, previousWorkCents: 2000, currentWorkCents: -500 }],
  });
  assert.equal(totals.currentPaymentDueCents, -3500n);
  assert.deepEqual(issues, [
    { code: 'line_exceeds_schedule', id: 'A', differenceCents: 500n },
    { code: 'schedule_does_not_tie', differenceCents: -4000n },
  ]);
});

test('handles a zero-value application without dividing or triggering step-down', () => {
  const { rates, lines, totals } = calculatePayApplication({
    originalContractCents: 0, retainage: { workBps: 1000, stepDown: { workBps: 0 } },
    lines: [{ id: 'A', scheduledCents: 0 }],
  });
  assert.equal(rates.stepDownApplied, false);
  assert.equal(totals.installedCompletionBps, null);
  assert.equal(lines[0].completionBps, null);
  assert.equal(totals.currentPaymentDueCents, 0n);
});

test('preserves cents beyond Number.MAX_SAFE_INTEGER with BigInt inputs', () => {
  const amount = 9_007_199_254_740_993n;
  const { totals } = calculatePayApplication({
    originalContractCents: amount, priorCertificatesCents: amount - 1n,
    lines: [{ id: 'A', scheduledCents: amount, currentWorkCents: amount }],
  });
  assert.equal(totals.currentPaymentDueCents, 1n);
});

test('rejects invalid money, rates, identifiers, statuses, and collections', () => {
  const input = fixture();
  for (const value of [NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1, '500', null]) {
    assert.throws(() => calculatePayApplication({ ...input, originalContractCents: value }), /originalContractCents/);
  }
  assert.throws(() => calculatePayApplication({ ...input, priorCertificatesCents: -1 }), /priorCertificatesCents/);
  assert.throws(() => calculatePayApplication({ ...input, retainage: { workBps: 10_001 } }), /basis points/);
  assert.throws(() => calculatePayApplication({ ...input, retainage: { stepDown: { workBps: 1 } } }), /base rate/);
  assert.throws(() => calculatePayApplication({ ...input, retainage: { stepDown: {} } }), /stepDown.workBps/);
  assert.throws(() => calculatePayApplication({ ...input, lines: [...input.lines, input.lines[0]] }), /duplicate/);
  assert.throws(() => calculatePayApplication({ ...input, lines: [null] }), /object/);
  assert.throws(() => calculatePayApplication({ ...input, lines: null }), /array/);
  assert.throws(() => calculatePayApplication({ ...input, lines: [{ ...input.lines[0], currentWorkCents: -4_000_000 }] }), /cumulative work/);
  assert.throws(() => calculatePayApplication({ ...input, changeOrders: [input.changeOrders[0], input.changeOrders[0]] }), /duplicate/);
  assert.throws(() => calculatePayApplication({ ...input, changeOrders: [{ id: 'CO-5', amountCents: 5000 }] }), /status/);
  assert.throws(() => calculatePayApplication({ ...input, originalContractCents: 0, changeOrders: [input.changeOrders[1]] }), /revised contract/);
});
