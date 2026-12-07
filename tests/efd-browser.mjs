// Print EFD on screen: the receipt window's button saves the fiscal receipt file (into C:\dpool\in
// on the cashier's PC); afterwards it reads "Send to EFD Again", which asks first and wants a reason.
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, signIn, send, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
await api.signIn();
const rooms = (await api.get('visits/options')).rooms;
const patient = (await api.post('patients', {
  first_name: 'Efd', last_name: `Screen${run}`, gender: 'female', date_of_birth: '1975-02-02',
  phone: `25578${run}1`, address: 'Dar es Salaam', kin_name: 'Asha', kin_relationship: 'Spouse', kin_phone: `25578${run}2`,
})).patient;
const visit = (await api.post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: rooms[0] })).visit;
const [billId, version] = api.sql(`SELECT id, row_version FROM bills WHERE visit_id = ${visit.id} AND status = 'pending'`).split('\t');
const receipt = (await api.post(`bills/${billId}/pay`, { method: 'cash', row_version: Number(version) })).receipt;

const downloads = mkdtempSync(join(tmpdir(), 'ksi-efd-'));
await launch(9533);
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
await signIn();
await evaluate(`csOpenReceipt(${receipt.id})`);
await waitUntil(`document.getElementById('rc-subtitle').textContent === ${JSON.stringify(receipt.receipt_no)}`, 10000, 'receipt window');
equal('the button reads Print EFD', await evaluate(`document.getElementById('rc-efd-btn').style.display === '' && document.getElementById('rc-efd-label').textContent`), 'Print EFD');
await shot('efd-receipt', SHOTS);

await evaluate(`document.getElementById('rc-efd-btn').click()`);
const first = join(downloads, `KSI-${receipt.receipt_no}-1.txt`);
const deadline = Date.now() + 10000;
while (!existsSync(first) && Date.now() < deadline) await sleep(150);
check('the file is saved under the receipt\'s name', existsSync(first));
const content = existsSync(first) ? readFileSync(first, 'latin1') : '';
check('it is the fiscal receipt for this patient', content.startsWith(`R_NAM"Efd Screen${run}"\r\nR_TIN"999999999"`) && content.includes(`R_PM1 ${receipt.amount.toFixed(2)}`), content);
await waitUntil(`document.getElementById('rc-efd-label').textContent === 'Send to EFD Again'`, 5000, 'button changes');
check('the window says it was sent', await evaluate(`document.getElementById('rc-meta').textContent.includes('EFD sent')`));
await shot('efd-sent', SHOTS);

// Backing out of the warning sends nothing.
await evaluate(`(window.confirm = () => false, document.getElementById('rc-efd-btn').click(), true)`);
await sleep(800);
equal('cancelled: still one file', api.sql(`SELECT COUNT(*) FROM efd_prints WHERE payment_id = ${receipt.id}`), '1');

// Going ahead, with a reason.
await evaluate(`(window.confirm = () => true, window.prompt = () => 'EFD had no paper', document.getElementById('rc-efd-btn').click(), true)`);
const second = join(downloads, `KSI-${receipt.receipt_no}-2.txt`);
const deadline2 = Date.now() + 10000;
while (!existsSync(second) && Date.now() < deadline2) await sleep(150);
check('the second file is saved under its own name', existsSync(second));
equal('and logged with the reason', api.sql(`SELECT resend_reason FROM efd_prints WHERE payment_id = ${receipt.id} AND attempt_no = 2`), 'EFD had no paper');
await waitUntil(`document.getElementById('rc-meta').textContent.includes('EFD sent 2×')`, 5000, 'count shown');

// A cashier without the efd.resend right: Print EFD on a new receipt, no button once it is sent.
const cashier = { username: `efdcashb${run}`, password: `Efd-cashb-${run}-x9` };
await api.post('users', {
  first_name: 'Cashier', last_name: `Screen${run}`, phone: `25578${run}3`, department_id: Number(api.sql('SELECT MIN(id) FROM departments')),
  role_ids: [Number(api.sql(`SELECT id FROM roles WHERE code = 'cashier'`))], designation_ids: [], ...cashier,
});
api.sql(`UPDATE users SET must_change_password = 0 WHERE username = '${cashier.username}'`);
await evaluate(`KSI.post('auth/logout').catch(() => null).then(() => true)`);
await signIn(cashier.username, cashier.password);
await evaluate(`csOpenReceipt(${receipt.id})`);
await waitUntil(`document.getElementById('rc-meta').textContent.includes('EFD sent')`, 10000, 'sent receipt opened by the cashier');
equal('no Send to EFD Again without the right', await evaluate(`document.getElementById('rc-efd-btn').style.display`), 'none');

equal('no page errors', pageErrors, []);
await finish('EFD receipts', SHOTS);
