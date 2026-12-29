// Client requests, December 2026 (third batch, history): treatments per eye (Avastin), vital signs over time,
// past prescriptions, the Optometry history box and the doctor's additional findings in the patient's history,
// and who may read it beside the theatre pages and Diagnosis Report.
import { signIn, get, post, put, check, equal, expectError, report, sql } from './lib/api.mjs';

const admin = await signIn();
const run = String(Date.now()).slice(-6);
const PASSWORD = 'Ksi-Test-2026x';
const patient = (await post('patients', {
  first_name: 'History', last_name: `Panel${run}`, gender: 'female', date_of_birth: '1960-04-04', phone: `25575${run}1`,
  address: 'Upanga, Dar es Salaam', kin_name: 'Juma', kin_relationship: 'Spouse', kin_phone: `25575${run}2`,
})).patient;
const pay = async visitId => {
  const [id, version] = sql(`SELECT id, row_version FROM bills WHERE visit_id = ${visitId} AND status = 'pending' ORDER BY id LIMIT 1`).split('\t');
  await post(`bills/${id}/pay`, { method: 'cash', row_version: Number(version) });
};
const options = await get('clinical/options');
const icd = (await get('clinical/icd10')).codes[0];
const avastin = Number(sql("SELECT id FROM price_items WHERE code = 'PROC-AVASTIN'"));
const drug = options.drugs[0];

// ─── Avastin: what each eye has had ───────────────────────────────────────
const book = async (eye, quantity) => (await post('theatre/bookings', {
  patient_id: patient.id, surgeon_user_id: admin.id, eye, timing: 'now', procedures: [{ price_item_id: avastin, quantity }],
})).booking;
const iso = minutes => new Date(Date.now() - minutes * 60000).toISOString().slice(0, 16);
async function operate(eye, quantity, extra = {}) {
  const b = await book(eye, quantity);
  await put(`theatre/bookings/${b.id}/preop`, { anaesthesia_type: 'local', consent_given: true, clear: true, va_right: '6/18', iop_right: 17, bp_systolic: 151, bp_diastolic: 92, blood_sugar: 7.4,
    checks: { identity: true, procedure: true, site_marked: true, consent_signed: true, allergies: true } });
  await post(`theatre/bookings/${b.id}/defer`, { reason: 'Emergency' });
  await put(`theatre/bookings/${b.id}/operation`, { complete: true, anaesthesia_type: 'local', started_at: iso(60), ended_at: iso(20),
    completed_as_planned: true, surgical_notes: 'Injected', complications: 'None', team: [{ user_id: admin.id, role: 'surgeon' }], ...extra });
  return b;
}
const historyOf = async () => get(`clinical/patients/${patient.id}/history`);
equal('nothing before the first treatment', (await historyOf()).treatments, []);
const first = await operate('right', 1);
await operate('both', 2);
const waiting = await book('left', 1);
let treated = (await historyOf()).treatments;
equal('one line for Avastin', treated.length, 1);
equal('two for the right eye, one for the left', [treated[0].right, treated[0].left], [2, 1]);
equal('a booking that has not been done is not counted', treated[0].entries.some(e => e.booking_no === waiting.booking_no), false);
check('each treatment has its date, eye and doctor', treated[0].entries.map(e => e.eye).sort().join() === 'both,right' && treated[0].entries.every(e => e.done_at && e.by), JSON.stringify(treated));
await operate('left', 1, { completed_as_planned: false, actual_procedure: 'Stopped before the injection', change_reason: 'Patient moved' });
treated = (await historyOf()).treatments;
const changed = treated[0].entries.find(e => !e.as_planned);
equal('one that did not go as planned says so', changed?.actual_procedure, 'Stopped before the injection');

