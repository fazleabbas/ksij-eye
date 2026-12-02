// Visual acuity can be chosen or typed at Triage and Optometry, and is kept as typed.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
await api.signIn();
const patient = (await api.post('patients', {
  first_name: 'Typed', last_name: `Va${run}`, gender: 'male', date_of_birth: '1970-05-05',
  phone: `25573${run}1`, address: 'Kigamboni', kin_name: 'Mama', kin_relationship: 'Parent', kin_phone: `25573${run}2`,
})).patient;
const visit = (await api.post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'triage', confirm_open_visit: true })).visit;
const bill = await api.pendingBill(b => b.visit_no === visit.visit_no);
await api.post(`bills/${bill.id}/pay`, { method: 'cash', row_version: bill.row_version });

let ws = await api.post(`triage/visits/${visit.id}/claim`);
const version = () => ws.record?.row_version ?? null;
await api.put(`triage/visits/${visit.id}`, { va_unaided_right: 'x'.repeat(21), row_version: version() }).then(() => check('a VA over 20 characters is refused', false, 'accepted'), e => check('a VA over 20 characters is refused', e.status === 422, e.status));
await api.put(`triage/visits/${visit.id}`, { va_unaided_right: '<b>', row_version: version() }).then(() => check('odd characters are refused', false, 'accepted'), e => check('odd characters are refused', e.status === 422, e.status));

await launch(9518);
await signIn();
await evaluate(`showModule('triage')`);
await waitUntil(`typeof TRIAGE !== 'undefined' || Object.keys(CL_STAGES).length > 0`, 10000, 'stages');
await sleep(800);
await evaluate(`CL_STAGES.triage.select(${visit.id})`);
const triage = f => `CL_STAGES.triage.el('form').querySelector('[data-field="${f}"]')`;
await waitUntil(`${triage('va_unaided_right')}?._ssDisplay?.offsetParent`, 15000, 'triage open');
async function type(sel, text) {
  await evaluate(`${sel}._ssDisplay.click()`);
  await evaluate(`(() => { const s = document.querySelector('.ss-panel .ss-search'); s.value = ${JSON.stringify(text)}; s.dispatchEvent(new Event('input')); return true; })()`);
  if (text.includes('partial')) await shot('va-typing', SHOTS);
  await evaluate(`document.querySelector('.ss-panel .ss-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))`);
}
await type(triage('va_unaided_right'), '6/9 partial');
equal('the typed value shows', await evaluate(`${triage('va_unaided_right')}._ssDisplay.textContent`), '6/9 partial');
await type(triage('va_unaided_left'), '6/6');
equal('typing 6/6 gives 6/6, not 6/60', await evaluate(`${triage('va_unaided_left')}.value`), '6/6');
await type(triage('va_aided_right'), 'npl');
equal('a listed value in small letters is the listed one', await evaluate(`${triage('va_aided_right')}.value`), 'NPL');
await evaluate(`CL_STAGES.triage.save(false)`);
await waitUntil(`CL_STAGES.triage.state.dirty === false`, 8000, 'saved');
equal('it is saved as typed', api.sql(`SELECT CONCAT_WS('|', va_unaided_right, va_unaided_left, va_aided_right) FROM triage_assessments WHERE visit_id = ${visit.id}`), '6/9 partial|6/6|NPL');
await evaluate(`CL_STAGES.triage.open ? CL_STAGES.triage.open(${visit.id}) : CL_STAGES.triage.select(${visit.id})`);
await sleep(1200);
equal('it is still there when opened again', await evaluate(`${triage('va_unaided_right')}.value`), '6/9 partial');

ws = await api.get(`triage/visits/${visit.id}`);
await api.post(`triage/visits/${visit.id}/complete`, { bp_systolic: 120, bp_diastolic: 80, route_to: 'optometry', va_unaided_right: '6/9 partial', row_version: ws.record.row_version });
await api.post(`optometry/visits/${visit.id}/claim`);
await evaluate(`showModule('optometry')`);
await sleep(800);
await evaluate(`CL_STAGES.optometry.select(${visit.id})`);
const opt = f => `document.querySelector('#op-form [data-field="${f}"]')`;
await waitUntil(`${opt('va_right')}?._ssDisplay?.offsetParent`, 15000, 'optometry open');
await type(opt('va_right'), '6/12 +2');
await type(opt('refractions.final.cva_right'), '6/7.5 -1');
await evaluate(`CL_STAGES.optometry.save(false)`);
await waitUntil(`CL_STAGES.optometry.state.dirty === false`, 8000, 'optometry saved');
equal('optometry keeps a typed VA', api.sql(`SELECT va_right FROM optometry_assessments WHERE visit_id = ${visit.id}`), '6/12 +2');
equal('and a typed corrected VA', api.sql(`SELECT r.cva_right FROM optometry_refractions r JOIN optometry_assessments a ON a.id = r.assessment_id WHERE a.visit_id = ${visit.id} AND r.cva_right IS NOT NULL`), '6/7.5 -1');
await evaluate(`${opt('refractions.final.cva_right')}._ssDisplay.scrollIntoView({ block: 'center' })`);
await shot('va-typing-optometry', SHOTS);
equal('no page errors', pageErrors, []);
await finish('VA typing', SHOTS);
