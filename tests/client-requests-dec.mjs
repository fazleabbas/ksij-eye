// Client requests, December 2026 (first batch): the 14-day free return visit whichever visit type
// is picked, the surgeon who operated shown after surgery, laser items chosen on the Price List.
import { signIn, get, post, put, check, equal, expectError, report, sql } from './lib/api.mjs';

const admin = await signIn();
const run = String(Date.now()).slice(-6);
const price = code => Number(sql(`SELECT unit_price FROM price_items WHERE code = '${code}'`));
const day = back => sql(`SELECT DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+03:00')) - INTERVAL ${back} DAY`);
let tail = 0;
async function newPatient(lastName) {
  tail++;
  return (await post('patients', {
    first_name: 'Dec', last_name: `${lastName}${run}`, gender: 'female', date_of_birth: '1962-03-03',
    phone: `25577${run}${tail}`, address: 'Kariakoo, Dar es Salaam', kin_name: 'Juma', kin_relationship: 'Spouse', kin_phone: `25578${run}${tail}`,
  })).patient;
}
const TYPES = { consultation: 'normal', follow_up: 'doctor_follow_up' };
const visitFor = async (patient, type, extra = {}) => (await post('visits', {
  patient_id: patient.id, visit_type: type, sub_type: TYPES[type], destination: 'triage', confirm_open_visit: true, ...extra })).visit;
const quote = async (patient, type, extra = {}) => (await get('visits/quote?' + new URLSearchParams({
  patient_id: patient.id, visit_type: type, sub_type: TYPES[type], destination: 'triage', ...extra }))).quote;
async function pay(visit) {
  const [id, version] = sql(`SELECT id, row_version FROM bills WHERE visit_id = ${visit.id} AND status = 'pending'`).split('\t');
  await post(`bills/${id}/pay`, { method: 'cash', row_version: Number(version) });
}
const moveBack = (visit, days) => sql(`UPDATE visits SET visit_date = '${day(days)}' WHERE id = ${visit.id}`);

// ─── The 14-day rule ──────────────────────────────────────────────────────
const p = await newPatient('Return');
equal('a first visit is charged', (await quote(p, 'consultation')).net_amount, price('CONS-NORMAL'));
const first = await visitFor(p, 'consultation');
equal('and waits for payment', first.status, 'pending_payment');
check('an unpaid visit gives no free return', (await quote(p, 'consultation')).exempt === false);
await pay(first);
for (const type of Object.keys(TYPES)) check(`paid: a return as "${type}" is free`, (await quote(p, type)).exempt === true);
moveBack(first, 14);
const free = await visitFor(p, 'consultation');
equal('on day 14 the patient goes straight to the queue', free.status, 'waiting_triage');
equal('with nothing at the cashier', sql(`SELECT COUNT(*) FROM bills WHERE visit_id = ${free.id} AND status = 'pending'`), '0');
moveBack(first, 15);
moveBack(free, 3);
for (const type of Object.keys(TYPES)) check(`day 15 is charged as "${type}", and the free visit does not extend the window`, (await quote(p, type)).exempt === false);
const second = await visitFor(p, 'follow_up');
equal('it goes to the cashier', second.status, 'pending_payment');
await pay(second);
check('a paid follow-up starts a new free window', (await quote(p, 'consultation')).exempt === true);
check('fast track is charged even inside it (consultation)', (await quote(p, 'consultation', { sub_type: 'fast_track' })).exempt === false);
check('and for a follow-up', (await quote(p, 'follow_up', { fast_track: 1 })).exempt === false);

// ─── The surgeon who operated ─────────────────────────────────────────────
const other = Number(sql(`SELECT u.id FROM users u JOIN user_designations ud ON ud.user_id = u.id JOIN designations d ON d.id = ud.designation_id
  WHERE d.code IN ('surgeon', 'ophthalmologist') AND u.status = 'active' AND u.id <> ${admin.id} LIMIT 1`))
  || (await (async () => {
    const role = sql("SELECT id FROM roles WHERE code = 'doctor'"); const g = sql("SELECT id FROM designations WHERE code = 'surgeon'"); const dep = sql('SELECT id FROM departments LIMIT 1');
    return (await post('users', { username: `surg${run}`, first_name: 'Second', last_name: 'Surgeon', phone: `25579${run}9`, department_id: Number(dep), role_ids: [Number(role)], designation_ids: [Number(g)], password: 'Temp-Pass-2026!' })).user.id;
  })());
const surgery = (await get('clinical/options')).surgery_items.find(i => i.category === 'surgery' && !/cataract/i.test(i.name));
const booked = (await post('theatre/bookings', { patient_id: (await newPatient('Theatre')).id, surgery_item_id: surgery.id, surgeon_user_id: admin.id, eye: 'left', timing: 'now', procedures: [] })).booking;
equal('before surgery nobody has operated', booked.performed_by, null);
await put(`theatre/bookings/${booked.id}/preop`, { anaesthesia_type: 'local', consent_given: true, clear: true,
  checks: { identity: true, procedure: true, site_marked: true, consent_signed: true, allergies: true } });
await post(`theatre/bookings/${booked.id}/defer`, { reason: 'Emergency' });
const iso = minutes => new Date(Date.now() - minutes * 60000).toISOString().slice(0, 16);
await put(`theatre/bookings/${booked.id}/operation`, { complete: true, anaesthesia_type: 'local', started_at: iso(60), ended_at: iso(20),
  completed_as_planned: true, surgical_notes: 'Done', complications: 'None', team: [{ user_id: other, role: 'surgeon' }] });
const post_op = (await get('theatre/bookings?scope=postop')).bookings.find(b => b.id === booked.id);
equal('Post-Op names the surgeon from Intra-Op', post_op?.performed_by?.id, other);
equal('the booking still says who was booked', post_op?.surgeon.id, admin.id);
const filtered = async id => (await get(`theatre/bookings?scope=postop&surgeon_user_id=${id}`)).bookings.some(b => b.id === booked.id);
check('the surgeon filter finds it under the one who operated', await filtered(other) && !(await filtered(admin.id)));
const history = (await get(`clinical/patients/${post_op.patient.id}/history`)).theatre[0];
equal('so does the patient history', history.surgeon, post_op.performed_by.name);

// ─── Laser items ──────────────────────────────────────────────────────────
const item = (await post('prices', { code: `INV-L1-${run}`, category: 'investigation', name: `Laser one eye ${run}`, unit_price: 60000, is_laser: true })).item;
check('a price item can be marked as laser', item.is_laser === true);
check('and the booking screen then asks for its laser type', (await get('diagnostics/options')).procedures.find(x => x.id === item.id)?.is_laser === true);
await expectError('a booking without the type is refused', () => post('diagnostics/bookings', { patient_id: p.id, referring_user_id: admin.id, eye: 'right', timing: 'now', procedures: [{ price_item_id: item.id }] }), 422);
const update = { name: item.name, unit_price: 60000, is_confirmed: false, is_active: true, row_version: item.row_version };
const kept = (await put(`prices/${item.id}`, update)).item;
check('saving the item without mentioning it keeps the mark', kept.is_laser === true);
check('moving it to another category drops it', (await put(`prices/${item.id}`, { ...update, category: 'other', is_laser: true, row_version: kept.row_version })).item.is_laser === false);

report('client requests december');
