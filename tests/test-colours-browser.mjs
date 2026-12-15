// Diagnostic tests have their own colour in the booking list, the booking form, and the report queue.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
const me = await api.signIn();
const { procedures } = await api.get('diagnostics/options');
const patient = (await api.post('patients', {
  first_name: 'Colour', last_name: `Test${run}`, gender: 'male', date_of_birth: '1988-08-08',
  phone: `25579${run}1`, address: 'Dar es Salaam', kin_name: 'Asha', kin_relationship: 'Spouse', kin_phone: `25579${run}2`,
})).patient;
const { bookings } = await api.post('diagnostics/bookings', {
  patient_id: patient.id, referring_user_id: me.id, eye: 'right', timing: 'now',
  procedures: procedures.filter(p => !p.is_laser).map(p => ({ price_item_id: p.id })),
});
await api.payDiagnostic(bookings[0].id);   // the report queue lists paid tests only
await launch(9516);
await signIn();
await evaluate(`showModule('diag-booking')`);
await waitUntil(`[...document.querySelectorAll('#diag-book-tbody tr')].some(r => r.textContent.includes('Test${run}'))`, 15000, 'bookings');
const colour = p => evaluate(`diagColour(${JSON.stringify(p)})`);
const named = n => procedures.find(p => p.name.includes(n));
equal('OCT is green', await colour(named('OCT')), '#15803D');
for (const p of procedures.filter(p => /laser/i.test(p.name))) equal(`${p.name} is dark blue`, await colour(p), '#1E3A8A');
const others = procedures.filter(p => !/laser/i.test(p.name));
const colours = await Promise.all(others.map(colour));
check('every other test has its own colour', new Set(colours).size === others.length && !colours.includes('#1E3A8A'), colours.join());
equal('a new test keeps one colour', await colour({ id: 99, name: 'Topography' }), await colour({ id: 99, name: 'Topography' }));
check('the list shows colours', await evaluate(`document.querySelectorAll('#diag-book-tbody .diag-test-badge').length >= ${others.length}`));
await shot('test-colours', SHOTS);
await evaluate(`diagOpenNew()`);
await sleep(600);
equal('the form colours every test', await evaluate(`document.querySelectorAll('#modal-diag-booking .diag-test-badge').length`), procedures.length);
await shot('test-colours-form', SHOTS);
await evaluate(`(() => { closeModal('modal-diag-booking'); showModule('diag-report'); return true; })()`);
await waitUntil(`document.querySelectorAll('#diag-report-queue-body .diag-test-badge').length > 0`, 10000, 'queue colours');
await shot('test-colours-queue', SHOTS);
equal('no page errors', pageErrors, []);
await finish('test colours', SHOTS);
