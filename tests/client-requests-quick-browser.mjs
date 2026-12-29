// Client requests, 29 December 2026, step 1, on screen: Discount History by type, blood sugar in letters,
// biometry attached at Pre-Op and in the booking window, a colleague's draft, the "Completed by me" permission.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
const admin = await api.signIn();
const patient = (await api.post('patients', {
  first_name: 'Screen', last_name: `Quick${run}`, gender: 'male', date_of_birth: '1955-02-02', phone: `25571${run}1`,
  address: 'Ilala, Dar es Salaam', kin_name: 'Asha', kin_relationship: 'Spouse', kin_phone: `25571${run}2`,
})).patient;
const cataract = Number(api.sql("SELECT id FROM price_items WHERE category = 'surgery' AND is_active = 1 AND LOWER(name) LIKE '%cataract%' LIMIT 1"));
const booking = (await api.post('theatre/bookings', { patient_id: patient.id, surgeon_user_id: admin.id, eye: 'right', timing: 'now', surgery_item_id: cataract })).booking;
const visit = (await api.post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'optometry', room: 'Optometry Room 1' })).visit;
const [bill, version] = api.sql(`SELECT id, row_version FROM bills WHERE visit_id = ${visit.id} AND status = 'pending' LIMIT 1`).split('\t');
if (bill) await api.post(`bills/${bill}/pay`, { method: 'cash', row_version: Number(version) });
const icd = (await api.get('clinical/icd10')).codes[0];
await api.post(`optometry/visits/${visit.id}/claim`);
await api.post(`optometry/visits/${visit.id}/complete`, { provisional_icd_ids: [icd.id], refractions: { final: { sph_right: -0.5 } }, biometry: { right: { axial_length: '23.54', steep_k: '44.25', iol_model: 'SN60WF' } } });

const text = id => evaluate(`document.getElementById('${id}').innerText`);
const set = (id, value, event = 'input') => evaluate(`(() => { const el = document.getElementById('${id}'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('${event}', { bubbles: true })); })()`);

await launch(9547);
await signIn();

// ─── Pre-Op ───────────────────────────────────────────────────────────────
await evaluate(`showModule('theatre-preop')`);
await sleep(600);
await evaluate(`thSelectPreop(${booking.id})`);
await waitUntil(`document.getElementById('th-preop-panel').innerText.includes('Attached from Optometry')`, 10000, 'the biometry');
check('Pre-Op shows the figures and the visit they came from', /23\.54/.test(await text('th-preop-panel')) && (await text('th-preop-panel')).includes(visit.visit_no));
await set('th-pre-sugar', 'HI');
equal('the box takes letters', await evaluate(`document.getElementById('th-pre-sugar').value`), 'HI');
await shot('quick-preop', SHOTS);
await evaluate(`thOpenBooking(${booking.id})`);
await waitUntil(`document.getElementById('th-bio-axial').value === '23.54'`, 10000, 'the booking window is filled');
await waitUntil(`document.getElementById('th-bio-source').innerText.includes('Filled from Optometry')`, 10000, 'it says from where');
await shot('quick-booking', SHOTS);
await evaluate(`closeModal('modal-theatre-booking')`);

// ─── Triage ───────────────────────────────────────────────────────────────
equal('Triage takes letters', await evaluate(`(() => { const el = document.querySelector('[data-field="blood_sugar_mmol"]'); el.value = 'LO'; const v = el.value; el.value = ''; return v; })()`), 'LO');
equal('a figure gets its unit, letters do not', await evaluate(`[clSugar('7.4', 'random'), clSugar('HI', null)]`), ['7.4 mmol/L (random)', 'HI']);

// ─── Discount History ─────────────────────────────────────────────────────
await evaluate(`showModule('approvals-history')`);
await waitUntil(`document.getElementById('ah-filter-discount').options.length > 5`, 10000, 'the discount types');
await set('ah-from', '2026-01-01', 'change');
await set('ah-filter-discount', 'Invoice Discount', 'change');
await waitUntil(`(() => { const rows = [...document.querySelectorAll('#ah-tbody tr')]; return rows.length && rows.every(r => r.innerText.includes('Invoice Discount')); })()`, 10000, 'only invoices');
equal('the choice stays after loading', await evaluate(`document.getElementById('ah-filter-discount').value`), 'Invoice Discount');
check('it fits', await evaluate(`document.documentElement.scrollWidth <= innerWidth + 1`));
await shot('quick-discounts', SHOTS);
await set('ah-filter-type', 'refund', 'change');
equal('refunds have no discount type', await evaluate(`[document.getElementById('ah-filter-discount').style.display, document.getElementById('ah-filter-discount').value]`), ['none', '']);

// ─── Roles ────────────────────────────────────────────────────────────────
await sleep(500);
check('the permission can be ticked on a role', JSON.stringify(await api.get('permissions')).includes('clinical.attended.view'));
await evaluate(`showModule('ophthalmology')`);
await waitUntil(`document.getElementById('oph-q-attended').innerText.includes('Completed by me')`, 10000, 'the number');
await evaluate(`OPH.renderAttended(undefined)`);
equal('hidden without it', await evaluate(`document.getElementById('oph-q-attended').style.display`), 'none');

// ─── A colleague's draft ──────────────────────────────────────────────────
equal('Edit is offered to its author and the store only', await evaluate(`(() => { const can = KSI.can; const d = { status: 'draft', created_by_id: -1 };
  KSI.can = code => code === 'requisitions.create'; const colleague = stMayFinishDraft(d), own = stMayFinishDraft({ ...d, created_by_id: KSI.user.id }); KSI.can = can; return [colleague, own, stMayFinishDraft(d)]; })()`), [false, true, true]);

check('no script errors', pageErrors.length === 0, pageErrors.join(' / ').slice(0, 300));
await finish('client requests quick browser', SHOTS);
