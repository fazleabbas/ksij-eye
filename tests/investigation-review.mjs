// Investigation review (client request): once an investigation is reported the patient goes to the
// doctor (Ophthalmology queue) to review it, whoever sent them. Waits for the last test the patient
// is checked in for today; leaves a patient who is elsewhere right now where they are; a desk booking
// or a test from an earlier visit opens a free "Investigation review" visit; laser therapy is not an
// investigation and keeps the old rule (discharged).
import { signIn, get, post, put, check, equal, report, sql, payDiagnostic } from './lib/api.mjs';

const me = await signIn();
const run = String(Date.now()).slice(-6);
let tail = 0;
const diag = await get('diagnostics/options');
const tests = diag.procedures.filter(p => !p.is_laser);
const [testA, testB] = [tests[0], tests[1] ?? tests[0]];
const laser = diag.procedures.find(p => p.is_laser);
const icd = (await get('clinical/icd10')).codes[0];

const status = id => sql(`SELECT status FROM visits WHERE id = ${id}`);
const lastNote = id => sql(`SELECT note FROM visit_status_history WHERE visit_id = ${id} ORDER BY id DESC LIMIT 1`);
const visitsOf = p => Number(sql(`SELECT COUNT(*) FROM visits WHERE patient_id = ${p}`));
const consult = (id, extra = {}) => post(`ophthalmology/visits/${id}/complete`, { provisional_icd_ids: [icd.id], final_icd_ids: [icd.id], ...extra });
const reportTest = id => put(`diagnostics/bookings/${id}/report`, { reporting_user_id: me.id, result: 'OCT: thin RNFL.', comments: '' });
const inQueue = async visitId => (await get('ophthalmology/queue')).queue.find(q => q.visit_id === visitId);

async function newPatient(name) {
  tail++;
  return (await post('patients', {
    first_name: 'Review', last_name: `${name}${run}`, gender: 'male', date_of_birth: '1972-02-02',
    phone: `25576${run}${tail}`, address: 'Kariakoo, Dar es Salaam', kin_name: 'Bi Zainabu', kin_relationship: 'Spouse', kin_phone: `25571${run}${tail}`,
  })).patient;
}
async function payVisit(visitId) {
  const [billId, version] = sql(`SELECT id, row_version FROM bills WHERE visit_id = ${visitId} AND bill_type = 'consultation' AND status = 'pending'`).split('\t');
  await post(`bills/${billId}/pay`, { method: 'cash', row_version: Number(version) });
}
async function doctorVisit(name) {
  const patient = await newPatient(name);
  const visit = (await post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: 'Room 1' })).visit;
  await payVisit(visit.id);
  return { patient, visit };
}
async function receptionTest(name) {
  const patient = await newPatient(name);
  const visit = (await post('visits', {
    patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'investigation',
    investigation_item_id: testA.id, investigation_eye: 'both', investigation_reason: 'Query glaucoma',
  })).visit;
  return { patient, visit, bookingId: Number(sql(`SELECT id FROM diagnostic_bookings WHERE visit_id = ${visit.id}`)) };
}
async function deskBooking(patientId, item = testA, extra = {}) {
  const booking = (await post('diagnostics/bookings', {
    patient_id: patientId, referring_user_id: me.id, eye: 'right', timing: 'now', procedures: [{ price_item_id: item.id, ...extra }],
  })).bookings[0];
  await post(`diagnostics/bookings/${booking.id}/check-in`, { no_charge: false });
  await payDiagnostic(booking.id);
  return booking.id;
}

// ─── Sent from reception for a test ───────────────────────────────────────
const rec = await receptionTest('Reception');
await payVisit(rec.visit.id);
await payDiagnostic(rec.bookingId);
equal('paid: waiting for the test', status(rec.visit.id), 'waiting_investigation');
await reportTest(rec.bookingId);
equal('reported: the patient goes to the doctor, not home', status(rec.visit.id), 'waiting_ophthalmology');
check('the history says why', /reported . sent to Ophthalmology for review/.test(lastNote(rec.visit.id)), lastNote(rec.visit.id));
let row = await inQueue(rec.visit.id);
check('the doctor\'s queue has the patient', !!row);
equal('…marked as coming from Investigation', row?.source, 'Investigation');

// Correcting a report later does not queue the patient again.
await post(`ophthalmology/visits/${rec.visit.id}/claim`);
await consult(rec.visit.id);
equal('the doctor reviews and completes: discharged', status(rec.visit.id), 'completed');
const version = Number(sql(`SELECT row_version FROM diagnostic_results WHERE booking_id = ${rec.bookingId}`));
await put(`diagnostics/bookings/${rec.bookingId}/report`, { reporting_user_id: me.id, result: 'OCT: thin RNFL, corrected.', comments: '', row_version: version });
equal('a correction leaves the visit discharged', status(rec.visit.id), 'completed');

// Consultation still unpaid when the test is reported: the doctor sees the patient once it is paid.
const unpaid = await receptionTest('Unpaid');
await payDiagnostic(unpaid.bookingId);
await reportTest(unpaid.bookingId);
equal('consultation unpaid: the visit waits for payment', status(unpaid.visit.id), 'pending_payment');
check('…and is not in the doctor\'s queue', !(await inQueue(unpaid.visit.id)));
await payVisit(unpaid.visit.id);
equal('paid: straight to the doctor (the test is already done)', status(unpaid.visit.id), 'waiting_ophthalmology');
equal('…from Investigation', (await inQueue(unpaid.visit.id))?.source, 'Investigation');

