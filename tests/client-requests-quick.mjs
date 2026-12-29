// Client requests, 29 December 2026, step 1: the "Completed by me" permission with Pre-Op and Post-Op counted,
// Discount History by discount type, blood sugar in letters, biometry attached to theatre bookings, requisition drafts.
import { signIn, get, post, put, check, equal, expectError, report, sql } from './lib/api.mjs';

const admin = await signIn();
const run = String(Date.now()).slice(-6);
let tail = 0;
const newPatient = async name => (await post('patients', {
  first_name: 'Quick', last_name: `${name}${run}`, gender: 'female', date_of_birth: '1957-03-03', phone: `25573${run}${++tail}`,
  address: 'Ilala, Dar es Salaam', kin_name: 'Asha', kin_relationship: 'Spouse', kin_phone: `25574${run}${tail}`,
})).patient;
async function account(name, permissions) {
  const role = (await post('roles', { name: `${name} ${run}`, description: 'Test role', color: 'teal', permissions })).role;
  const username = `${name.toLowerCase()}${run}`, password = `Quick-${name}-${run}-x9`;
  await post('users', { first_name: name, last_name: 'Quick', phone: `25576${run}${++tail}`, department_id: Number(sql('SELECT MIN(id) FROM departments')),
    role_ids: [role.id], designation_ids: [], username, password });
  sql(`UPDATE users SET must_change_password = 0 WHERE username = '${username}'`);
  return [username, password];
}
const newVisit = async (patient, destination, room) => {
  const visit = (await post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination, room, confirm_open_visit: true })).visit;
  const [id, version] = sql(`SELECT id, row_version FROM bills WHERE visit_id = ${visit.id} AND status = 'pending' LIMIT 1`).split('\t');
  if (id) await post(`bills/${id}/pay`, { method: 'cash', row_version: Number(version) });
  return visit;
};
const icd = (await get('clinical/icd10')).codes[0];
const cleared = { anaesthesia_type: 'local', consent_given: true, clear: true, checks: { identity: true, procedure: true, site_marked: true, consent_signed: true, allergies: true } };
const today = sql("SELECT DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+03:00'))");
const iso = minutes => new Date(Date.now() - minutes * 60000).toISOString().slice(0, 16);

// ─── Biometry ─────────────────────────────────────────────────────────────
const cataract = Number(sql("SELECT id FROM price_items WHERE category = 'surgery' AND is_active = 1 AND LOWER(name) LIKE '%cataract%' LIMIT 1"));
const avastin = Number(sql("SELECT id FROM price_items WHERE code = 'PROC-AVASTIN'"));
const eyePatient = await newPatient('Biometry');
const book = async (eye, extra = {}) => (await post('theatre/bookings', { patient_id: eyePatient.id, surgeon_user_id: admin.id, eye, timing: 'now', surgery_item_id: cataract, ...extra })).booking;
const show = async id => (await get(`theatre/bookings/${id}`)).booking;
const before = await book('right');
const typed = await book('right', { biometry: { axial_length: '22.10', steep_k: '41.00' } });
const partly = await book('right', { biometry: { iol_model: 'MA60AC' } });
const other = await book('left');
const both = await book('both');
const procedure = await book('right', { surgery_item_id: null, procedures: [{ price_item_id: avastin, quantity: 1 }] });
equal('nothing yet', (await show(before.id)).biometry, null);
await expectError('not cleared without biometry', () => put(`theatre/bookings/${before.id}/preop`, cleared), 422);
const opto = await newVisit(eyePatient, 'optometry', 'Optometry Room 1');
await post(`optometry/visits/${opto.id}/claim`);
await post(`optometry/visits/${opto.id}/complete`, { provisional_icd_ids: [icd.id], refractions: { final: { sph_right: -0.5 } },
  biometry: { right: { axial_length: '23.54', steep_k: '44.25', flat_k: '43.5', iol_model: 'SN60WF', iol_power: '21.5', remarks: `Dense ${run}` } } });
