// Client requests, 29 December 2026, step 4, on screen: the MOH Cataract Form opened from Theatre and from
// Post-Op, filled in, saved and printed; two eyes; the list and the blank form; the hospital ID in Settings.
import { writeFileSync } from 'node:fs';
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
const admin = await api.signIn();
const cataract = Number(api.sql("SELECT id FROM price_items WHERE code = 'SURG-CATARACT-MSICS'"));
const patient = async (first, n) => (await api.post('patients', {
  first_name: first, last_name: `Paper${run}`, gender: 'male', date_of_birth: '1951-01-01', phone: `25568${run}${n}`,
  address: 'Mbezi Beach, Dar es Salaam', kin_name: 'Aisha', kin_relationship: 'Spouse', kin_phone: `25569${run}${n}`,
})).patient;
const book = async (p, eye) => (await api.post('theatre/bookings', { patient_id: p.id, surgery_item_id: cataract, surgeon_user_id: admin.id, eye, timing: 'now', procedures: [],
  biometry: { axial_length: '23.4', flat_k: '43.25', steep_k: '44.5', iol_model: 'SA60AT', iol_power: '21.5' } })).booking;
const one = await patient('Single', 1);
const booking = await book(one, 'right');
await api.put(`theatre/bookings/${booking.id}/preop`, { va_right: '6/60', va_left: '6/18', anaesthesia_type: 'local', consent_given: true, clear: false, checks: { identity: true } });
const twin = await book(await patient('Double', 2), 'both');

