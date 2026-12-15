// Client requests, December 2026 (fourth batch): Nursing Interaction, sending a patient to Optometry for biometry,
// "Completed by me" counts, and medicine sold to a registered patient under their own file number.
import { signIn, get, post, put, check, equal, expectError, report, sql } from './lib/api.mjs';

const admin = await signIn();
const run = String(Date.now()).slice(-6);
let tail = 10;
const newPatient = async name => (await post('patients', {
  first_name: 'Batch', last_name: `${name}${run}`, gender: 'female', date_of_birth: '1958-04-04', phone: `25574${run}${++tail % 10}`,
  address: 'Upanga, Dar es Salaam', kin_name: 'Juma', kin_relationship: 'Spouse', kin_phone: `25573${run}${tail % 10}`,
})).patient;
const pay = async billId => post(`bills/${billId}/pay`, { method: 'cash', row_version: Number(sql(`SELECT row_version FROM bills WHERE id = ${billId}`)) });
const visitFor = async (patient, destination = 'doctor_room') => {
  const visit = (await post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination, room: destination === 'optometry' ? 'Optometry Room 1' : 'Room 1' })).visit;
  const bill = sql(`SELECT id FROM bills WHERE visit_id = ${visit.id} AND status = 'pending' LIMIT 1`);
  if (bill) await pay(bill);
  return visit;
};
async function account(name, permissions) {
  const role = (await post('roles', { name: `${name} ${run}`, description: 'Test role', color: 'teal', permissions })).role;
  const username = `${name.toLowerCase()}${run}`, password = `Batch4-${name}-${run}-x9`;
  await post('users', { first_name: name, last_name: 'Tester', phone: `25572${run}${++tail % 10}`, department_id: Number(sql('SELECT MIN(id) FROM departments')),
    role_ids: [role.id], designation_ids: [], username, password });
  sql(`UPDATE users SET must_change_password = 0 WHERE username = '${username}'`);
  return [username, password];
}
const patient = await newPatient('Visiting');
const away = await newPatient('Away');
const nurse = await account('Nurse', ['nursing.view', 'nursing.record', 'patients.view']);
const nurse2 = await account('Second', ['nursing.view', 'nursing.record']);
const reader = await account('Reader', ['nursing.view']);
const desk = await account('Desk', ['visits.view']);
const counter = await account('Counter', ['pharmacy.orders.view', 'pharmacy.external_sale']);
const icd = (await get('clinical/icd10')).codes[0];

