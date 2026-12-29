// Client requests, 29 December 2026, step 4: the MOH Cataract Form. Filled in from the records, one per
// operated eye, encrypted, open after discharge; who may read and write; the hospital ID setting.
import { signIn, get, post, put, check, equal, expectError, report, sql } from './lib/api.mjs';

const admin = await signIn();
const run = String(Date.now()).slice(-6);
const day = ahead => sql(`SELECT DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+03:00')) + INTERVAL ${ahead} DAY`);
let tail = 0;
const newPatient = async () => (await post('patients', {
  first_name: 'Moh', last_name: `Cataract${'abc'[tail]}${run}`, gender: 'female', date_of_birth: '1950-01-01', phone: `25576${run}${++tail}`,
  address: `Mbagala ${run}`, kin_name: 'Juma', kin_relationship: 'Child', kin_phone: `25575${run}${tail}`,
})).patient;
const cataract = Number(sql("SELECT id FROM price_items WHERE code = 'SURG-CATARACT-MSICS'"));
const other = (await get('clinical/options')).surgery_items.find(i => i.category === 'surgery' && !/cataract/i.test(i.name)).id;
const book = async (patient, item, eye, biometry = { axial_length: '23.4', flat_k: '43.25', steep_k: '44.5', iol_model: 'SA60AT', iol_power: '21.5' }) => (await post('theatre/bookings', {
  patient_id: patient.id, surgery_item_id: item, surgeon_user_id: admin.id, eye, timing: 'now', procedures: [], biometry: item === cataract ? biometry : undefined })).booking;
const url = b => `theatre/bookings/${b.id}/cataract-form`;
const form = async (b, eye) => (await get(url(b) + (eye ? `?eye=${eye}` : ''))).form;
const save = async (b, f, answers) => (await put(url(b), { eye: f.eye, row_version: f.row_version, answers })).form;

// ─── Which cases carry it ─────────────────────────────────────────────────
const patient = await newPatient();
const booking = await book(patient, cataract, 'right');
equal('a cataract case carries the form, another surgery does not', [booking.is_cataract, (await book(await newPatient(), other, 'left')).is_cataract], [true, false]);
const plain = (await get('theatre/bookings?scope=bookings')).bookings.find(b => !b.is_cataract);
if (plain) await expectError('and it cannot be opened there', () => get(url(plain)), 409);

// ─── Filled in from the records ───────────────────────────────────────────
await put(`theatre/bookings/${booking.id}/preop`, { va_right: '6/60', va_left: 'HM', anaesthesia_type: 'local', consent_given: true, clear: false,
  checks: { identity: true } });
let f = await form(booking);
equal('patient, vision categories, biometry, type and hospital are filled in',
  ['name', 'address', 'sex', 'reg', 'vaPR', 'vaPL', 'k1', 'k2', 'al', 'ioltype', 'iolpow', 'type', 'hosp', 'eye'].map(k => f.answers[k]),
  [patient.full_name, `Mbagala ${run}`, '2', String(patient.reg_no), '7', '10', '43.25', '44.5', '23.4', 'SA60AT', '21.5', '3', 'KSICEC-12027', '1']);
check('the age too', Number(f.answers.age) >= 76);
equal('no operation date before the operation, and nothing is saved yet', [f.answers.date, f.saved, f.row_version], [undefined, false, 0]);

// ─── Saving ───────────────────────────────────────────────────────────────
f = await save(booking, f, { ...f.answers, clin: `Secret note ${run}`, lensR: '3', place: '1', k1: '43.75', vaBR: '4' });
equal('saved, with what staff changed', [f.saved, f.row_version, f.answers.k1, f.answers.lensR, f.answers.vaBR, f.can_edit, f.filled], [true, 1, '43.75', '3', '4', true, []]);
check('stored encrypted', !sql(`SELECT HEX(answers_enc) FROM theatre_cataract_forms WHERE booking_id = ${booking.id}`).includes(Buffer.from(`Secret note ${run}`).toString('hex').toUpperCase()));
const log = sql(`SELECT CONCAT(summary, changes) FROM audit_log WHERE action = 'theatre.cataract_form_saved' AND entity_id = '${booking.booking_no}' ORDER BY id DESC LIMIT 1`);
check('audited without the answers', log.includes(booking.booking_no) && !log.includes('Secret') && !log.includes(patient.full_name), log);
await expectError('an old copy cannot overwrite it', () => save(booking, { eye: 'right', row_version: 0 }, {}), 409);
const wrong = async (name, answers) => expectError(name, () => save(booking, f, answers), 422);
await wrong('a vision category outside 1–13 is refused', { vaPR: '14' });
await wrong('an answer not on the form is refused', { comp: '10' });
await wrong('letters in a measurement are refused', { al: 'abc' });
await wrong('more lines than the box holds are refused', { clin: 'x\n'.repeat(30) + 'x' });
await wrong('a future date is refused', { date: day(1) });
await wrong('a visit before the operation is refused', { date: day(-3), w1date: day(-10) });
await expectError('the other eye is not part of this case', () => get(`${url(booking)}?eye=left`), 422);

