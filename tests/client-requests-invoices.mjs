// Client requests, 29 December 2026, step 2: Daily Collections and the Financial Summary agree (by the day the
// money moved, refunds off, sponsor payments in), sponsor invoices, the Paid tick and its undo, correcting a sponsor.
import { signIn, get, post, put, pendingBill, check, equal, expectError, report, sql } from './lib/api.mjs';

await signIn();
const run = String(Date.now()).slice(-6);
const roleId = code => Number(sql(`SELECT id FROM roles WHERE code = '${code}'`));

// Two quiet days in the past, so the figures can be checked exactly: move this test's own records there.
const iso = d => d.toISOString().slice(0, 10);
let day = new Date(Date.UTC(2015, 0, 3) + (Number(run) % 3000) * 86400000);
for (;; day = new Date(day.getTime() + 86400000)) {
  const next = iso(new Date(day.getTime() + 86400000));
  if (iso(day).slice(0, 7) === next.slice(0, 7) && sql(`SELECT (SELECT COUNT(*) FROM bills WHERE DATE(created_at) BETWEEN '${iso(day)}' AND '${next}') + (SELECT COUNT(*) FROM payments WHERE DATE(received_at) BETWEEN '${iso(day)}' AND '${next}')`) === '0') break;
}
const D1 = iso(day);
const D2 = iso(new Date(day.getTime() + 86400000));
const MONTH = D1.slice(0, 7);

let n = 0;
async function newBill() {
  n++;
  const patient = (await post('patients', {
    first_name: 'Invoice', last_name: `P${n}x${run}`, gender: 'female', date_of_birth: '1980-08-08', phone: `25574${run}${n % 10}`,
    address: 'Temeke, Dar es Salaam', kin_name: 'Musa', kin_relationship: 'Sibling', kin_phone: `25575${run}${n % 10}`,
  })).patient;
  const visit = (await post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: 'Room 1' })).visit;
  const bill = await pendingBill(b => b.visit_no === visit.visit_no);
  return { ...bill, patient_row: patient, visit };
}
const version = id => Number(sql(`SELECT row_version FROM bills WHERE id = ${id}`));
const raisedOn = (bill, d) => sql(`UPDATE bills SET created_at = '${d} 08:00:00' WHERE id = ${bill.id}`);
async function pay(bill, d) {
  await post(`bills/${bill.id}/pay`, { method: 'cash', row_version: version(bill.id) });
  if (d) sql(`UPDATE payments SET received_at = '${d} 09:00:00' WHERE bill_id = ${bill.id}`);
}
async function discount(bill, body) {
  const { approval } = await post(`bills/${bill.id}/discount-request`, { remarks: 'Test', row_version: version(bill.id), ...body });
  const shown = (await get(`approvals/${approval.id}`)).approval;
  await post(`approvals/${approval.id}/approve`, { row_version: shown.row_version });
  return shown;
}
const run3 = async (type, from, to, extra = {}) => (await get('reports/run?' + new URLSearchParams({ type, from, to, ...extra }))).report;
const kpi = (r, label) => r.kpis.find(k => k.label === label)?.value;
const sum = (rows, key) => rows.reduce((t, r) => t + (Number(r[key]) || 0), 0);

// ─── Sponsors come from a list an administrator keeps ─────────────────────
const addSponsor = async label => (await post('catalogues/lists', { list_code: 'discount_sponsor', label })).id;
const alpha = await addSponsor(`Alpha Trust ${run}`);
const beta = await addSponsor(`Beta Fund ${run}`);
check('Sponsors is one of the editable lists', (await get('catalogues/lists')).lists.some(l => l.code === 'discount_sponsor'));

// ─── The bills ────────────────────────────────────────────────────────────
const paidSameDay = await newBill();
const price = paidSameDay.net_amount;
check('a consultation costs enough for this test', price >= 10000, String(price));
await pay(paidSameDay, D1);
const paidNextDay = await newBill();
await pay(paidNextDay, D2);
const refunded = await newBill();
await pay(refunded, D1);
const full = await newBill();
await expectError('an Invoice Discount without a sponsor is refused', () => post(`bills/${full.id}/discount-request`,
  { discount_type: 'Invoice Discount', amount: price, sponsor: 'Typed name', row_version: version(full.id) }), 422);
