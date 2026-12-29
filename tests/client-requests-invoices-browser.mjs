// Client requests, 29 December 2026, step 2, on screen: the sponsor choice for an Invoice Discount, the
// Sponsor Invoices screen, the Paid tick and its undo, and opening an invoice from the Financial Summary.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
await api.signIn();
const sponsor = `Gamma Trust ${run}`;
const sponsorId = (await api.post('catalogues/lists', { list_code: 'discount_sponsor', label: sponsor })).id;
const patient = (await api.post('patients', {
  first_name: 'Screen', last_name: `Invoice${run}`, gender: 'male', date_of_birth: '1955-02-02', phone: `25571${run}1`,
  address: 'Ilala, Dar es Salaam', kin_name: 'Asha', kin_relationship: 'Spouse', kin_phone: `25571${run}2`,
})).patient;
const visit = (await api.post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: 'Room 1' })).visit;
const bill = await api.pendingBill(b => b.visit_no === visit.visit_no);

const shownEl = id => evaluate(`getComputedStyle(document.getElementById('${id}')).display !== 'none'`);
const text = id => evaluate(`document.getElementById('${id}').innerText`);
const set = (id, value) => evaluate(`(() => { const el = document.getElementById('${id}'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const open = id => evaluate(`document.getElementById('${id}').classList.contains('open')`);

await launch(9548);
await signIn();

// ─── The discount request ─────────────────────────────────────────────────
await evaluate(`showModule('cashier-payments')`);
await sleep(500);
await evaluate(`csOpenPayment(${bill.id}).then(csOpenDiscount)`);
await waitUntil(`document.getElementById('modal-discount').classList.contains('open')`, 10000, 'the discount window');
check('other discounts keep the typed sponsor', await shownEl('dr-sponsor-text-group') && !(await shownEl('dr-sponsor-list-group')));
await set('dr-type', 'Invoice Discount');
check('an Invoice Discount asks for one from the list', await shownEl('dr-sponsor-list-group') && !(await shownEl('dr-sponsor-text-group')));
await set('dr-amount', String(bill.net_amount));
await evaluate(`csSubmitDiscount()`);
await waitUntil(`document.getElementById('dr-form').innerText.includes('Choose the sponsor')`, 10000, 'the missing sponsor');
check('without a sponsor it is not sent', await open('modal-discount'));
await set('dr-sponsor-id', String(sponsorId));
await shot('invoices-discount-request', SHOTS);
await evaluate(`csSubmitDiscount()`);
await waitUntil(`!document.getElementById('modal-discount').classList.contains('open')`, 10000, 'the request to be sent');
const approval = Number(api.sql(`SELECT id FROM approval_requests WHERE bill_id = ${bill.id}`));
await api.post(`approvals/${approval}/approve`, { row_version: (await api.get(`approvals/${approval}`)).approval.row_version });

// ─── From the Financial Summary ───────────────────────────────────────────
await evaluate(`showModule('report-terminal')`);
await waitUntil(`document.getElementById('rp-type').options.length > 0`, 15000, 'reports');
await evaluate(`(() => { document.getElementById('rp-type').value = 'financial'; rpTypeChanged(); })()`);
await waitUntil(`document.getElementById('rp-summary').innerText.includes(${JSON.stringify(sponsor)})`, 15000, 'the sponsor in the report');
await shot('invoices-financial', SHOTS);
await evaluate(`[...document.querySelectorAll('#rp-summary .link-btn')].find(b => b.textContent === ${JSON.stringify(sponsor)}).click()`);
await waitUntil(`document.getElementById('modal-sponsor-invoice').classList.contains('open')`, 10000, 'the invoice');
const bills = await text('si-bills');
check('clicking the invoice shows the patient, file number and bill', bills.includes(`Invoice${run}`) && bills.includes(patient.reg_no) && bills.includes(bill.bill_no), bills);
await evaluate(`closeModal('modal-sponsor-invoice')`);

// ─── The Paid tick ────────────────────────────────────────────────────────
await evaluate(`showModule('sponsor-invoices')`);
const row = `[...document.querySelectorAll('#si-tbody tr')].find(r => r.innerText.includes(${JSON.stringify(sponsor)}))`;
await waitUntil(`!!(${row})`, 10000, 'the invoice in the list');
check('it is unpaid and not ticked', await evaluate(`${row}.innerText.includes('Unpaid') && !${row}.querySelector('input').checked`));
await shot('invoices-list', SHOTS);
await evaluate(`${row}.querySelector('input').click()`);
await waitUntil(`document.getElementById('modal-sponsor-pay').classList.contains('open')`, 10000, 'the payment window');
await sleep(400);
await set('sp-method', 'cheque');
await evaluate(`siConfirmPay()`);
await waitUntil(`document.getElementById('sp-form').innerText.includes('Enter the transfer')`, 10000, 'the missing reference');
await set('sp-reference', `CHQ ${run}`);
await shot('invoices-pay', SHOTS);
await evaluate(`siConfirmPay()`);
await waitUntil(`!document.getElementById('modal-sponsor-pay').classList.contains('open')`, 10000, 'the payment to be saved');
check('the invoice says Paid, with the payment', (await text('si-summary')).includes('Paid') && (await text('si-payments')).includes(`CHQ ${run}`));
check('and offers no second payment', !(await shownEl('si-pay-btn')));
await shot('invoices-paid', SHOTS);
await waitUntil(`!(${row})`, 10000, 'it to leave the Unpaid list');
await evaluate(`(() => { closeModal('modal-sponsor-invoice'); siSwitchTab('paid'); })()`);
await waitUntil(`!!(${row})`, 10000, 'it under Paid');
check('ticked there', await evaluate(`${row}.querySelector('input').checked`));

// ─── Undo ─────────────────────────────────────────────────────────────────
await evaluate(`${row}.querySelector('input').click()`);
await waitUntil(`document.getElementById('modal-sponsor-invoice').classList.contains('open') && !!document.querySelector('#si-payments button')`, 10000, 'the paid invoice');
await evaluate(`document.querySelector('#si-payments button').click()`);
await set('su-reason', 'Ticked by mistake');
await evaluate(`siConfirmUndo()`);
await waitUntil(`document.getElementById('si-payments').innerText.includes('Ticked by mistake')`, 10000, 'the undo');
check('undone, it can be paid again', await shownEl('si-pay-btn'));
await shot('invoices-undone', SHOTS);

equal('no script errors', pageErrors, []);
await finish('client requests invoices browser', SHOTS);
