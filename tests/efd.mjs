// Client request: print the fiscal (EFD) receipt from the system. The cashier's browser saves a
// text file into C:\dpool\in, where the EFD service prints it (stuffs/efd/EFD_Integration_Guide.pdf).
// Each file is a fiscal receipt: the first is sent freely, a second needs a reason and is logged.
import { execFileSync } from 'node:child_process';
import { signIn, get, post, check, equal, expectError, report, sql } from './lib/api.mjs';

// ─── The file format, straight from the builder ──────────────────────────
function build(customer, items, paid, receiptNo = 'RCP-20261207-001') {
  const php = `require 'app/Core/Http/HttpException.php'; require 'app/Services/EfdService.php';
    try { echo json_encode(App\\Services\\EfdService::build($argv[1], json_decode($argv[2], true), (float) $argv[3], $argv[4])); }
    catch (App\\Core\\Http\\HttpException $e) { echo json_encode(['error' => $e->getMessage()]); }`;
  const out = execFileSync('php', ['-r', php, customer, JSON.stringify(items), String(paid), receiptNo], { cwd: new URL('..', import.meta.url) });
  return JSON.parse(out.toString());
}
const item = (description, quantity, unit_price) => ({ description, quantity, unit_price, line_total: Math.round(quantity * unit_price * 100) / 100 });

let f = build('Asha Juma', [item('Consultation - New', 1, 20000), item('Tropicamide 1% eye drops', 2, 3500)], 27000);
equal('the guide\'s layout, CRLF line endings', f.content,
  'R_NAM"Asha Juma"\r\nR_TIN"999999999"\r\nR_VRN""\r\n'
  + 'R_TRP"Consultation - New"1*20000V1\r\nR_TRP"Tropicamide 1% eye drops"2*3500V1\r\n'
  + 'R_PM1 27000.00\r\nR_TXT"Receipt RCP-20261207-001"\r\nR_TXT"Thank you"\r\n');

f = build('Zoë "Mama" O\'Neil-Ñandú', [item('Frame "Ray" <special>', 1, 50000)], 50000);
check('special characters removed from the name, accents plainly spelt', f.content.startsWith('R_NAM"Zoe Mama O Neil Nandu"\r\n'), f.content);
check('quotes removed from item names', f.content.includes('R_TRP"Frame Ray special"1*50000V1'), f.content);
check('a blank name goes out as Cash Client', build('  ', [item('X', 1, 100)], 100).content.startsWith('R_NAM"Cash Client"'));
check('long item names are cut to 40 characters', build('A', [item('A'.repeat(60), 1, 100)], 100).lines[0].name.length === 40);

// A discount is spread over the lines so that they still add up to what was paid.
f = build('A', [item('Consultation', 1, 20000), item('Drops', 2, 5000), item('Free line', 1, 0)], 27000);
const sum = f.lines.reduce((t, l) => t + Number(l.qty) * Number(l.price), 0);
equal('discounted lines add up to the amount paid', sum, 27000);
equal('R_PM1 is the amount paid', f.total, '27000.00');
equal('zero-priced lines are left out', f.lines.length, 2);
check('whole shillings throughout', f.lines.every(l => /^\d+$/.test(l.price)), JSON.stringify(f.lines));
f = build('A', [item('A', 3, 1000), item('B', 1, 1000), item('C', 1, 1000)], 4999);
equal('an awkward discount still adds up', f.lines.reduce((t, l) => t + Number(l.qty) * Number(l.price), 0), 4999);
check('more paid than charged is refused', /do not add up/.test(build('A', [item('A', 1, 1000)], 2000).error ?? ''));

// ─── Through the API ─────────────────────────────────────────────────────
await signIn();
const run = String(Date.now()).slice(-6);
let tail = 0;
async function paidReceipt() {
  tail++;
  const patient = (await post('patients', {
    first_name: 'Fiscal', last_name: `Receipt${run}${tail}`, gender: 'female', date_of_birth: '1980-05-01',
    phone: `25576${run}${tail}`, address: 'Upanga, Dar es Salaam', kin_name: 'Bw Juma', kin_relationship: 'Spouse', kin_phone: `25577${run}${tail}`,
  })).patient;
  const rooms = (await get('visits/options')).rooms;
  const visit = (await post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: rooms[0] })).visit;
  const [billId, version] = sql(`SELECT id, row_version FROM bills WHERE visit_id = ${visit.id} AND status = 'pending'`).split('\t');
  return { patient, receipt: (await post(`bills/${billId}/pay`, { method: 'cash', row_version: Number(version) })).receipt };
}

