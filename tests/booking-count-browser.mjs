// Booking count: how many patients are booked on a day, and each patient's fixed number for it.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
const me = await api.signIn();
const day = `20${40 + Number(run.slice(0, 2)) % 50}-0${1 + Number(run[2]) % 9}-1${run[3]}`;
const otherDay = day.replace(/-1(\d)$/, '-2$1');
api.sql(`UPDATE diagnostic_bookings SET day_date = NULL, day_no = NULL WHERE day_date IN ('${day}', '${otherDay}')`);
api.sql(`UPDATE theatre_bookings SET day_date = NULL, day_no = NULL WHERE day_date IN ('${day}', '${otherDay}')`);
const people = [];
for (let i = 0; i < 4; i++) people.push((await api.post('patients', {
  first_name: 'Count', last_name: `${'ABCD'[i]}${run}`, gender: 'male', date_of_birth: `198${i}-08-08`,
  phone: `2557${i}${run}1`, address: 'Dar es Salaam', kin_name: 'Asha', kin_relationship: 'Spouse', kin_phone: `2557${i}${run}2`,
})).patient);
const tests = (await api.get('diagnostics/options')).procedures.filter(p => !p.is_laser);
const book = async (p, n = 1, date = day) => (await api.post('diagnostics/bookings', {
  patient_id: p.id, referring_user_id: me.id, eye: 'right', timing: 'later', scheduled_date: date, scheduled_time: '08:00',
  procedures: tests.slice(0, n).map(t => ({ price_item_id: t.id })),
})).bookings;
const summary = async (kind, p, extra = '') => (await api.get(`${kind}/day?date=${day}&patient_id=${p.id}${extra}`)).day;

let s = await summary('diagnostics', people[0]);
equal('an empty day: none booked, next is 1', [s.booked, s.number], [0, 1]);
const a = await book(people[0], 2);
equal('two tests for one patient share a number', a.map(b => b.day_no), [1, 1]);
const [b] = await book(people[1]);
equal('the next patient is number 2', b.day_no, 2);
s = await summary('diagnostics', people[2]);
equal('two patients booked, next is 3', [s.booked, s.number, s.already_booked], [2, 3, false]);
s = await summary('diagnostics', people[0]);
equal('a booked patient keeps their number', [s.number, s.already_booked], [1, true]);
api.sql(`UPDATE diagnostic_bookings SET status = 'cancelled' WHERE id = ${b.id}`);
s = await summary('diagnostics', people[2]);
equal('a cancellation frees the place but not the number', [s.booked, s.number], [1, 3]);
const [c] = await book(people[2]);
equal('so the next one is 3', c.day_no, 3);
const edit = (booking, date) => api.put(`diagnostics/bookings/${booking.id}`, {
  referring_user_id: me.id, eye: 'left', timing: 'later', scheduled_date: date, scheduled_time: '09:00',
  row_version: Number(api.sql(`SELECT row_version FROM diagnostic_bookings WHERE id = ${booking.id}`)),
});
await edit(c, day);
equal('editing on the same day keeps the number', api.sql(`SELECT day_no FROM diagnostic_bookings WHERE id = ${c.id}`), '3');
await edit(c, otherDay);
equal('moving to another day gives a number there', api.sql(`SELECT CONCAT(day_date, '/', day_no) FROM diagnostic_bookings WHERE id = ${c.id}`), `${otherDay}/1`);
const both = await Promise.all([0, 1, 3].map(i => book(people[i], 1, otherDay)));
equal('bookings made together get different numbers', both.map(x => x[0].day_no).sort(), [2, 3, 4]);

const to = await api.get('theatre/options');
const operate = async p => (await api.post('theatre/bookings', {
  patient_id: p.id, surgery_item_id: to.surgeries.find(x => !/cataract/i.test(x.name)).id, surgeon_user_id: me.id, eye: 'right',
  timing: 'later', scheduled_date: day, scheduled_time: '08:00', procedures: [],
})).booking;
equal('theatre counts on its own', [(await operate(people[0])).day_no, (await operate(people[1])).day_no], [1, 2]);

await launch(9523);
await signIn();
await evaluate(`showModule('diag-booking')`);
await waitUntil(`document.querySelectorAll('#diag-book-tbody .day-no').length > 0`, 15000, 'numbers in the list');
await evaluate(`diagOpenNew()`);
await sleep(800);
await evaluate(`(() => { DIAG.patient = ${JSON.stringify({ id: people[3].id, full_name: 'x' })}; uiSetRadio('diag-timing', 'later'); document.getElementById('diag-sched-date').value = '${day}'; diagTimingChanged(); return true; })()`);
await waitUntil(`document.getElementById('diag-day-count').textContent.includes('number')`, 8000, 'count');
const text = await evaluate(`document.getElementById('diag-day-count').textContent`);
check('the form says how many and which number', /^1 patient booked on .*This patient will be number 3\.$/.test(text), text);
await evaluate(`document.getElementById('diag-day-count').scrollIntoView({ block: 'center' })`);
await shot('booking-count', SHOTS);
await evaluate(`(() => { closeModal('modal-diag-booking'); showModule('theatre-booking'); return true; })()`);
await waitUntil(`document.querySelectorAll('#th-book-tbody .day-no').length > 0`, 15000, 'numbers in the theatre list').catch(() => {});
check('theatre shows numbers', await evaluate(`document.querySelectorAll('#th-book-tbody .day-no').length > 0`));
await evaluate(`thOpenBooking()`);
await sleep(800);
await evaluate(`(() => { uiSetRadio('th-timing', 'later'); document.getElementById('th-sched-date').value = '${day}'; thTimingChanged(); return true; })()`);
await waitUntil(`document.getElementById('th-day-count').textContent.includes('number 3')`, 8000, 'theatre count');
await evaluate(`(() => { closeModal('modal-theatre-booking'); showModule('ophthalmology'); return true; })()`);
await waitUntil(`!!CL_OPTIONS?.data?.surgery_items`, 10000, 'doctor form');
await evaluate(`(() => { OPH_FORM.mode = 'edit'; OPH_FORM.orders.surgery = []; OPH_FORM.addOrder('surgery');
  const i = document.querySelector('#oph-surg input[type=date]'); i.value = '${day}'; i.dispatchEvent(new Event('change')); return true; })()`);
await waitUntil(`document.querySelector('#oph-surg .day-count').textContent.includes('2 patients booked')`, 8000, 'doctor count');
equal('no page errors', pageErrors, []);
await finish('booking count', SHOTS);
