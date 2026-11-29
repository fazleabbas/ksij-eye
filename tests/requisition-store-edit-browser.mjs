// The Store Manager changes a requisition already sent to the store, on screen.
import { launch, signIn, evaluate, waitUntil, shot, check, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);

// A nurse's requisition waiting at the store, and a storekeeper to change it.
await api.signIn();
const options = await api.get('stores/options');
const gauze = (await api.post('stores/stock', { name: `Browser Gauze ${run}`, category: options.categories[0], unit: options.units[0] })).item;
const tape = (await api.post('stores/stock', { name: `Browser Tape ${run}`, category: options.categories[0], unit: options.units[0] })).item;
await api.post(`stores/stock/${gauze.id}/adjust`, { change: 30, reason: 'adjusted', note: 'Opening count' });
await api.post(`stores/stock/${tape.id}/adjust`, { change: 30, reason: 'adjusted', note: 'Opening count' });
async function makeUser(prefix, roleCode, department, phoneEnd) {
  const username = `${prefix}${run}`;
  const password = `Store-Edit-${run}-x9`;
  await api.post('users', {
    first_name: 'Browser', last_name: prefix, phone: `25578${run}${phoneEnd}`,
    department_id: Number(api.sql(`SELECT id FROM departments WHERE name = '${department}'`)),
    role_ids: [Number(api.sql(`SELECT id FROM roles WHERE code = '${roleCode}'`))], designation_ids: [],
    username, password,
  });
  api.sql(`UPDATE users SET must_change_password = 0 WHERE username = '${username}'`);
  return [username, password];
}
const nurse = await makeUser('bqnurse', 'clinical', 'Triage', '1');
const keeper = await makeUser('bqkeeper', 'storekeeper', 'Stores', '2');
await api.signIn(...nurse);
const triage = (await api.get('stores/requisition-options')).departments.find(d => d.name === 'Triage');
const sent = (await api.post('stores/requisitions', {
  department_id: triage.id, priority: 'normal', submit: true, items: [{ item_id: gauze.id, quantity: 8 }],
})).requisition;

await launch(9561);
await signIn(...keeper);

// ─── Requests to the store: an Edit button on a waiting requisition ───────
await evaluate(`showModule('stores-requisition-requests')`);
await waitUntil(`ST.requests.some(r => r.id === ${sent.id})`, 12000, 'requests list');
check('a waiting requisition has an Edit button', await evaluate(
  `!!document.querySelector('#st-req-tbody button[onclick="stEditRequisition(${sent.id}, \\'stores-requisition-requests\\')"]')`));
await evaluate(`stOpenRequisition(${sent.id})`);
await waitUntil(`document.getElementById('modal-store-requisition').classList.contains('open')`, 8000, 'requisition window');
check('and so does the decision window', await evaluate(
  `[...document.querySelectorAll('#st-reqd-footer button')].some(b => b.textContent.trim() === 'Edit')`));

// ─── The form opens in "change" mode ──────────────────────────────────────
await evaluate(`stEditRequisition(${sent.id}, 'stores-requisition-requests')`);
await waitUntil(`ST.editing?.id === ${sent.id} && !document.getElementById('module-stores-requisition-form').classList.contains('hidden')
  && document.getElementById('st-req-items').querySelectorAll('tr input').length > 0`, 10000, 'form in change mode');
check('the decision window closed', await evaluate(`!document.getElementById('modal-store-requisition').classList.contains('open')`));
check('the page says Change Requisition', await evaluate(`document.getElementById('st-req-page-title').textContent === 'Change Requisition'`));
check('there is no Save draft', await evaluate(`document.getElementById('st-req-save-draft').classList.contains('hidden')`));
check('the button says Save changes', await evaluate(`document.getElementById('st-req-send').textContent === 'Save changes'`));
check('the reason box is shown', await evaluate(`!document.getElementById('st-req-edit-reason-group').classList.contains('hidden')`));

await evaluate(`(() => { stReqSetItem(${gauze.id}, 'quantity', 5); stReqAddItem(${tape.id}); stRenderRequisitionItems(); return true; })()`);
await evaluate(`stSaveRequisition(document.getElementById('st-req-send'), true)`);
await waitUntil(`document.querySelector('#module-stores-requisition-form [data-field="edit_reason"].has-error, #module-stores-requisition-form [data-field="edit_reason"] .field-error') !== null
  || document.getElementById('st-req-edit-reason-group').textContent.includes('Say why')`, 5000, 'reason error');
check('saving without a reason is stopped', await evaluate(`ST.editing?.id === ${sent.id}`));
await shot('requisition-store-edit-form', SHOTS);

await evaluate(`document.getElementById('st-req-edit-reason').value = 'Only 5 gauze left; tape added'`);
await evaluate(`stSaveRequisition(document.getElementById('st-req-send'), true)`);
await waitUntil(`ST.editing === null && !document.getElementById('module-stores-requisition-requests').classList.contains('hidden')`,
  10000, 'back on the requests list');
check('after saving it goes back to Requests to the store', true);

const saved = (await api.get(`stores/requisitions/${sent.id}`)).requisition;
check('the change is saved', saved.items.length === 2 && saved.items.find(i => i.item_id === gauze.id)?.qty_requested === 5,
  JSON.stringify(saved.items.map(i => [i.name, i.qty_requested])));
check('still waiting for a decision', saved.status === 'submitted');

// ─── The note shows on the requisition ────────────────────────────────────
await evaluate(`stOpenRequisition(${sent.id})`);
await waitUntil(`document.getElementById('st-reqd-body').textContent.includes('Changed by the store')`, 8000, 'store note');
check('the requisition shows the store\'s reason', await evaluate(
  `document.getElementById('st-reqd-body').textContent.includes('Only 5 gauze left; tape added')`));
await shot('requisition-store-edit-note', SHOTS);
await evaluate(`closeModal('modal-store-requisition')`);

// ─── The menu's New Requisition starts clean after an abandoned edit ──────
await evaluate(`stEditRequisition(${sent.id}, 'stores-requisition-requests')`);
await waitUntil(`ST.editing?.id === ${sent.id}`, 8000, 'edit opened again');
await evaluate(`showModule('stores-requisition-requests')`);
await evaluate(`showModule('stores-requisition-form')`);
await waitUntil(`ST.editing === null`, 8000, 'form reset');
check('a fresh form after leaving an edit', await evaluate(`document.getElementById('st-req-page-title').textContent === 'New Requisition'
  && !document.getElementById('st-req-save-draft').classList.contains('hidden')`));

check('no script errors anywhere', pageErrors.length === 0, pageErrors.join(' / ').slice(0, 200));
await finish('requisition store edit browser', SHOTS);
