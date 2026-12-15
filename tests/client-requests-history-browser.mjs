// Client requests, December 2026 (third batch, history) on screen: the patient's history beside Pre-Op, In Theatre,
// Post-Op, the theatre booking and Diagnosis Report; history and additional findings shown as they are typed.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
const admin = await api.signIn();
const avastin = Number(api.sql("SELECT id FROM price_items WHERE code = 'PROC-AVASTIN'"));
const newPatient = async (name, n) => (await api.post('patients', {
  first_name: 'Side', last_name: `${name}${run}`, gender: 'male', date_of_birth: '1957-02-02', phone: `25571${run}${n}`,
  address: 'Ilala, Dar es Salaam', kin_name: 'Asha', kin_relationship: 'Spouse', kin_phone: `25571${run}${n + 1}`,
})).patient;
const patient = await newPatient('Panel', 1);
const other = await newPatient('Other', 3);
const options = await api.get('clinical/options');
const icd = (await api.get('clinical/icd10')).codes[0];
const visitFor = async (p, destination = 'doctor_room') => {
  const visit = (await api.post('visits', { patient_id: p.id, visit_type: 'consultation', sub_type: 'normal', destination, room: destination === 'optometry' ? 'Optometry Room 1' : 'Room 1' })).visit;
  const [id, version] = api.sql(`SELECT id, row_version FROM bills WHERE visit_id = ${visit.id} AND status = 'pending' LIMIT 1`).split('\t');
  if (id) await api.post(`bills/${id}/pay`, { method: 'cash', row_version: Number(version) });
  return visit;
};
const book = async (p, eye) => (await api.post('theatre/bookings', {
  patient_id: p.id, surgeon_user_id: admin.id, eye, timing: 'now', procedures: [{ price_item_id: avastin, quantity: 1 }],
})).booking;
const iso = minutes => new Date(Date.now() - minutes * 60000).toISOString().slice(0, 16);
const clear = async b => {
  await api.put(`theatre/bookings/${b.id}/preop`, { anaesthesia_type: 'local', consent_given: true, clear: true, bp_systolic: 147, bp_diastolic: 88, va_right: '6/24',
    checks: { identity: true, procedure: true, site_marked: true, consent_signed: true, allergies: true } });
  await api.post(`theatre/bookings/${b.id}/defer`, { reason: 'Emergency' });
};
const done = await book(patient, 'right');
await clear(done);
await api.put(`theatre/bookings/${done.id}/operation`, { complete: true, anaesthesia_type: 'local', started_at: iso(60), ended_at: iso(20),
  completed_as_planned: true, surgical_notes: 'Injected', complications: 'None', team: [{ user_id: admin.id, role: 'surgeon' }] });
// An earlier consultation, with medicine, a typed finding and a reported test.
const earlier = await visitFor(patient);
const test = (await api.get('diagnostics/options')).procedures.find(p => !p.is_laser && p.unit_price > 0);
await api.post(`ophthalmology/visits/${earlier.id}/claim`);
await api.post(`ophthalmology/visits/${earlier.id}/complete`, {
  clinical_history: `Floaters ${run}`, provisional_icd_ids: [icd.id], final_icd_ids: [icd.id], section_notes: { cornea: `Old scar ${run}` },
  prescription: { items: [{ drug_id: options.drugs[0].id, quantity: 1, dose: '1 drop', frequency: 'TDS', duration: '7' }], pharmacy_instructions: `Explain ${run}` },
  investigations: [{ price_item_id: test.id, eye: 'left', priority: 'routine', reason: 'Macula' }],
});
const reported = Number(api.sql(`SELECT id FROM diagnostic_bookings WHERE visit_id = ${earlier.id}`));
await api.payDiagnostic(reported);
await api.put(`diagnostics/bookings/${reported}/report`, { reporting_user_id: admin.id, result: `Macula thick ${run}`, comments: '' });

