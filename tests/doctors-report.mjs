// Admin (and anyone given reports.doctors) sees each consultation room's queue now, who each
// doctor is with, and how many patients each doctor attended in the period.
import { signIn, get, post, check, equal, expectError, report, sql } from './lib/api.mjs';

await signIn();
const run = String(Date.now()).slice(-6);
let tail = 0;
const icd = (await get('clinical/icd10')).codes[0];
const { rooms, optometry_rooms: optoRooms } = await get('visits/options');

async function account(role, prefix, designation = null) {
  const username = `${prefix}${run}`;
  const password = `Doctors-${prefix}-${run}-x9`;
  tail++;
  await post('users', {
    first_name: 'Dr', last_name: `${prefix}${run}`, phone: `25574${run}${tail}`, department_id: Number(sql('SELECT MIN(id) FROM departments')),
    role_ids: [Number(sql(`SELECT id FROM roles WHERE code = '${role}'`))],
    designation_ids: designation ? [Number(sql(`SELECT id FROM designations WHERE code = '${designation}'`))] : [],
    username, password,
  });
  sql(`UPDATE users SET must_change_password = 0 WHERE username = '${username}'`);
  return { username, password, name: `Dr ${prefix}${run}` };
}
const docA = await account('doctor', 'qa', 'ophthalmologist');
const docB = await account('doctor', 'qb', 'ophthalmologist');
const optoA = await account('optometrist', 'qo', 'optometrist');
const as = user => signIn(user.username, user.password);

async function doctorVisit(room, extra = {}, destination = 'doctor_room') {
  await signIn();
  tail++;
  const patient = (await post('patients', {
    first_name: 'Queue', last_name: `Count${run}${tail}`, gender: 'female', date_of_birth: '1975-05-05',
    phone: `25575${run}${tail}`, address: 'Mbezi', kin_name: 'Bw Ali', kin_relationship: 'Spouse', kin_phone: `25576${run}${tail}`,
  })).patient;
  const visit = (await post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination, room, ...extra })).visit;
  const [billId, version] = sql(`SELECT id, row_version FROM bills WHERE visit_id = ${visit.id} AND status = 'pending'`).split('\t');
  await post(`bills/${billId}/pay`, { method: 'cash', row_version: Number(version) });
  return visit;
}
async function doctorsReport(search = '') {
  await signIn();
  return (await get(`reports/run?type=doctors&search=${encodeURIComponent(search)}`)).report;
}
const rowOf = (r, name) => r.rows.find(x => x.doctor === name);
const roomOf = (r, room) => r.summaries[0].rows.find(x => x.room === room && x.level === undefined);

const before = await doctorsReport();
const waitingBefore = roomOf(before, rooms[0])?.waiting ?? 0;
check('both new ophthalmologists are listed with noughts', rowOf(before, docA.name)?.attended === 0 && rowOf(before, docB.name)?.attended === 0);

// Three wait in room 1, one in room 2.
const v1 = await doctorVisit(rooms[0]);
const v2 = await doctorVisit(rooms[0]);
const v3 = await doctorVisit(rooms[0]);
const v4 = await doctorVisit(rooms[1]);
let r = await doctorsReport();
equal('room 1 shows its three new patients waiting', roomOf(r, rooms[0]).waiting, waitingBefore + 3);
check('every listed room appears', rooms.every(room => roomOf(r, room)));
check('the totals row adds up', r.summaries[0].rows.at(-1).waiting === r.summaries[0].rows.filter(x => x.level === undefined).reduce((s, x) => s + x.waiting, 0));

// Doctor A sees two and finishes them, and starts a third; Doctor B finishes one.
await as(docA);
for (const v of [v1, v2]) {
  await post(`ophthalmology/visits/${v.id}/claim`);
  await post(`ophthalmology/visits/${v.id}/complete`, { provisional_icd_ids: [icd.id], final_icd_ids: [icd.id] });
}
await post(`ophthalmology/visits/${v3.id}/claim`);
await as(docB);
await post(`ophthalmology/visits/${v4.id}/claim`);
await post(`ophthalmology/visits/${v4.id}/complete`, { provisional_icd_ids: [icd.id], final_icd_ids: [icd.id] });

