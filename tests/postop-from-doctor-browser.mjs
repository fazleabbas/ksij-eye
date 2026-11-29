// A patient back for a post-op review: the doctor's form shows their surgeries and opens the
// case on the Post-Op page; Post-Op can list discharged cases to look up earlier reviews,
// which open read only.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
const admin = await api.signIn();
const cataract = Number(api.sql("SELECT id FROM price_items WHERE code = 'SURG-CATARACT-MSICS'"));

const patient = (await api.post('patients', {
  first_name: 'Postop', last_name: `Doctor${run}`, gender: 'male', date_of_birth: '1950-06-01',
  phone: `25574${run}1`, address: 'Upanga, Dar es Salaam', kin_name: 'Asha', kin_relationship: 'Spouse', kin_phone: `25574${run}2`,
})).patient;

async function operatedCase(eye) {
  const booking = (await api.post('theatre/bookings', {
    patient_id: patient.id, surgery_item_id: cataract, surgeon_user_id: admin.id, eye, timing: 'now', procedures: [], biometry: { axial_length: '23.4' },
  })).booking;
  api.sql(`INSERT INTO theatre_operations (booking_id, patient_id, status, anaesthesia_type, started_at, ended_at, completed_as_planned, surgical_notes_enc, completed_at, created_by)
           VALUES (${booking.id}, ${patient.id}, 'completed', 'local', UTC_TIMESTAMP(), UTC_TIMESTAMP(), 1, NULL, UTC_TIMESTAMP(3), ${admin.id})`);
  api.sql(`UPDATE theatre_bookings SET status = 'post_op' WHERE id = ${booking.id}`);
  await api.put(`theatre/bookings/${booking.id}/postop`, { visit_date: new Date().toISOString().slice(0, 10), recovery_notes: `Day one ${eye}`, medicines: [], complete: true, row_version: 0 });
  return booking;
}
const earlier = await operatedCase('right');
await api.post(`theatre/bookings/${earlier.id}/discharge`, { remarks: 'Healed well' });
const current = await operatedCase('left');

// ─── API: the Post-Op list by stage and patient ───────────────────────────
const list = async params => (await api.get(`theatre/bookings?${new URLSearchParams({ scope: 'postop', patient_id: patient.id, ...params })}`)).bookings.map(b => b.id);
equal('under care by default', (await list({})).join(), String(current.id));
equal('discharged', (await list({ stage: 'discharged' })).join(), String(earlier.id));
equal('all: under care first', (await list({ stage: 'all' })).join(), `${current.id},${earlier.id}`);

await launch(9512);
await signIn();

// ─── Doctor's form: the post-op strip ─────────────────────────────────────
await evaluate(`showModule('ophthalmology')`);
await sleep(800);
await evaluate(`(async () => { OPH_FORM.patientId = ${patient.id}; await OPH_FORM.loadPostop({ id: ${patient.id}, reg_no: ${JSON.stringify(patient.reg_no)} }); })()`);
await waitUntil(`document.querySelectorAll('#oph-postop .cl-mode').length === 2`, 10000, 'post-op strip');
const strip = await evaluate(`document.getElementById('oph-postop').textContent`);
check('the strip shows the case under care', strip.includes('Under post-op care') && strip.includes('Open Post-Op'), strip);
check('and the earlier, discharged surgery', strip.includes('Earlier surgery') && strip.includes('discharged'), strip);
check('with the number of reviews', strip.includes('1 review'), strip);

// ─── Open Post-Op lands on the case, ready for a new review ───────────────
await evaluate(`[...document.querySelectorAll('#oph-postop button')].find(b => b.textContent.includes('Open Post-Op')).click()`);
await waitUntil(`!document.getElementById('module-theatre-postop').classList.contains('hidden') && !document.getElementById('th-postop-detail-view').classList.contains('hidden') && TH.current?.id === ${current.id}`, 15000, 'case opened');
await sleep(400);
check('New Post-Op Visit is offered', await evaluate(`!document.getElementById('th-postop-new').classList.contains('hidden')`));
await evaluate(`document.getElementById('th-postop-new').click()`);
await waitUntil(`!!document.getElementById('th-pop-recovery')`, 10000, 'review form');
check('a new review can be saved', await evaluate(`!!document.querySelector('#th-postop-panel .btn-primary')`));
await shot('postop-from-doctor', SHOTS);

// ─── Back to the list: every post-op case of the patient ──────────────────
await evaluate(`thPostopShowList()`);
await waitUntil(`document.querySelectorAll('#th-postop-tbody tr.th-postop-row').length === 2`, 15000, 'patient list');
equal('the search holds the file number', await evaluate(`document.getElementById('th-postop-search').value`), patient.reg_no);
equal('the list shows all post-op cases', await evaluate(`document.getElementById('th-postop-filter-stage').value`), 'all');
check('the discharged case says so', await evaluate(`[...document.querySelectorAll('#th-postop-tbody tr')].some(r => r.textContent.includes('Discharged'))`));

// ─── A discharged case opens read only ─────────────────────────────────────
await evaluate(`thSelectPostop(${earlier.id})`);
await waitUntil(`TH.current?.id === ${earlier.id} && !!document.getElementById('th-pop-recovery')`, 15000, 'discharged case');
await sleep(300);
check('no New Post-Op Visit', await evaluate(`document.getElementById('th-postop-new').classList.contains('hidden')`));
check('the review is read only', await evaluate(`document.getElementById('th-pop-recovery').disabled`));
const panel = await evaluate(`document.getElementById('th-postop-panel').textContent`);
check('it says discharged', panel.includes('Discharged from post-op care'), panel.slice(0, 200));
check('no Save or Discharge, addendum still possible', !panel.includes('Save review') && !panel.includes('Discharge\n') && panel.includes('Add addendum'));
await shot('postop-discharged', SHOTS);

// ─── Plain Post-Op still opens on the list ─────────────────────────────────
await evaluate(`showModule('theatre-postop')`);
await sleep(600);
check('opening Post-Op from the menu shows the list', await evaluate(`!document.getElementById('th-postop-list-view').classList.contains('hidden')`));

check('no script errors anywhere', pageErrors.length === 0, pageErrors.join(' / ').slice(0, 200));
await finish('post-op from the doctor browser', SHOTS);