const { patient, receipt } = await paidReceipt();
equal('a new receipt has not been to the EFD', receipt.efd.sent, 0);
let sent = await post(`receipts/${receipt.id}/efd`);
equal('the file is named after the receipt', sent.efd.file_name, `KSI-${receipt.receipt_no}-1.txt`);
check('it carries the patient\'s name', sent.efd.content.startsWith(`R_NAM"Fiscal Receipt${run}1"`), sent.efd.content);
check('and the amount paid', sent.efd.content.includes(`R_PM1 ${receipt.amount.toFixed(2)}\r\n`), sent.efd.content);
check('the receipt now shows it was sent', sent.receipt.efd.sent === 1 && sent.receipt.efd.last_by && sent.receipt.efd.last_at);
equal('opening the receipt shows the same', (await get(`receipts/${receipt.id}`)).receipt.efd.sent, 1);

await expectError('a second file needs a reason', () => post(`receipts/${receipt.id}/efd`), 409, 'efd_already_sent');
await expectError('a real reason', () => post(`receipts/${receipt.id}/efd`, { resend_reason: 'x' }), 422);
sent = await post(`receipts/${receipt.id}/efd`, { resend_reason: 'The EFD was switched off' });
equal('the second file has its own name', sent.efd.file_name, `KSI-${receipt.receipt_no}-2.txt`);
equal('two sends counted', sent.receipt.efd.sent, 2);

const log = sql(`SELECT attempt_no, total_amount, resend_reason, LENGTH(content_sha256) FROM efd_prints WHERE payment_id = ${receipt.id} ORDER BY attempt_no`).split(/\r?\n/);
equal('both files are logged, the reason with the second', log, [`1\t${receipt.amount.toFixed(2)}\tNULL\t64`, `2\t${receipt.amount.toFixed(2)}\tThe EFD was switched off\t64`]);
equal('the audit log has the send and the re-send',
  sql(`SELECT GROUP_CONCAT(action ORDER BY id) FROM audit_log WHERE entity_type = 'receipt' AND entity_id = '${receipt.receipt_no}'`), 'efd.sent,efd.resent');
check('the patient\'s access log records it', Number(sql(`SELECT COUNT(*) FROM record_access_log WHERE patient_id = ${patient.id} AND entity_type = 'efd_receipt'`)) >= 2);

// A voided receipt does not go to the EFD.
const voided = (await paidReceipt()).receipt;
sql(`UPDATE payments SET voided_at = UTC_TIMESTAMP(3), void_reason = 'test' WHERE id = ${voided.id}`);
await expectError('a voided receipt is refused', () => post(`receipts/${voided.id}/efd`), 409, 'receipt_voided');
sql(`UPDATE payments SET voided_at = NULL, void_reason = NULL WHERE id = ${voided.id}`);
await expectError('an unknown receipt', () => post('receipts/999999999/efd'), 404);

// Only those allowed to print EFD receipts.
const username = `efdnurse${run}`;
const password = `Efd-nurse-${run}-x9`;
await post('users', {
  first_name: 'Nurse', last_name: `Efd${run}`, phone: `25575${run}9`, department_id: Number(sql('SELECT MIN(id) FROM departments')),
  role_ids: [Number(sql(`SELECT id FROM roles WHERE code = 'clinical'`))], designation_ids: [], username, password,
});
sql(`UPDATE users SET must_change_password = 0 WHERE username = '${username}'`);
check('the Cashier role holds the permission',
  Number(sql(`SELECT COUNT(*) FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
               WHERE r.code = 'cashier' AND p.code = 'payments.efd_print'`)) === 1);
await signIn(username, password);
await expectError('others are refused', () => post(`receipts/${voided.id}/efd`), 403);
await signIn();

// Sending again is a right of its own, which no role gets by default (Admin holds everything).
const rolesWith = code => sql(`SELECT GROUP_CONCAT(r.code ORDER BY r.code) FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
                               JOIN permissions p ON p.id = rp.permission_id WHERE p.code = '${code}'`);
equal('only Admin may send again by default', rolesWith('efd.resend'), 'admin');
const cashier = { username: `efdcash${run}`, password: `Efd-cash-${run}-x9` };
await post('users', {
  first_name: 'Cashier', last_name: `Efd${run}`, phone: `25575${run}8`, department_id: Number(sql('SELECT MIN(id) FROM departments')),
  role_ids: [Number(sql(`SELECT id FROM roles WHERE code = 'cashier'`))], designation_ids: [], ...cashier,
});
sql(`UPDATE users SET must_change_password = 0 WHERE username = '${cashier.username}'`);
const fresh = (await paidReceipt()).receipt;
await signIn(cashier.username, cashier.password);
equal('a cashier prints the EFD receipt once', (await post(`receipts/${fresh.id}/efd`)).efd.attempt, 1);
await expectError('but cannot send it again, even with a reason',
  () => post(`receipts/${fresh.id}/efd`, { resend_reason: 'The EFD was switched off' }), 403, 'efd_resend_denied');
equal('nothing more was logged', sql(`SELECT COUNT(*) FROM efd_prints WHERE payment_id = ${fresh.id}`), '1');
await signIn();

report('EFD receipts');