const waiting = await book(patient, 'left');
const otherCase = await book(other, 'left');
const text = id => evaluate(`document.getElementById('${id}').innerText`);
const loaded = (id, what = '.cl-treatments') => waitUntil(`!!document.querySelector('#${id}-body ${what}')`, 10000, `${id} filled`);
const wide = id => evaluate(`(() => { const r = document.getElementById('${id}').getBoundingClientRect(); return r.width > 200 && r.right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; })()`);

await launch(9529);
await signIn();

// ─── Pre-Op ───────────────────────────────────────────────────────────────
await evaluate(`showModule('theatre-preop')`);
await sleep(800);
check('no history before a patient is chosen', await evaluate(`document.getElementById('th-preop-history').classList.contains('hidden')`));
await evaluate(`thSelectPreop(${waiting.id})`);
await loaded('th-preop-history');
let shown = await text('th-preop-history');
check('Pre-Op: injections per eye', shown.includes('Avastin') && /Right\s*1\s*·\s*Left\s*0/.test(shown), shown.slice(0, 300));
check('and vital signs', shown.includes('147/88') && shown.includes('6/24'));
check('it fits beside the form', await wide('th-preop-history'));
equal('no box of the form runs under it', await evaluate(`(() => { const edge = document.getElementById('th-preop-panel').getBoundingClientRect().right; return [...document.querySelectorAll('#th-preop-panel input, #th-preop-panel select, #th-preop-panel textarea')].filter(e => e.getBoundingClientRect().right > edge + 1).map(e => e.id); })()`), []);
await evaluate(`document.querySelector('#th-preop-history details').open = true`);
await shot('history-preop', SHOTS);
await evaluate(`clBoxTab('th-preop-history', 'medicines')`);
shown = await text('th-preop-history');
check('medicines: dose, how often, days, instructions', [options.drugs[0].name, '1 drop', 'TDS', '7 days', `Explain ${run}`].every(t => shown.includes(t)), shown);
await shot('history-medicines', SHOTS);
await evaluate(`clBoxTab('th-preop-history', 'visits')`);
shown = await text('th-preop-history');
check('earlier visits with the additional finding', shown.includes(`Floaters ${run}`) && shown.includes(`Cornea: Old scar ${run}`), shown);
await evaluate(`thRenderPreopPanel()`);
check('a consultation open again for its result is there, marked so', shown.includes('Opened again'));
check('drawing the form again keeps the open tab', await evaluate(`document.querySelector('#th-preop-history .ophtho-right-tab.active').dataset.tab === 'visits'`));
await evaluate(`thSelectPreop(${otherCase.id})`);
await waitUntil(`document.getElementById('th-preop-history-body').innerText.includes('No operation')`, 10000, 'the other patient');
check('another patient: nothing left of the first', !(await text('th-preop-history')).includes('Avastin'));
await evaluate(`thStageChanged('th-preop')`);
check('gone when nobody is chosen', await evaluate(`document.getElementById('th-preop-history').classList.contains('hidden')`));

// ─── In Theatre and Post-Op ───────────────────────────────────────────────
await clear(waiting);
await evaluate(`showModule('theatre-intraop')`);
await sleep(800);
await evaluate(`thSelectOperation(${waiting.id})`);
await loaded('th-op-history');
shown = await text('th-op-history');
check('In Theatre: treatments and vital signs', shown.includes('Avastin') && shown.includes('147/88'));
check('it fits there too', await wide('th-op-history'));
await shot('history-intraop', SHOTS);
await evaluate(`showModule('theatre-postop')`);
await sleep(800);
await evaluate(`thSelectPostop(${done.id})`);
await loaded('th-postop-history');
check('Post-Op: vital signs', (await text('th-postop-history')).includes('147/88'));
check('beside the review', await wide('th-postop-history'));
await shot('history-postop', SHOTS);

// ─── Booking surgery ──────────────────────────────────────────────────────
await evaluate(`showModule('theatre-booking')`);
await evaluate(`thOpenBooking(${waiting.id})`);
await loaded('th-booking-history');
check('booking: the same history', (await text('th-booking-history')).includes('Avastin'));
await sleep(400);
await shot('history-booking', SHOTS);
await evaluate(`thOpenBooking()`);
check('a new booking starts without it', await evaluate(`document.getElementById('th-booking-history').classList.contains('hidden')`));
await evaluate(`closeModal('modal-theatre-booking')`);

