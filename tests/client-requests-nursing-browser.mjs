// Client requests, December 2026 (fourth batch) on screen: Nursing Interaction, "Send to Optometry for Biometry",
// "Completed by me" counts, medicine for a registered patient at the counter, and finishing a requisition draft.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
await api.signIn();
const newPatient = async (name, n) => (await api.post('patients', {
  first_name: 'Screen', last_name: `${name}${run}`, gender: 'male', date_of_birth: '1955-02-02', phone: `25571${run}${n}`,
  address: 'Ilala, Dar es Salaam', kin_name: 'Asha', kin_relationship: 'Spouse', kin_phone: `25571${run}${n + 1}`,
})).patient;
const patient = await newPatient('Biometry', 1);
const away = await newPatient('Away', 3);
const visit = (await api.post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: 'Room 1' })).visit;
const [bill, version] = api.sql(`SELECT id, row_version FROM bills WHERE visit_id = ${visit.id} AND status = 'pending' LIMIT 1`).split('\t');
if (bill) await api.post(`bills/${bill}/pay`, { method: 'cash', row_version: Number(version) });
const drug = (await api.get('clinical/options')).drugs[0];
await api.post(`pharmacy/stock/${drug.id}`, { change: 20, reason: 'received', note: 'Stock for the counter sale test' });
const store = await api.get('stores/options');
const item = (await api.post('stores/stock', { name: `Cotton ${run}`, category: store.categories[0], unit: store.units[0] })).item;
const department = (await api.get('stores/requisition-options')).departments[0];
const draft = (await api.post('stores/requisitions', { department_id: department.id, priority: 'normal', submit: false, remarks: `Draft ${run}`, items: [{ item_id: item.id, quantity: 7 }] })).requisition;