// ─── The records go on; the form follows ──────────────────────────────────
sql(`INSERT INTO theatre_operations (booking_id, patient_id, status, anaesthesia_type, started_at, ended_at, completed_as_planned, completed_at, created_by)
     VALUES (${booking.id}, ${patient.id}, 'completed', 'local', '${day(-40)} 08:00:00', '${day(-40)} 09:00:00', 1, UTC_TIMESTAMP(3), ${admin.id})`);
sql(`UPDATE theatre_bookings SET status = 'post_op' WHERE id = ${booking.id}`);
const review = (back, va) => put(`theatre/bookings/${booking.id}/postop`, { visit_date: day(-back), recovery_notes: 'Well', va_right: va, medicines: [], complete: true, row_version: 0 });
await review(39, '6/36');
await review(30, '6/18');
f = await form(booking);
equal('the operation and its reviews arrive on a saved form', ['date', 'days', 'dp', 'w1date', 'w1p', 'w4p'].map(k => f.answers[k]), [day(-40), '1', '6', day(-30), '4', undefined]);
check('and are marked as not saved yet', ['date', 'dp', 'w1p'].every(k => f.filled.includes(k)));
equal('what staff wrote stays', f.answers.k1, '43.75');
f = await save(booking, f, { ...f.answers, dp: '5' });
await post(`theatre/bookings/${booking.id}/discharge`, { remarks: 'Well' });
f = await save(booking, await form(booking), { ...f.answers, w4date: day(-1), w4p: '2', w4c: '1' });
equal('it can still be completed after discharge', [f.answers.dp, f.answers.w4p], ['5', '2']);
const { dp, ...cleared } = f.answers;
f = await save(booking, f, cleared);
equal('an answer staff cleared stays cleared', (await form(booking)).answers.dp, undefined);

// ─── Both eyes: two forms ─────────────────────────────────────────────────
const both = await book(await newPatient(), cataract, 'both');
const right = await form(both);
equal('both eyes give two forms', [right.eyes, right.eye, (await form(both, 'left')).answers.eye], [['right', 'left'], 'right', '2']);
equal('one set of measurements is not copied to two eyes', right.answers.al, undefined);
await save(both, right, { ...right.answers, lensR: '3' });
equal('saving one leaves the other', [(await form(both, 'right')).saved, (await form(both, 'left')).saved], [true, false]);
const list = async params => (await get('theatre/cataract-forms?' + new URLSearchParams(params))).cases;
const listed = (await list({ search: both.patient.reg_no }))[0];
equal('the list says which are saved', [listed.eyes, listed.saved], [['right', 'left'], ['right']]);
equal('filters: missing and saved', [(await list({ search: both.patient.reg_no, state: 'missing' })).length, (await list({ search: patient.reg_no, state: 'missing' })).length, (await list({ search: patient.reg_no, state: 'saved' })).length], [1, 0, 1]);

// ─── Printing and the hospital ID ─────────────────────────────────────────
equal('printing gives the saved form', (await post(`${url(booking)}/print`, { eye: 'right' })).form.answers.w4p, '2');
equal('and is on the access log', sql(`SELECT COUNT(*) FROM record_access_log WHERE patient_id = ${patient.id} AND action = 'print' AND entity_type = 'cataract_form'`), '1');
const key = 'clinic.moh_hospital_id';
try {
  const saved = (await put('settings', { values: { [key]: `TEST-${run}` } })).settings.find(s => s.key === key);
  equal('the hospital ID can be changed', [saved.value, saved.type], [`TEST-${run}`, 'string']);
  equal('and reaches a new form', (await form(both, 'left')).answers.hosp, `TEST-${run}`);
  await expectError('but not left empty', () => put('settings', { values: { [key]: '' } }), 422);
} finally {
  sql(`UPDATE settings SET setting_value = 'KSICEC-12027' WHERE setting_key = '${key}'`);
}

// ─── Who may ──────────────────────────────────────────────────────────────
const role = (await post('roles', { name: `Reader${run}`, description: 'x', color: 'blue', permissions: ['dashboard.view', 'theatre.booking.view'] })).role;
const outsider = (await post('roles', { name: `Outsider${run}`, description: 'x', color: 'blue', permissions: ['dashboard.view', 'patients.view'] })).role;
const dep = Number(sql('SELECT id FROM departments LIMIT 1')); const designation = Number(sql('SELECT id FROM designations LIMIT 1'));
for (const [name, id] of [['reader', role.id], ['outsider', outsider.id]]) {
  await post('users', { username: `${name}${run}`, first_name: name, last_name: 'Test', phone: `25579${run}${++tail}`, department_id: dep, role_ids: [id], designation_ids: [designation], password: 'Temp-Pass-2026!' });
  sql(`UPDATE users SET must_change_password = 0 WHERE username = '${name}${run}'`);
}
await signIn(`reader${run}`, 'Temp-Pass-2026!');
equal('someone who only views theatre reads it', (await form(booking)).can_edit, false);
await expectError('but cannot save', () => save(booking, f, {}), 403);
await signIn(`outsider${run}`, 'Temp-Pass-2026!');
await expectError('others cannot open it', () => form(booking), 403);
await expectError('nor list the cases', () => list({}), 403);
report('cataract form');
