const BPS = 10_000n;
const STEP_DOWN_BPS = 5_000n;

function cents(value, field, signed = false) {
  if (typeof value !== 'bigint' && !Number.isSafeInteger(value)) {
    throw new TypeError(`${field} must be integer cents (safe Number or BigInt)`);
  }
  const amount = BigInt(value);
  if (!signed && amount < 0n) throw new RangeError(`${field} must be nonnegative`);
  return amount;
}

function basisPoints(value, field) {
  if (!Number.isInteger(value) || value < 0 || value > 10_000) {
    throw new RangeError(`${field} must be integer basis points from 0 to 10000`);
  }
  return value;
}

function record(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object`);
  }
  return value;
}

function rows(value, field) {
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
  return value;
}

function uniqueId(value, seen, field) {
  if (typeof value !== 'string' || !value || value !== value.trim()) {
    throw new TypeError(`${field} must be a nonempty, trimmed string`);
  }
  if (seen.has(value)) throw new RangeError(`${field} is a duplicate`);
  seen.add(value);
  return value;
}

function rollUpChanges(changes) {
  const seen = new Set();
  let approvedAdditionsCents = 0n;
  let approvedDeductionsCents = 0n;
  let pendingNetCents = 0n;
  let rejectedNetCents = 0n;
  for (const [index, row] of rows(changes, 'changeOrders').entries()) {
    const field = `changeOrders[${index}]`;
    const { id, status, amountCents } = record(row, field);
    uniqueId(id, seen, `${field}.id`);
    const amount = cents(amountCents, `${field}.amountCents`, true);
    switch (status) {
      case 'approved':
        if (amount >= 0n) approvedAdditionsCents += amount;
        else approvedDeductionsCents -= amount;
        break;
      case 'pending':
        pendingNetCents += amount;
        break;
      case 'rejected':
        rejectedNetCents += amount;
        break;
      default:
        throw new RangeError(`${field}.status must be approved, pending, or rejected`);
    }
  }
  return {
    approvedAdditionsCents,
    approvedDeductionsCents,
    netApprovedCents: approvedAdditionsCents - approvedDeductionsCents,
    pendingNetCents,
    rejectedNetCents,
  };
}

function effectiveRates(policy, completedWork, revisedContract) {
  const { workBps = 0, storedBps = 0, stepDown } = record(policy, 'retainage');
  const baseWork = basisPoints(workBps, 'retainage.workBps');
  const baseStored = basisPoints(storedBps, 'retainage.storedBps');
  if (stepDown !== undefined) {
    const next = record(stepDown, 'retainage.stepDown');
    const reducedWork = basisPoints(next.workBps, 'retainage.stepDown.workBps');
    const reducedStored = basisPoints(
      next.storedBps === undefined ? baseStored : next.storedBps, 'retainage.stepDown.storedBps',
    );
    if (reducedWork > baseWork || reducedStored > baseStored) {
      throw new RangeError('step-down rates must be at or below their base rate');
    }
    if (revisedContract > 0n && completedWork * BPS >= revisedContract * STEP_DOWN_BPS) {
      return { workBps: reducedWork, storedBps: reducedStored, stepDownApplied: true };
    }
  }
  return { workBps: baseWork, storedBps: baseStored, stepDownApplied: false };
}

function retainCents(amount, rate) {
  return (amount * BigInt(rate) + BPS / 2n) / BPS;
}

/** Calculate a cumulative pay application and its signed current amount due. */
export function calculatePayApplication(input) {
  const {
    originalContractCents, priorCertificatesCents = 0, changeOrders = [],
    retainage = {}, lines,
  } = record(input, 'application');
  const original = cents(originalContractCents, 'originalContractCents');
  const prior = cents(priorCertificatesCents, 'priorCertificatesCents');
  const changes = rollUpChanges(changeOrders);
  const revisedContractCents = original + changes.netApprovedCents;
  if (revisedContractCents < 0n) throw new RangeError('revised contract must be nonnegative');

  const issues = [];
  const lineIds = new Set();
  let scheduledCents = 0n;
  let completedWorkCents = 0n;
  let storedMaterialsCents = 0n;
  const details = Array.from(rows(lines, 'lines'), (row, index) => {
    const field = `lines[${index}]`;
    const {
      id, scheduledCents: scheduled, previousWorkCents = 0, currentWorkCents = 0,
      storedMaterialsCents: stored = 0,
    } = record(row, field);
    uniqueId(id, lineIds, `${field}.id`);
    const schedule = cents(scheduled, `${field}.scheduledCents`);
    const previousWork = cents(previousWorkCents, `${field}.previousWorkCents`);
    const currentWork = cents(currentWorkCents, `${field}.currentWorkCents`, true);
    const completed = previousWork + currentWork;
    if (completed < 0n) throw new RangeError(`${field} cumulative work must be nonnegative`);
    const materials = cents(stored, `${field}.storedMaterialsCents`);
    const gross = completed + materials;
    if (gross > schedule) {
      issues.push({ code: 'line_exceeds_schedule', id, differenceCents: gross - schedule });
    }
    scheduledCents += schedule;
    completedWorkCents += completed;
    storedMaterialsCents += materials;
    return {
      id,
      scheduledCents: schedule,
      previousWorkCents: previousWork,
      currentWorkCents: currentWork,
      completedWorkCents: completed,
      storedMaterialsCents: materials,
      grossToDateCents: gross,
      completionBps: schedule > 0n ? gross * BPS / schedule : null,
      remainingScheduledCents: schedule - gross,
    };
  });
  if (scheduledCents !== revisedContractCents) {
    issues.push({
      code: 'schedule_does_not_tie', differenceCents: scheduledCents - revisedContractCents,
    });
  }

  const rates = effectiveRates(retainage, completedWorkCents, revisedContractCents);
  let workRetainageCents = 0n;
  let storedRetainageCents = 0n;
  for (const line of details) {
    line.workRetainageCents = retainCents(line.completedWorkCents, rates.workBps);
    line.storedRetainageCents = retainCents(line.storedMaterialsCents, rates.storedBps);
    line.retainageCents = line.workRetainageCents + line.storedRetainageCents;
    workRetainageCents += line.workRetainageCents;
    storedRetainageCents += line.storedRetainageCents;
  }
  const grossToDateCents = completedWorkCents + storedMaterialsCents;
  const retainageCents = workRetainageCents + storedRetainageCents;
  const earnedLessRetainageCents = grossToDateCents - retainageCents;
  return {
    rates,
    changeOrders: changes,
    lines: details,
    issues,
    totals: {
      originalContractCents: original,
      revisedContractCents,
      scheduledCents,
      completedWorkCents,
      storedMaterialsCents,
      grossToDateCents,
      installedCompletionBps: revisedContractCents > 0n
        ? completedWorkCents * BPS / revisedContractCents
        : null,
      workRetainageCents,
      storedRetainageCents,
      retainageCents,
      earnedLessRetainageCents,
      priorCertificatesCents: prior,
      currentPaymentDueCents: earnedLessRetainageCents - prior,
      balanceToFinishCents: revisedContractCents - earnedLessRetainageCents,
    },
  };
}
