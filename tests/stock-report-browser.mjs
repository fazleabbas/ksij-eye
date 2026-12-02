// The Stock Report on screen. Run after stock-report.mjs.
import { launch, signIn, evaluate, waitUntil, shot, check, finish, pageErrors } from './lib/browser.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
await launch(9467);
await signIn();
await evaluate(`showModule('report-terminal')`);
await waitUntil(`RP.report`, 15000, 'reports');
await evaluate(`(() => { document.getElementById('rp-type').value = 'stock'; rpTypeChanged(); return true; })()`);
await waitUntil(`RP.report?.type === 'stock'`, 15000, 'stock report');
check('no dates to choose', await evaluate(`document.getElementById('rp-from').style.display === 'none'`));
check('four columns', await evaluate(`document.querySelectorAll('#rp-head th').length === 4`));
check('one line per row', await evaluate(`document.querySelectorAll('#rp-body tr').length === RP.report.rows.length`));
check('it says when', await evaluate(`document.getElementById('rp-period').textContent.startsWith('As at')`));
await shot('stock-report', SHOTS);
await evaluate(`(() => { document.getElementById('rp-type').value = 'stores'; rpTypeChanged(); return true; })()`);
await waitUntil(`RP.report?.type === 'stores'`, 15000, 'stores report');
check('other reports keep their dates', await evaluate(`document.getElementById('rp-from').style.display === ''`));
check('no script errors', pageErrors.length === 0, pageErrors.join(' / ').slice(0, 200));
await finish('stock report browser', SHOTS);