const shown = await discount(full, { discount_type: 'Invoice Discount', amount: price, sponsor_id: alpha });
equal('the approver sees the sponsor', shown.sponsor, `Alpha Trust ${run}`);
const part = await newBill();
await discount(part, { discount_type: 'Invoice Discount', amount: 5000, sponsor_id: alpha });
await pay(part, D1);
const given = await newBill();
await discount(given, { discount_type: 'Discount', amount: 2000, sponsor: 'Dr Ali' });
await pay(given, D1);
for (const b of [paidSameDay, paidNextDay, refunded, full, part, given]) raisedOn(b, D1);

const refund = await post('refunds', { payment_id: Number(sql(`SELECT id FROM payments WHERE bill_id = ${refunded.id}`)), bill_id: refunded.id, amount: 3000, reason: 'Paid too much' });
const approvalId = Number(sql(`SELECT approval_id FROM refunds WHERE bill_id = ${refunded.id}`));
await post(`approvals/${approvalId}/approve`, { row_version: (await get(`approvals/${approvalId}`)).approval.row_version });
const refundId = Number(sql(`SELECT id FROM refunds WHERE bill_id = ${refunded.id}`));
await post(`refunds/${refundId}/payout`, { method: 'cash', row_version: Number(sql(`SELECT row_version FROM refunds WHERE id = ${refundId}`)) });
sql(`UPDATE refunds SET paid_out_at = '${D2} 10:00:00' WHERE id = ${refundId}`);

// ─── Matching figures ─────────────────────────────────────────────────────
const day1 = price * 2 + (price - 5000) + (price - 2000);
const day2 = price - 3000;
async function agree(name, from, to, expected) {
  const c = await run3('collections', from, to);
  const f = await run3('financial', from, to);
  equal(`${name}: Daily Collections`, kpi(c, 'Collected'), expected);
  equal(`${name}: Financial Summary`, kpi(f, 'Collected'), expected);
  for (const label of ['Received from patients', 'Refunds paid out', 'Sponsor payments']) equal(`${name}: ${label} is the same in both`, kpi(c, label), kpi(f, label));
  equal(`${name}: the Collected column adds up in Daily Collections`, sum(c.rows, 'collected'), expected);
  equal(`${name}: and in the Financial Summary`, sum(f.rows, 'collected'), expected);
  equal(`${name}: and the category totals add up`, sum(f.summary.rows.filter(r => r.level === 0), 'total'), expected);
  equal(`${name}: the Billed column adds up`, sum(f.rows, 'billed'), kpi(f, 'Billed'));
  return { c, f };
}
const one = await agree('the day of the bills', D1, D1, day1);
equal('Billed stays on the day of the bill', kpi(one.f, 'Billed'), price * 6);
equal('real discounts only', kpi(one.f, 'Discounts given'), 2000);
equal('sponsor money apart', kpi(one.f, 'Invoiced to sponsors'), price + 5000);
equal('all still owed', kpi(one.f, 'Owed by sponsors'), price + 5000);
const two = await agree('the next day', D2, D2, day2);
equal('a refund counts on the day it was paid out', kpi(two.c, 'Refunds paid out'), 3000);
equal('a late payment adds nothing to that day\'s Billed', kpi(two.f, 'Billed'), 0);
check('but its bill is listed with the money', two.f.rows.some(r => r.bill_no === paidNextDay.bill_no && r.collected === price && r.billed === null));
await agree('both days', D1, D2, day1 + day2);
const schemes = one.f.summaries.find(t => t.title === 'Discounts by scheme').rows;
equal('Invoice Discount is no longer among the discounts', schemes.map(r => `${r.scheme} ${r.discount}`), ['Discount 2000']);
const table = one.f.summaries.find(t => t.title === 'Sponsor invoices').rows;
equal('the sponsor is listed with what is owed', table.map(r => [r.sponsor, r.bills, r.amount, r.owed, r.status]), [[`Alpha Trust ${run}`, 2, price + 5000, price + 5000, 'unpaid']]);

// ─── The invoice and its patients ─────────────────────────────────────────
const key = (sponsor, month = MONTH) => new URLSearchParams({ sponsor_id: sponsor, month });
const list = async (q = {}) => (await get('sponsor-invoices?' + new URLSearchParams(q))).invoices;
const invoice = (await list({ sponsor_id: alpha }))[0];
equal('one invoice for the sponsor and month', [invoice.month, invoice.bills, invoice.patients, invoice.total, invoice.status], [MONTH, 2, 2, price + 5000, 'unpaid']);
let detail = await get('sponsor-invoices/detail?' + key(alpha));
const line = detail.bills.find(b => b.bill_no === full.bill_no);
equal('with each patient, file number, service, date and amount', [line.patient, line.reg_no, line.date, line.amount],
  [`Invoice P4x${run}`, full.patient.reg_no, D1, price]);
