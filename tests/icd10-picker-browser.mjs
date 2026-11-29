// The full ICD-10 list (some 14,000 codes) on screen: the diagnosis picker searches as the doctor
// types — by code, by a code typed without its dot, or by words — and offers the clinic's short list
// before anything is typed. The Settings table draws the first few hundred and searches the rest.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);

await api.signIn();
check('the full list is loaded', Number(api.sql('SELECT COUNT(*) FROM icd10_codes')) > 14000);
const patient = (await api.post('patients', {
  first_name: 'Picker', last_name: `Icd${run}`, gender: 'female', date_of_birth: '1960-02-02',
  phone: `25577${run}1`, address: 'Kariakoo, Dar es Salaam', kin_name: 'Juma', kin_relationship: 'Parent', kin_phone: `25577${run}2`,
})).patient;
const visit = (await api.post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: 'Room 1' })).visit;
const bill = await api.pendingBill(b => b.visit_no === visit.visit_no);
await api.post(`bills/${bill.id}/pay`, { method: 'cash', row_version: bill.row_version });
await api.post(`ophthalmology/visits/${visit.id}/claim`);

await launch(9471);
await signIn();
await evaluate(`showModule('ophthalmology')`);
await waitUntil(`!!document.querySelector('#oph-q-list .tq-card[data-visit="${visit.id}"]')`, 15000, 'doctor queue');
await evaluate(`OPH.select(${visit.id})`);
await waitUntil(`document.getElementById('oph-form').style.display === '' && !!document.querySelector('#oph-dx-provisional input')`, 15000, 'consultation open');

check('the diagnosis is a search box, not a dropdown', await evaluate(`!document.querySelector('#oph-dx-provisional select')`));
const type = text => evaluate(`(() => { const i = document.querySelector('#oph-dx-provisional input'); i.focus(); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); return true; })()`);
const results = () => evaluate(`[...document.querySelectorAll('#oph-dx-provisional .cl-chip-results .sri-name')].map(e => e.textContent)`);

await type('');
await waitUntil(`document.querySelectorAll('#oph-dx-provisional .cl-chip-results .sri-name').length > 0`, 5000, 'short list');
const shortList = await results();
check('before typing it offers the clinic\'s short list', shortList.length > 0 && shortList.length <= 60, shortList.length);

// Enter straight after typing, before the pause that starts the search, still picks the new match.
await type('h401');
await evaluate(`document.querySelector('#oph-dx-provisional input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))`);
await waitUntil(`document.querySelectorAll('#oph-dx-provisional .ms-chip').length === 1`, 5000, 'chip added');
const chips = () => evaluate(`[...document.querySelectorAll('#oph-dx-provisional .ms-chip')].map(e => e.textContent.replace('×', '').trim())`);
check('a code typed without its dot, then Enter, adds that code', (await chips())[0]?.startsWith('H40.1 '), JSON.stringify(await chips()));

await type('menière');
await waitUntil(`document.querySelector('#oph-dx-provisional .cl-chip-results .sri-name')?.textContent.startsWith('H81.0 ')`, 5000, 'word search');
check('words find codes from the full list, accents or not', (await results()).some(r => r.startsWith('H81.0 ')), JSON.stringify(await results()));
await evaluate(`document.querySelector('#oph-dx-provisional .cl-chip-results .search-result-item').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
await sleep(200);
equal('clicking a match adds it too', (await chips()).length, 2);
await type('cataract');
await waitUntil(`document.querySelectorAll('#oph-dx-provisional .cl-chip-results .sri-name').length > 3`, 5000, 'cataract');
await evaluate(`document.getElementById('oph-dx-provisional').scrollIntoView({ block: 'start' })`);
await shot('icd10-picker', SHOTS);

await type('h401');
await sleep(1000);
check('a code already chosen is not offered again', !(await results()).some(r => r.startsWith('H40.1 ')), JSON.stringify(await results()));

const ids = await evaluate(`CL_CHIPS['oph-dx-provisional'].ids`);
equal('the chosen codes are the ones saved', ids.length, 2);

// ─── Settings: the table draws the first 300 and the search finds the rest ─
await evaluate(`showModule('users-roles')`);
await sleep(600);
await evaluate(`switchSettingsTab('clinical')`);
await sleep(600);
await evaluate(`catSwitch('icd10')`);
await waitUntil(`document.querySelectorAll('#cat-tbody tr').length > 100`, 15000, 'ICD-10 table').catch(() => {});
const rows = await evaluate(`document.querySelectorAll('#cat-tbody tr').length`);
check('the Settings table draws only the first 300 codes', rows === 301, rows);
await evaluate(`(() => { const s = document.getElementById('cat-search'); s.value = 'Kienböck'; s.dispatchEvent(new Event('input')); return true; })()`);
await sleep(300);
const found = await evaluate(`[...document.querySelectorAll('#cat-tbody tr .reg-num')].map(e => e.textContent)`);
equal('and its search reaches every code', found, ['M93.1']);

equal('no page errors', pageErrors, []);
await finish('ICD-10 picker', SHOTS);
