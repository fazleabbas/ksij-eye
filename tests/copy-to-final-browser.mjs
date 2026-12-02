// The Copy to Final button: provisional codes and notes are added to the final diagnosis.
import { launch, signIn, evaluate, waitUntil, sleep, shot, check, equal, finish, pageErrors } from './lib/browser.mjs';
import * as api from './lib/api.mjs';

const SHOTS = 'C:/xampp82/htdocs/ksij_eye/tests/shots';
const run = String(Date.now()).slice(-6);

await api.signIn();
const patient = (await api.post('patients', {
  first_name: 'Copydx', last_name: `Icd${run}`, gender: 'female', date_of_birth: '1960-02-02',
  phone: `25578${run}1`, address: 'Kariakoo, Dar es Salaam', kin_name: 'Juma', kin_relationship: 'Parent', kin_phone: `25578${run}2`,
})).patient;
const visit = (await api.post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: 'Room 1' })).visit;
const bill = await api.pendingBill(b => b.visit_no === visit.visit_no);
await api.post(`bills/${bill.id}/pay`, { method: 'cash', row_version: bill.row_version });
await api.post(`ophthalmology/visits/${visit.id}/claim`);

await launch(9473);
await signIn();
await evaluate(`showModule('ophthalmology')`);
await waitUntil(`!!document.querySelector('#oph-q-list .tq-card[data-visit="${visit.id}"]')`, 15000, 'doctor queue');
await evaluate(`OPH.select(${visit.id})`);
await waitUntil(`document.getElementById('oph-form').style.display === '' && !!document.querySelector('#oph-dx-provisional input')`, 15000, 'consultation open');

const field = name => `document.querySelector('#oph-form [data-field="${name}"]')`;
const ids = kind => evaluate(`CL_CHIPS['oph-dx-${kind}'].ids`);
const press = () => evaluate(`document.getElementById('oph-dx-copy').click()`);
const [a, b] = api.sql(`SELECT id FROM icd10_codes WHERE code IN ('H40.1','H25.9') ORDER BY id`).split(/\s+/).map(Number);

await press();
equal('nothing to copy copies nothing', await ids('final'), []);
await evaluate(`(() => {
  clChipsSet('oph-dx-provisional', [{ id: ${a}, label: 'First' }, { id: ${b}, label: 'Second' }]);
  clChipsSet('oph-dx-final', [{ id: ${b}, label: 'Second' }]);
  ${field('provisional_dx_notes')}.value = 'Both eyes';
  ${field('final_dx_notes')}.value = 'Already here';
  OPH.state.dirty = false;
  return true; })()`);
await press();
equal('missing codes are added, existing ones stay once', await ids('final'), [b, a]);
equal('the provisional diagnosis is unchanged', await ids('provisional'), [a, b]);
equal('notes are added after what was there', await evaluate(`${field('final_dx_notes')}.value`), 'Already here\nBoth eyes');
check('the form counts as changed', await evaluate(`OPH.state.dirty === true`));
await press();
equal('pressing twice repeats nothing', await evaluate(`${field('final_dx_notes')}.value`), 'Already here\nBoth eyes');
equal('nor any code', await ids('final'), [b, a]);
await evaluate(`(() => { ${field('provisional_dx_notes')}.value = 'x'.repeat(1000); return true; })()`);
await press();
equal('notes that do not fit are refused, not cut', await evaluate(`${field('final_dx_notes')}.value`), 'Already here\nBoth eyes');
await evaluate(`(() => { ${field('provisional_dx_notes')}.value = 'Both eyes'; document.getElementById('oph-dx-provisional').scrollIntoView({ block: 'center' }); return true; })()`);
await shot('copy-to-final', SHOTS);
await evaluate(`OPH.saveDraft ? OPH.saveDraft() : OPH.save(false)`);
await waitUntil(`OPH.state.dirty === false`, 8000, 'draft saved');
equal('the copy is saved', api.sql(`SELECT COUNT(*) FROM clinical_diagnoses WHERE visit_id = ${visit.id} AND kind = 'final'`), '2');
await evaluate(`(() => { OPH_FORM.render({ ...OPH.state.ws, mode: 'read' }); return true; })()`);
check('the button is hidden when the record is read only', await evaluate(`document.getElementById('oph-dx-copy').style.display === 'none'`));
await evaluate(`showModule('optometry')`);
check('optometry has the button too', await evaluate(`!!document.getElementById('op-dx-copy')`));
equal('no page errors', pageErrors, []);
await finish('copy to final', SHOTS);
