// The Doctors' Queues report on screen. Run after doctors-report.mjs.
import { launch, signIn, evaluate, waitUntil, shot, check, finish, pageErrors } from './lib/browser.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
await launch(9468);
await signIn();
await evaluate(`showModule('report-terminal')`);
await waitUntil(`RP.report`, 15000, 'reports');
check('the report is in the list', await evaluate(`[...document.getElementById('rp-type').options].some(o => o.value === 'doctors')`));
await evaluate(`(() => { document.getElementById('rp-type').value = 'doctors'; rpTypeChanged(); return true; })()`);
await waitUntil(`RP.report?.type === 'doctors'`, 15000, 'doctors report');
check('five summary figures (doctors and Optometry waiting apart)', await evaluate(`document.querySelectorAll('#rp-kpis .stat-card').length === 5`));
check('the room and being-seen tables', await evaluate(`document.querySelectorAll('#rp-summary .card').length === 2`));
check('one line per doctor, plus the total', await evaluate(`document.querySelectorAll('#rp-body tr').length === RP.report.rows.length`));
check('both dates shown', await evaluate(`document.getElementById('rp-from').style.display === ''`));
await shot('doctors-report', SHOTS);
check('no script errors', pageErrors.length === 0, pageErrors.join(' / ').slice(0, 200));
await finish('doctors report browser', SHOTS);
