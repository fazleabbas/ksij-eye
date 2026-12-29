// Client requests, 29 December 2026, step 5, on screen: an external customer's prescription recorded,
// printed, corrected and made into an order; K1–K7 at Optometry and not at Triage.
import { writeFileSync } from 'node:fs';
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);
await api.signIn();
await launch(9551);
await signIn();
const set = values => evaluate(`(() => { for (const [k, v] of Object.entries(${JSON.stringify(values)})) {
  const el = document.querySelector('#opt-ext-form [data-field="' + k + '"]'); if (el.dataset.custom) ssAddOption(el, v); el.value = v; el.dispatchEvent(new Event('blur')); } })()`);
const field = name => evaluate(`document.querySelector('#opt-ext-form [data-field="${name}"]').value`);
const open = async () => {
  await evaluate(`showModule('opt-external')`);
  await waitUntil(`document.querySelectorAll('#opt-ext-lenses input').length > 0 && !!document.querySelector('#opt-ext-tbody tr')`, 15000, 'the screen');
};
await open();
check('today is filled in as the date', await field('prescribed_on') === await evaluate('uiToday()'));
await evaluate(`(() => { window.__print = null; window.open = () => ({ document: { write: h => { window.__print = h; }, close() {} }, print() { window.__printed = true; }, close() { window.__closed = true; } }); })()`);

await set({ name: `Walk In <b>${run}</b>`, phone: `25578${run}1` });
await evaluate(`optSaveExternalRx(document.getElementById('opt-ext-save'), true)`);
check('an empty prescription is pointed out and not printed', await evaluate(`document.querySelector('#opt-ext-form [data-field="refraction.sph_right"]').classList.contains('is-invalid') && window.__closed && !window.__print`));

await set({ gender: 'male', age: '52', 'refraction.sph_right': '-2', 'refraction.cyl_right': '-0.5', 'refraction.axis_right': '90', 'refraction.cva_right': '6/6', 'refraction.sph_left': '1.25', 'refraction.add_left': '2', 'refraction.pd_mm': '63', remarks: 'Reading only' });
equal('powers are shown signed', [await field('refraction.sph_right'), await field('refraction.sph_left')], ['-2.00', '+1.25']);
await evaluate(`optSaveExternalRx(document.getElementById('opt-ext-save'), true)`);
await waitUntil(`window.__printed === true`, 10000, 'the print');
const html = await evaluate(`window.__print`);
writeFileSync(`${SHOTS}/external-rx-print.html`, html);
check('the print carries the prescription', ['Spectacle Prescription', '−2.00', '+1.25', '+2.00', '63 mm', 'Reading only', 'Signature'].every(t => html.includes(t)));
check('a name is printed as text, not as code', html.includes('&lt;b&gt;') && !html.includes(`<b>${run}`));
check('and shown as text in the message too', await evaluate(`[...document.querySelectorAll('.toast-msg')].some(t => t.textContent.includes('<b>${run}</b>'))`));
const rxNo = await evaluate(`OPT.extRx.rx_no`);
await waitUntil(`document.getElementById('opt-ext-tbody').innerText.includes('${rxNo}')`, 10000, 'the list');
await sleep(400);
await shot('external-rx-form', SHOTS);
await evaluate(`document.getElementById('opt-ext-search').scrollIntoView({ block: 'center' })`);
await shot('external-rx-list', SHOTS);

// Pressing Save again without a change does not write; a change does.
const version = () => api.sql(`SELECT row_version FROM optical_external_prescriptions WHERE rx_no = '${rxNo}'`);
await evaluate(`optSaveExternalRx(document.getElementById('opt-ext-save'))`);
equal('saving again without a change writes nothing', await version(), '1');

await evaluate(`optResetExternal()`);
equal('Clear empties the form', [await field('name'), await field('refraction.sph_right'), await field('refraction.cva_right')], ['', '', '']);
await evaluate(`[...document.querySelectorAll('#opt-ext-tbody tr')].find(r => r.innerText.includes('${rxNo}')).querySelector('.action-edit').click()`);
await waitUntil(`OPT.extRx?.rx_no === '${rxNo}'`, 10000, 'the prescription');
equal('opened from the list', [await field('refraction.sph_right'), await field('refraction.cva_right'), await field('remarks')], ['-2.00', '6/6', 'Reading only']);
await set({ 'refraction.sph_right': '-2.25' });
await evaluate(`document.querySelector('#opt-ext-lenses input').click()`);
await evaluate(`optSubmitExternal(document.getElementById('opt-ext-save'))`);
await waitUntil(`!document.getElementById('module-opt-active').classList.contains('hidden') && OPT.active.length > 0`, 10000, 'the orders');
equal('raising the bill saved the correction first', await version(), '2');
const orderId = Number(api.sql(`SELECT o.id FROM optical_orders o JOIN optical_external_prescriptions x ON x.id = o.external_rx_id WHERE x.rx_no = '${rxNo}'`));
equal('one customer, one order', api.sql(`SELECT COUNT(DISTINCT o.walkin_id = x.walkin_id) FROM optical_orders o JOIN optical_external_prescriptions x ON x.id = o.external_rx_id WHERE x.rx_no = '${rxNo}'`), '1');
await evaluate(`optOpenDetail(${orderId}, 'active')`);
await waitUntil(`document.getElementById('modal-opt-detail').classList.contains('open')`, 10000, 'the order');
check('the order shows the prescription and prints it', await evaluate(`document.getElementById('modal-opt-detail').innerText.includes('−2.25') && document.getElementById('modal-opt-detail').innerText.includes('${rxNo}')`));
await evaluate(`(() => { window.__printed = false; optPrintOrderRx(); })()`);
await waitUntil(`window.__printed === true`, 10000, 'the print from the order');
check('with the corrected power', (await evaluate(`window.__print`)).includes('−2.25'));
await shot('external-rx-order', SHOTS);
await evaluate(`closeModal('modal-opt-detail')`);

api.sql(`UPDATE optical_orders SET status = 'sent_to_supplier' WHERE id = ${orderId}`);
await open();
await evaluate(`optUseExternalRx(${api.sql(`SELECT id FROM optical_external_prescriptions WHERE rx_no = '${rxNo}'`)})`);
check('once with the supplier it is locked, with the reason', await evaluate(`document.getElementById('opt-ext-name').disabled && document.getElementById('opt-ext-state').innerText.includes('cannot be changed')`));

// ─── K1–K7 ────────────────────────────────────────────────────────────────
const choices = selector => evaluate(`[...document.querySelector('${selector}').options].map(o => o.value).filter(v => /^K/.test(v))`);
await evaluate(`showModule('optometry')`);
await waitUntil(`document.querySelector('#module-optometry [data-field="va_right"]')?.options.length > 5`, 15000, 'Optometry');
const K = ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7'];
equal('Optometry: unaided and corrected vision offer K1 to K7', [await choices('#module-optometry [data-field="va_right"]'), await choices('#module-optometry [data-field="refractions.final.cva_left"]')], [K, K]);
await evaluate(`showModule('triage')`);
await waitUntil(`document.querySelector('#module-triage [data-field="va_unaided_right"]')?.options.length > 5`, 15000, 'Triage');
equal('Triage does not', await choices('#module-triage [data-field="va_unaided_right"]'), []);

equal('no script errors', pageErrors, []);
await finish('external prescription browser', SHOTS);
