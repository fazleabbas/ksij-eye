// Client requests, December 2026 (second batch, billing): a test's bill goes to the cashier when it is
// booked and the test reaches Diagnosis Report once paid (emergencies at once); Medical History and
// lost card bills with one button; the cashier is told about new bills.
import { signIn, get, post, put, call, check, equal, expectError, report, sql } from './lib/api.mjs';

const me = await signIn();
const run = String(Date.now()).slice(-6);
const diag = await get('diagnostics/options');
const test = diag.procedures.find(p => !p.is_laser && p.unit_price > 0);
const icd = (await get('clinical/icd10')).codes[0];
const day = ahead => sql(`SELECT DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+03:00')) + INTERVAL ${ahead} DAY`);
let tail = 0;
async function newPatient(name) {
  tail++;
  return (await post('patients', {
    first_name: 'Billing', last_name: `${name}${run}`, gender: 'female', date_of_birth: '1970-04-04',
    phone: `25573${run}${tail}`, address: 'Upanga, Dar es Salaam', kin_name: 'Juma', kin_relationship: 'Spouse', kin_phone: `25574${run}${tail}`,
  })).patient;
}
const booking = id => {
  const [status, bill, arrived] = sql(`SELECT status, IFNULL(bill_id, 0), arrived_at IS NOT NULL FROM diagnostic_bookings WHERE id = ${id}`).split('\t');
  return { status, bill: Number(bill), arrived: arrived === '1' };
};
const bill = id => {
  const [status, type, amount, deferred, description, version] = sql(`SELECT status, bill_type, net_amount, is_deferred, description, row_version FROM bills WHERE id = ${id}`).split('\t');
  return { status, type, amount: Number(amount), deferred: deferred === '1', description, version: Number(version) };
};
const pay = id => post(`bills/${id}/pay`, { method: 'cash', row_version: bill(id).version });
const inReport = async id => (await get('diagnostics/bookings?scope=queue')).bookings.some(b => b.id === id);
const onDesk = async id => (await get('diagnostics/bookings?scope=bookings')).bookings.some(b => b.id === id);
const write = id => put(`diagnostics/bookings/${id}/report`, { reporting_user_id: me.id, result: 'Normal.', comments: '' });
const desk = async (patient, extra = {}) => (await post('diagnostics/bookings', {
  patient_id: patient.id, referring_user_id: me.id, eye: 'right', timing: 'now', procedures: [{ price_item_id: test.id }], ...extra,
})).bookings[0];
async function consult(name, investigations, visitExtra = {}) {
  const patient = await newPatient(name);
  const visit = (await post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: 'Room 1', ...visitExtra })).visit;
  if (visit.status === 'pending_payment') await pay(sql(`SELECT id FROM bills WHERE visit_id = ${visit.id}`));
  await post(`ophthalmology/visits/${visit.id}/claim`);
  await post(`ophthalmology/visits/${visit.id}/complete`, { provisional_icd_ids: [icd.id], final_icd_ids: [icd.id], investigations });
  return { patient, visit, bookings: sql(`SELECT id FROM diagnostic_bookings WHERE visit_id = ${visit.id} ORDER BY id`).split('\n').map(Number) };
}
const order = (extra = {}) => ({ price_item_id: test.id, eye: 'left', priority: 'routine', reason: 'Macula', ...extra });

// ─── Booked by the doctor: one test today, one on a later day ─────────────
const doc = await consult('Doctor', [order(), order({ eye: 'both', preferred_date: day(3) })]);
const [today, later] = doc.bookings;
const todayBill = bill(booking(today).bill), laterBill = bill(booking(later).bill);
equal('completing the consultation sends both bills to the cashier', [todayBill.status, laterBill.status], ['pending', 'pending']);
equal('under Investigation, at the list price', [todayBill.type, todayBill.amount], ['investigation', test.unit_price]);
check('not marked as an emergency', !todayBill.deferred);
check('the later one says its date', /booked for \d+ \w+ \d{4}$/.test(laterBill.description) && !/booked for/.test(todayBill.description), laterBill.description);
check('unpaid: not in Diagnosis Report', !(await inReport(today)) && !(await inReport(later)));
check('but on the booking desk', await onDesk(today) && await onDesk(later));
await expectError('and no report can be written', () => write(today), 409, 'unpaid');
await pay(booking(today).bill);
equal('paid: checked in by itself', booking(today).status, 'arrived');
check('and in Diagnosis Report', await inReport(today));
const last = await desk(await newPatient('Next'), { timing: 'now' });
const waiting = [];
for (let page = 1, total = 1; waiting.length < total; page++) {
  const data = await get(`bills?per_page=100&page=${page}`);
  total = data.total;
  if (!data.bills.length) break;
  waiting.push(...data.bills.map(b => b.id));
}

check('a bill for a later day is listed after today\'s', waiting.indexOf(last.bill.id) >= 0 && waiting.indexOf(last.bill.id) < waiting.indexOf(booking(later).bill));
await pay(booking(later).bill);
equal('a later test paid ahead still waits for its day', booking(later).status, 'scheduled');
check('and shows in Diagnosis Report as paid', await inReport(later));
await post(`diagnostics/bookings/${later}/check-in`, { no_charge: false });
equal('checked in on the day without a second bill', [booking(later).status, sql(`SELECT COUNT(*) FROM bills WHERE source_type = 'diagnostic_booking' AND source_id = ${later}`)], ['arrived', '1']);
equal('the report is accepted', (await write(today)).booking.status, 'completed');