// ─── Diagnosis Report ─────────────────────────────────────────────────────
const next = (await api.post('diagnostics/bookings', { patient_id: patient.id, referring_user_id: admin.id, eye: 'right', timing: 'now', procedures: [{ price_item_id: test.id }] })).bookings[0];
await api.payDiagnostic(next.id);
await evaluate(`showModule('diag-report')`);
await sleep(800);
await evaluate(`diagSelectCase(${next.id})`);
await loaded('diag-report-history');
await evaluate(`clBoxTab('diag-report-history', 'orders')`);
await shot('history-diagnostics', SHOTS);
await evaluate(`[...document.querySelectorAll('#diag-report-history button')].find(b => b.textContent === 'View result').click()`);
await waitUntil(`document.getElementById('modal-cl-result').classList.contains('open')`, 10000, 'the earlier result');
check('Diagnosis Report: earlier results open', (await text('clr-body')).includes(`Macula thick ${run}`));
await evaluate(`closeModal('modal-cl-result')`);
const viaDiagnostics = await evaluate(`clDiagnosticResult(${reported}).then(r => r.report.result)`);
equal('and for staff who read them through Diagnostics', viaDiagnostics, `Macula thick ${run}`);

// ─── The doctor's form ────────────────────────────────────────────────────
const visit = await visitFor(other);
await evaluate(`showModule('ophthalmology')`);
await waitUntil(`OPH.state.queue.some(q => q.visit_id === ${visit.id})`, 10000, 'doctor queue');
await evaluate(`OPH.select(${visit.id})`);
await waitUntil(`!!document.querySelector('#oph-form [data-field="section_notes.cornea"]') && OPH.state.visitId === ${visit.id}`, 10000, 'form');
const type = (field, value, form = field === 'va_remarks' ? 'op' : 'oph') => evaluate(`(() => { const el = document.querySelector('#${form}-form [data-field="${field}"]'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await type('clinical_history', 'Blurred <b>vision</b> since June');
await type('section_notes.cornea', 'Pannus at 6 o’clock');
check('history typed shows at once in the side panel', (await text('oph-hist-now')).includes('Blurred <b>vision</b> since June'));
check('an additional finding joins the findings', (await text('oph-summary')).includes('Pannus at 6 o’clock'));
await evaluate(`document.getElementById('oph-summary').scrollIntoView({ block: 'center' })`);
await shot('history-findings', SHOTS);
await evaluate(`OPH.state.dirty = false`);

// ─── Optometry's history box ──────────────────────────────────────────────
const third = await newPatient('Glasses', 5);
const opto = await visitFor(third, 'optometry');
await evaluate(`showModule('optometry')`);
await waitUntil(`OPTO.state.queue.some(q => q.visit_id === ${opto.id})`, 10000, 'optometry queue');
await evaluate(`OPTO.select(${opto.id})`);
await waitUntil(`OPTO.state.visitId === ${opto.id} && !!document.querySelector('#op-hist-body .cl-treatments')`, 10000, 'optometry form');
await type('va_remarks', 'Headaches when reading');
check('Optometry: typed history shows in the side panel', (await text('op-hist-now')).includes('Headaches when reading'));
await evaluate(`OPTO_FORM.historyTab('medicines')`);
await waitUntil(`document.getElementById('op-hist-body').innerText.includes('No medicine prescribed')`, 10000, 'medicines');
check('with a Medicines tab', true);
await shot('history-optometry', SHOTS);
await evaluate(`OPTO.state.dirty = false`);
const readout = await evaluate(`clOptometryReadout({ va_remarks: 'Headaches when reading', refractions: {} })`);
check('the doctor sees the Optometry history on the consultation', readout.includes('Headaches when reading'));

check('no script errors', pageErrors.length === 0, pageErrors.join(' / ').slice(0, 200));
await finish('client requests history browser', SHOTS);
