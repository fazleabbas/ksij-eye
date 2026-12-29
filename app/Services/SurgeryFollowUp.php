<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\Database;
use App\Core\Format;
use App\Core\Settings;

/**
 * The follow-up period after surgery (14 days unless the administrator changes it). It sets the
 * review date offered to the staff, and every review inside it is a free consultation.
 */
final class SurgeryFollowUp
{
    public static function days(): int
    {
        return Settings::int('visits.surgery_follow_up_days', 14);
    }

    /**
     * The patient's latest operation still inside the follow-up period, or null. Only an operation
     * Intra-Op has completed counts, from the day it ended; the last day of the period is included.
     *
     * @return array{booking_no: string, operated_on: string, until: string}|null
     */
    public static function current(int $patientId): ?array
    {
        $days = self::days();
        if ($days <= 0) {
            return null;
        }
        $operation = Database::one(
            "SELECT b.booking_no, COALESCE(o.ended_at, o.started_at, o.completed_at) AS operated_at
               FROM theatre_operations o JOIN theatre_bookings b ON b.id = o.booking_id
              WHERE o.patient_id = :p AND o.status = 'completed' AND b.status IN ('post_op', 'discharged')
              ORDER BY operated_at DESC, o.id DESC LIMIT 1",
            ['p' => $patientId]
        );
        if ($operation === null) {
            return null;
        }
        $operatedOn = Format::localDate($operation['operated_at']);
        $until = (new \DateTimeImmutable($operatedOn))->modify("+$days days")->format('Y-m-d');
        return $until < Format::localToday() ? null : [
            'booking_no' => $operation['booking_no'], 'operated_on' => $operatedOn, 'until' => $until,
        ];
    }
}