r = await doctorsReport();
const a = rowOf(r, docA.name), b = rowOf(r, docB.name);
equal('Doctor A attended two', a.attended, 2);
equal('Doctor A has one with them now', a.with_now, 1);
equal('Doctor B attended one', b.attended, 1);
equal('Doctor B has no one now', b.with_now, 0);
equal('room 1 now has none of ours waiting', roomOf(r, rooms[0]).waiting, waitingBefore);
check('room 1 shows Doctor A seeing a patient from it', roomOf(r, rooms[0]).doctors.includes(docA.name));
const seen = r.summaries[1].rows.find(x => x.visit_no === v3.visit_no);
check('Being seen now names the doctor, patient and room', seen?.doctor === docA.name && seen.patient.startsWith('Queue') && seen.room === rooms[0], JSON.stringify(seen));
check('busiest doctor sorts first among ours', r.rows.indexOf(a) < r.rows.indexOf(b));
equal('the All doctors row adds up', r.rows.at(-1).attended, r.rows.filter(x => x.level === undefined).reduce((s, x) => s + x.attended, 0));

const only = await doctorsReport(docA.name);
equal('search narrows to one doctor', only.rows.filter(x => x.level === undefined).map(x => x.doctor), [docA.name]);
check('and the being-seen list too', only.summaries[1].rows.every(x => x.doctor === docA.name));

const csv = await get('reports/export?type=doctors', { raw: true });
check('it exports, with the room and being-seen tables', csv.text.includes('Patients attended') && csv.text.includes('Waiting now, by room') && csv.text.includes(docA.name));

// ─── Optometry is in the same report ──────────────────────────────────────
check('the new optometrist is listed under Optometry', r.rows.some(x => x.doctor === optoA.name && x.department === 'Optometry'));
const optoWaitingBefore = roomOf(r, optoRooms[0])?.waiting ?? 0;
const o1 = await doctorVisit(optoRooms[0], {}, 'optometry');
const o2 = await doctorVisit(optoRooms[0], {}, 'optometry');
r = await doctorsReport();
equal('the optometry room shows its two new patients waiting', roomOf(r, optoRooms[0]).waiting, optoWaitingBefore + 2);
check('and it is marked Optometry', roomOf(r, optoRooms[0]).department === 'Optometry');
await as(optoA);
await post(`optometry/visits/${o1.id}/claim`);
await post(`optometry/visits/${o1.id}/complete`, { provisional_icd_ids: [icd.id], refractions: { final: { sph_right: -1, sph_left: -1 } }, va_right: '6/9' });
await post(`optometry/visits/${o2.id}/claim`);
r = await doctorsReport();
const o = r.rows.find(x => x.doctor === optoA.name && x.department === 'Optometry');
equal('the optometrist attended one', o?.attended, 1);
equal('and has one with them now', o?.with_now, 1);
check('Being seen now shows the optometry patient', r.summaries[1].rows.some(x => x.visit_no === o2.visit_no && x.department === 'Optometry' && x.doctor === optoA.name));
equal('the grand total adds up both departments', r.rows.at(-1).attended, r.rows.filter(x => x.level === undefined).reduce((s, x) => s + x.attended, 0));
check('the room totals row adds up both departments', r.summaries[0].rows.at(-1).waiting === r.summaries[0].rows.filter(x => x.level === undefined).reduce((s, x) => s + x.waiting, 0));
await as(optoA);
await post(`optometry/visits/${o2.id}/release`);

// ─── Permission ───────────────────────────────────────────────────────────
await as(docA);
const opts = await get('reports/options');
check('a doctor does not see it by default', !opts.reports.some(x => x.type === 'doctors'));
await expectError('and the server refuses it', () => get('reports/run?type=doctors'), 403);
await signIn();
check('the permission exists for Admin to grant', sql(`SELECT COUNT(*) FROM permissions WHERE code = 'reports.doctors'`) === '1');
check('the administrator sees it', (await get('reports/options')).reports.some(x => x.type === 'doctors'));

// Leave the in-progress patient back in the queue.
await as(docA);
await post(`ophthalmology/visits/${v3.id}/release`);

report("Doctors' queues report");
