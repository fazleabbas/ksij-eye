// Removing an item from the Store Inventory, and restoring it, on screen.
import { launch, signIn, evaluate, waitUntil, shot, check, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);

await api.signIn();
const options = await api.get('stores/options');
const name = `Browser Removal ${run}`;
const item = (await api.post('stores/stock', { name, category: options.categories[0], unit: options.units[0] })).item;

async function makeUser(prefix, roleCode, phoneEnd) {
  const username = `${prefix}${run}`;
  const password = `Store-Remove-${run}-x9`;
  await api.post('users', {
    first_name: 'Browser', last_name: prefix, phone: `25579${run}${phoneEnd}`,
    department_id: Number(api.sql(`SELECT id FROM departments WHERE name = 'Stores'`)),
    role_ids: [Number(api.sql(`SELECT id FROM roles WHERE code = '${roleCode}'`))], designation_ids: [],
    username, password,
  });
  api.sql(`UPDATE users SET must_change_password = 0 WHERE username = '${username}'`);
  return [username, password];
}
const keeper = await makeUser('brkeeper', 'storekeeper', '1');

await launch(9562);
await signIn(...keeper);
await evaluate(`showModule('stores-stock')`);
// The screen's own first load must be over before searching, or it redraws the table mid-check.
await waitUntil(`!!document.querySelector('#st-stock-tbody button')`, 12000, 'first stock load');
await evaluate(`(() => { document.getElementById('st-stock-search').value = ${JSON.stringify(name)}; stLoadStock(); return true; })()`);
await waitUntil(`ST.stock.length === 1 && ST.stock[0].id === ${item.id} && !!document.querySelector('#st-stock-tbody button')`, 12000, 'stock list');
check('the row has a Remove button', await evaluate(`!!document.querySelector('#st-stock-tbody button[onclick="stOpenRemoveItem(${item.id})"]')`));
check('the Edit window no longer has an In use box', await evaluate(`!document.getElementById('st-item-active')`));

await evaluate(`stOpenRemoveItem(${item.id})`);
await waitUntil(`document.getElementById('modal-store-remove').classList.contains('open')`, 8000, 'remove window');
await evaluate(`stConfirmRemoveItem(document.querySelector('#modal-store-remove .btn-danger'))`);
await waitUntil(`document.querySelector('#modal-store-remove [data-field="reason"].has-error, #modal-store-remove [data-field="reason"] .field-error') !== null`,
  8000, 'reason error');
check('a reason is asked for', true);
await evaluate(`(() => { document.getElementById('st-remove-reason').value = 'Added by mistake'; return true; })()`);
await shot('store-item-remove', SHOTS);
await evaluate(`stConfirmRemoveItem(document.querySelector('#modal-store-remove .btn-danger'))`);
await waitUntil(`!document.getElementById('modal-store-remove').classList.contains('open') && ST.stock.length === 0`, 10000, 'removed');
check('it leaves the inventory list', true);

await evaluate(`(() => { document.getElementById('st-stock-filter-removed').value = '1'; stLoadStock(); return true; })()`);
await waitUntil(`ST.stock.length === 1 && !ST.stock[0].is_active`, 10000, 'removed list');
check('Removed items shows who and why', await evaluate(
  `document.getElementById('st-stock-tbody').textContent.includes('Removed by Browser brkeeper') && document.getElementById('st-stock-tbody').textContent.includes('Added by mistake')`));
await shot('store-item-removed-list', SHOTS);
await evaluate(`stRestoreItem(${item.id}, document.querySelector('#st-stock-tbody button[onclick^="stRestoreItem"]'))`);
await waitUntil(`ST.stock.length === 0`, 10000, 'restored');
check('Restore puts it back', api.sql(`SELECT is_active FROM store_items WHERE id = ${item.id}`) === '1');

check('no script errors anywhere', pageErrors.length === 0, pageErrors.join(' / ').slice(0, 200));
await finish('store item removal browser', SHOTS);
