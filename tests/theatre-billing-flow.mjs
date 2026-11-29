// Client request (Pre-Op and Theatre workflow):
//  1. the doctor books theatre from the consultation form: the booking is made on the date chosen;
//  2. clearing the patient at Pre-Op sends the bill to the cashier (no bill before that);
//  3. once paid, the patient appears in the Intra-Op queue — not before;
//  a hold or an approved cancellation leaves the bill alone (the cashier cancels or refunds it).
import { signIn, get, post, put, check, equal, expectError, report, sql } from './lib/api.mjs';

const admin = await signIn();
const run = String(Date.now()).slice(-6);
let tail = 0;

async function newPatient(lastName) {
  tail++;
  return (await post('patients', {
    first_name: 'Flow', last_name: `${lastName}${run}`, gender: 'female', date_of_birth: '1962-03-03',
    phone: `25576${run}${tail}`, address: 'Kariakoo, Dar es Salaam', kin_name: 'Juma', kin_relationship: 'Spouse', kin_phone: `25575${run}${tail}`,
  })).patient;
}
async function payConsultation(visitNo) {
  const [id, rowVersion] = sql(`SELECT b.id, b.row_version FROM bills b JOIN visits v ON v.id = b.visit_id
    WHERE v.visit_no = '${visitNo}' AND b.bill_type = 'consultation' AND b.status = 'pending'`).split('\t');
  await post(`bills/${id}/pay`, { method: 'cash', row_version: Number(rowVersion) });
}
const localDate = days => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Dar_es_Salaam' }).format(new Date(Date.now() + days * 86400000));
const options = await get('clinical/options');
const icd = (await get('clinical/icd10')).codes[0];
const pterygium = options.surgery_items.find(i => i.category === 'surgery' && !/cataract/i.test(i.name));
const procedure = options.surgery_items.find(i => i.category === 'procedure');
const inQueue = async (scope, id, extra = '') => (await get(`theatre/bookings?scope=${scope}${extra}`)).bookings.some(b => b.id === id);

// ─── 1. Booking from the doctor's form ────────────────────────────────────
const patient = await newPatient('Doctor');
const visit = (await post('visits', { patient_id: patient.id, visit_type: 'consultation', sub_type: 'normal', destination: 'doctor_room', room: 'Room 1' })).visit;
await payConsultation(visit.visit_no);
await post(`ophthalmology/visits/${visit.id}/claim`);
const surgeryDate = localDate(7);
const procedureDate = localDate(3);
const surgeryRow = { price_item_id: pterygium.id, eye: 'left', urgency: 'elective', indication: 'Pterygium encroaching on the cornea' };

await expectError('a surgery recommendation needs its booking date',
  () => post(`ophthalmology/visits/${visit.id}/complete`, { provisional_icd_ids: [icd.id], final_icd_ids: [icd.id], surgery: [surgeryRow] }), 422);
await expectError('and the date cannot be in the past',
  () => post(`ophthalmology/visits/${visit.id}/complete`, { provisional_icd_ids: [icd.id], final_icd_ids: [icd.id], surgery: [{ ...surgeryRow, booking_date: localDate(-1) }] }), 422);

const done = await post(`ophthalmology/visits/${visit.id}/complete`, {
  provisional_icd_ids: [icd.id], final_icd_ids: [icd.id],
  surgery: [
    { ...surgeryRow, booking_date: surgeryDate },
    { price_item_id: procedure.id, eye: 'right', urgency: 'urgent', indication: 'Procedure needed', booking_date: procedureDate },
  ],
});
check('completing the consultation says the bookings were made', JSON.stringify(done).includes('2 surgery bookings made in theatre'), JSON.stringify(done).slice(0, 300));

const bookings = (await get('theatre/bookings?scope=bookings')).bookings.filter(b => b.patient.id === patient.id);
equal('one theatre booking per recommendation', bookings.length, 2);
const surgeryCase = bookings.find(b => b.surgery?.id === pterygium.id);
const procedureCase = bookings.find(b => b.procedures.some(p => p.price_item_id === procedure.id));
check('the surgery is booked as the surgery', !!surgeryCase && surgeryCase.eye === 'left');
check('the procedure is booked as a procedure line, with no surgery', !!procedureCase && procedureCase.surgery === null && procedureCase.eye === 'right');
const localDay = iso => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Dar_es_Salaam' }).format(new Date(iso));
equal('booked under the date the doctor chose', localDay(surgeryCase.scheduled_for), surgeryDate);
equal('each on its own date', localDay(procedureCase.scheduled_for), procedureDate);
equal('the doctor is the surgeon', surgeryCase.surgeon.id, admin.id);
equal('the booking waits for pre-op', surgeryCase.status, 'booked');
check('the recommendation is marked booked, and no longer waits to be picked up',
  !(await get('theatre/recommendations')).recommendations.some(r => r.patient.id === patient.id));
