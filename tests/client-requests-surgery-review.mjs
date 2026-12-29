// Client requests, 29 December 2026, step 3: after surgery every review inside the follow-up period
// (14 days, changeable in Settings) is a Free Consultation; fast track and tests are still charged.
import { signIn, get, post, put, check, equal, expectError, report, sql } from './lib/api.mjs';

const admin = await signIn();
const run = String(Date.now()).slice(-6);
const day = back => sql(`SELECT DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+03:00')) - INTERVAL ${back} DAY`);
const patient = (await post('patients', {
  first_name: 'Review', last_name: `Surgery${run}`, gender: 'female', date_of_birth: '1958-03-03', phone: `25573${run}1`,
  address: 'Kariakoo, Dar es Salaam', kin_name: 'Juma', kin_relationship: 'Spouse', kin_phone: `25573${run}2`,
})).patient;
const TYPES = [['consultation', 'normal'], ['follow_up', 'doctor_follow_up'], ['follow_up', 'surgery_follow_up']];
const quote = async ([visit_type, sub_type], extra = {}) => (await get('visits/quote?' + new URLSearchParams({
  patient_id: patient.id, visit_type, sub_type, destination: 'triage', ...extra }))).quote;
const allExempt = async () => { const out = []; for (const t of TYPES) out.push((await quote(t)).exempt); return out; };
const visitFor = async ([visit_type, sub_type], extra = {}) => (await post('visits', {
  patient_id: patient.id, visit_type, sub_type, destination: 'triage', confirm_open_visit: true, ...extra })).visit;

// ─── The operation, through the theatre screens ───────────────────────────
equal('the period is 14 days by default', sql("SELECT setting_value FROM settings WHERE setting_key = 'visits.surgery_follow_up_days'"), '14');
equal('the theatre screens are told', (await get('theatre/options')).surgery_follow_up_days, 14);
const surgery = (await get('clinical/options')).surgery_items.find(i => i.category === 'surgery' && !/cataract/i.test(i.name));
const booking = (await post('theatre/bookings', { patient_id: patient.id, surgery_item_id: surgery.id, surgeon_user_id: admin.id, eye: 'left', timing: 'now', procedures: [] })).booking;
await put(`theatre/bookings/${booking.id}/preop`, { anaesthesia_type: 'local', consent_given: true, clear: true,
  checks: { identity: true, procedure: true, site_marked: true, consent_signed: true, allergies: true } });
await post(`theatre/bookings/${booking.id}/defer`, { reason: 'Emergency' });
equal('booked and cleared but not operated: charged', await allExempt(), [false, false, false]);
const iso = minutes => new Date(Date.now() - minutes * 60000).toISOString().slice(0, 16);
const operation = { anaesthesia_type: 'local', started_at: iso(3), ended_at: iso(1), completed_as_planned: true,
  surgical_notes: 'Done', complications: 'None', team: [{ user_id: admin.id, role: 'surgeon' }] };
const draft = await put(`theatre/bookings/${booking.id}/operation`, { ...operation, complete: false });
equal('an operation still being written: charged', await allExempt(), [false, false, false]);
const version = Number(sql(`SELECT row_version FROM theatre_operations WHERE booking_id = ${booking.id}`));
await put(`theatre/bookings/${booking.id}/operation`, { ...operation, complete: true, row_version: version });
equal('operated: free whichever visit type is picked', await allExempt(), [true, true, true]);
const q = await quote(TYPES[2]);
equal('it is called a Free Consultation, with the surgery', q.exemption_reason, `Free Consultation: within 14 days of surgery ${booking.booking_no}`);
equal('fast track is still charged', [(await quote(['consultation', 'fast_track'])).exempt, (await quote(TYPES[2], { fast_track: 1 })).exempt], [false, false]);

// ─── The days are counted from the operation ──────────────────────────────
const operatedBack = days => sql(`UPDATE theatre_operations SET started_at = '${day(days)} 08:00:00', ended_at = '${day(days)} 09:00:00' WHERE booking_id = ${booking.id}`);
operatedBack(9);
const review = await visitFor(TYPES[2]);
equal('a review goes straight to the queue', review.status, 'waiting_triage');
equal('nothing to pay', sql(`SELECT CONCAT(status, ' ', net_amount) FROM bills WHERE visit_id = ${review.id} AND bill_type = 'consultation'`), 'exempted 0.00');
operatedBack(14);
equal('day 14 is free', await allExempt(), [true, true, true]);
const second = await visitFor(TYPES[1]);
equal('so is every further review', second.status, 'waiting_triage');
const seen = (await get(`triage/visits/${second.id}`)).visit.surgery_follow_up;
equal('the clinical screens know the surgery and the last free day', [seen.booking_no, seen.operated_on, seen.until], [booking.booking_no, day(14), day(0)]);
sql(`UPDATE theatre_bookings SET status = 'discharged' WHERE id = ${booking.id}`);
equal('discharge from post-op care does not end it', await allExempt(), [true, true, true]);
operatedBack(15);
equal('day 15 is charged; the free reviews do not extend it', await allExempt(), [false, false, false]);
check('and the clinical screens no longer show it', (await get(`triage/visits/${second.id}`)).visit.surgery_follow_up === null);

// Late evening UTC is already the next day in Dar es Salaam.
sql(`UPDATE theatre_operations SET started_at = '${day(15)} 21:30:00', ended_at = '${day(15)} 22:00:00' WHERE booking_id = ${booking.id}`);
equal('the date is the hospital\'s, not UTC', await allExempt(), [true, true, true]);

// ─── Tests are still charged ──────────────────────────────────────────────
operatedBack(5);
const test = (await get('visits/options')).investigations[0];
const tested = await visitFor(TYPES[2], { destination: 'investigation', investigation_item_id: test.id, investigation_eye: 'both', referring_doctor_id: admin.id, investigation_reason: 'Check' });
equal('a test at a free review has its own bill to pay',
  sql(`SELECT GROUP_CONCAT(CONCAT(bill_type, ':', status) ORDER BY bill_type) FROM bills WHERE patient_id = ${patient.id} AND created_at >= (SELECT created_at FROM visits WHERE id = ${tested.id})`),
  'consultation:exempted,investigation:pending');

// ─── The administrator can change the period ──────────────────────────────
const setting = (await get('settings')).settings.find(s => s.key === 'visits.surgery_follow_up_days');
equal('it is on the Settings page', [setting?.value, setting?.min, setting?.max], [14, 0, 90]);
const set = days => put('settings', { values: { 'visits.surgery_follow_up_days': days } });
await expectError('a senseless period is refused', () => set(400), 422);
try {
  await set(4);
  equal('4 days: a review on day 5 is charged', await allExempt(), [false, false, false]);
  await set(0);
  operatedBack(0);
  equal('0 switches it off', await allExempt(), [false, false, false]);
} finally {
  sql("UPDATE settings SET setting_value = '14' WHERE setting_key = 'visits.surgery_follow_up_days'");
}
report('client requests surgery review');
