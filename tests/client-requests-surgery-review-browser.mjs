// Client requests, 29 December 2026, step 3, on screen: the review date offered after surgery (Post-Op and
// the doctor's Follow-Up box), "Free Consultation" at Reception and the setting.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
const admin = await api.signIn();
const cataract = Number(api.sql("SELECT id FROM price_items WHERE code = 'SURG-CATARACT-MSICS'"));
const day = ahead => api.sql(`SELECT DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+03:00')) + INTERVAL ${ahead} DAY`);
const patient = (await api.post('patients', {
  first_name: 'Screen', last_name: `Review${run}`, gender: 'male', date_of_birth: '1950-01-01', phone: `25570${run}1`,
  address: 'Mbezi, Dar es Salaam', kin_name: 'Aisha', kin_relationship: 'Spouse', kin_phone: `25570${run}2`,
})).patient;
const booking = (await api.post('theatre/bookings', {
  patient_id: patient.id, surgery_item_id: cataract, surgeon_user_id: admin.id, eye: 'right', timing: 'now', procedures: [], biometry: { axial_length: '23.4' },
})).booking;
// Operated yesterday.
api.sql(`INSERT INTO theatre_operations (booking_id, patient_id, status, anaesthesia_type, started_at, ended_at, completed_as_planned, completed_at, created_by)
         VALUES (${booking.id}, ${patient.id}, 'completed', 'local', '${day(-1)} 08:00:00', '${day(-1)} 09:00:00', 1, UTC_TIMESTAMP(3), ${admin.id})`);
api.sql(`UPDATE theatre_bookings SET status = 'post_op' WHERE id = ${booking.id}`);
const value = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);

await launch(9549);
await signIn();

// ─── Post-Op: next review ─────────────────────────────────────────────────
await evaluate(`showModule('theatre-postop')`);
await sleep(800);
await evaluate(`thSelectPostop(${booking.id})`);
await waitUntil(`!document.getElementById('th-postop-detail-view').classList.contains('hidden')`, 15000, 'post-op case');
await evaluate(`thNewPostopVisit()`);
await waitUntil(`!!document.getElementById('th-pop-followup')`, 15000, 'review form');
equal('the next review is 14 days after the surgery', await value('#th-pop-followup'), day(13));
await evaluate(`document.getElementById('th-pop-followup').scrollIntoView({ block: 'center' })`);
await shot('surgery-review-postop', SHOTS);
await api.put(`theatre/bookings/${booking.id}/postop`, { visit_date: day(0), recovery_notes: 'Well', follow_up_date: day(13), medicines: [], complete: true, row_version: 0 });

// ─── Reception books it ───────────────────────────────────────────────────
await evaluate(`showModule('manage-patient')`);
await sleep(600);
await evaluate(`ptSwitchTab('followups')`);
await evaluate(`(() => { document.getElementById('pt-fu-search').value = '${patient.reg_no}'; ptFollowUpFilterChanged(); })()`);
await waitUntil(`PAT_UI.followUps?.length === 1 && PAT_UI.followUps[0].patient.id === ${patient.id}`, 15000, 'the follow-up');
await evaluate(`ptBookFollowUp(PAT_UI.followUps[0].id)`);
await waitUntil(`document.getElementById('modal-new-visit').classList.contains('open')`, 10000, 'the visit window');
equal('it is booked as a Surgery Follow-Up', await evaluate(`uiRadioValue('nv-sub-type')`), 'surgery_follow_up');
await evaluate(`document.querySelector('input[name="nv-destination"][value="doctor_room"]').click()`);
await waitUntil(`/Free Consultation/.test(document.getElementById('nv-fee').innerText)`, 10000, 'the fee');
const fee = await evaluate(`document.getElementById('nv-fee').innerText`);
check('the fee says Free Consultation and why', fee.includes(`within 14 days of surgery ${booking.booking_no}`), fee);
await evaluate(`document.getElementById('nv-fee').scrollIntoView({ block: 'center' })`);
await shot('surgery-review-reception', SHOTS);
await evaluate(`closeModal('modal-new-visit')`);

// ─── The doctor's Follow-Up box ───────────────────────────────────────────
const visit = (await api.post('visits', { patient_id: patient.id, visit_type: 'follow_up', sub_type: 'surgery_follow_up', destination: 'doctor_room', room: 'Room 1' })).visit;
equal('straight to the doctor', visit.status, 'waiting_doctor');
await evaluate(`showModule('ophthalmology')`);
await waitUntil(`!!CL_STAGES.ophthalmology && !!CL_OPTIONS.data`, 15000, 'ophthalmology');
await sleep(800);
await api.post(`ophthalmology/visits/${visit.id}/claim`, {});
await evaluate(`CL_STAGES.ophthalmology.select(${visit.id}, true)`);
await waitUntil(`CL_STAGES.ophthalmology.state.ws?.visit.id === ${visit.id}`, 15000, 'the consultation');
equal('no date until a follow-up is wanted', await value('#oph-form [data-field="follow_up.due_date"]'), '');
await evaluate(`document.querySelector('#oph-form [data-field="follow_up.required"]').click()`);
check('the doctor has reasons to choose from', await evaluate(`document.querySelectorAll('#oph-form [data-field="follow_up.reason"] option').length > 1`));
equal('ticking it offers day 14 and the reason', [await value('#oph-form [data-field="follow_up.due_date"]'), await value('#oph-form [data-field="follow_up.reason"]')], [day(13), 'Post-Operative Review']);
check('with the last free day', /Operated .* free until/.test(await evaluate(`document.getElementById('oph-fu-surgery').innerText`)));
await evaluate(`document.getElementById('oph-fu-surgery').scrollIntoView({ block: 'center' })`);
await shot('surgery-review-doctor', SHOTS);
await evaluate(`CL_STAGES.ophthalmology.state.dirty = false`);

// ─── Settings ─────────────────────────────────────────────────────────────
await evaluate(`showModule('settings-users')`);
await sleep(500);
await evaluate(`switchSettingsTab('security')`);
await waitUntil(`document.getElementById('su-panel-security').innerText.includes('Follow-up period after surgery')`, 10000, 'the setting');
await evaluate(`document.querySelector('#su-panel-security').scrollIntoView({ block: 'end' })`);
check('the administrator finds it in Settings', true);
await shot('surgery-review-settings', SHOTS);

equal('no script errors', pageErrors, []);
await finish('client requests surgery review browser', SHOTS);