const text = id => evaluate(`document.getElementById('${id}').innerText`);
const type = (id, value) => evaluate(`(() => { const el = document.getElementById('${id}'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const fits = () => evaluate(`document.documentElement.scrollWidth <= innerWidth + 1`);
const toasted = (words) => waitUntil(`document.body.innerText.includes(${JSON.stringify(words)})`, 10000, words);

await launch(9531);
await signIn();
await evaluate(`window.confirm = message => { window.asked = message; return true; }`);

// ─── Nursing Interaction ──────────────────────────────────────────────────
check('Nursing Interaction is in the Clinical menu', await evaluate(`document.getElementById('nav-nursing').innerText.trim() === 'Nursing Interaction' && document.getElementById('nav-nursing').parentElement === document.getElementById('nav-patient-history').parentElement`));
await evaluate(`showModule('nursing')`);
await waitUntil(`document.getElementById('nu-list').innerText.includes('Biometry${run}')`, 10000, 'the patient of today');
await evaluate(`nuSelect(${patient.id})`);
await waitUntil(`!!document.getElementById('nu-irrigation')`, 10000, 'the boxes');
equal('the three boxes', await evaluate(`[...document.querySelectorAll('#nu-form label')].map(l => l.innerText)`), ['Irrigation', 'Subconjunctival Injection', 'IM Medication']);
await evaluate(`document.getElementById('nu-save').click()`);
await waitUntil(`!!document.querySelector('#nu-form .field-error, #nu-form .has-error, #nu-form .form-error')`, 10000, 'the empty form is refused').catch(() => {});
check('empty: told to write something', (await text('nu-form')).includes('at least one of the boxes'));
await type('nu-irrigation', `Saline <b>${run}</b>`);
await type('nu-im_medication', 'Diclofenac 75 mg');
await evaluate(`document.getElementById('nu-save').click()`);
await waitUntil(`document.getElementById('nu-entries')?.innerText.includes('Diclofenac')`, 10000, 'saved');
check('shown as it was typed', (await text('nu-entries')).includes(`Saline <b>${run}</b>`));
equal('the boxes are empty again', await evaluate(`document.getElementById('nu-irrigation').value`), '');
check('the list says so', await waitUntil(`document.getElementById('nu-list').innerText.includes('1 today')`, 10000, 'the count').then(() => true));
check('it fits', await fits());
await shot('nursing', SHOTS);
await evaluate(`document.querySelector('#nu-entries .link-btn').click()`);
equal('Correct fills the boxes', await evaluate(`document.getElementById('nu-im_medication').value`), 'Diclofenac 75 mg');
await type('nu-im_medication', 'Diclofenac 50 mg');
await evaluate(`document.getElementById('nu-save').click()`);
await waitUntil(`document.getElementById('nu-entries')?.innerText.includes('50 mg')`, 10000, 'corrected');
await type('nu-search', `REG${away.reg_no}`);
await waitUntil(`document.getElementById('nu-list').innerText.includes('Away${run}')`, 10000, 'someone not visiting');
check('a patient who is not visiting today is found too', /not visiting today/i.test(await text('nu-list')));

// ─── Send to Optometry for Biometry ───────────────────────────────────────
await evaluate(`showModule('ophthalmology')`);
await waitUntil(`OPH.state.queue.some(q => q.visit_id === ${visit.id})`, 10000, 'doctor queue');
check('the counter is above the queue', /Completed by me:\s*Today \d+\s*This month \d+\s*Total [\d,]+/.test((await text('oph-q-attended')).replace(/\n/g, ' ')), await text('oph-q-attended'));
await evaluate(`OPH.select(${visit.id})`);
await waitUntil(`OPH.state.visitId === ${visit.id}`, 10000, 'the patient');
check('not offered to someone only reading', await evaluate(`!document.getElementById('oph-biometry-btn')`));
await evaluate(`OPH.start()`);
await waitUntil(`!!document.getElementById('oph-biometry-btn')`, 10000, 'the button');
equal('its name', await text('oph-biometry-btn'), 'Send to Optometry for Biometry');
check('nursing notes are in the doctor\'s history', await waitUntil(`!!document.querySelector('#module-ophthalmology .cl-nursing')`, 10000, 'nursing in history').then(() => true));
await evaluate(`(() => { const el = document.querySelector('#oph-form [data-field="clinical_history"] textarea, #oph-form textarea[data-field="clinical_history"]'); el.value = 'Cataract ${run}'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await shot('biometry-doctor', SHOTS);
await evaluate(`document.getElementById('oph-biometry-btn').click()`);
await toasted('Sent to Optometry for Biometry');
await waitUntil(`OPH.state.visitId !== ${visit.id}`, 10000, 'the form closes');
check('asked first', await evaluate(`window.asked.includes('Biometry${run}') && window.asked.includes('draft')`));
equal('what was typed is kept', (await api.get(`ophthalmology/visits/${visit.id}`)).record.clinical_history, `Cataract ${run}`);

await evaluate(`showModule('optometry')`);
await waitUntil(`OPTO.state.queue.some(q => q.visit_id === ${visit.id})`, 10000, 'optometry queue');
await sleep(300);
check('the queue marks it Biometry', await evaluate(`[...document.querySelectorAll('#op-q-list .purpose-biometry')].some(b => b.innerText.trim() === 'Biometry')`));
await evaluate(`OPTO.select(${visit.id})`);
await waitUntil(`!!document.getElementById('op-purpose')`, 10000, 'the purpose');
check('purpose of the visit: Biometry', (await text('op-purpose')).includes('Purpose of the visit: Biometry'));
check('with the doctor\'s notes so far', (await text('op-upstream')).includes(`Cataract ${run}`) && /not finished yet/i.test(await text('op-upstream')));
check('no such button at Optometry', await evaluate(`!OPTO.quickActions().includes('Biometry')`));
await shot('biometry-optometry', SHOTS);
await evaluate(`document.querySelector('#op-purpose .link-btn').click()`);
await sleep(300);
check('the link goes to Biometry', await evaluate(`(() => { const r = document.getElementById('op-biometry').getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; })()`));
await evaluate(`OPTO.state.dirty = false`);

// ─── Pharmacy: a registered patient at the counter ────────────────────────
await evaluate(`showModule('pharm-orders')`);
await evaluate(`phOpenWalkIn()`);
await sleep(400);
check('without a file: name and phone', await evaluate(`document.getElementById('ph-wi-name').offsetParent !== null`));
await type('ph-wi-patient', `REG${away.reg_no}`);
await waitUntil(`!!document.querySelector('#ph-wi-patient-results .search-result-item[data-id="${away.id}"]')`, 10000, 'found by file number');
await evaluate(`document.querySelector('#ph-wi-patient-results .search-result-item[data-id="${away.id}"]').click()`);
check('the patient is shown, the name boxes are gone', (await text('ph-wi-patient-card')).includes(`Away${run}`) && await evaluate(`document.getElementById('ph-wi-name').offsetParent === null`));
await evaluate(`phWalkInAdd('${drug.id}')`);
await shot('counter-registered', SHOTS);
await evaluate(`phWalkInPatient(null)`);
check('Not this patient brings the boxes back', await evaluate(`document.getElementById('ph-wi-name').offsetParent !== null`));
await type('ph-wi-patient', `REG${away.reg_no}`);
await waitUntil(`!!document.querySelector('#ph-wi-patient-results .search-result-item[data-id="${away.id}"]')`, 10000, 'found again');
await evaluate(`document.querySelector('#ph-wi-patient-results .search-result-item[data-id="${away.id}"]').click()`);
await evaluate(`[...document.querySelectorAll('#modal-pharm-walkin .btn-primary')].pop().click()`);
await toasted('waiting at the cashier');
equal('the sale is under the file number', api.sql(`SELECT source FROM pharmacy_orders WHERE patient_id = ${away.id}`), 'walk_in');

// ─── Requisition draft ────────────────────────────────────────────────────
await evaluate(`showModule('stores-my-requisitions')`);
await sleep(600);
await evaluate(`stOpenRequisition(${draft.id})`);
await sleep(400);
equal('a draft can be edited or sent from its window', await evaluate(`[...document.querySelectorAll('#st-reqd-footer button')].map(b => b.innerText)`), ['Close', 'Print', 'Edit', 'Send to the store']);
await shot('requisition-draft', SHOTS);
await evaluate(`[...document.querySelectorAll('#st-reqd-footer button')].find(b => b.innerText === 'Edit').click()`);
await waitUntil(`ST.editing?.id === ${draft.id} && !document.getElementById('module-stores-requisition-form').classList.contains('hidden')`, 10000, 'the form');
equal('Edit opens it as it was saved', await evaluate(`[document.getElementById('st-req-remarks').value, ST.reqItems[0].quantity]`), [`Draft ${run}`, 7]);
await evaluate(`showModule('stores-my-requisitions')`);
await sleep(600);
await evaluate(`stOpenRequisition(${draft.id})`);
await sleep(400);
await evaluate(`[...document.querySelectorAll('#st-reqd-footer button')].find(b => b.innerText === 'Send to the store').click()`);
await waitUntil(`!document.getElementById('modal-store-requisition').classList.contains('open')`, 10000, 'the window closes');
const sent = (await api.get(`stores/requisitions/${draft.id}`)).requisition;
equal('sent as it was', [sent.status, sent.remarks, sent.items.map(i => i.qty_requested)], ['submitted', `Draft ${run}`, [7]]);
await evaluate(`stOpenRequisition(${draft.id})`);
await sleep(400);
check('no longer a draft', await evaluate(`!document.getElementById('st-reqd-footer').innerText.includes('Send to the store')`));

check('no script errors', pageErrors.length === 0, pageErrors.join(' / ').slice(0, 300));
await finish('client requests nursing browser', SHOTS);