// ─── Vital signs ──────────────────────────────────────────────────────────
const vitals = (await historyOf()).vitals;
const pre = vitals.find(v => v.source === 'preop' && v.reference === first.booking_no);
equal('pre-op vital signs are there', [pre?.bp_systolic, pre?.bp_diastolic, pre?.blood_sugar, pre?.va_right, pre?.iop_right], [151, 92, '7.4', '6/18', 17]);
equal('under the local date', pre?.date, sql("SELECT DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+03:00'))"));
await put(`theatre/bookings/${first.id}/postop`, { complete: true, visit_date: pre.date, va_right: '6/12', iop_right: 14, pain_score: 2 });
check('and post-op reviews', (await historyOf()).vitals.some(v => v.source === 'postop' && v.va_right === '6/12' && v.pain_score === 2));

// ─── Optometry history, additional findings and the prescription ──────────
const visit = (await post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: 'Room 1' })).visit;
if (visit.status === 'pending_payment') await pay(visit.id);
await post(`ophthalmology/visits/${visit.id}/claim`);
await post(`ophthalmology/visits/${visit.id}/complete`, {
  clinical_history: `Floaters ${run}`, provisional_icd_ids: [icd.id], final_icd_ids: [icd.id],
  section_notes: { cornea: `Old scar ${run}`, macula: `Drusen ${run}` },
  prescription: { items: [{ drug_id: drug.id, quantity: 2, dose: '1 drop', frequency: 'TDS', duration: '7', instructions: `Shake ${run}` }], pharmacy_instructions: `Explain drops ${run}` },
});
const full = await historyOf();
const record = full.visits.find(v => v.id === visit.id);
equal('additional findings by section, in the order of the form', record?.ophthalmology.additional_findings,
  [{ section: 'Cornea', note: `Old scar ${run}` }, { section: 'Macula', note: `Drusen ${run}` }]);
const rx = full.prescriptions.find(p => p.visit_no === visit.visit_no);
equal('the prescription: medicine, dose, how often, days, instructions',
  [rx?.items[0].name, rx?.items[0].quantity, rx?.items[0].dose, rx?.items[0].frequency, rx?.items[0].duration, rx?.items[0].instructions, rx?.pharmacy_instructions],
  [drug.name, 2, '1 drop', 'TDS', '7', `Shake ${run}`, `Explain drops ${run}`]);
equal('it names the department', rx?.source, 'ophthalmology');

// ─── Who may read it ──────────────────────────────────────────────────────
let tail = 2;
async function account(name, permissions) {
  const role = (await post('roles', { name: `${name} ${run}`, description: 'Test role', color: 'teal', permissions })).role;
  const username = `${name.toLowerCase()}${run}`, password = `Result-${name}-${run}-x9`;
  await post('users', { first_name: name, last_name: 'Reader', phone: `25576${run}${++tail}`, department_id: Number(sql('SELECT MIN(id) FROM departments')),
    role_ids: [role.id], designation_ids: [], username, password });
  sql(`UPDATE users SET must_change_password = 0 WHERE username = '${username}'`);
  return { username, password };
}
const accounts = {
  Lab: await account('Lab', ['diagnostics.booking.view', 'diagnostics.report.view']),
  Scrub: await account('Scrub', ['theatre.booking.view', 'theatre.preop.view']),
  Desk: await account('Desk', ['patients.view', 'theatre.booking.view']),
};
const enter = name => signIn(accounts[name].username, accounts[name].password);
await enter('Lab');
const lab = await historyOf();
check('whoever reports tests reads the history', lab.visits.length > 0 && lab.vitals.length > 0);
check('without what was written in theatre', !JSON.stringify(lab).includes('Stopped before the injection') && lab.treatments[0].entries.every(e => e.complications === null));
await enter('Scrub');
check('so does theatre staff', (await historyOf()).treatments.length === 1);
await enter('Desk');
await expectError('but not someone who only sees the theatre list', historyOf, 403);
check('each reading is logged', Number(sql(`SELECT COUNT(*) FROM record_access_log WHERE patient_id = ${patient.id}`)) > 3);

report('client requests history');