const attached = (await show(before.id)).biometry;
equal('a booking made before shows what Optometry measured', [attached?.axial_length, attached?.steep_k, attached?.iol_model, attached?.remarks], [23.54, 44.25, 'SN60WF', `Dense ${run}`]);
equal('and which visit it is from', attached?.from_optometry?.visit_no, opto.visit_no);
const kept = (await show(typed.id)).biometry;
equal('figures Theatre typed are kept', [kept.axial_length, kept.steep_k, kept.from_optometry], [22.1, 41, undefined]);
const mix = (await show(partly.id)).biometry;
equal('an IOL Theatre typed stays beside the measurements', [mix.iol_model, mix.axial_length], ['MA60AC', 23.54]);
equal('the other eye gets nothing', (await show(other.id)).biometry, null);
equal('nor both eyes on one booking', (await show(both.id)).biometry, null);
equal('nor a procedure', (await show(procedure.id)).biometry, null);
const done = await put(`theatre/bookings/${before.id}/preop`, { ...cleared, blood_sugar: 'HI' });
equal('Pre-Op clears it without attaching by hand', done.booking.status, 'cleared');
equal('and it is now saved on the case', [done.booking.biometry.axial_length, done.booking.biometry.from_optometry], [23.54, undefined]);
check('its remarks are stored encrypted', sql(`SELECT remarks_enc IS NOT NULL AND remarks_enc NOT LIKE '%Dense%' FROM theatre_cataract_biometry WHERE booking_id = ${before.id}`) === '1');

// ─── Blood sugar ──────────────────────────────────────────────────────────
equal('letters at Pre-Op', done.preop.blood_sugar, 'HI');
await expectError('a figure out of range is still a mistake', () => put(`theatre/bookings/${other.id}/preop`, { blood_sugar: '74000' }), 422);
await expectError('and no more than 20 characters', () => put(`theatre/bookings/${other.id}/preop`, { blood_sugar: 'x'.repeat(21) }), 422);
equal('a figure as before', (await put(`theatre/bookings/${other.id}/preop`, { blood_sugar: '7.4' })).preop.blood_sugar, '7.4');
const triaged = await newVisit(await newPatient('Sugar'), 'triage', null);
await post(`triage/visits/${triaged.id}/claim`);
let record = (await put(`triage/visits/${triaged.id}`, { blood_sugar_mmol: 'LO' })).record;
equal('letters at Triage, without fasting or random', [record.blood_sugar_mmol, record.blood_sugar_type], ['LO', null]);
await expectError('a figure still says which', () => put(`triage/visits/${triaged.id}`, { blood_sugar_mmol: '6.2', row_version: record.row_version }), 422);
await expectError('within range', () => put(`triage/visits/${triaged.id}`, { blood_sugar_mmol: '62', blood_sugar_type: 'random', row_version: record.row_version }), 422);
record = (await put(`triage/visits/${triaged.id}`, { blood_sugar_mmol: '6.2 after food', blood_sugar_type: 'random', row_version: record.row_version })).record;
equal('letters and numbers together', record.blood_sugar_mmol, '6.2 after food');

// ─── Completed by me ──────────────────────────────────────────────────────
const doctorPermissions = ['patients.view', 'visits.view', 'ophthalmology.view', 'ophthalmology.record', 'theatre.booking.view', 'theatre.preop.view', 'theatre.preop.record', 'theatre.preop.clear',
  'theatre.intraop.view', 'theatre.intraop.record', 'theatre.postop.view', 'theatre.postop.record'].filter(code => sql(`SELECT COUNT(*) FROM permissions WHERE code = '${code}'`) === '1');
const shown = await account('Counted', [...doctorPermissions, 'clinical.attended.view']);
const hidden = await account('Hidden', doctorPermissions);
const count = async () => (await get('ophthalmology/queue')).attended;
const operated = await book('right', { surgery_item_id: null, procedures: [{ price_item_id: avastin, quantity: 1 }] });
await signIn(...hidden);
equal('without the permission there is no number', await count(), undefined);
await signIn(...shown);
equal('with it, nothing yet', await count(), { total: 0, today: 0, month: 0 });
let pre = (await put(`theatre/bookings/${operated.id}/preop`, { ...cleared, clear: false })).preop;
equal('a Pre-Op draft does not count', (await count()).total, 0);
pre = (await put(`theatre/bookings/${operated.id}/preop`, { ...cleared, row_version: pre.row_version })).preop;
equal('a cleared Pre-Op counts', await count(), { total: 1, today: 1, month: 1 });
await signIn();
await post(`theatre/bookings/${operated.id}/defer`, { reason: 'Emergency' });
await put(`theatre/bookings/${operated.id}/operation`, { complete: true, anaesthesia_type: 'local', started_at: iso(60), ended_at: iso(20),
  completed_as_planned: true, surgical_notes: 'Injected', complications: 'None', team: [{ user_id: admin.id, role: 'surgeon' }] });