// ─── Requested by the doctor ──────────────────────────────────────────────
const doc = await doctorVisit('Doctor');
await post(`ophthalmology/visits/${doc.visit.id}/claim`);
await consult(doc.visit.id, { investigations: [
  { price_item_id: testA.id, eye: 'right', priority: 'routine', reason: 'Macula' },
  { price_item_id: testB.id, eye: 'left', priority: 'routine', reason: 'Fundus' },
] });
equal('the doctor completes and the visit waits for the tests', status(doc.visit.id), 'awaiting_services');
const [first, second] = sql(`SELECT id FROM diagnostic_bookings WHERE visit_id = ${doc.visit.id} ORDER BY id`).split('\n').map(Number);
for (const id of [first, second]) {
  await post(`diagnostics/bookings/${id}/check-in`, { no_charge: false });
  await payDiagnostic(id);
}
await reportTest(first);
equal('one of two tests reported: the patient stays for the other', status(doc.visit.id), 'awaiting_services');
await reportTest(second);
equal('the last one reported: back to the doctor', status(doc.visit.id), 'waiting_ophthalmology');
equal('the doctor\'s record reopens to continue', sql(`SELECT status FROM ophthalmology_consultations WHERE visit_id = ${doc.visit.id}`), 'draft');
check('the history says so', /doctor's record reopened/.test(lastNote(doc.visit.id)), lastNote(doc.visit.id));
equal('no new bill for the review', sql(`SELECT COUNT(*) FROM bills WHERE visit_id = ${doc.visit.id} AND bill_type = 'consultation'`), '1');
await post(`ophthalmology/visits/${doc.visit.id}/claim`);
const ws = await get(`ophthalmology/visits/${doc.visit.id}`);
equal('the doctor continues in the same form', ws.mode, 'edit');
await consult(doc.visit.id, { row_version: ws.record.row_version });
equal('completed again: discharged', status(doc.visit.id), 'completed');

// A test booked at an earlier visit: a new free review visit today.
const old = await doctorVisit('Earlier');
await post(`ophthalmology/visits/${old.visit.id}/claim`);
await consult(old.visit.id, { investigations: [{ price_item_id: testA.id, eye: 'both', priority: 'routine', reason: 'Next week' }] });
const oldBooking = Number(sql(`SELECT id FROM diagnostic_bookings WHERE visit_id = ${old.visit.id}`));
sql(`UPDATE visits SET visit_date = DATE_SUB(visit_date, INTERVAL 7 DAY), status = 'completed' WHERE id = ${old.visit.id}`);
await post(`diagnostics/bookings/${oldBooking}/check-in`, { no_charge: false });
await payDiagnostic(oldBooking);
await reportTest(oldBooking);
equal('the earlier visit stays closed', status(old.visit.id), 'completed');
const review = sql(`SELECT id, status, visit_type, destination, fee_exempt, exemption_reason FROM visits WHERE patient_id = ${old.patient.id} AND id <> ${old.visit.id}`).split('\t');
equal('a new visit waits for the doctor', review.slice(1, 4), ['waiting_ophthalmology', 'follow_up', 'doctor_room']);
equal('…free of charge, saying why', review.slice(4), ['1', `Investigation review (${sql(`SELECT booking_no FROM diagnostic_bookings WHERE id = ${oldBooking}`)})`]);
equal('…with no bill', sql(`SELECT COUNT(*) FROM bills WHERE visit_id = ${review[0]}`), '0');
equal('…from Investigation', (await inQueue(Number(review[0])))?.source, 'Investigation');

// ─── Booked at the Diagnostics desk (no visit) ────────────────────────────
const walk = await newPatient('Desk');
const deskId = await deskBooking(walk.id);
equal('no visit before the report', visitsOf(walk.id), 0);
await reportTest(deskId);
equal('reported: one new visit', visitsOf(walk.id), 1);
const deskVisit = Number(sql(`SELECT id FROM visits WHERE patient_id = ${walk.id}`));
equal('waiting for the doctor', status(deskVisit), 'waiting_ophthalmology');
check('a second test reported today joins the same visit, no second one', await (async () => {
  await reportTest(await deskBooking(walk.id, testB));
  return visitsOf(walk.id) === 1 && status(deskVisit) === 'waiting_ophthalmology';
})());

// The patient is somewhere else right now (waiting for Triage): left there.
const busy = await newPatient('Triage');
const triage = (await post('visits', { patient_id: busy.id, visit_type: 'consultation', sub_type: 'normal', destination: 'triage' })).visit;
await payVisit(triage.id);
await reportTest(await deskBooking(busy.id));
equal('a patient waiting for Triage stays there', status(triage.id), 'waiting_triage');
equal('…and no extra visit is opened', visitsOf(busy.id), 1);

// ─── Laser therapy is not an investigation ────────────────────────────────
if (laser) {
  const lp = await newPatient('Laser');
  const laserId = await deskBooking(lp.id, laser, { laser_type_ids: [diag.laser_types[0].id] });
  await reportTest(laserId);
  equal('laser reported: nobody is queued for the doctor', visitsOf(lp.id), 0);
} else {
  check('a laser procedure exists on the price list', false);
}

report('investigation review');
