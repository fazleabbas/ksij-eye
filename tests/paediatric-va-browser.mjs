// Paediatric VA on screen: the text boxes show at Triage and Optometry for a child, stay hidden
// for an adult, and the next stage reads what Triage recorded.
import { launch, signIn, evaluate, waitUntil, shot, check, equal, finish } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);

await api.signIn();
async function triageVisit(lastName, dob, n) {
  const patient = (await api.post('patients', {
    first_name: 'Paed', last_name: `${lastName}${run}`, gender: 'female', date_of_birth: dob,
    phone: `25577${run}${n}`, address: 'Ilala', kin_name: 'Bi Asha', kin_relationship: 'Parent', kin_phone: `25578${run}${n}`,
  })).patient;
  const visit = (await api.post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'triage', confirm_open_visit: true })).visit;
  const bill = await api.pendingBill(b => b.visit_no === visit.visit_no);
  await api.post(`bills/${bill.id}/pay`, { method: 'cash', row_version: bill.row_version });
  return visit;
}
const child = await triageVisit('Child', '2020-02-02', 1);
const adult = await triageVisit('Adult', '1975-02-02', 2);

await launch(9471);
await signIn();
const shown = (module) => evaluate(`(() => { const r = document.querySelector('#module-${module} .cl-paed-va'); return !!r && r.style.display !== 'none'; })()`);

// ─── Triage ───────────────────────────────────────────────────────────────
await evaluate(`showModule('triage')`);
await waitUntil(`!!document.querySelector('#tr-q-list .tq-card[data-visit="${child.id}"]')`, 15000, 'triage queue');
await evaluate(`TRIAGE.select(${adult.id})`);
await waitUntil(`document.getElementById('tr-form').style.display !== 'none'`, 10000, 'adult open');
check('no paediatric VA for an adult', !(await shown('triage')));
await evaluate(`TRIAGE.select(${child.id})`);
await waitUntil(`document.querySelector('#tr-banner').textContent.includes('Child${run}')`, 10000, 'child open');
check('paediatric VA shown for a child at Triage', await shown('triage'));
await shot('paed-va-triage', SHOTS);

// An administrator only reads a patient until they take them on purpose.
await api.post(`triage/visits/${child.id}/claim`);
await api.post(`triage/visits/${child.id}/complete`, {
  bp_systolic: 100, bp_diastolic: 60, route_to: 'optometry', paed_va_right: 'Fix & follow', paed_va_left: 'CSM',
  row_version: (await api.get(`triage/visits/${child.id}`)).record?.row_version ?? null,
});

// ─── Optometry ────────────────────────────────────────────────────────────
await evaluate(`showModule('optometry')`);
await waitUntil(`!!document.querySelector('#op-q-list .tq-card[data-visit="${child.id}"]')`, 15000, 'optometry queue');
await evaluate(`OPTO.select(${child.id})`);
await waitUntil(`document.getElementById('op-upstream').textContent.includes('Paediatric VA')`, 10000, 'optometry open');
check('paediatric VA shown for a child at Optometry', await shown('optometry'));
check('Optometry reads the Triage paediatric VA', await evaluate(`document.getElementById('op-upstream').textContent.includes('Fix & follow / CSM')`));
await shot('paed-va-optometry', SHOTS);

await finish('Paediatric VA on screen', SHOTS);