await signIn(...shown);
await put(`theatre/bookings/${operated.id}/postop`, { complete: true, visit_date: today, va_right: '6/12' });
equal('so does a Post-Op review', await count(), { total: 2, today: 2, month: 2 });
await signIn();
await put(`theatre/bookings/${procedure.id}/preop`, cleared);
check('not somebody else\'s', (await signIn(...shown), (await count()).total === 2));
await signIn();
for (const [role, has] of [['doctor', '1'], ['optometrist', '1'], ['clinical', '1'], ['reception', '0']]) {
  equal(`${role} by default`, sql(`SELECT COUNT(*) FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE r.code = '${role}' AND p.code = 'clinical.attended.view'`), has);
}

// ─── Discount History ─────────────────────────────────────────────────────
const sponsorId = (await post('catalogues/lists', { list_code: 'discount_sponsor', label: `Quick Sponsor ${Date.now()}` })).id;
for (const type of ['Invoice Discount', 'Welfare']) {
  const patient = await newPatient(type.split(' ')[0]);
  const visit = (await post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: 'Room 1' })).visit;
  const [bill, version] = sql(`SELECT id, row_version FROM bills WHERE visit_id = ${visit.id}`).split('\t');
  await post(`bills/${bill}/discount-request`, { amount: 1000, discount_type: type, sponsor_id: sponsorId, remarks: 'Quick test request', row_version: Number(version) });
  const [id, v] = sql(`SELECT id, row_version FROM approval_requests WHERE bill_id = ${bill} ORDER BY id DESC LIMIT 1`).split('\t');
  sql(`UPDATE approval_requests SET status = 'approved', approved_amount = 1000, decided_at = UTC_TIMESTAMP(3), decided_by = ${admin.id}, requested_by = requested_by WHERE id = ${id} AND row_version = ${v}`);
}
const history = async query => get(`approvals?status=approved&per_page=100&${query}`);
const invoices = await history('discount_type=Invoice%20Discount');
check('only invoice discounts', invoices.approvals.length > 0 && invoices.approvals.every(a => a.type === 'discount' && a.discount_type === 'Invoice Discount'));
equal('all of them', invoices.total, Number(sql("SELECT COUNT(*) FROM approval_requests WHERE status = 'approved' AND type = 'discount' AND discount_type = 'Invoice Discount'")));
check('the choices come with the list', invoices.discount_types.includes('Invoice Discount') && invoices.discount_types.includes('Welfare'));
equal('each once', new Set(invoices.discount_types).size, invoices.discount_types.length);
check('without a choice, all types', (await history('type=discount')).total > invoices.total);
equal('an unknown type finds nothing', (await history('discount_type=Nonsense')).total, 0);

// ─── Requisition drafts, as ordinary staff ────────────────────────────────
const item = Number(sql('SELECT id FROM store_items WHERE is_active = 1 ORDER BY id DESC LIMIT 1'));
const author = await account('Author', ['requisitions.create', 'requisitions.view_own']);
const colleague = await account('Colleague', ['requisitions.create', 'requisitions.view_own']);
await signIn(...author);
const department = (await get('stores/requisition-options')).departments[0].id;
const body = (quantity, extra) => ({ department_id: department, priority: 'normal', remarks: `Draft ${run}`, items: [{ item_id: item, quantity }], ...extra });
let draft = (await post('stores/requisitions', body(2, { submit: false }))).requisition;
check('the draft is in the list', (await get('stores/requisitions?scope=mine&status=draft')).requisitions.some(r => r.id === draft.id));
draft = (await get(`stores/requisitions/${draft.id}`)).requisition;
draft = (await put(`stores/requisitions/${draft.id}`, body(5, { submit: false, row_version: draft.row_version }))).requisition;
equal('edited and still a draft', [draft.status, draft.items[0].qty_requested], ['draft', 5]);
draft = (await put(`stores/requisitions/${draft.id}`, body(6, { submit: false, row_version: draft.row_version }))).requisition;
equal('and again', [draft.status, draft.items[0].qty_requested], ['draft', 6]);
await signIn(...colleague);
await expectError('a colleague cannot change it', () => put(`stores/requisitions/${draft.id}`, body(9, { submit: true, row_version: draft.row_version })), 403);
await signIn(...author);
equal('then sent', (await put(`stores/requisitions/${draft.id}`, body(6, { submit: true, row_version: draft.row_version }))).requisition.status, 'submitted');

report('client requests quick');
