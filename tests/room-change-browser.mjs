// Change Room on screen: Reception opens a waiting visit, moves the patient to another room, and
// the button goes away once the doctor has started.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
await api.signIn();
const rooms = (await api.get('visits/options')).rooms;
const patient = (await api.post('patients', {
  first_name: 'Room', last_name: `Screen${run}`, gender: 'female', date_of_birth: '1980-03-03',
  phone: `25577${run}1`, address: 'Dar es Salaam', kin_name: 'Asha', kin_relationship: 'Spouse', kin_phone: `25577${run}2`,
})).patient;
const visit = (await api.post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: rooms[0] })).visit;
const bill = await api.pendingBill(b => b.visit_no === visit.visit_no);
if (bill) await api.post(`bills/${bill.id}/pay`, { method: 'cash', row_version: bill.row_version });

await launch(9531);
await signIn();
await evaluate(`showModule('manage-visit')`);
await sleep(500);
await evaluate(`vsOpenVisit(${visit.id})`);
await waitUntil(`document.getElementById('vd-room-btn').style.display === ''`, 10000, 'Change Room button shown');
await evaluate(`document.getElementById('vd-room-btn').click()`);
await waitUntil(`document.getElementById('modal-change-room').classList.contains('open') || getComputedStyle(document.getElementById('modal-change-room')).display !== 'none'`, 5000, 'Change Room window');
const choices = await evaluate(`[...document.querySelectorAll('#cr-room option')].map(o => o.value).filter(Boolean)`);
equal('the current room is not offered', choices, rooms.filter(r => r !== rooms[0]));
check('the current room is shown', (await evaluate(`document.getElementById('cr-current').textContent`)).includes(rooms[0]));
await evaluate(`document.getElementById('cr-room').value = ${JSON.stringify(rooms[1])}, document.getElementById('cr-reason').value = 'Room 1 doctor is in theatre'`);
await shot('room-change', SHOTS);
await evaluate(`vsConfirmChangeRoom()`);
await waitUntil(`document.getElementById('vd-body').textContent.includes(${JSON.stringify(`Doctor Room — ${rooms[1]}`)})`, 10000, 'new room shown on the visit');
check('the history shows the change', await evaluate(`document.getElementById('vd-body').textContent.includes('Room changed from')`));
equal('stored', api.sql(`SELECT room FROM visits WHERE id = ${visit.id}`), rooms[1]);

await api.post(`ophthalmology/visits/${visit.id}/claim`);
await evaluate(`vsOpenVisit(${visit.id})`);
await waitUntil(`document.getElementById('vd-title').textContent.includes(${JSON.stringify(visit.visit_no)}) && document.getElementById('vd-body').textContent.includes('Status History')`, 10000, 'visit reloaded');
equal('no Change Room once the doctor has started', await evaluate(`document.getElementById('vd-room-btn').style.display`), 'none');
equal('no page errors', pageErrors, []);
await finish('room change', SHOTS);
