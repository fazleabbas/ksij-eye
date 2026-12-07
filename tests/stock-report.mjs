// The Stock Report: store and pharmacy quantities side by side, grouped, with totals that add up.
import { signIn, get, post, check, equal, report as finish } from './lib/api.mjs';

await signIn();
const run = String(Date.now()).slice(-6);
const options = await get('stores/options');
const stock = async (search = '') => (await get(`reports/run?type=stock&search=${encodeURIComponent(search)}`)).report;
const add = async (name, category, quantity, extra = {}) => {
  const item = (await post('stores/stock', { name, category, unit: options.units[0], ...extra })).item;
  if (quantity) await post(`stores/stock/${item.id}/adjust`, { change: quantity, reason: 'adjusted', note: 'Opening count' });
};
await add(`Rep Gauze ${run}`, 'Surgical Supplies', 5);
await add(`Rep Paper ${run}`, 'Office Supplies', 7);
await add(`Rep Empty ${run}`, 'Medicines', 0);
const drug = options.drugs[0];
const before = (await stock(drug.name)).rows.find(r => r.level === 2 && r.item.startsWith(drug.name));
await add(`Rep Linked ${run}`, 'Medicines', 4, { drug_id: drug.id });

const r = await stock();
equal('four columns', r.columns.map(c => c.label).join('|'), 'Category / Item|Store|Pharmacy|Total');
const items = r.rows.filter(x => x.level === 2);
const item = name => items.find(x => x.item.startsWith(name));
equal('every item is counted', r.row_count, items.length);
equal('a surgical item shows its store quantity', item(`Rep Gauze ${run}`)?.store, 5);
equal('and nothing for the pharmacy', item(`Rep Gauze ${run}`)?.pharmacy, null);
equal('an empty item is still listed', item(`Rep Empty ${run}`)?.total, 0);
const linked = items.filter(x => x.item.startsWith(drug.name));
equal('a linked medicine is one line', linked.length, 1);
equal('with its store quantity added', linked[0].store, (before?.store ?? 0) + 4);
equal('and store plus pharmacy as total', linked[0].total, linked[0].store + (linked[0].pharmacy ?? 0));
const under = name => { const i = r.rows.findIndex(x => x.item.startsWith(name)); return r.rows.slice(0, i).reverse().find(x => x.level === 0)?.item; };
equal('surgical is under Medicine', under(`Rep Gauze ${run}`), 'MEDICINE');
equal('office supplies are under Other', under(`Rep Paper ${run}`), 'OTHER');
const sum = (rows, k) => rows.reduce((t, x) => t + (x[k] ?? 0), 0);
const grand = r.rows.at(-1);
equal('the last row is the grand total', grand.item, 'GRAND TOTAL');
for (const k of ['store', 'pharmacy', 'total']) {
  equal(`grand total of ${k}`, grand[k] ?? 0, sum(items, k));
  equal(`category totals of ${k}`, sum(r.rows.filter(x => x.level === 1), k), sum(items, k));
}
equal('search narrows the items and totals', (await stock(`Rep Paper ${run}`)).rows.at(-1).total, 7);
check('a search with no match is empty', (await stock(`nothing ${run}`)).rows.length === 0);

// As at an earlier day: items added since are not there yet, and a later date means today.
const today = options.today ?? (await get('reports/options')).today;
const yesterday = new Date(new Date(today + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10);
const asAt = async (day, search = '') => (await get(`reports/run?type=stock&to=${day}&search=${encodeURIComponent(search)}`)).report;
const past = await asAt(yesterday, `Rep Gauze ${run}`);
equal('as at yesterday it is dated yesterday', past.to, yesterday);
check('an item added today is not in yesterday’s stock', !past.rows.some(x => x.item.startsWith(`Rep Gauze ${run}`)));
const future = await asAt('2999-01-01', `Rep Gauze ${run}`);
equal('a date after today is today', future.to, today);
equal('and shows today’s stock', future.rows.find(x => x.level === 2)?.store, 5);
finish('stock report');
