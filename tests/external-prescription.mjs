// Client requests, 29 December 2026, step 5: prescriptions of external customers in the Optical Room
// (recorded, corrected, printed, made into an order), and K1–K7 in Optometry's vision list only.
import { signIn, get, post, put, check, equal, expectError, report, sql } from './lib/api.mjs';

await signIn();
const run = String(Date.now()).slice(-6);
const options = await get('clinical/options');
const K = ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7'];

// ─── K1 to K7 ─────────────────────────────────────────────────────────────
equal('Optometry offers K1 to K7', options.va_values_optometry.filter(v => /^K/.test(v)), K);
check('the other lists do not', !options.va_values.some(v => /^K/.test(v)) && !(await get('optical/options')).va_values.some(v => /^K/.test(v)));
equal('and Optometry keeps every other value', options.va_values_optometry.filter(v => !/^K/.test(v)), options.va_values);

// ─── Recording ────────────────────────────────────────────────────────────
const path = 'optical/external-prescriptions';
const refraction = { sph_right: '-1.25', cyl_right: '-0.50', axis_right: 90, cva_right: '6/6', add_right: '+2.00', sph_left: '0', cva_left: '6/9', pd_mm: 63 };
const input = { name: `Outside Person ${run}`, phone: `25577${run}1`, gender: 'female', age: 48, refraction, prescribed_by: 'Dr Outside', remarks: `Secret reading ${run}` };
let rx = (await post(path, input)).prescription;
equal('recorded for someone who is not a patient', [rx.patient.id, rx.patient.full_name, rx.patient.age, rx.prescribed_by, rx.can_edit, rx.orders], [null, input.name, 48, 'Dr Outside', true, null]);
check('with a number of its own', /^ERX-\d{8}-\d{3}$/.test(rx.rx_no) && /^EXT-/.test(rx.patient.reg_no), rx.rx_no);
equal('the powers', [rx.final.sph_right, rx.final.axis_right, rx.final.add_right, rx.final.sph_left, rx.final.cyl_left], [-1.25, 90, 2, 0, null]);
equal('dated today when no date is given', rx.prescribed_on, sql("SELECT DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+03:00'))"));
check('stored encrypted', !sql(`SELECT HEX(rx_enc) FROM optical_external_prescriptions WHERE id = ${rx.external_rx_id}`).includes(Buffer.from('Secret').toString('hex').toUpperCase()));
equal('no bill for a prescription alone', sql(`SELECT COUNT(*) FROM bills b JOIN optical_external_prescriptions x ON x.walkin_id = b.walkin_id WHERE x.id = ${rx.external_rx_id}`), '0');

const refuse = (name, change) => expectError(name, () => post(path, { ...input, ...change }), 422);
await refuse('a name is needed', { name: '' });
await refuse('a real phone number too', { phone: 'abc' });
await refuse('an empty prescription is refused', { refraction: {} });
await refuse('steps of 0.25 only', { refraction: { ...refraction, sph_right: '-1.30' } });
await refuse('a CYL needs its AXIS', { refraction: { ...refraction, axis_right: null } });
await refuse('no date in the future', { prescribed_on: '2099-01-01' });

// ─── Correcting, finding, printing ────────────────────────────────────────
const id = rx.external_rx_id;
const old = rx.row_version;
rx = (await put(`${path}/${id}`, { ...input, name: `Corrected Person ${run}`, refraction: { ...refraction, sph_left: '+0.75' }, row_version: old })).prescription;
equal('corrected, customer and powers', [rx.patient.full_name, rx.final.sph_left], [`Corrected Person ${run}`, 0.75]);
await expectError('an old copy cannot overwrite it', () => put(`${path}/${id}`, { ...input, row_version: old }), 409);
const find = async search => (await get(`${path}?search=${encodeURIComponent(search)}`)).prescriptions.map(x => x.external_rx_id);
equal('found by name, phone, EXT and ERX number', [await find(`corrected person ${run}`), await find(`0${input.phone.slice(3)}`), await find(rx.patient.reg_no), await find(rx.rx_no)], [[id], [id], [id], [id]]);
equal('no match, no rows', await find(`nobody ${run}`), []);
equal('printing gives the prescription', (await post(`${path}/${id}/print`)).prescription.rx_no, rx.rx_no);
equal('recording, correcting and printing are audited, without the contents', sql(`SELECT GROUP_CONCAT(action ORDER BY id) FROM audit_log WHERE entity_id = '${rx.rx_no}' AND CONCAT(summary, COALESCE(changes, '')) NOT LIKE '%Person%' AND CONCAT(summary, COALESCE(changes, '')) NOT LIKE '%Secret%'`),
  'optical.external_rx_recorded,optical.external_rx_updated,optical.external_rx_printed');

// ─── Making spectacles from it ────────────────────────────────────────────
const lens = options.lens_items[0];
const order = (await post('optical/external', { external_rx_id: id, lens_ids: [lens.id] })).order;
equal('the order is for the same customer', [order.patient.reg_no, order.patient.full_name, order.bill.status], [rx.patient.reg_no, rx.patient.full_name, 'pending']);
const shown = (await get(`optical/orders/${order.id}`)).order;
equal('and shows the prescription', [shown.prescription.rx_no, shown.prescription.final.sph_left], [rx.rx_no, 0.75]);
rx = (await get(`${path}/${id}`)).prescription;
equal('the prescription names its order and may still be corrected', [rx.orders, rx.can_edit], [order.order_no, true]);
sql(`UPDATE optical_orders SET status = 'sent_to_supplier' WHERE id = ${order.id}`);
equal('until the lens is with the supplier', (await get(`${path}/${id}`)).prescription.can_edit, false);
await expectError('then it stands', () => put(`${path}/${id}`, { ...input, row_version: rx.row_version }), 409);
await expectError('an unknown prescription cannot be ordered', () => post('optical/external', { external_rx_id: 99999999, lens_ids: [lens.id] }), 404);
const plain = (await post('optical/external', { name: `No Rx ${run}`, phone: `25577${run}2`, lens_ids: [lens.id] })).order;
equal('a sale without a prescription still works', (await get(`optical/orders/${plain.id}`)).order.prescription, null);

// ─── Who may ──────────────────────────────────────────────────────────────
const dep = Number(sql('SELECT id FROM departments LIMIT 1')); const designation = Number(sql('SELECT id FROM designations LIMIT 1'));
let tail = 3;
for (const [name, permissions] of [['rxview', ['dashboard.view', 'optical.view']], ['rxnone', ['dashboard.view', 'patients.view']]]) {
  const role = (await post('roles', { name: `${name}${run}`, description: 'x', color: 'blue', permissions })).role;
  await post('users', { username: `${name}${run}`, first_name: name, last_name: 'Test', phone: `25579${run}${tail++}`, department_id: dep, role_ids: [role.id], designation_ids: [designation], password: 'Temp-Pass-2026!' });
  sql(`UPDATE users SET must_change_password = 0 WHERE username = '${name}${run}'`);
}
await signIn(`rxview${run}`, 'Temp-Pass-2026!');
equal('a viewer reads it', (await get(`${path}/${id}`)).prescription.rx_no, rx.rx_no);
await expectError('but cannot record', () => post(path, input), 403);
await signIn(`rxnone${run}`, 'Temp-Pass-2026!');
await expectError('others cannot list them', () => get(path), 403);
await expectError('nor open or print one', () => post(`${path}/${id}/print`), 403);
report('external prescription');
