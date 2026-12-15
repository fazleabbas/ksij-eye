// Client requests, December 2026 (second batch, billing) on screen: the Medical History button and
// its confirmation on the doctors' pages, Lost Card at Reception, the pop-up at the cashier.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
const me = await api.signIn();
const patient = (await api.post('patients', {
  first_name: 'Popup', last_name: `Test${run}`, gender: 'male', date_of_birth: '1966-06-06',
  phone: `25571${run}5`, address: 'Ilala, Dar es Salaam', kin_name: 'Asha', kin_relationship: 'Spouse', kin_phone: `25571${run}6`,
})).patient;
const visit = (await api.post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: 'Room 1' })).visit;
await api.post(`bills/${visit.bill.id}/pay`, { method: 'cash', row_version: 1 });
const unpaid = kind => Number(api.sql(`SELECT COUNT(*) FROM bills WHERE patient_id = ${patient.id} AND source_type = '${kind}' AND status = 'pending'`));
const text = id => evaluate(`document.getElementById('${id}').innerText`);
const open = id => evaluate(`document.getElementById('${id}').classList.contains('open')`);

await launch(9472);
await signIn();

// The cashier has had the payment screen open before.
await evaluate(`showModule('cashier-payments')`);
await waitUntil(`!!localStorage.getItem('ksi.cashier.lastBill')`, 10000, 'starting point');
check('nothing pops up for bills already there', !(await open('modal-cs-alerts')));

// ─── Medical History on the doctor's page ─────────────────────────────────
await evaluate(`showModule('ophthalmology')`);
await waitUntil(`OPH.state.queue.some(q => q.visit_id === ${visit.id})`, 10000, 'doctor queue');
await evaluate(`OPH.select(${visit.id})`);
await waitUntil(`!!document.querySelector('#oph-mode .cl-quick button')`, 10000, 'Medical History button');
await evaluate(`document.querySelector('#oph-mode .cl-quick button').click()`);
await waitUntil(`!document.getElementById('pc-confirm').disabled`, 10000, 'confirmation');
const confirmText = await text('modal-patient-charge');
check('it asks first, with the patient and the amount', confirmText.includes(`Test${run}`) && confirmText.includes('20,000'), confirmText);
equal('nothing is billed before confirming', unpaid('medical_history'), 0);
await shot('medical-history-confirm', SHOTS);
await evaluate(`document.getElementById('pc-confirm').click()`);
await waitUntil(`!document.getElementById('modal-patient-charge').classList.contains('open')`, 10000, 'sent');
equal('confirmed: one bill at the cashier', unpaid('medical_history'), 1);
await evaluate(`OPH.medicalHistory()`);
await waitUntil(`document.getElementById('pc-body').innerText.includes('already waiting')`, 10000, 'already waiting');
check('a second click cannot send another', await evaluate(`document.getElementById('pc-confirm').disabled`));
await evaluate(`closeModal('modal-patient-charge')`);
check('Triage has no such button', await evaluate(`TRIAGE.quickActions() === '' && OPTO.quickActions().includes('Medical History')`));

// ─── The cashier's pop-up ─────────────────────────────────────────────────
await evaluate(`showModule('cashier-payments')`);
await waitUntil(`document.getElementById('modal-cs-alerts').classList.contains('open')`, 10000, 'pop-up');
const popup = await text('cs-alerts-body');
check('it names the patient, the report and the amount', ['Medical History', `Test${run}`, '20,000'].every(t => popup.includes(t)), popup);
await sleep(400);
await shot('cashier-popup', SHOTS);
await evaluate(`document.querySelector('#cs-alerts-body button').click()`);
await waitUntil(`document.getElementById('modal-process-payment').classList.contains('open')`, 10000, 'payment');
check('"Take payment" opens that bill', (await text('pp-subtitle')).includes(`Test${run}`));

// ─── Lost card at Reception, while the cashier is taking a payment ────────
await api.post(`patients/${patient.id}/lost-card-charge`);
await evaluate(`csCheckNewBills()`);
await sleep(1200);
check('a new one does not cover the payment being taken', !(await open('modal-cs-alerts')));
await evaluate(`closeModal('modal-process-payment')`);
await evaluate(`csCheckNewBills()`);
await waitUntil(`document.getElementById('modal-cs-alerts').classList.contains('open')`, 10000, 'lost card pop-up');
check('it pops up once that window is closed', (await text('cs-alerts-body')).includes('Card Replacement'));
await evaluate(`csCloseAlerts()`);
await evaluate(`(() => { document.getElementById('cs-search').value = 'Test${run}'; return csLoadQueue(); })()`);
await waitUntil(`document.getElementById('cs-tbody').innerText.includes('Patient Card Replacement')`, 10000, 'in the queue');
check('and is in the queue', true);
await evaluate(`document.getElementById('cs-search').value = ''`);

api.sql(`UPDATE bills SET status = 'cancelled' WHERE patient_id = ${patient.id} AND source_type = 'lost_card'`);
await evaluate(`showModule('manage-patient')`);
await evaluate(`ptOpenPatient(${patient.id})`);
await waitUntil(`document.getElementById('pv-card-btn').style.display === '' && document.getElementById('pv-title').textContent.includes('Test${run}')`, 10000, 'patient');
await sleep(300);
await shot('patient-lost-card', SHOTS);
await evaluate(`document.getElementById('pv-card-btn').click()`);
await waitUntil(`!document.getElementById('pc-confirm').disabled`, 10000, 'card confirmation');
check('Reception sees 2,000', (await text('pc-body')).includes('2,000'));
await sleep(400);   // the window has finished opening
const onTop = await evaluate(`(b => { const r = b.getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return e === b ? 'yes' : (e?.closest('[id]')?.id || e?.className || 'nothing') + ' at ' + [r.x, r.y, r.width, r.height].map(Math.round); })(document.getElementById('pc-confirm'))`);
equal('the window is on top of the patient record', onTop, 'yes');
await evaluate(`document.getElementById('pc-confirm').click()`);
await waitUntil(`document.getElementById('pv-bills').innerText.includes('Patient Card Replacement')`, 10000, 'on the record');
equal('and the bill is sent', unpaid('lost_card'), 1);

check('no script errors', pageErrors.length === 0, pageErrors.join(' / ').slice(0, 200));
await finish('client requests billing browser', SHOTS);
