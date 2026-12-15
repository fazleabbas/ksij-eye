// Client requests, December 2026 (first batch) on screen: lens signs, Backups tab, laser items.
import { launch, signIn, evaluate, waitUntil, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
await api.signIn();
const laser = (await api.post('prices', { code: `INV-L2-${run}`, category: 'investigation', name: `Laser one eye ${run}`, unit_price: 60000, is_laser: true })).item;

await launch(9471);
await signIn();

// ─── Lens powers always carry their sign, on screen and on paper ──────────
const rx = await evaluate(`(() => {
  const refraction = { sph_right: 2, sph_left: -1.5, cyl_right: -0.5, cyl_left: 0, axis_right: 90, axis_left: 180, cva_right: '6/6', cva_left: '6/9', add_right: 1, add_left: null };
  const rx = { patient: { id: 1, full_name: 'Test Patient', reg_no: '1', age: 50, gender: 'male' }, final: refraction, lenses: [], extra_rx: [] };
  const sets = optRxSets(rx);
  let html = '';
  const original = window.open;
  window.open = () => ({ document: { write: t => { html += t; }, close() {} }, print() {} });
  OPT.rx = rx;
  optPrintRxSets(sets.map(s => s.set_no));
  window.open = original;
  const cells = source => { const d = document.createElement('div'); d.innerHTML = source; return [...d.querySelectorAll('td.lens-power')].map(t => t.textContent); };
  document.body.insertAdjacentHTML('beforeend', '<div id="rx-proof" style="position:fixed;inset:0;background:#fff;z-index:99999;padding:30px"></div>');
  document.getElementById('rx-proof').innerHTML = html.replace(/<style>[\\s\\S]*?<\\/style>/, '') + clRefractionTable({ final: refraction });
  return { screen: cells(optRxHtml(rx)), print: cells(html), history: document.querySelector('#rx-proof .hist-mini-table').textContent };
})()`);
const expected = ['+2.00', '−0.50', '+1.00', '−1.50', '0.00', '—'];
equal('the Optical screen', rx.screen, expected);
equal('the printed prescription', rx.print, expected);
check('the history panel', rx.history.includes('+2.00 / −1.50'), rx.history);
await shot('lens-signs', SHOTS);
await evaluate(`document.getElementById('rx-proof').remove()`);

// ─── Backups tab ──────────────────────────────────────────────────────────
await evaluate(`showModule('settings-users')`);
await evaluate(`switchSettingsTab('backups')`);
await waitUntil(`document.getElementById('su-backup-status').textContent.includes('not set up')`, 10000, 'backups notice');
api.sql(`INSERT INTO backup_runs (started_at, finished_at, status, file_name, size_bytes, patient_files, copies)
  VALUES (UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'ok', 'ksi-backup-20261215-210000.ksib', 5242880, 12, '[{"place":"This server","ok":true,"error":null},{"place":"Cloud drive","ok":true,"error":null}]')`);
await evaluate(`loadBackups()`);
await waitUntil(`document.getElementById('su-backup-status').textContent.includes('up to date')`, 10000, 'backups good');
check('the run and its copies are listed', await evaluate(`(t => t.includes('5.0 MB') && t.includes('✓ Cloud drive'))(document.getElementById('su-backups-tbody').textContent)`));
await shot('backups', SHOTS);
api.sql('DELETE FROM backup_runs');

// ─── Laser: the tick on the Price List, then Retina options on the new item ─
await evaluate(`showModule('price-list')`);
await waitUntil(`PRICE_UI.items.some(i => i.id === ${laser.id})`, 10000, 'price list');
equal('the tick shows for an investigation only', await evaluate(`(() => {
  openPriceModal(${laser.id});
  const wrap = document.getElementById('price-item-laser-wrap'), select = document.getElementById('price-item-category');
  const out = [wrap.style.display, wrap.querySelector('input').checked];
  select.value = 'surgery'; priceCategoryChanged(); out.push(wrap.style.display);
  closeModal('modal-price-item'); return out; })()`), ['', true, 'none']);
await evaluate(`showModule('diag-booking')`);
await waitUntil(`(DIAG.options?.procedures || []).some(p => p.id === ${laser.id})`, 10000, 'diagnostics options');
equal('Retina on the one-eye item offers its sub-types', await evaluate(`(() => {
  DIAG.editing = null;
  const retina = DIAG.options.laser_types.find(t => t.label === 'Retina');
  DIAG.procedures = [{ price_item_id: ${laser.id}, remark: '', laser_type_ids: [], laser_subtype_ids: [] }];
  diagToggleLaser(0, retina.id, true, false);
  return [...document.querySelectorAll('#diag-proc-details .diag-laser-sub .finding-cb-label')].map(x => x.textContent); })()`), ['PRO', 'Focal/Grid', 'Barrage']);

check('no script errors', pageErrors.length === 0, pageErrors.join(' / ').slice(0, 200));
await finish('client requests december browser', SHOTS);