// ─── Emergency: not held up by payment ────────────────────────────────────
const emergency = await consult('Emergency', [order()], { is_emergency: true, emergency_reason: 'Eye Trauma' });
const urgent = emergency.bookings[0];
equal('an emergency\'s test is ready at once', booking(urgent).status, 'arrived');
check('and in Diagnosis Report before payment', await inReport(urgent));
const urgentBill = bill(booking(urgent).bill);
check('its bill waits at the cashier, marked emergency', urgentBill.status === 'pending' && urgentBill.deferred);
equal('and its report is accepted unpaid', (await write(urgent)).booking.status, 'completed');

// ─── Booked at the desk ───────────────────────────────────────────────────
const walk = await newPatient('Desk');
const d1 = await desk(walk);
check('a desk booking is billed at once too', d1.bill?.status === 'pending' && d1.status === 'scheduled');
const d2 = await desk(walk, { timing: 'later', scheduled_date: day(5), scheduled_time: '09:00' });
const edited = (await put(`diagnostics/bookings/${d2.id}`, { referring_user_id: me.id, eye: 'left', timing: 'now', row_version: d2.row_version })).booking;
check('moving it to today and changing the eye corrects the bill', /Left eye/.test(bill(edited.bill.id).description) && !/booked for/.test(bill(edited.bill.id).description), bill(edited.bill.id).description);

// "No charge": approved, so it goes ahead.
const asked = (await post(`diagnostics/bookings/${d1.id}/check-in`, { no_charge: true, no_charge_reason: diag.no_charge_reasons[0].label })).booking;
check('"No charge" goes to Approvals and waits', Number.isInteger(asked.no_charge_approval_id) && !(await inReport(d1.id)));
const approval = (await get(`approvals/${asked.no_charge_approval_id}`)).approval;
await post(`approvals/${approval.id}/approve`, { approved_amount: test.unit_price, remarks: 'Agreed', row_version: approval.row_version });
check('approved: in Diagnosis Report', await inReport(d1.id));

// The bill is cancelled: the test can be charged again from the desk.
const cancel = (await post(`bills/${edited.bill.id}/cancel-request`, { reason: 'Wrong price', row_version: bill(edited.bill.id).version })).approval;
const request = (await get(`approvals/${cancel.id}`)).approval;
await post(`approvals/${request.id}/approve`, { remarks: 'Agreed', row_version: request.row_version });
equal('a cancelled bill leaves the booking unbilled', booking(d2.id).bill, 0);
await post(`diagnostics/bookings/${d2.id}/check-in`, { no_charge: false });
equal('checking in raises a new one', bill(booking(d2.id).bill).status, 'pending');

// ─── Medical History and lost card ────────────────────────────────────────
const start = (await get('bills/new')).latest_id;
const asking = (await post('visits', { patient_id: (await newPatient('History')).id, visit_type: 'consultation', sub_type: 'normal', destination: 'triage' })).visit;
const pid = asking.patient.id;
const quote = (await get(`patients/${pid}/medical-history-charge`)).charge;
equal('the doctor confirms 20,000', [quote.amount, quote.unpaid_bill], [20000, null]);
const history = (await post(`patients/${pid}/medical-history-charge`, { visit_id: asking.id })).bill;
equal('the bill is 20,000 and waits for payment', [history.amount, history.status], [20000, 'pending']);
equal('a second look shows the unpaid bill', (await get(`patients/${pid}/medical-history-charge`)).charge.unpaid_bill, history.bill_no);
await expectError('so it cannot be charged twice', () => post(`patients/${pid}/medical-history-charge`, { visit_id: asking.id }), 409, 'already_billed');
await expectError('another patient\'s visit is refused', () => post(`patients/${walk.id}/medical-history-charge`, { visit_id: asking.id }), 422);
await pay(history.id);
equal('paying it does not let an unpaid visit in', sql(`SELECT status FROM visits WHERE id = ${asking.id}`), 'pending_payment');
equal('once paid another may be asked for', (await get(`patients/${pid}/medical-history-charge`)).charge.unpaid_bill, null);
const card = (await post(`patients/${pid}/lost-card-charge`)).bill;
equal('a lost card is 2,000', [card.amount, card.status], [2000, 'pending']);

const fresh = await get(`bills/new?after=${start}`);
equal('the cashier is told about the unpaid one only', fresh.alerts.map(a => a.bill_no), [card.bill_no]);
check('with the patient and amount', fresh.alerts[0].patient.id === pid && fresh.alerts[0].net_amount === 2000);
check('and how many bills are new', fresh.waiting >= 2, String(fresh.waiting));
equal('nothing new after that', (await get(`bills/new?after=${fresh.latest_id}`)).waiting, 0);
check('"Other" bills have their own count', (await get('bills?bill_type=other')).counts.other >= 1);

// ─── Who may do it ────────────────────────────────────────────────────────
const role = code => Number(sql(`SELECT id FROM roles WHERE code = '${code}'`));
const department = Number(sql('SELECT id FROM departments LIMIT 1'));
const people = {};
for (const code of ['reception', 'doctor', 'cashier']) {
  people[code] = { username: `${code}${run}`, password: 'Temp-Pass-2026!' };
  await post('users', { first_name: 'Test', last_name: code, phone: `25575${run}${code.length}`, department_id: department, role_ids: [role(code)], designation_ids: [], ...people[code] });
  sql(`UPDATE users SET must_change_password = 0 WHERE username = '${code}${run}'`);
}
const allowed = async path => (await call('GET', path, undefined, { raw: true })).status;
const paths = [`patients/${pid}/medical-history-charge`, `patients/${pid}/lost-card-charge`, 'bills/new'];
for (const [code, expected] of [['reception', [403, 200, 403]], ['doctor', [200, 403, 403]], ['cashier', [403, 403, 200]]]) {
  await signIn(people[code].username, people[code].password);
  const got = [];
  for (const path of paths) got.push(await allowed(path));
  equal(`${code}: Medical History, lost card, new bills`, got, expected);
}

report('client requests billing');
