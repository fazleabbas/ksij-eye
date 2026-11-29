// UAT: the Store Manager may change a requisition a department has already sent to the store,
// before it is approved or refused. Changing someone else's needs a reason, which the
// department sees; what changed is written to the audit log.
import { signIn, get, post, put, check, equal, expectError, report, sql } from './lib/api.mjs';

await signIn();
const run = String(Date.now()).slice(-6);

// Two store items with stock, a nurse who raises the request and a storekeeper who changes it.
const options = await get('stores/options');
const category = options.categories[0];
const unit = options.units[0];
const gauze = (await post('stores/stock', { name: `Test Gauze ${run}`, category, unit })).item;
const gloves = (await post('stores/stock', { name: `Test Gloves ${run}`, category, unit })).item;
const syringes = (await post('stores/stock', { name: `Test Syringes ${run}`, category, unit })).item;
for (const item of [gauze, gloves, syringes]) {
  await post(`stores/stock/${item.id}/adjust`, { change: 50, reason: 'adjusted', note: 'Opening count' });
}

async function makeUser(prefix, roleCode, department, phoneEnd) {
  const username = `${prefix}${run}`;
  const password = `Store-Edit-${run}-x9`;
  await post('users', {
    first_name: 'Test', last_name: prefix, phone: `25577${run}${phoneEnd}`,
    department_id: Number(sql(`SELECT id FROM departments WHERE name = '${department}'`)),
    role_ids: [Number(sql(`SELECT id FROM roles WHERE code = '${roleCode}'`))], designation_ids: [],
    username, password,
  });
  sql(`UPDATE users SET must_change_password = 0 WHERE username = '${username}'`);
  return [username, password];
}
const nurse = await makeUser('rqnurse', 'clinical', 'Triage', '1');
const keeper = await makeUser('rqkeeper', 'storekeeper', 'Stores', '2');

await signIn(...nurse);
const triage = (await get('stores/requisition-options')).departments.find(d => d.name === 'Triage');
const sent = (await post('stores/requisitions', {
  department_id: triage.id, priority: 'normal', submit: true, remarks: 'For the week',
  items: [{ item_id: gauze.id, quantity: 10 }, { item_id: gloves.id, quantity: 4 }],
})).requisition;
equal('the nurse sends a requisition to the store', sent.status, 'submitted');
equal('it records who raised it', sent.created_by_id > 0, true);

// ─── The storekeeper changes it ───────────────────────────────────────────
await signIn(...keeper);
const body = {
  department_id: triage.id, priority: 'urgent', remarks: 'For the week',
  items: [{ item_id: gauze.id, quantity: 6 }, { item_id: syringes.id, quantity: 20 }],
  row_version: sent.row_version,
};
await expectError('changing someone else\'s requisition needs a reason',
  () => put(`stores/requisitions/${sent.id}`, body), 422);
const changed = (await put(`stores/requisitions/${sent.id}`, {
  ...body, edit_reason: 'Gloves are out; syringes added as agreed by phone',
})).requisition;
equal('it is still waiting at the store', changed.status, 'submitted');
equal('the new priority is kept', changed.priority, 'urgent');
equal('the lines are the new ones',
  changed.items.map(i => [i.name, i.qty_requested]).sort(),
  [[`Test Gauze ${run}`, 6], [`Test Syringes ${run}`, 20]]);
equal('the reason is kept', changed.store_edit_reason, 'Gloves are out; syringes added as agreed by phone');
equal('with who changed it', changed.store_edited_by, `Test rqkeeper`);
check('and when', !!changed.store_edited_at);
check('the response does not leak the audit lines', !('changes' in changed));

const audit = sql(`SELECT summary FROM audit_log WHERE action = 'requisition.store_edited'
  AND entity_id = '${sent.requisition_no}' ORDER BY id DESC LIMIT 1`);
check('the change is audited', audit.includes(sent.requisition_no), audit);
// Compared inside the database: the Windows mysql client mangles the arrow on its way out.
const arrow = "_utf8mb4 0xE28692";
const auditHas = text => sql(`SELECT COUNT(*) FROM audit_log WHERE action = 'requisition.store_edited'
  AND entity_id = '${sent.requisition_no}' AND summary LIKE CONCAT('%', ${text}, '%')`) === '1';
check('line by line', auditHas(`'10 ', ${arrow}, ' 6'`) && audit.includes('added') && audit.includes('removed'), audit);
check('with the priority change', auditHas(`'priority normal ', ${arrow}, ' urgent'`), audit);

await expectError('a stale copy is refused',
  () => put(`stores/requisitions/${sent.id}`, { ...body, edit_reason: 'again' }), 409);

// ─── The department sees it ───────────────────────────────────────────────
await signIn(...nurse);
const seen = (await get(`stores/requisitions/${sent.id}`)).requisition;
equal('the nurse sees the store\'s note', seen.store_edit_reason, changed.store_edit_reason);
equal('and the changed quantities', seen.items.find(i => i.name === `Test Gauze ${run}`)?.qty_requested, 6);

// ─── Once decided it can no longer be changed ─────────────────────────────
await signIn(...keeper);
await post(`stores/requisitions/${sent.id}/decide`, {
  decision: 'approved', items: changed.items.map(i => ({ item_id: i.id, qty_approved: i.qty_requested })),
});
const approved = (await get(`stores/requisitions/${sent.id}`)).requisition;
await expectError('an approved requisition cannot be changed',
  () => put(`stores/requisitions/${sent.id}`, { ...body, edit_reason: 'late', row_version: approved.row_version }), 409);

// ─── The store changing its own requisition needs no reason ───────────────
const stores = options.departments.find(d => d.name === 'Stores');
const own = (await post('stores/requisitions', {
  department_id: stores.id, priority: 'normal', submit: true, items: [{ item_id: gauze.id, quantity: 2 }],
})).requisition;
const ownChanged = (await put(`stores/requisitions/${own.id}`, {
  department_id: stores.id, priority: 'normal', items: [{ item_id: gauze.id, quantity: 3 }], row_version: own.row_version,
})).requisition;
equal('the store may change its own without a reason', ownChanged.items[0].qty_requested, 3);
equal('and no store note is shown', ownChanged.store_edit_reason, null);

await signIn();
report('requisition store edit');