check('and the service', line.service.length > 3);
check('opening it is in the audit log', sql(`SELECT COUNT(*) FROM audit_log WHERE action = 'sponsor_invoice.viewed' AND entity_id = '${alpha}/${MONTH}'`) !== '0');

// ─── Who may tick it ──────────────────────────────────────────────────────
const password = `Invoice-Desk-${run}-x9`;
async function user(name, role) {
  await post('users', { first_name: 'Test', last_name: name, phone: `25576${run}${name.length}`, department_id: Number(sql("SELECT id FROM departments WHERE name = 'Cashier'")),
    role_ids: [roleId(role)], designation_ids: [], username: `${name}${run}`, password });
  sql(`UPDATE users SET must_change_password = 0 WHERE username = '${name}${run}'`);
}
await user('till', 'cashier');
await user('desk', 'reception');
const payment = { sponsor_id: alpha, month: MONTH, amount: price + 5000, paid_on: D2, method: 'bank_transfer', reference: `TRF${run}` };
await signIn(`till${run}`, password);
check('a cashier may look', (await get('sponsor-invoices/detail?' + key(alpha))).can_manage === false);
await expectError('but not mark it paid', () => post('sponsor-invoices/pay', payment), 403);
await expectError('nor change a sponsor', () => post(`sponsor-invoices/bills/${full.id}/sponsor`, { sponsor_id: beta, row_version: 1 }), 403);
await signIn(`desk${run}`, password);
await expectError('Reception cannot see invoices', () => get('sponsor-invoices'), 403);
await expectError('nor open one', () => get('sponsor-invoices/detail?' + key(alpha)), 403);
await signIn();

// ─── Correcting the sponsor ───────────────────────────────────────────────
await post(`sponsor-invoices/bills/${part.id}/sponsor`, { sponsor_id: beta, row_version: version(part.id) });
equal('the bill moves to the other sponsor\'s invoice', (await list({ sponsor_id: beta })).map(i => i.total), [5000]);
equal('and leaves the first', (await list({ sponsor_id: alpha })).map(i => i.total), [price]);
await expectError('the old amount is no longer accepted', () => post('sponsor-invoices/pay', payment), 409, 'stale_record');
sql(`UPDATE bills SET sponsor_id = NULL, discount_sponsor = NULL WHERE id = ${part.id}`);
const unstated = (await list({ sponsor_id: 0, month: MONTH }))[0];
equal('an old bill without a sponsor is under "Sponsor not stated"', [unstated.sponsor, unstated.total], ['Sponsor not stated', 5000]);
await expectError('which cannot be marked paid', () => post('sponsor-invoices/pay', { ...payment, sponsor_id: 0, amount: 5000 }), 422);
await post(`sponsor-invoices/bills/${part.id}/sponsor`, { sponsor_id: alpha, row_version: version(part.id) });

// ─── Paid ─────────────────────────────────────────────────────────────────
await expectError('a payment in the future is refused', () => post('sponsor-invoices/pay', { ...payment, paid_on: '2099-01-01' }), 422);
await expectError('or before the invoice', () => post('sponsor-invoices/pay', { ...payment, paid_on: '2014-01-01' }), 422);
await expectError('a transfer needs its reference', () => post('sponsor-invoices/pay', { ...payment, reference: '' }), 422);
detail = await post('sponsor-invoices/pay', payment);
equal('the status becomes Paid', [detail.invoice.status, detail.invoice.owed, detail.invoice.paid_on], ['paid', 0, D2]);
await expectError('it cannot be paid twice', () => post('sponsor-invoices/pay', payment), 409, 'invoice_paid');
await agree('the bill day after the sponsor paid', D1, D1, day1);
const paidDay = await agree('the day the sponsor paid', D2, D2, day2 + price + 5000);
equal('on its own line', kpi(paidDay.f, 'Sponsor payments'), price + 5000);
check('in Daily Collections too', paidDay.c.rows.some(r => r.patient === `Sponsor payment: Alpha Trust ${run}` && r.collected === price + 5000));
check('and by category', paidDay.f.summary.rows.some(r => r.type === 'Sponsor payments — total' && r.total === price + 5000));
equal('nothing owed any more', kpi(await run3('financial', D1, D1), 'Owed by sponsors'), 0);
await expectError('a paid bill keeps its sponsor', () => post(`sponsor-invoices/bills/${part.id}/sponsor`, { sponsor_id: beta, row_version: version(part.id) }), 409, 'sponsor_paid');
equal('it is found under Paid', (await list({ status: 'paid', sponsor_id: alpha })).length, 1);
equal('and not under Unpaid', (await list({ status: 'unpaid', sponsor_id: alpha })).length, 0);

