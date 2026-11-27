import { calculatePayApplication } from './lib.js';

const byId = id => document.getElementById(id);
const field = (row, name) => row.querySelector(`[name="${name}"]`);
const form = byId('calculator');
const status = byId('status');
const report = byId('report');
const stepDown = byId('step-down');
const groups = {
  lines: { template: 'line-template', defaults: { id: '', scheduled: '0', previous: '0', current: '0', materials: '0' } },
  changes: { template: 'change-template', defaults: { id: '', amount: '0', status: 'pending' } },
};

function markEdited() {
  status.textContent = 'Inputs changed. Calculate payment to refresh the results.';
  status.dataset.state = '';
  report.hidden = true;
}

function addRow(group, values) {
  const row = byId(groups[group].template).content.firstElementChild.cloneNode(true);
  for (const [key, value] of Object.entries(values)) field(row, key).value = value;
  row.querySelector('.remove').addEventListener('click', () => {
    row.remove();
    document.querySelector(`[data-add="${group}"]`).focus();
    markEdited();
  });
  byId(group).append(row);
  return field(row, 'id');
}

function parseHundredths(value, label) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) throw new Error(`${label} needs a number with up to two decimal places, e.g. 1250.00.`);
  const [, sign, whole, fraction = ''] = match;
  return BigInt(sign + whole + fraction.padEnd(2, '0'));
}

const inputAmount = (id, label) => parseHundredths(byId(id).value, label);
const rowAmount = (row, name, label) => parseHundredths(field(row, name).value, label);

function dollars(cents) {
  const absolute = cents < 0n ? -cents : cents;
  return `${cents < 0n ? '-' : ''}$${(absolute / 100n).toLocaleString('en-US')}.${String(absolute % 100n).padStart(2, '0')}`;
}

function percent(bps) {
  if (bps === null) return 'N/A';
  const value = BigInt(bps);
  return `${value / 100n}.${String(value % 100n).padStart(2, '0')}%`;
}

function appendText(parent, tag, value) {
  const element = document.createElement(tag);
  element.textContent = value;
  parent.append(element);
  return element;
}

function render(result) {
  const { totals, rates, changeOrders, lines, issues } = result;
  status.textContent = rates.stepDownApplied ? 'Reduced rates applied at 50% installed work.' : 'Base retainage rates applied.';
  if (issues.length) status.textContent += ' Review the Schedule of Values below.';
  status.dataset.state = issues.length ? 'review' : '';
  byId('due').textContent = dollars(totals.currentPaymentDueCents);
  const summary = byId('totals');
  summary.replaceChildren();
  for (const [label, value] of [
    ['Approved additions', dollars(changeOrders.approvedAdditionsCents)],
    ['Approved deductions', dollars(changeOrders.approvedDeductionsCents)],
    ['Net approved change', dollars(changeOrders.netApprovedCents)],
    ['Pending change total', dollars(changeOrders.pendingNetCents)],
    ['Rejected change total', dollars(changeOrders.rejectedNetCents)],
    ['Revised contract', dollars(totals.revisedContractCents)],
    ['Installed work completion', percent(totals.installedCompletionBps)],
    ['Installed work', dollars(totals.completedWorkCents)],
    ['Materials still stored', dollars(totals.storedMaterialsCents)],
    ['Gross to date', dollars(totals.grossToDateCents)],
    [`Work retainage (${percent(rates.workBps)})`, dollars(totals.workRetainageCents)],
    [`Stored retainage (${percent(rates.storedBps)})`, dollars(totals.storedRetainageCents)],
    ['Earned less retainage', dollars(totals.earnedLessRetainageCents)],
    ['Prior certificates', dollars(totals.priorCertificatesCents)],
    ['Balance to finish, including retainage', dollars(totals.balanceToFinishCents)],
  ]) {
    const row = document.createElement('div');
    appendText(row, 'dt', label);
    appendText(row, 'dd', value);
    summary.append(row);
  }

  const detail = byId('detail');
  detail.replaceChildren();
  for (const line of lines) {
    const row = document.createElement('tr');
    appendText(row, 'th', line.id).scope = 'row';
    appendText(row, 'td', percent(line.completionBps));
    appendText(row, 'td', dollars(line.grossToDateCents));
    appendText(row, 'td', dollars(line.retainageCents));
    appendText(row, 'td', dollars(line.remainingScheduledCents));
    detail.append(row);
  }
  const list = byId('issues');
  list.replaceChildren();
  list.hidden = issues.length === 0;
  for (const issue of issues) {
    const difference = dollars(issue.differenceCents);
    appendText(list, 'li', issue.code === 'line_exceeds_schedule'
      ? `Line ${issue.id} exceeds its scheduled value by ${difference}.`
      : `Schedule minus revised contract equals ${difference}.`);
  }
  report.hidden = false;
}

