'use strict';
// ─── CASHIER · SPONSOR INVOICES ────────────────────────────────────────────
// An "Invoice Discount" is paid later by a sponsor. A sponsor's bills of one month are one
// invoice: open it to see every patient on it, tick it when the sponsor has paid. The tick,
// its undo and correcting a sponsor need the sponsor_invoices.manage permission.

const SI = { tab: 'unpaid', invoices: [], detail: null, undo: null, request: 0 };
const SI_METHODS = { bank_transfer: 'Bank Transfer', cheque: 'Cheque', lipa_number: 'Mobile Money', cash: 'Cash' };

/** "2026-12" → "December 2026" */
function siMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** The sponsor choice in a discount request, with a hint when the list is still empty. */
function siFillSponsors(selectId, noteId, sponsors) {
  document.getElementById(selectId).value = '';
  admFillSelect(selectId, 'Select the sponsor…', sponsors.map(s => [s.id, s.name]));
  document.getElementById(noteId).textContent = sponsors.length
    ? 'The sponsor pays this amount later.'
    : 'No sponsor in the list yet. An administrator adds them under the dropdown lists, "Sponsors (Invoice Discount)".';
}

function siSwitchTab(tab) {
  SI.tab = tab;
  document.querySelectorAll('#si-tabs .tab-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === tab));
  siLoad();
}

function siClearFilters() {
  document.getElementById('si-sponsor').value = '';
  document.getElementById('si-month').value = '';
  siLoad();
}

async function siLoad() {
  const request = ++SI.request;
  uiTableMessage('si-tbody', 10, 'Loading invoices…');
  try {
    const data = await KSI.get('sponsor-invoices', {
      status: SI.tab, month: document.getElementById('si-month').value, sponsor_id: document.getElementById('si-sponsor').value,
    });
    if (request !== SI.request) return;
    SI.invoices = data.invoices;
    admFillSelect('si-sponsor', 'All sponsors', [...data.sponsors.map(s => [s.id, s.name]), ['0', 'Sponsor not stated']]);
    siRender(data.can_manage);
  } catch (error) {
    if (request !== SI.request) return;
    uiTableMessage('si-tbody', 10, 'Could not load the invoices.');
    KSI.reportError(error, null, 'Could not load the invoices');
  }
}

function siRender(canManage) {
  const sum = key => SI.invoices.reduce((total, i) => total + i[key], 0);
  document.getElementById('si-totals').innerHTML = [['Invoiced', 'total'], ['Paid', 'paid'], ['Owed', 'owed']].map(([label, key]) => `
    <div class="stat-card"><div class="stat-num" style="font-size:16px">${uiMoney(sum(key))}</div><div class="stat-label">${label}</div></div>`).join('');
  document.getElementById('si-count').textContent = `${SI.invoices.length} invoice${SI.invoices.length === 1 ? '' : 's'}`;
  if (!SI.invoices.length) {
    uiTableMessage('si-tbody', 10, SI.tab === 'unpaid' ? 'No unpaid invoices.' : 'No invoices found.');
    return;
  }
  document.getElementById('si-tbody').innerHTML = SI.invoices.map(i => {
    const paid = i.status === 'paid';
    const why = !canManage ? 'You do not have permission to change this' : !i.sponsor_id ? 'State the sponsor of these bills first' : paid ? 'Open to undo the payment' : 'Mark as paid';
    return `<tr>
      <td style="text-align:center"><input type="checkbox" ${paid ? 'checked' : ''} ${canManage && i.sponsor_id ? '' : 'disabled'} title="${why}" aria-label="${why}: ${KSI.esc(i.sponsor)}, ${siMonth(i.month)}"
        onclick="event.preventDefault();siTick(${i.sponsor_id}, '${i.month}')"></td>
      <td><button class="link-btn" type="button" onclick="siOpen(${i.sponsor_id}, '${i.month}')">${KSI.esc(i.sponsor)}</button></td>
      <td>${siMonth(i.month)}</td>
      <td style="text-align:right">${i.patients}</td>
      <td style="text-align:right">${i.bills}</td>
      <td class="money" style="text-align:right">${uiMoney(i.total)}</td>
      <td class="money" style="text-align:right">${uiMoney(i.paid)}</td>
      <td class="money" style="text-align:right">${uiMoney(i.owed)}</td>
      <td>${uiBadge('invoiceStatus', i.status)}</td>
      <td>${uiDate(i.paid_on)}</td>
    </tr>`;
  }).join('');
}

/** The tick: an unpaid invoice asks for the payment; a paid one opens, where the payment can be undone. */
async function siTick(sponsorId, month) {
  await siOpen(sponsorId, month);
  if (SI.detail?.invoice?.owed > 0) siOpenPay();
}

async function siOpen(sponsorId, month) {
  SI.detail = null;
  try {
    SI.detail = await KSI.get('sponsor-invoices/detail', { sponsor_id: sponsorId, month });
  } catch (error) {
    KSI.reportError(error, null, 'Cannot open the invoice');
    return;
  }
  SI.key = { sponsorId, month };
  siRenderDetail();
  openModal('modal-sponsor-invoice');
}

function siRenderDetail() {
  const { invoice, bills, payments, sponsors } = SI.detail;
  // Answers after a payment or its undo carry only the invoice; the rights and lists stay as first loaded.
  const manage = KSI.can('sponsor_invoices.manage');
  document.getElementById('si-title').textContent = `${invoice?.sponsor || 'Invoice'}: ${siMonth(SI.key.month)}`;
  document.getElementById('si-subtitle').textContent = invoice
    ? `${invoice.patients} patient${invoice.patients === 1 ? '' : 's'}, ${invoice.bills} bill${invoice.bills === 1 ? '' : 's'}` : 'No bills left on this invoice';
  document.getElementById('si-summary').innerHTML = invoice ? `<div class="pp-grid">${[
    uiField('Status', uiBadge('invoiceStatus', invoice.status)),
    uiField('Invoiced', `<strong>${uiMoney(invoice.total)}</strong>`),
    uiField('Paid', uiMoney(invoice.paid)),
    uiField('Owed', `<strong>${uiMoney(invoice.owed)}</strong>`),
  ].join('')}</div>${SI.key.sponsorId ? '' : '<div class="alert alert-warning" style="margin-top:12px">These bills do not say who pays. Choose the sponsor of each bill to move it to that sponsor\'s invoice.</div>'}` : '';
  document.getElementById('si-change-head').style.display = manage ? '' : 'none';
  document.getElementById('si-bills').innerHTML = bills.length ? bills.map(b => `<tr>
      <td>${uiDate(b.date)}</td>
      <td class="patient-name">${KSI.esc(b.patient)}</td>
      <td>${KSI.esc(b.reg_no)}</td>
      <td>${KSI.esc(b.bill_no)}</td>
      <td>${KSI.esc(uiLabel('billType', b.type))}<div class="sub-text">${KSI.esc(b.service)}</div></td>
      <td class="money" style="text-align:right">${uiMoney(b.amount)}</td>
      <td>${uiBadge('invoiceStatus', b.is_paid ? 'paid' : 'unpaid')}</td>
      ${manage ? `<td>${b.is_paid ? '' : `<select class="form-select" style="min-width:150px" aria-label="Sponsor of ${KSI.esc(b.bill_no)}" onchange="siChangeSponsor(${b.id}, ${b.row_version}, this)">
        <option value="">${SI.key.sponsorId ? 'Change to…' : 'Choose…'}</option>
        ${sponsors.filter(s => s.id !== SI.key.sponsorId).map(s => `<option value="${s.id}">${KSI.esc(s.name)}</option>`).join('')}</select>`}</td>` : ''}
    </tr>`).join('') : `<tr class="table-state"><td colspan="8">No bills on this invoice.</td></tr>`;
  document.getElementById('si-payments').innerHTML = payments.length ? `<div class="form-section-title" style="margin-top:16px">Payments</div>
    ${payments.map(p => `<div style="display:flex;justify-content:space-between;gap:12px;align-items:center;padding:8px 0;border-bottom:1px solid var(--border)">
      <div${p.undone ? ' style="color:var(--text-3)"' : ''}>
        <strong>${uiMoney(p.amount)}</strong> received ${uiDate(p.paid_on)}, ${SI_METHODS[p.method]}${p.reference ? ` (${KSI.esc(p.reference)})` : ''}
        <div class="sub-text">Recorded by ${KSI.esc(p.recorded_by)}, ${KSI.fmtDateTime(p.recorded_at)}</div>
        ${p.undone ? `<div class="sub-text">Undone by ${KSI.esc(p.undone_by)}, ${KSI.fmtDateTime(p.undone_at)}: ${KSI.esc(p.undo_reason)}</div>` : ''}
      </div>
      ${manage && !p.undone ? `<button class="btn btn-secondary btn-sm" type="button" onclick="siOpenUndo(${p.id})">Undo</button>` : ''}
    </div>`).join('')}` : '';
  document.getElementById('si-pay-btn').style.display = manage && SI.key.sponsorId && invoice?.owed > 0 ? '' : 'none';
}

/** Refreshes whatever is behind the invoice: the list, or the report it was opened from. */
function siRefreshBehind() {
  if (!document.getElementById('module-sponsor-invoices').classList.contains('hidden')) siLoad();
  else if (!document.getElementById('module-report-terminal').classList.contains('hidden')) rpLoad();
}

function siOpenPay() {
  const { invoice, today } = SI.detail;
  const form = document.getElementById('sp-form');
  form.reset();
  KSI.clearFieldErrors(form);
  document.getElementById('sp-subtitle').textContent = `${invoice.sponsor}: ${siMonth(invoice.month)}`;
  document.getElementById('sp-details').innerHTML = uiField('Amount', `<strong>${uiMoney(invoice.owed)}</strong>`)
    + uiField('Bills', String(SI.detail.bills.filter(b => !b.is_paid).length));
  const date = document.getElementById('sp-date');
  date.min = `${invoice.month}-01`;
  date.max = today;
  date.value = today;
  admFillSelect('sp-method', 'Select…', Object.entries(SI_METHODS));
  document.getElementById('sp-method').value = '';
  openModal('modal-sponsor-pay');
}

async function siConfirmPay() {
  const form = document.getElementById('sp-form');
  KSI.clearFieldErrors(form);
  const { invoice } = SI.detail;
  await admBusy(document.getElementById('sp-confirm'), async () => {
    try {
      const detail = await KSI.post('sponsor-invoices/pay', {
        sponsor_id: SI.key.sponsorId, month: SI.key.month, amount: invoice.owed,
        paid_on: document.getElementById('sp-date').value, method: document.getElementById('sp-method').value,
        reference: document.getElementById('sp-reference').value.trim(),
      });
      SI.detail = { ...SI.detail, ...detail };
      closeModal('modal-sponsor-pay');
      siRenderDetail();
      siRefreshBehind();
      showToast('Invoice marked as paid', `${invoice.sponsor}: ${uiMoney(invoice.owed)}`, 'success');
    } catch (error) {
      KSI.reportError(error, form, 'Not marked as paid');
    }
  });
}

function siOpenUndo(paymentId) {
  SI.undo = SI.detail.payments.find(p => p.id === paymentId);
  const form = document.getElementById('su-form');
  form.reset();
  KSI.clearFieldErrors(form);
  document.getElementById('su-subtitle').textContent = `${uiMoney(SI.undo.amount)} received ${uiDate(SI.undo.paid_on)}`;
  openModal('modal-sponsor-undo');
}

async function siConfirmUndo() {
  const form = document.getElementById('su-form');
  KSI.clearFieldErrors(form);
  await admBusy(document.getElementById('su-confirm'), async () => {
    try {
      const detail = await KSI.post(`sponsor-invoices/payments/${SI.undo.id}/undo`, {
        reason: document.getElementById('su-reason').value.trim(), row_version: SI.undo.row_version,
      });
      SI.detail = { ...SI.detail, ...detail };
      closeModal('modal-sponsor-undo');
      siRenderDetail();
      siRefreshBehind();
      showToast('Payment undone', 'The invoice is owed again.', 'success');
    } catch (error) {
      KSI.reportError(error, form, 'Not undone');
    }
  });
}

async function siChangeSponsor(billId, rowVersion, select) {
  const sponsorId = Number(select.value);
  if (!sponsorId) return;
  const name = select.selectedOptions[0].textContent;
  select.disabled = true;
  try {
    await KSI.post(`sponsor-invoices/bills/${billId}/sponsor`, { sponsor_id: sponsorId, row_version: rowVersion });
    showToast('Sponsor changed', `The bill is now on the invoice of ${name}.`, 'success');
  } catch (error) {
    KSI.reportError(error, null, 'Sponsor not changed');
    select.disabled = false;
    select.value = '';
    return;
  }
  siRefreshBehind();
  // The last bill may have left this invoice: then there is nothing more to show.
  if (SI.detail.bills.length === 1 && !SI.detail.payments.length) closeModal('modal-sponsor-invoice');
  else siOpen(SI.key.sponsorId, SI.key.month);
}