// ─── A bill added after payment ───────────────────────────────────────────
const late = await newBill();
await discount(late, { discount_type: 'Invoice Discount', amount: price, sponsor_id: alpha });
raisedOn(late, D1);
equal('a later bill leaves the invoice partly paid', (await list({ sponsor_id: alpha, month: MONTH })).map(i => [i.status, i.owed]), [['part_paid', price]]);
sql(`UPDATE bills SET created_at = UTC_TIMESTAMP(3) WHERE id = ${late.id}`);

// ─── Undo ─────────────────────────────────────────────────────────────────
const recorded = detail.payments[0];
await signIn(`till${run}`, password);
await expectError('a cashier cannot undo it', () => post(`sponsor-invoices/payments/${recorded.id}/undo`, { reason: 'Mistake', row_version: recorded.row_version }), 403);
await signIn();
await expectError('undo needs a reason', () => post(`sponsor-invoices/payments/${recorded.id}/undo`, { reason: '', row_version: recorded.row_version }), 422);
detail = await post(`sponsor-invoices/payments/${recorded.id}/undo`, { reason: 'Wrong sponsor ticked', row_version: recorded.row_version });
equal('undone, it is owed again', [detail.invoice.status, detail.invoice.owed], ['unpaid', price + 5000]);
check('and the undone payment stays visible with its reason', detail.payments[0].undone && detail.payments[0].undo_reason === 'Wrong sponsor ticked');
await expectError('it cannot be undone twice', () => post(`sponsor-invoices/payments/${recorded.id}/undo`, { reason: 'Wrong again', row_version: recorded.row_version + 1 }), 409);
await agree('after the undo', D2, D2, day2);
check('both are in the audit log', sql(`SELECT COUNT(DISTINCT action) FROM audit_log WHERE entity_type = 'sponsor_payment' AND entity_id = '${recorded.id}'`) === '2');

// ─── A cancelled visit is not invoiced ────────────────────────────────────
equal('the late bill is on this month\'s invoice', (await list({ sponsor_id: alpha, status: 'unpaid' })).length, 2);
await post(`visits/${late.visit.id}/cancel`, { reason: 'Patient did not come', row_version: late.visit.row_version }).catch(error => check('the visit is cancelled', false, error.message));
if (sql(`SELECT status FROM bills WHERE id = ${late.id}`) === 'cancelled') equal('a cancelled bill is not owed', (await list({ sponsor_id: alpha, status: 'unpaid' })).length, 1);
else check('the bill was cancelled with the visit', false, sql(`SELECT status FROM bills WHERE id = ${late.id}`));

// ─── A renamed sponsor ────────────────────────────────────────────────────
await put(`catalogues/lists/${alpha}`, { label: `Alpha Foundation ${run}`, sort_order: 10, is_active: true });
equal('renaming a sponsor renames its invoices', (await list({ sponsor_id: alpha }))[0].sponsor, `Alpha Foundation ${run}`);

// ─── Dashboard ────────────────────────────────────────────────────────────
const today = (await get('reports/options')).today;
equal('the dashboard\'s Collected today agrees too', (await get('dashboard')).tiles.find(t => t.label === 'Collected today').value, kpi(await run3('collections', today, today), 'Collected'));
check('the CSV carries the sponsor invoices', (await get('reports/export?' + new URLSearchParams({ type: 'financial', from: D1, to: D1 }), { raw: true })).text.includes('Sponsor invoices'));

// ─── The Optical Room, and services that are cancelled ────────────────────
const lens = (await get('optical/options')).lenses.find(l => l.unit_price >= 5000);
const icd = (await get('clinical/icd10')).codes[0];
async function spectacles() {
  n++;
  const patient = (await post('patients', {
    first_name: 'Glasses', last_name: `P${n}x${run}`, gender: 'male', date_of_birth: '1975-08-08', phone: `25577${run}${n % 10}`,
    address: 'Temeke, Dar es Salaam', kin_name: 'Musa', kin_relationship: 'Sibling', kin_phone: `25578${run}${n % 10}`,
  })).patient;
  const visit = (await post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'optometry', room: 'Optometry Room 2' })).visit;
  const open = sql(`SELECT id FROM bills WHERE visit_id = ${visit.id} AND status = 'pending'`);
  if (open) await post(`bills/${open}/pay`, { method: 'cash', row_version: version(open) });
  await post(`optometry/visits/${visit.id}/claim`);
  await post(`optometry/visits/${visit.id}/complete`, { refer_optical: true, lens_item_ids: [lens.id], provisional_icd_ids: [icd.id], refractions: { final: { sph_right: -1 } } });
  const referral = (await get('optical/incoming')).referrals.find(r => r.visit_id === visit.id);
  const { order } = await post('optical/orders', { assessment_id: referral.assessment_id });
  return (await get(`optical/orders/${order.id}`)).order;
}
async function approveLatest(billId) {
  const id = Number(sql(`SELECT MAX(id) FROM approval_requests WHERE bill_id = ${billId}`));
  return post(`approvals/${id}/approve`, { row_version: (await get(`approvals/${id}`)).approval.row_version });
}
const optDiscount = (order, body) => post(`optical/orders/${order.id}/discount`, { remarks: 'Optical test', ...body });
const owedOn = async sponsor => (await list({ sponsor_id: sponsor, status: 'unpaid', month: today.slice(0, 7) }))[0]?.owed ?? 0;

