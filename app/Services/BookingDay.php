<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\Database;
use App\Core\Format;
use App\Core\Http\HttpException;
use App\Core\Sequence;

/**
 * A patient's number for the day on diagnostic and theatre bookings. Numbers are given in booking
 * order, one per patient per day, and stay fixed: a cancellation or a move renumbers nobody else.
 */
final class BookingDay
{
    private const TABLES = ['diagnostic' => 'diagnostic_bookings', 'theatre' => 'theatre_bookings'];

    /** Numbers a booking for the day it is scheduled; one already numbered for that day keeps its number. */
    public static function assign(string $kind, int $bookingId): void
    {
        $table = self::TABLES[$kind];
        $booking = Database::one("SELECT patient_id, scheduled_for, day_date, day_no FROM $table WHERE id = :id", ['id' => $bookingId]);
        $day = (new \DateTimeImmutable($booking['scheduled_for'], new \DateTimeZone('UTC')))
            ->setTimezone(new \DateTimeZone(Format::LOCAL_TZ))->format('Y-m-d');
        if ($booking['day_no'] !== null && $booking['day_date'] === $day) {
            return;
        }
        // Holding this row's lock makes others booking the same day wait their turn.
        Sequence::next("dayno:$kind:$day");
        $number = self::patientNumber($table, $day, (int) $booking['patient_id'], $bookingId, true)
            ?? 1 + (int) Database::value("SELECT MAX(day_no) FROM $table WHERE day_date = :d FOR UPDATE", ['d' => $day]);
        Database::execute("UPDATE $table SET day_date = :d, day_no = :n WHERE id = :id", ['d' => $day, 'n' => $number, 'id' => $bookingId]);
    }

    /** How full a day is, and the number this patient has or would get. */
    public static function summary(string $kind, string $day, int $patientId, int $bookingId): array
    {
        if (!Format::isDate($day)) {
            throw HttpException::validation(['date' => 'Choose a date.']);
        }
        $table = self::TABLES[$kind];
        $own = null;
        if ($bookingId > 0) {
            $own = Database::value(
                "SELECT day_no FROM $table WHERE id = :id AND day_date = :d AND status <> 'cancelled'",
                ['id' => $bookingId, 'd' => $day]
            ) ?: null;
        }
        $own ??= $patientId > 0 ? self::patientNumber($table, $day, $patientId, $bookingId) : null;
        return [
            'date' => $day,
            'booked' => (int) Database::value(
                "SELECT COUNT(DISTINCT patient_id) FROM $table WHERE day_date = :d AND status <> 'cancelled'", ['d' => $day]
            ),
            'number' => $own === null
                ? 1 + (int) Database::value("SELECT MAX(day_no) FROM $table WHERE day_date = :d", ['d' => $day])
                : (int) $own,
            'already_booked' => $own !== null,
        ];
    }

    private static function patientNumber(string $table, string $day, int $patientId, int $exceptId, bool $lock = false): ?int
    {
        $number = Database::value(
            "SELECT day_no FROM $table WHERE day_date = :d AND patient_id = :p AND id <> :id AND status <> 'cancelled'
              ORDER BY day_no LIMIT 1" . ($lock ? ' FOR UPDATE' : ''),
            ['d' => $day, 'p' => $patientId, 'id' => $exceptId]
        );
        return $number ? (int) $number : null;
    }
}