const field = name => evaluate(`document.querySelector('#moh-form [name="${name}"]').value`);
const chosen = name => evaluate(`document.querySelector('#moh-form [name="${name}"]:checked')?.value || ''`);
const click = (name, value) => evaluate(`(() => { const r = document.querySelector('#moh-form [name="${name}"][value="${value}"]'); r.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); r.click(); })()`);
const set = (name, value) => evaluate(`(() => { const el = document.querySelector('#moh-form [name="${name}"]'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const opened = eye => waitUntil(`document.getElementById('modal-cataract-form').classList.contains('open') && CF.form?.eye === '${eye}'`, 10000, 'the form');
const isOpen = () => evaluate(`document.getElementById('modal-cataract-form').classList.contains('open')`);

await launch(9550);
await signIn();
await evaluate(`(() => { window.__asked = 0; window.confirm = () => { window.__asked++; return window.__answer ?? true; }; })()`);

// ─── From Theatre ─────────────────────────────────────────────────────────
await evaluate(`showModule('theatre-preop')`);
await sleep(800);
await evaluate(`thSelectPreop(${booking.id})`);
await waitUntil(`!!document.querySelector('#th-preop-panel button[onclick="cfOpen(${booking.id})"]')`, 10000, 'the button in Pre-Op');
await evaluate(`document.querySelector('#th-preop-panel button[onclick="cfOpen(${booking.id})"]').click()`);
await opened('right');
equal('opened from Pre-Op, filled in', [await field('name'), await field('vaPR'), await field('vaPL'), await field('al'), await chosen('eye')], [one.full_name, '7', '4', '23.4', '1']);
check('the paper is on screen', await evaluate(`document.getElementById('moh-form').closest('.modal') !== null && document.getElementById('moh-form').offsetHeight > 900`));
check('filled boxes are marked', await evaluate(`document.querySelector('#moh-form [name="al"]').classList.contains('cf-filled')`));
await click('lensR', 3);
await click('path', 6);
await click('comp', 2);
equal('answers are ticked', [await chosen('lensR'), await chosen('comp')], ['3', '2']);
await click('comp', 2);
equal('clicking a chosen answer clears it', await chosen('comp'), '');
await click('comp', 1);
await set('clin', 'Diabetic, on treatment <b>since</b> 2015');
await set('al', '999');
await evaluate(`cfSave()`);
check('a wrong measurement is pointed out and not saved', await evaluate(`document.querySelector('#moh-form [name="al"]').classList.contains('cf-error') && !CF.form.saved`));
await set('al', '23.4');
await shot('cataract-form-edit', SHOTS);
await evaluate(`(() => { window.__answer = false; cfClose(); })()`);
check('closing with unsaved changes asks first', await evaluate(`window.__asked === 1`) && await isOpen());
await evaluate(`cfSave()`);
await waitUntil(`CF.form.saved && !CF.dirty`, 10000, 'the save');
equal('saved', api.sql(`SELECT row_version FROM theatre_cataract_forms WHERE booking_id = ${booking.id}`), '1');
await evaluate(`cfClose()`);
check('then it closes without asking', await evaluate(`window.__asked === 1`) && !(await isOpen()));

// ─── From Post-Op: the same form ──────────────────────────────────────────
api.sql(`INSERT INTO theatre_operations (booking_id, patient_id, status, anaesthesia_type, started_at, ended_at, completed_as_planned, completed_at, created_by)
         VALUES (${booking.id}, ${one.id}, 'completed', 'local', UTC_TIMESTAMP(), UTC_TIMESTAMP(), 1, UTC_TIMESTAMP(3), ${admin.id})`);
api.sql(`UPDATE theatre_bookings SET status = 'post_op' WHERE id = ${booking.id}`);
await evaluate(`showModule('theatre-postop')`);
await sleep(800);
await evaluate(`thSelectPostop(${booking.id})`);
await sleep(600);
await evaluate(`thNewPostopVisit()`);
await waitUntil(`!!document.querySelector('#th-postop-panel button[onclick="cfOpen(${booking.id})"]')`, 10000, 'the button in Post-Op');
await shot('cataract-form-postop', SHOTS);
await evaluate(`document.querySelector('#th-postop-panel button[onclick="cfOpen(${booking.id})"]').click()`);
await opened('right');
equal('Post-Op opens the same form, now with the operation date', [await chosen('lensR'), await field('clin'), await field('date')],
  ['3', 'Diabetic, on treatment <b>since</b> 2015', await evaluate('uiToday()')]);
await set('dp', '4');
await click('train', 1);

// ─── Print ────────────────────────────────────────────────────────────────
await evaluate(`(() => { window.__print = null; window.open = () => ({ document: { write: html => { window.__print = html; }, close() {}, querySelector: () => document.createElement('div') }, focus() {}, print() { window.__printed = true; }, close() { window.__closed = true; } }); })()`);
await evaluate(`cfPrint()`);
await waitUntil(`window.__printed === true`, 10000, 'the print');
const html = await evaluate(`window.__print`);
writeFileSync(`${SHOTS}/cataract-print.html`, html);
check('the print has the ministry heading and the answers', html.includes('NATIONAL EYE CARE PROGRAM') && html.includes(one.full_name) && html.includes('KSICEC-12027'));
check('what was typed is printed as text, not as code', html.includes('&lt;b&gt;since') && !html.includes('<b>since'));
check('without boxes to fill in', !/<(input|select|textarea)/.test(html));
equal('printing saved the changes first', api.sql(`SELECT row_version FROM theatre_cataract_forms WHERE booking_id = ${booking.id}`), '2');
await evaluate(`cfClose()`);

// ─── Its own list, two eyes, the blank form ───────────────────────────────
await evaluate(`showModule('theatre-cataract')`);
await evaluate(`(() => { document.getElementById('moh-search').value = '${twin.patient.reg_no}'; cfFilterChanged(); })()`);
await waitUntil(`document.querySelectorAll('#moh-tbody tr').length === 1 && document.getElementById('moh-tbody').innerText.includes('${twin.booking_no}')`, 10000, 'the case');
await shot('cataract-form-list', SHOTS);
await evaluate(`[...document.querySelectorAll('#moh-tbody button')].find(b => b.innerText.includes('left')).click()`);
await opened('left');
equal('the left eye has its own form', await chosen('eye'), '2');
await evaluate(`cfSwitchEye('right')`);
await opened('right');
check('and the right eye beside it', true);
await evaluate(`cfClose()`);
await evaluate(`(() => { window.__print = null; cfPrintBlank(); })()`);
const blank = await evaluate(`window.__print`);
writeFileSync(`${SHOTS}/cataract-blank.html`, blank);
check('a blank form prints without anyone\'s details', blank.includes('NATIONAL EYE CARE PROGRAM') && !blank.includes(one.full_name) && !blank.includes('<i>X</i>'));

const longest = await evaluate(`(() => {
  const frame = document.body.appendChild(Object.assign(document.createElement('iframe'), { width: 1000, height: 1400 }));
  const doc = frame.contentDocument;
  doc.write(cfPrintHtml({ name: 'Longname '.repeat(22), address: 'Some street '.repeat(25), clin: 'clinical words on a line of forty chars\\n'.repeat(25), pathx: 'pathology '.repeat(20), surgeon: 'Doctor '.repeat(14) }, 'x'));
  doc.close();
  cfFitPage(doc);
  const html = '<!DOCTYPE html>' + doc.documentElement.outerHTML;
  frame.remove();
  return html;
})()`);
writeFileSync(`${SHOTS}/cataract-longest.html`, longest);
check('a very long form is shrunk to stay on one page', Number(longest.match(/style="zoom: ([\d.]+)/)?.[1]) < 0.8);

await evaluate(`showModule('settings-users')`);
await evaluate(`switchSettingsTab('security')`);
await waitUntil(`!!document.querySelector('[data-field="clinic.moh_hospital_id"]')`, 10000, 'the setting');
equal('the hospital ID is in Settings', await evaluate(`document.querySelector('[data-field="clinic.moh_hospital_id"]').value`), 'KSICEC-12027');

equal('no script errors', pageErrors, []);
await finish('cataract form browser', SHOTS);
