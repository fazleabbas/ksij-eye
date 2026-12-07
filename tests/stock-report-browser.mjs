// The Stock Report on screen. Run after stock-report.mjs.
import { launch, signIn, evaluate, waitUntil, shot, check, finish, pageErrors } from './lib/browser.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
await launch(9467);
await signIn();
await evaluate(`showModule('report-terminal')`);
await waitUntil(`RP.report`, 15000, 'reports');
await evaluate(`(() => { document.getElementById('rp-type').value = 'stock'; rpTypeChanged(); return true; })()`);
await waitUntil(`RP.report?.type === 'stock'`, 15000, 'stock report');
check('no From date', await evaluate(`document.getElementById('rp-from').style.display === 'none'`));
check('one As at date, today', await evaluate(`document.getElementById('rp-to').style.display === '' && document.getElementById('rp-to').value === RP.options.today`));
check('four columns', await evaluate(`document.querySelectorAll('#rp-head th').length === 4`));
check('one line per row', await evaluate(`document.querySelectorAll('#rp-body tr').length === RP.report.rows.length`));
check('it says when', await evaluate(`document.getElementById('rp-period').textContent.startsWith('As at')`));
await shot('stock-report', SHOTS);
await evaluate(`(() => { document.getElementById('rp-to').value = '2026-11-01'; rpLoad(); return true; })()`);
await waitUntil(`RP.report?.to === '2026-11-01'`, 15000, 'stock as at an earlier day');
check('an earlier day says so', await evaluate(`document.getElementById('rp-period').textContent === 'As at the end of 2026-11-01'`));
await shot('stock-report-as-at', SHOTS);
await evaluate(`(() => { document.getElementById('rp-type').value = 'stores'; rpTypeChanged(); return true; })()`);
await waitUntil(`RP.report?.type === 'stores'`, 15000, 'stores report');
check('other reports keep their dates', await evaluate(`document.getElementById('rp-from').style.display === ''`));
check('no script errors', pageErrors.length === 0, pageErrors.join(' / ').slice(0, 200));
await finish('stock report browser', SHOTS);
