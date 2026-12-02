// The GL label: shown on clinical screens after a completed final glaucoma diagnosis, on every later visit.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
const me = await api.signIn();
const icd = code => Number(api.sql(`SELECT id FROM icd10_codes WHERE code = '${code}'`));
let n = 0;
async function newPatient(last) {
  n++;
  return (await api.post('patients', {
    first_name: 'Gl', last_name: `${last}${run}`, gender: 'male', date_of_birth: `195${n}-08-08`,
    phone: `2557${n}${run}5`, address: 'Dar es Salaam', kin_name: 'Asha', kin_relationship: 'Spouse', kin_phone: `2557${n}${run}6`,
  })).patient;
}
async function visit(patient, destination = 'doctor_room') {
  const v = (await api.post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination,
    ...(destination === 'doctor_room' ? { room: 'Room 1' } : {}), confirm_open_visit: true })).visit;
  const bill = await api.pendingBill(b => b.visit_no === v.visit_no);
  if (bill) await api.post(`bills/${bill.id}/pay`, { method: 'cash', row_version: bill.row_version });
  return v;
}
const form = (provisional, final, ws) => ({ provisional_icd_ids: [icd(provisional)], final_icd_ids: [icd(final)], final_dx_notes: 'x', clinical_notes: 'x', clinical_history: 'x', row_version: ws.record?.row_version ?? null });
async function consult(patient, provisional, final) {
  const v = await visit(patient);
  let ws = await api.post(`ophthalmology/visits/${v.id}/claim`);
  await api.put(`ophthalmology/visits/${v.id}`, form(provisional, final, ws));
  const draft = (await api.get(`ophthalmology/visits/${v.id}`)).visit.patient.glaucoma;
  ws = await api.get(`ophthalmology/visits/${v.id}`);
  await api.post(`ophthalmology/visits/${v.id}/complete`, form(provisional, final, ws));
  return { v, draft };
}
const gl = async p => (await api.get(`clinical/patients/${p.id}/history`)).glaucoma;

const sure = await newPatient('Sure');
equal('a new patient has no label', await gl(sure), false);
const first = await consult(sure, 'H40.1', 'H40.1');
equal('a draft does not count', first.draft, false);
equal('a completed final diagnosis does', await gl(sure), true);
const suspect = await newPatient('Suspect');
await consult(suspect, 'H40.0', 'H40.0');
equal('a glaucoma suspect has no label', await gl(suspect), false);
const prov = await newPatient('Prov');
await consult(prov, 'H40.1', 'H25.9');
equal('nor does a provisional glaucoma', await gl(prov), false);

const later = await visit(sure, 'triage');
const { queue } = await api.get('triage/queue');
equal('the label is in the triage queue on a later visit', queue.find(q => q.visit_id === later.id)?.patient.glaucoma, true);
const test = (await api.get('diagnostics/options')).procedures.find(p => !p.is_laser);
await api.post('diagnostics/bookings', { patient_id: sure.id, referring_user_id: me.id, eye: 'right', timing: 'now', procedures: [{ price_item_id: test.id }] });
const pending = await api.get('bills?status=pending&per_page=100&page=1');
check('the cashier does not receive it', !JSON.stringify(pending).includes('glaucoma'));

await launch(9525);
await signIn();
await evaluate(`showModule('triage')`);
await waitUntil(`!!document.querySelector('#tr-q-list .tq-card[data-visit="${later.id}"] .gl-tag')`, 15000, 'GL in triage queue');
await evaluate(`TRIAGE.select(${later.id})`);
await waitUntil(`!!document.querySelector('#tr-banner .gl-tag')`, 10000, 'GL on the form');
await shot('glaucoma-label', SHOTS);
await evaluate(`showModule('diag-booking')`);
await waitUntil(`[...document.querySelectorAll('#diag-book-tbody tr')].some(r => r.textContent.includes('Sure${run}') && r.querySelector('.gl-tag'))`, 15000, 'GL in diagnostics');
check('others have no label there', await evaluate(`[...document.querySelectorAll('#diag-book-tbody tr')].some(r => !r.querySelector('.gl-tag'))`));
await evaluate(`showModule('patient-history')`);
await sleep(600);
await evaluate(`histSelect(${JSON.stringify({ id: sure.id, reg_no: sure.reg_no, full_name: sure.full_name, gender: 'male', age: 70 })})`);
await waitUntil(`!!document.querySelector('#ph-patient .gl-tag')`, 10000, 'GL in history');
equal('no page errors', pageErrors, []);
await finish('glaucoma label', SHOTS);
