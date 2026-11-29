// UAT: authorised users (stores.stock.delete) may remove an item from the Store Inventory.
// The item is kept for the records that name it and can be restored. It may not be removed
// while it has stock or is on an open requisition, quotation, order or delivery.
import { signIn, get, post, check, equal, expectError, report, sql } from './lib/api.mjs';

await signIn();
const run = String(Date.now()).slice(-6);

const options = await get('stores/options');
const category = options.categories[0];
const unit = options.units[0];
const stores = options.departments.find(d => d.name === 'Stores');
let item = (await post('stores/stock', { name: `Test Removal ${run}`, category, unit })).item;
const fresh = async () => (item = (await get(`stores/stock/${item.id}`)).item);

check('the Storekeeper role holds the new permission', sql(`SELECT COUNT(*) FROM role_permissions rp
  JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
  WHERE r.code = 'storekeeper' AND p.code = 'stores.stock.delete'`) === '1');

// ─── Stock on the shelf blocks removal ────────────────────────────────────
await post(`stores/stock/${item.id}/adjust`, { change: 5, reason: 'adjusted', note: 'Opening count' });
await fresh();
await expectError('an item with stock cannot be removed',
  () => post(`stores/stock/${item.id}/remove`, { reason: 'No longer used', row_version: item.row_version }), 409, 'has_stock');
await post(`stores/stock/${item.id}/adjust`, { change: -5, reason: 'written_off', note: 'Damaged' });
await fresh();

// ─── An open requisition blocks removal ───────────────────────────────────
const req = (await post('stores/requisitions', {
  department_id: stores.id, priority: 'normal', submit: true, items: [{ item_id: item.id, quantity: 1 }],
})).requisition;
await expectError('an item on an open requisition cannot be removed',
  () => post(`stores/stock/${item.id}/remove`, { reason: 'No longer used', row_version: item.row_version }), 409, 'in_use');
await post(`stores/requisitions/${req.id}/decide`, { decision: 'rejected', reason: 'Not needed', items: [] });

// ─── Removal ──────────────────────────────────────────────────────────────
await expectError('a reason is required',
  () => post(`stores/stock/${item.id}/remove`, { reason: '', row_version: item.row_version }), 422);
await expectError('a stale copy is refused',
  () => post(`stores/stock/${item.id}/remove`, { reason: 'No longer used', row_version: item.row_version + 1 }), 409, 'stale');
const removed = (await post(`stores/stock/${item.id}/remove`, { reason: 'Added by mistake', row_version: item.row_version })).item;
equal('it is out of the inventory', removed.is_active, false);
equal('the reason is kept', removed.removed_reason, 'Added by mistake');
check('with who removed it', !!removed.removed_by);
check('and when', !!removed.removed_at);
check('the row is still in the database', sql(`SELECT COUNT(*) FROM store_items WHERE id = ${item.id}`) === '1');

const list = (await get(`stores/stock?search=${encodeURIComponent(`Test Removal ${run}`)}`)).items;
equal('it is not listed in the inventory', list.length, 0);
const removedList = (await get(`stores/stock?removed=1&search=${encodeURIComponent(`Test Removal ${run}`)}`)).items;
equal('it is listed under removed items', removedList.map(i => i.id), [item.id]);
check('it leaves the pick-lists', !(await get('stores/options')).items.some(i => i.id === item.id));
check('the past requisition still names it',
  (await get(`stores/requisitions/${req.id}`)).requisition.items.some(i => i.name === `Test Removal ${run}`));

await expectError('a removed item cannot be requested',
  () => post('stores/requisitions', { department_id: stores.id, priority: 'normal', submit: true, items: [{ item_id: item.id, quantity: 1 }] }), 422);
await expectError('stock cannot be added to a removed item',
  () => post(`stores/stock/${item.id}/adjust`, { change: 3, reason: 'adjusted', note: 'Found' }), 409, 'removed');
check('the removal is audited', sql(`SELECT COUNT(*) FROM audit_log WHERE action = 'store.item_removed'
  AND entity_id = '${item.code}'`) === '1');

// ─── Only stores.stock.delete may remove ──────────────────────────────────
const username = `rmnurse${run}`;
const password = `Store-Remove-${run}-x9`;
await post('users', {
  first_name: 'Test', last_name: 'rmnurse', phone: `25578${run}1`,
  department_id: Number(sql(`SELECT id FROM departments WHERE name = 'Triage'`)),
  role_ids: [Number(sql(`SELECT id FROM roles WHERE code = 'clinical'`))], designation_ids: [], username, password,
});
sql(`UPDATE users SET must_change_password = 0 WHERE username = '${username}'`);
await signIn(username, password);
await expectError('a user without the permission cannot restore',
  () => post(`stores/stock/${item.id}/restore`, { row_version: removed.row_version }), 403);
await signIn();

// ─── Restore ──────────────────────────────────────────────────────────────
const restored = (await post(`stores/stock/${item.id}/restore`, { row_version: removed.row_version })).item;
equal('restore puts it back', restored.is_active, true);
equal('and clears the removal note', restored.removed_reason, null);
equal('it is listed again', (await get(`stores/stock?search=${encodeURIComponent(`Test Removal ${run}`)}`)).items.length, 1);
await expectError('restoring an item already in the inventory is refused',
  () => post(`stores/stock/${item.id}/restore`, { row_version: restored.row_version }), 409, 'not_removed');

report('store item removal');