// ─── Nursing Interaction ──────────────────────────────────────────────────
equal('the default clinical role may record', sql("SELECT COUNT(*) FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE r.code = 'clinical' AND p.code IN ('nursing.view','nursing.record')"), '2');
const visit = await visitFor(patient);
const billsBefore = sql('SELECT COUNT(*) FROM bills');
await signIn(...nurse);
const today = (await get('nursing/patients')).patients;
check('a patient visiting today is listed', today.some(t => t.patient.id === patient.id && t.entries === 0));
check('one who is not visiting is not', !today.some(t => t.patient.id === away.id));
equal('search by file number', (await get(`nursing/patients?search=${patient.reg_no}`)).patients.map(t => t.patient.id), [patient.id]);
await expectError('nothing written: refused', () => post('nursing/interactions', { patient_id: patient.id, irrigation: '  ' }), 422);
await expectError('a patient who does not exist', () => post('nursing/interactions', { patient_id: 99999999, irrigation: 'x' }), 404);
const entry = (await post('nursing/interactions', { patient_id: patient.id, irrigation: `Right eye, 500 ml saline ${run}`, im_medication: 'Diclofenac 75 mg' })).interaction;
equal('linked to the visit of the day', entry.visit_no, visit.visit_no);
equal('what was written', [entry.irrigation, entry.subconjunctival, entry.im_medication], [`Right eye, 500 ml saline ${run}`, null, 'Diclofenac 75 mg']);
equal('the list counts it', (await get('nursing/patients')).patients.find(t => t.patient.id === patient.id)?.entries, 1);
const stray = (await post('nursing/interactions', { patient_id: away.id, subconjunctival: 'Dexamethasone' })).interaction;
equal('a registered patient without a visit today', stray.visit_no, null);
const fixed = (await put(`nursing/interactions/${entry.id}`, { irrigation: `Left eye ${run}`, im_medication: 'Diclofenac 75 mg', row_version: entry.row_version })).interaction;
equal('the nurse corrects it', fixed.irrigation, `Left eye ${run}`);
await expectError('not over a newer version', () => put(`nursing/interactions/${entry.id}`, { irrigation: 'x', row_version: entry.row_version }), 409, 'stale_record');
await signIn(...nurse2);
equal('another nurse reads it but may not correct it', (await get(`nursing/patients/${patient.id}`)).interactions[0].correctable_until, null);
await expectError('refused by the server', () => put(`nursing/interactions/${entry.id}`, { irrigation: 'x', row_version: fixed.row_version }), 409, 'record_locked');
await signIn(...reader);
equal('view only: reads', (await get(`nursing/patients/${patient.id}`)).interactions.length, 1);
await expectError('but does not write', () => post('nursing/interactions', { patient_id: patient.id, irrigation: 'x' }), 403);
await signIn(...desk);
await expectError('others do not see it', () => get(`nursing/patients/${patient.id}`), 403);
await signIn();
equal('it is in the patient\'s history', (await get(`clinical/patients/${patient.id}/history`)).nursing.map(n => n.irrigation), [`Left eye ${run}`]);
equal('no bill was made', sql('SELECT COUNT(*) FROM bills'), billsBefore);
equal('stored encrypted', sql(`SELECT COUNT(*) FROM nursing_interactions WHERE INSTR(irrigation_enc, 'Left eye') > 0`), '0');
sql(`UPDATE nursing_interactions SET created_at = created_at - INTERVAL 10 DAY WHERE id = ${entry.id}`);
await signIn(...nurse);
await expectError('not after the correction time', () => put(`nursing/interactions/${entry.id}`, { irrigation: 'x', row_version: fixed.row_version }), 409, 'record_locked');
await signIn();

// ─── Send to Optometry for Biometry ───────────────────────────────────────
const status = () => sql(`SELECT status FROM visits WHERE id = ${visit.id}`);
const flag = () => sql(`SELECT refer_biometry FROM ophthalmology_consultations WHERE visit_id = ${visit.id}`);
const queued = async () => (await get('optometry/queue')).queue.find(q => q.visit_id === visit.id);
await expectError('not before the patient is called in', () => post(`ophthalmology/visits/${visit.id}/biometry`), 409);
await post(`ophthalmology/visits/${visit.id}/claim`);
await expectError('not without a draft', () => post(`ophthalmology/visits/${visit.id}/biometry`), 409, 'no_draft');
let draft = (await put(`ophthalmology/visits/${visit.id}`, { clinical_history: `Cataract ${run}` })).record;
const doctorCount = (await get('ophthalmology/queue')).attended;
await post(`ophthalmology/visits/${visit.id}/biometry`);
equal('waiting at Optometry', status(), 'waiting_optometry');
equal('the queue says Biometry, sent by the doctor', [(await queued())?.purpose, (await queued())?.source], ['biometry', 'Doctor']);
await post(`optometry/visits/${visit.id}/claim`);
const ws = await get(`optometry/visits/${visit.id}`);
equal('the workspace shows why', ws.upstream.biometry, true);
equal('with the doctor\'s unfinished consultation', [ws.upstream.ophthalmology?.clinical_history, ws.upstream.ophthalmology?.completed_at], [`Cataract ${run}`, null]);
await expectError('not finished without measurements', () => post(`optometry/visits/${visit.id}/complete`, {}), 422);
await post(`optometry/visits/${visit.id}/complete`, { biometry: { right: { axial_length: 23.4, iol_power: 21 }, left: {} } });
equal('back to the doctor, without refraction or diagnosis', status(), 'waiting_ophthalmology');
equal('the purpose is cleared', flag(), '0');
await post(`ophthalmology/visits/${visit.id}/claim`);
const back = await get(`ophthalmology/visits/${visit.id}`);
equal('the doctor continues the same draft', [back.record.status, back.record.clinical_history], ['draft', `Cataract ${run}`]);
equal('and sees the measurements', Number(back.upstream.optometry?.biometry?.right?.axial_length), 23.4);

