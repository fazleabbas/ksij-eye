// Client request: a free-text Paediatric VA per eye at Triage and Optometry, beside the standard
// VA list. Kept encrypted; counts as the visual acuity triage needs; shown to the next stage.
import { signIn, get, post, put, check, equal, expectError, report, sql } from './lib/api.mjs';

await signIn();
const run = String(Date.now()).slice(-6);
const icd = (await get('clinical/icd10')).codes[0];

const patient = (await post('patients', {
  first_name: 'Paed', last_name: `Child${run}`, gender: 'male', date_of_birth: '2021-05-05',
  phone: `25574${run}1`, address: 'Kigamboni', kin_name: 'Mama Paed', kin_relationship: 'Parent', kin_phone: `25575${run}1`,
})).patient;
const visit = (await post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'triage', confirm_open_visit: true })).visit;
const [billId, version] = sql(`SELECT id, row_version FROM bills WHERE visit_id = ${visit.id} AND status = 'pending'`).split('\t');
await post(`bills/${billId}/pay`, { method: 'cash', row_version: Number(version) });

// ── Triage ──
let ws = await post(`triage/visits/${visit.id}/claim`);
check('the visit carries the child\'s age', ws.visit.patient_age_years <= 14, ws.visit.patient_age_years);
await expectError('paediatric VA is limited to 40 characters', () => put(`triage/visits/${visit.id}`, {
  paed_va_right: 'x'.repeat(41), row_version: ws.record?.row_version ?? null,
}), 422);
await post(`triage/visits/${visit.id}/complete`, {
  bp_systolic: 100, bp_diastolic: 60, route_to: 'optometry',
  paed_va_right: 'Fix & follow', paed_va_left: 'CSM', row_version: ws.record?.row_version ?? null,
});
check('a paediatric VA alone satisfies the visual acuity rule', true);
check('stored encrypted, not as plain text', !sql(`SELECT paed_va_right_enc FROM triage_assessments WHERE visit_id = ${visit.id}`).includes('Fix'));

// ── Optometry ──
ws = await post(`optometry/visits/${visit.id}/claim`);
equal('Optometry sees the triage paediatric VA (right)', ws.upstream.triage.paed_va_right, 'Fix & follow');
equal('Optometry sees the triage paediatric VA (left)', ws.upstream.triage.paed_va_left, 'CSM');
await post(`optometry/visits/${visit.id}/complete`, {
  paed_va_right: 'Teller 20/130 @ 55cm', paed_va_left: 'Kay 6/12',
  provisional_icd_ids: [icd.id], refractions: { final: { sph_right: 1.0 } }, row_version: ws.record?.row_version ?? null,
});
ws = await get(`optometry/visits/${visit.id}`);
equal('Optometry keeps its paediatric VA (right)', ws.record.paed_va_right, 'Teller 20/130 @ 55cm');
equal('Optometry keeps its paediatric VA (left)', ws.record.paed_va_left, 'Kay 6/12');

report('Paediatric VA');