function calculate() {
  try {
    const retainage = {
      workBps: Number(inputAmount('work', 'Base work rate')),
      storedBps: Number(inputAmount('stored', 'Base stored rate')),
    };
    if (stepDown.checked) {
      retainage.stepDown = {
        workBps: Number(inputAmount('reduced-work', 'Reduced work rate')),
        storedBps: Number(inputAmount('reduced-stored', 'Reduced stored rate')),
      };
    }
    render(calculatePayApplication({
      originalContractCents: inputAmount('original', 'Original contract'),
      priorCertificatesCents: inputAmount('prior', 'Prior certificates'),
      retainage,
      lines: Array.from(byId('lines').children, (row, index) => ({
        id: field(row, 'id').value,
        scheduledCents: rowAmount(row, 'scheduled', `Line ${index + 1} scheduled amount`),
        previousWorkCents: rowAmount(row, 'previous', `Line ${index + 1} previous work`),
        currentWorkCents: rowAmount(row, 'current', `Line ${index + 1} current work`),
        storedMaterialsCents: rowAmount(row, 'materials', `Line ${index + 1} stored materials`),
      })),
      changeOrders: Array.from(byId('changes').children, (row, index) => ({
        id: field(row, 'id').value,
        amountCents: rowAmount(row, 'amount', `Change order ${index + 1} amount`),
        status: field(row, 'status').value,
      })),
    }));
  } catch (error) {
    status.textContent = error.message;
    status.dataset.state = 'review';
    report.hidden = true;
  }
}

function syncRates() {
  byId('reduced-work').disabled = !stepDown.checked;
  byId('reduced-stored').disabled = !stepDown.checked;
}

function loadExample(example) {
  byId('original').value = '95000.00';
  byId('prior').value = '40500.00';
  byId('work').value = '10.00';
  byId('stored').value = '5.00';
  byId('reduced-work').value = '5.00';
  byId('reduced-stored').value = '2.50';
  stepDown.checked = true;
  syncRates();
  byId('lines').replaceChildren();
  addRow('lines', { id: 'Shell', scheduled: '60000', previous: '30000',
    current: example === 'below' ? '2499.99' : '2500', materials: '5000' });
  addRow('lines', { id: 'Fit-out', scheduled: '40000', previous: '15000',
    current: '2500', materials: '2500' });
  byId('changes').replaceChildren();
  addRow('changes', { id: 'CO-1', status: 'approved', amount: '7500' });
  addRow('changes', { id: 'CO-2', status: 'approved', amount: '-2500' });
  addRow('changes', { id: 'CO-3', status: 'pending', amount: '1000' });
  calculate();
}

for (const button of form.querySelectorAll('[data-add]')) {
  button.addEventListener('click', () => {
    const group = button.dataset.add;
    addRow(group, groups[group].defaults).focus();
    markEdited();
  });
}
for (const button of form.querySelectorAll('[data-case]')) {
  button.addEventListener('click', () => loadExample(button.dataset.case));
}
form.addEventListener('input', markEdited);
stepDown.addEventListener('change', syncRates);
form.addEventListener('submit', event => {
  event.preventDefault();
  calculate();
});
loadExample('threshold');
