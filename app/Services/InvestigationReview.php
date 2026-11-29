<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\Crypto;
use App\Core\Database;
use App\Core\Format;
use App\Core\Sequence;

/**
 * Once an investigation is reported the patient goes to the doctor (Ophthalmology queue) to review
 * the result, whoever sent them for the test. Laser therapy is a treatment, not an investigation,
 * so it keeps the old behaviour (the visit is discharged once nothing else is left).
 *
 * - The patient waits until the last test they are checked in for today is reported.
 * - A visit from today that is waiting for its test, waiting for other services or already
 *   discharged goes to the doctor; a completed doctor's record reopens as a draft.
 * - A visit somewhere else right now (Triage, Optometry, with a clinician, already with the doctor)
 *   is left where it is. A visit whose consultation is still unpaid goes to the doctor once paid.
 * - A desk booking, or a test from an earlier visit, opens a new free "Investigation review" visit
 *   for today, unless the patient already has an open visit today.
 */
final class InvestigationReview
{
    /** Queue history notes that start with this mark the patient as coming from an investigation. */
    public const NOTE_PREFIX = 'Investigation';

    /** Statuses a visit may be moved from to the doctor's queue. */
    private const MOVABLE = ['waiting_investigation', 'awaiting_services', 'completed'];

    /**
     * Called after a test is reported ($reported) or cancelled. Returns null when the review does
     * not apply (the caller keeps its old behaviour), otherwise what happened:
     * 'queued', 'waiting' (other tests still in progress) or 'unchanged'.
     */
    public static function afterTest(array $booking, int $userId, bool $reported): ?string
    {
        $patientId = (int) $booking['patient_id'];
        $today = Format::localToday();
        $visit = $booking['visit_id'] === null ? null
            : Database::one('SELECT id, status, visit_date FROM visits WHERE id = :id FOR UPDATE', ['id' => (int) $booking['visit_id']]);
        $visitId = $visit !== null && $visit['visit_date'] === $today && $visit['status'] !== 'cancelled' ? (int) $visit['id'] : null;

        if ($reported ? self::isLaser($booking) : !self::reportedToday($patientId, $visitId)) {
            return null;
        }
        if (self::inProgress($patientId, $visitId)) {
            return 'waiting';
        }
        $note = self::NOTE_PREFIX . " {$booking['booking_no']} " . ($reported ? 'reported' : 'cancelled') . ' — sent to Ophthalmology for review';

        if ($visitId === null) {
            $open = Database::one(
                "SELECT id, status FROM visits WHERE patient_id = :p AND visit_date = :d AND status NOT IN ('completed', 'cancelled')
                  ORDER BY id DESC LIMIT 1 FOR UPDATE",
                ['p' => $patientId, 'd' => $today]
            );
            if ($open === null) {
                self::createReviewVisit($patientId, $userId, $note, (string) $booking['booking_no']);
                return 'queued';
            }
            $visit = $open;
            $visitId = (int) $open['id'];
        }
        if (!in_array($visit['status'], self::MOVABLE, true)) {
            return 'unchanged';
        }
        VisitService::sendToDoctor($visitId, $visit['status'], $userId, $note);
        return 'queued';
    }

    /**
     * For a reception "investigation" visit whose consultation is paid after the test was already
     * reported: whether it should join the doctor's queue instead of waiting for the test.
     */
    public static function readyAfterPayment(int $visitId, int $patientId): bool
    {
        return self::reportedToday($patientId, $visitId) && !self::inProgress($patientId, $visitId);
    }

    private static function isLaser(array $booking): bool
    {
        return (bool) Database::value('SELECT is_laser FROM price_items WHERE id = :id', ['id' => (int) $booking['price_item_id']]);
    }

    /**
     * Bookings that count together: those of today's visit, or (no visit today) the patient's
     * desk bookings and bookings made at an earlier visit.
     */
    private static function scope(int $patientId, ?int $visitId): array
    {
        return $visitId !== null
            ? ['b.visit_id = :v', ['v' => $visitId]]
            : ['b.patient_id = :p AND (b.visit_id IS NULL OR bv.visit_date <> :today OR bv.status = \'cancelled\')',
                ['p' => $patientId, 'today' => Format::localToday()]];
    }

    /** A test (not laser) in scope reported today. */
    private static function reportedToday(int $patientId, ?int $visitId): bool
    {
        [$where, $params] = self::scope($patientId, $visitId);
        return (bool) Database::value(
            "SELECT 1 FROM diagnostic_bookings b
               JOIN diagnostic_results r ON r.booking_id = b.id
               JOIN price_items pi ON pi.id = b.price_item_id
               LEFT JOIN visits bv ON bv.id = b.visit_id
              WHERE $where AND b.status = 'completed' AND pi.is_laser = 0 AND r.completed_at >= :since
              LIMIT 1",
            $params + ['since' => Format::localTodayUtcStart()]
        );
    }

    /** Another test in scope the patient is checked in for and that is not reported yet. */
    private static function inProgress(int $patientId, ?int $visitId): bool
    {
        [$where, $params] = self::scope($patientId, $visitId);
        return (bool) Database::value(
            "SELECT 1 FROM diagnostic_bookings b LEFT JOIN visits bv ON bv.id = b.visit_id
              WHERE $where AND (b.status = 'arrived' OR (b.status = 'cancellation_requested' AND b.arrived_at IS NOT NULL))
                AND b.arrived_at >= :since
              LIMIT 1",
            $params + ['since' => Format::localTodayUtcStart()]
        );
    }

    /** A free visit for today that waits for the doctor. Returns its id. */
    private static function createReviewVisit(int $patientId, int $userId, string $note, string $bookingNo): int
    {
        $today = Format::localToday();
        $dob = (string) Crypto::decrypt(
            (string) Database::value('SELECT date_of_birth_enc FROM patients WHERE id = :id', ['id' => $patientId]),
            'patients.date_of_birth'
        );
        $key = str_replace('-', '', $today);
        $visitNo = sprintf('%s/%03d', $key, Sequence::next("visit:$key"));
        $visitId = Database::insert(
            "INSERT INTO visits (visit_no, patient_id, visit_date, visit_type, sub_type, destination, status, patient_age_years,
                                 fee_exempt, exemption_reason, created_at, created_by)
             VALUES (:no, :p, :d, 'follow_up', 'doctor_follow_up', 'doctor_room', 'waiting_ophthalmology', :age,
                     1, :reason, UTC_TIMESTAMP(3), :by)",
            [
                'no' => $visitNo, 'p' => $patientId, 'd' => $today, 'age' => min(255, Format::ageOn($dob, $today)),
                'reason' => "Investigation review ($bookingNo)", 'by' => $userId,
            ]
        );
        VisitService::recordStatus($visitId, null, 'waiting_ophthalmology', $userId, $note . ' (new visit, no charge)');
        return $visitId;
    }
}