const pair = await spectacles();
await expectError('the Optical Room must choose a sponsor too', () => optDiscount(pair, { discount_type: 'Invoice Discount', amount: 1000, sponsor: 'Typed' }), 422);
await optDiscount(pair, { discount_type: 'Discount', amount: 1000, sponsor: 'Dr Ali' });
await approveLatest(pair.bill.id);
await optDiscount(pair, { discount_type: 'Invoice Discount', amount: 2000, sponsor_id: beta });
await approveLatest(pair.bill.id);
equal('a bill with both keeps them apart', sql(`SELECT CONCAT_WS('|', discount_amount, sponsor_amount, sponsor_id, discount_type, discount_sponsor) FROM bills WHERE id = ${pair.bill.id}`),
  `3000.00|2000.00|${beta}|Discount|Beta Fund ${run}`);
equal('only the sponsor\'s part is invoiced', await owedOn(beta), 2000);
await expectError('one bill has one sponsor', () => optDiscount(pair, { discount_type: 'Invoice Discount', amount: 500, sponsor_id: alpha }), 422);

const whole = await spectacles();
await optDiscount(whole, { discount_type: 'Invoice Discount', amount: whole.total_amount, sponsor_id: beta });
await approveLatest(whole.bill.id);
equal('spectacles a sponsor pays in full are invoiced', await owedOn(beta), 2000 + whole.total_amount);
await post(`optical/orders/${whole.id}/cancel`, { reason: 'Patient changed their mind' });
const cancelId = Number(sql(`SELECT MAX(id) FROM approval_requests WHERE optical_order_id = ${whole.id}`));
await post(`approvals/${cancelId}/approve`, { row_version: (await get(`approvals/${cancelId}`)).approval.row_version });
equal('and no longer owed once the order is cancelled', await owedOn(beta), 2000);

const icat = Number(sql("SELECT id FROM price_items WHERE category = 'surgery' AND is_active = 1 AND unit_price > 0 AND name NOT LIKE '%cataract%' LIMIT 1"));
const me = Number(sql("SELECT id FROM users WHERE username = 'sysadmin'"));
const patientId = full.patient_row.id;
const booking = (await post('theatre/bookings', { patient_id: patientId, surgeon_user_id: me, eye: 'right', timing: 'now', surgery_item_id: icat })).booking;
await put(`theatre/bookings/${booking.id}/preop`, { anaesthesia_type: 'local', consent_given: true, clear: true,
  checks: { identity: true, procedure: true, site_marked: true, consent_signed: true, allergies: true } });
const surgeryBill = sql(`SELECT COALESCE(bill_id, '') FROM theatre_bookings WHERE id = ${booking.id}`);
if (surgeryBill) {
  const net = Number(sql(`SELECT net_amount FROM bills WHERE id = ${surgeryBill}`));
  await discount({ id: Number(surgeryBill) }, { discount_type: 'Invoice Discount', amount: net, sponsor_id: beta });
  equal('a sponsored surgery is invoiced', await owedOn(beta), 2000 + net);
  await post(`theatre/bookings/${booking.id}/cancel`, { reason: 'Surgery called off', row_version: Number(sql(`SELECT row_version FROM theatre_bookings WHERE id = ${booking.id}`)) });
  const id = Number(sql(`SELECT MAX(id) FROM approval_requests WHERE theatre_booking_id = ${booking.id}`));
  await post(`approvals/${id}/approve`, { row_version: (await get(`approvals/${id}`)).approval.row_version });
  equal('and not once it is called off', await owedOn(beta), 2000);
} else check('the theatre booking raised a bill', false);

report('client requests invoices');
