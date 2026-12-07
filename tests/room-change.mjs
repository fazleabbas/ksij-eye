// Client request: Reception changes a visit's consultation or optometry room after saving it,
// but only while the patient is still waiting. Once the doctor or optometrist has started, the
// room is locked. Every change needs a reason and shows in the visit's history.
import { signIn, get, post, check, equal, expectError, report, sql } from './lib/api.mjs';

await signIn();
const run = String(Date.now()).slice(-6);
const rooms = (await get('visits/options')).rooms;
const optRooms = (await get('visits/options')).optometry_rooms;

async function newVisit(destination, room, n) {
  const patient = (await post('patients', {
    first_name: 'Room', last_name: `Change${run}${n}`, gender: 'male', date_of_birth: '1970-01-01',
    phone: `25578${run}${n}`, address: 'Kariakoo, Dar es Salaam', kin_name: 'Bi Mwanaisha', kin_relationship: 'Sibling', kin_phone: `25571${run}${n}`,
  })).patient;
  const visit = (await post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination, room })).visit;
  const [billId, version] = sql(`SELECT id, row_version FROM bills WHERE visit_id = ${visit.id} AND status = 'pending'`).split('\t');
  await post(`bills/${billId}/pay`, { method: 'cash', row_version: Number(version) });
  return visit;
}
const roomOf = id => sql(`SELECT room FROM visits WHERE id = ${id}`);

// ─── Doctor room ──────────────────────────────────────────────────────────
const doc = await newVisit('doctor_room', rooms[0], 1);
let shown = (await get(`visits/${doc.id}`)).visit;
check('a waiting doctor-room visit may change room', shown.can_change_room === true);
equal('the choices are the consultation rooms', shown.room_choices, rooms);

await expectError('a reason is required', () => post(`visits/${doc.id}/room`, { room: rooms[1], reason: '' }), 422);
await expectError('only a listed room', () => post(`visits/${doc.id}/room`, { room: 'Room 99', reason: 'Testing' }), 422);
await expectError('not an optometry room', () => post(`visits/${doc.id}/room`, { room: optRooms.find(r => !rooms.includes(r)) ?? 'Opt X', reason: 'Testing' }), 422);
await expectError('not the same room', () => post(`visits/${doc.id}/room`, { room: rooms[0], reason: 'Testing' }), 422);

const moved = (await post(`visits/${doc.id}/room`, { room: rooms[1], reason: 'Doctor in Room 1 is in theatre' })).visit;
equal('the room is changed', moved.room, rooms[1]);
equal('and stored', roomOf(doc.id), rooms[1]);
equal('the patient is still waiting', moved.status, 'waiting_doctor');
const note = sql(`SELECT note FROM visit_status_history WHERE visit_id = ${doc.id} ORDER BY id DESC LIMIT 1`);
check('the history records from, to and why', note.includes(rooms[0]) && note.includes(rooms[1]) && note.includes('theatre'), note);
check('the audit log records it', Number(sql(`SELECT COUNT(*) FROM audit_log WHERE action = 'visit.room_changed' AND entity_id = '${doc.visit_no}'`)) === 1);

// The doctor starts: the room is locked.
await post(`ophthalmology/visits/${doc.id}/claim`);
shown = (await get(`visits/${doc.id}`)).visit;
check('once the doctor has started the room is locked', shown.can_change_room === false && shown.room_choices.length === 0);
await expectError('and the server refuses a change', () => post(`visits/${doc.id}/room`, { room: rooms[2] ?? rooms[0], reason: 'Too late' }), 409, 'room_locked');
equal('the room stays', roomOf(doc.id), rooms[1]);

// ─── Optometry ────────────────────────────────────────────────────────────
if (optRooms.length > 1) {
  const opt = await newVisit('optometry', optRooms[0], 2);
  shown = (await get(`visits/${opt.id}`)).visit;
  equal('an optometry visit chooses among the optometry rooms', shown.room_choices, optRooms);
  await post(`visits/${opt.id}/room`, { room: optRooms[1], reason: 'Busy' });
  equal('optometry room changed', roomOf(opt.id), optRooms[1]);
  await post(`optometry/visits/${opt.id}/claim`);
  await expectError('locked once optometry has started', () => post(`visits/${opt.id}/room`, { room: optRooms[0], reason: 'Too late' }), 409, 'room_locked');
}

// ─── Triage has no room to change ─────────────────────────────────────────
const tri = await newVisit('triage', '', 3);
check('a triage visit has no room to change', (await get(`visits/${tri.id}`)).visit.can_change_room === false);
await expectError('the server refuses it too', () => post(`visits/${tri.id}/room`, { room: rooms[0], reason: 'Testing' }), 409, 'room_locked');

report('Room change');