// A second time, then called back by the doctor before it is done.
await post(`ophthalmology/visits/${visit.id}/biometry`);
equal('sent again', (await queued())?.purpose, 'biometry');
await post(`ophthalmology/visits/${visit.id}/claim`);
equal('called back: no longer for biometry', flag(), '0');
draft = (await get(`ophthalmology/visits/${visit.id}`)).record;
await post(`ophthalmology/visits/${visit.id}/complete`, { clinical_history: `Cataract ${run}`, provisional_icd_ids: [icd.id], final_icd_ids: [icd.id], refer_optometry: true, row_version: draft.row_version });
equal('a referral for spectacles says so', (await queued())?.purpose, 'spectacles');
await post(`optometry/visits/${visit.id}/claim`);
await expectError('and still needs its refraction and diagnosis', () => post(`optometry/visits/${visit.id}/complete`, { biometry: { right: { axial_length: 23.4 }, left: {} } }), 422);
await signIn(...nurse);
await expectError('only a doctor sends for biometry', () => post(`ophthalmology/visits/${visit.id}/biometry`), 403);
await signIn();

// ─── Completed by me ──────────────────────────────────────────────────────
const after = (await get('ophthalmology/queue')).attended;
equal('one more today, this month and altogether', [after.today, after.month, after.total], [doctorCount.today + 1, doctorCount.month + 1, doctorCount.total + 1]);
sql(`UPDATE ophthalmology_consultations SET completed_at = completed_at - INTERVAL 70 DAY WHERE visit_id = ${visit.id}`);
const old = (await get('ophthalmology/queue')).attended;
equal('an old one counts in the total only', [old.today, old.month, old.total], [after.today - 1, after.month - 1, after.total]);

// ─── Medicine for a registered patient ────────────────────────────────────
const drug = (await get('clinical/options')).drugs[0];
await post(`pharmacy/stock/${drug.id}`, { change: 30, reason: 'received', note: 'Stock for the counter sale test' });
const items = [{ drug_id: drug.id, quantity: 2, unit_price: 5000 }];
const patients = sql('SELECT COUNT(*) FROM patients'), walkins = sql('SELECT COUNT(*) FROM pharmacy_walkins');
const order = (await post('pharmacy/walk-in-sales', { patient_id: away.id, items })).order;
equal('sold under the file number', [order.customer.patient_id, order.customer.reference], [away.id, away.reg_no]);
equal('no new record of any kind', [sql('SELECT COUNT(*) FROM patients'), sql('SELECT COUNT(*) FROM pharmacy_walkins')], [patients, walkins]);
equal('the bill is theirs', Number(sql(`SELECT patient_id FROM bills WHERE id = ${order.bill.id}`)), away.id);
await pay(order.bill.id);
const paid = (await get(`pharmacy/orders/${order.id}`)).order;
await post(`pharmacy/orders/${order.id}/dispense`, { items: [{ item_id: paid.items[0].id, quantity: 2 }] });
check('and the medicine is in their history', (await get(`clinical/patients/${away.id}/history`)).medicines.some(m => m.order_no === order.order_no));
await expectError('an unknown patient', () => post('pharmacy/walk-in-sales', { patient_id: 99999999, items }), 422);
await expectError('a buyer without a file still needs a name', () => post('pharmacy/walk-in-sales', { items }), 422);
await signIn(...counter);
await expectError('looking up patients needs that permission', () => post('pharmacy/walk-in-sales', { patient_id: away.id, items }), 403);

report('client requests nursing');