const record = (await get(`ophthalmology/visits/${visit.id}`)).record;
check('the doctor\'s record shows the booking and its date',
  record.surgery.some(s => s.booking_no === surgeryCase.booking_no && s.booking_date === surgeryDate && s.status === 'booked'));

// ─── 2. No bill until clearance; clearing sends it to the cashier ─────────
equal('no bill before clearance', surgeryCase.bill, null);
await expectError('the bill cannot be raised before clearance', () => post(`theatre/bookings/${surgeryCase.id}/bill`), 409, 'not_cleared');
const clearBody = {
  anaesthesia_type: 'local', consent_given: true,
  checks: { identity: true, procedure: true, site_marked: true, consent_signed: true, allergies: true },
};
const cleared = await put(`theatre/bookings/${surgeryCase.id}/preop`, { ...clearBody, clear: true });
equal('clearance is allowed before payment', cleared.booking.status, 'cleared');
check('and raises the bill', !!cleared.booking.bill && cleared.booking.bill.status === 'pending');
equal('for the surgery price', cleared.booking.bill.amount, pterygium.unit_price ?? cleared.booking.total_amount);
equal('a surgery bill at the cashier', sql(`SELECT CONCAT(bill_type, '/', source_type) FROM bills WHERE id = ${cleared.booking.bill.id}`), 'surgery/theatre_booking');

// ─── 3. Intra-Op only once paid ───────────────────────────────────────────
check('cleared but unpaid: not in the Intra-Op queue', !(await inQueue('theatre', surgeryCase.id)));
check('nor waiting at pre-op; it shows under "sent"', !(await inQueue('preop', surgeryCase.id)) && await inQueue('preop', surgeryCase.id, '&stage=sent'));
await expectError('the operation cannot be recorded while unpaid',
  () => put(`theatre/bookings/${surgeryCase.id}/operation`, { anaesthesia_type: 'local' }), 409, 'payment_required');

// A hold after clearance keeps the bill; clearing again does not raise a second one.
await post(`theatre/bookings/${surgeryCase.id}/preop/hold`, { status: 'on_hold', reason: 'Blood pressure high' });
equal('a hold leaves the bill pending', sql(`SELECT status FROM bills WHERE id = ${cleared.booking.bill.id}`), 'pending');
const preop = (await get(`theatre/bookings/${surgeryCase.id}`)).booking.preop;
const again = await put(`theatre/bookings/${surgeryCase.id}/preop`, { ...clearBody, clear: true, row_version: preop.row_version });
equal('re-clearing keeps the same bill', again.booking.bill.id, cleared.booking.bill.id);
equal('only one surgery bill for the case', sql(`SELECT COUNT(*) FROM bills WHERE source_type = 'theatre_booking' AND source_id = ${surgeryCase.id}`), '1');

const bill = sql(`SELECT row_version FROM bills WHERE id = ${cleared.booking.bill.id}`);
await post(`bills/${cleared.booking.bill.id}/pay`, { method: 'cash', row_version: Number(bill) });
check('paid: the patient is in the Intra-Op queue', await inQueue('theatre', surgeryCase.id));

// An emergency allowed through without payment also reaches Intra-Op.
const procCleared = await put(`theatre/bookings/${procedureCase.id}/preop`, { ...clearBody, clear: true });
check('the procedure case is billed on clearance too', procCleared.booking.bill?.status === 'pending');
check('and waits for payment', !(await inQueue('theatre', procedureCase.id)));
await post(`theatre/bookings/${procedureCase.id}/defer`, { reason: 'Emergency — globe at risk' });
check('an emergency allowed through is in the Intra-Op queue unpaid', await inQueue('theatre', procedureCase.id));

// ─── A booking made on the Theatre screen still works, billed on clearance ──
const other = await newPatient('Screen');
const screen = (await post('theatre/bookings', {
  patient_id: other.id, surgery_item_id: pterygium.id, surgeon_user_id: admin.id, eye: 'right',
  timing: 'later', scheduled_date: surgeryDate, scheduled_time: '09:00', procedures: [],
})).booking;
equal('a Theatre-screen booking has no bill yet', screen.bill, null);
const screenCleared = await put(`theatre/bookings/${screen.id}/preop`, { ...clearBody, clear: true });
check('and is billed when cleared', screenCleared.booking.bill?.status === 'pending');

// An approved cancellation leaves the unpaid bill for the cashier to deal with.
await post(`theatre/bookings/${screen.id}/cancel`, { reason: 'Patient travelled' });
const approvalId = Number(sql(`SELECT cancel_approval_id FROM theatre_bookings WHERE id = ${screen.id}`));
await post(`approvals/${approvalId}/approve`, { row_version: (await get(`approvals/${approvalId}`)).approval.row_version });
equal('the case is cancelled', sql(`SELECT status FROM theatre_bookings WHERE id = ${screen.id}`), 'cancelled');
equal('its bill is not cancelled automatically', sql(`SELECT status FROM bills WHERE id = ${screenCleared.booking.bill.id}`), 'pending');

report('theatre billing flow');
