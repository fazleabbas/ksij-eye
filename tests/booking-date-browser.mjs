// On screen: each surgery and procedure row on the doctor's form has a Booking date (not before
// today), and it is sent with the consultation. The booking itself: theatre-billing-flow.mjs.
import { launch, signIn, evaluate, waitUntil, shot, check, finish, pageErrors } from './lib/browser.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
await launch(9521);
await signIn();
await evaluate(`showModule('ophthalmology')`);
await waitUntil(`!!CL_OPTIONS?.data?.surgery_items && !!document.getElementById('oph-proc-card')`, 15000, 'doctor screen');
const result = await evaluate(`(() => {
  OPH_FORM.mode = 'edit';
  OPH_FORM.orders.surgery = []; OPH_FORM.orders.procedures = [];
  OPH_FORM.addOrder('surgery'); OPH_FORM.addOrder('procedures');
  const surgeryDate = document.querySelector('#oph-surg input[data-field="surgery.0.booking_date"]');
  const procedureDate = document.querySelector('#oph-proc input[data-field="surgery.1.booking_date"]');
  surgeryDate.value = '2099-01-02'; surgeryDate.dispatchEvent(new Event('change'));
  const sent = OPH_FORM.collect(document.getElementById('oph-form')).surgery;
  return { surgery: !!surgeryDate, procedure: !!procedureDate, min: surgeryDate?.min, today: uiToday(),
           label: surgeryDate?.closest('.form-group')?.textContent.trim(), sent: sent.map(s => s.booking_date) };
})()`);
check('a surgery row has a Booking date', result.surgery && /Booking date/.test(result.label), result.label);
check('so does a procedure row', result.procedure);
check('no earlier than today', result.min === result.today, `${result.min} vs ${result.today}`);
check('the date is sent with the consultation', JSON.stringify(result.sent) === JSON.stringify(['2099-01-02', null]), JSON.stringify(result.sent));
await shot('booking-date-row', SHOTS);
check('no script errors', pageErrors.length === 0, pageErrors.join(' / ').slice(0, 200));
await finish('booking date browser', SHOTS);
