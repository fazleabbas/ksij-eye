<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\AuthContext;
use App\Core\Crypto;
use App\Core\Database;
use App\Core\Format;
use App\Core\Http\HttpException;
use App\Core\Settings;

/**
 * The Ministry of Health Cataract Form (National Eye Care Program), one per operated eye of a
 * cataract case. What the system already knows is offered as an answer; staff may change it.
 * The answers use the codes printed on the form and are stored encrypted as one document.
 */
final class CataractFormService
{
    /** Surgeries and procedures whose case carries the form (matched against the price list name). */
    public const CATARACT_NAMES = 'cataract|phaco|sics|ecce|icce';

    /** Vision categories 1–13 of the form for the values our screens record. CF without a distance has no sure category. */
    private const VA_CATEGORY = [
        '6/5' => 1, '6/6' => 1, '6/7.5' => 2, '6/9' => 2, '6/12' => 3, '6/18' => 4, '6/24' => 5, '6/36' => 6, '6/60' => 7,
        '5/60' => 8, '4/60' => 8, '3/60' => 8, 'CF 3M' => 8, '2/60' => 9, '1/60' => 9, 'CF 2M' => 9, 'CF 1M' => 9,
        'HM' => 10, 'PL' => 10, 'PL+' => 10, 'NPL' => 11,
    ];

    private const VA = ['int', 1, 13];
    private const VISITS = ['d', 'w1', 'w4', 'w12'];

    /** Answer => its rule: text (length), int / decimal (from, to), date, or a list of allowed words. */
    private static function rules(): array
    {
        $rules = [
            'name' => ['text', 200], 'address' => ['text', 300], 'sex' => ['int', 1, 2], 'reg' => ['text', 30], 'age' => ['int', 0, 130],
            'dis' => ['list', ['Y', 'N']], 'disx' => ['text', 100],
            'vaPR' => self::VA, 'vaPL' => self::VA, 'vaBR' => self::VA, 'vaBL' => self::VA,
            'lensR' => ['int', 1, 7], 'lensL' => ['int', 1, 7], 'path' => ['int', 1, 6], 'pathx' => ['text', 200], 'clin' => ['text', 1000],
            'k1' => ['decimal', 20, 80], 'k2' => ['decimal', 20, 80], 'sp' => ['decimal', -40, 40], 'cyl' => ['decimal', -20, 20],
            'axis' => ['int', 0, 180], 'target' => ['decimal', -20, 20], 'al' => ['decimal', 10, 45],
            'date' => ['date'], 'place' => ['int', 1, 3], 'type' => ['int', 1, 4], 'iol' => ['int', 1, 3],
            'hosp' => ['text', 40], 'surgeon' => ['text', 100], 'train' => ['int', 1, 3], 'comp' => ['int', 1, 9],
            'section' => ['int', 1, 3], 'capsu' => ['int', 1, 4], 'ioltype' => ['text', 60], 'iolpow' => ['decimal', -20, 60],
            'suture' => ['int', 1, 3], 'nsut' => ['int', 0, 30], 'days' => ['int', 0, 99],
        ];
        foreach (self::VISITS as $visit) {
            if ($visit !== 'd') {
                $rules["{$visit}date"] = ['date'];
            }
            $rules += [
                "{$visit}p" => self::VA, "{$visit}b" => self::VA, "{$visit}c" => ['int', 1, $visit === 'd' ? 3 : 4],
                "{$visit}sp" => ['decimal', -40, 40], "{$visit}cy" => ['decimal', -20, 20], "{$visit}ax" => ['int', 0, 180],
            ];
        }
        return $rules;
    }

    /** The hospital's number on the ministry's forms. */
    public static function hospitalId(): string
    {
        return Settings::all()['clinic.moh_hospital_id'] ?? 'KSICEC-12027';
    }

    // ─── The list ────────────────────────────────────────────────────────

    /** Cataract cases, latest first, with which eyes have a saved form. $state: '', 'missing' or 'saved'. */
    public static function cases(?string $search, string $state, int $page, int $perPage): array
    {
        $where = [TheatreService::IS_CATARACT, "b.status <> 'cancelled'"];
        $params = [];
        if ($condition = PatientService::searchCondition((string) $search)) {
            [$where[], $params] = $condition;
        }
        $saved = '(SELECT COUNT(*) FROM theatre_cataract_forms f WHERE f.booking_id = b.id)';
        if ($state === 'missing') {
            $where[] = "$saved < IF(b.eye = 'both', 2, 1)";
        } elseif ($state === 'saved') {
            $where[] = "$saved > 0";
        }
        $from = ' FROM theatre_bookings b JOIN patients p ON p.id = b.patient_id LEFT JOIN price_items si ON si.id = b.surgery_item_id
            LEFT JOIN theatre_operations o ON o.booking_id = b.id WHERE ' . implode(' AND ', $where);
        $offset = ($page - 1) * $perPage;
        $rows = Database::all(
            "SELECT b.id, b.booking_no, b.eye, b.status, b.scheduled_for, si.name AS surgery, IF(o.status = 'completed', COALESCE(o.ended_at, o.started_at), NULL) AS operated_at,
                    (SELECT GROUP_CONCAT(f.eye) FROM theatre_cataract_forms f WHERE f.booking_id = b.id) AS forms,
                    p.id AS patient_id, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc, p.gender, p.date_of_birth_enc
             $from ORDER BY b.scheduled_for DESC, b.id DESC LIMIT $perPage OFFSET $offset",
            $params
        );
        return [
            'cases' => array_map(static fn (array $r) => [
                'booking_id' => (int) $r['id'], 'booking_no' => $r['booking_no'], 'status' => $r['status'], 'surgery' => $r['surgery'],
                'scheduled_for' => Format::utc($r['scheduled_for']), 'operated_at' => Format::utc($r['operated_at']),
                'eyes' => self::eyes($r['eye']), 'saved' => $r['forms'] === null ? [] : explode(',', $r['forms']),
                'patient' => PatientService::brief($r),
            ], $rows),
            'total' => (int) Database::value("SELECT COUNT(*)$from", $params),
            'page' => $page,
            'per_page' => $perPage,
        ];
    }

    // ─── One form ────────────────────────────────────────────────────────

    /** The form of one eye: the saved answers, brought up to date from the records ('filled' names those not saved yet). */
    public static function show(int $bookingId, ?string $eye): array
    {
        $booking = self::booking($bookingId);
        $eye = self::eye($booking, $eye);
        $suggested = self::suggest($booking, $eye);
        $row = Database::one(
            "SELECT f.*, TRIM(CONCAT_WS(' ', cu.first_name, cu.last_name)) AS created_by_name, TRIM(CONCAT_WS(' ', uu.first_name, uu.last_name)) AS updated_by_name
               FROM theatre_cataract_forms f JOIN users cu ON cu.id = f.created_by LEFT JOIN users uu ON uu.id = f.updated_by
              WHERE f.booking_id = :b AND f.eye = :e",
            ['b' => $bookingId, 'e' => $eye]
        );
        $answers = $suggested;
        $filled = array_keys($suggested);
        if ($row !== null) {
            $stored = self::decode($row['answers_enc']);
            $answers = $stored['answers'];
            $filled = [];
            // A record made or corrected since the last save still reaches the form, unless staff wrote something else there.
            foreach ($suggested as $key => $value) {
                $before = $stored['suggested'][$key] ?? null;
                $current = $answers[$key] ?? null;
                if ($value !== $before && $current !== $value && ($current === null || $current === $before)) {
                    $answers[$key] = $value;
                    $filled[] = $key;
                }
            }
        }
        return [
            'booking_id' => $bookingId, 'booking_no' => $booking['booking_no'], 'patient_id' => (int) $booking['patient_id'],
            'eye' => $eye, 'eyes' => self::eyes($booking['eye']), 'case_status' => $booking['status'],
            'answers' => (object) (['eye' => $eye === 'right' ? '1' : '2'] + $answers),
            'filled' => $filled,
            'saved' => $row !== null,
            'row_version' => $row === null ? 0 : (int) $row['row_version'],
            'saved_at' => $row === null ? null : Format::utc($row['updated_at'] ?? $row['created_at']),
            'saved_by' => $row === null ? null : ($row['updated_by_name'] ?: $row['created_by_name']),
        ];
    }

    /** Returns the names of the answers that changed. */
    public static function save(int $bookingId, ?string $eye, array $input, int $rowVersion, AuthContext $ctx): array
    {
        return Database::transaction(static function () use ($bookingId, $eye, $input, $rowVersion, $ctx): array {
            TheatreService::lock($bookingId);
            $booking = self::booking($bookingId);
            if ($booking['status'] === 'cancelled') {
                throw HttpException::conflict('booking_state', 'This case was cancelled, so its form can no longer be changed.');
            }
            $eye = self::eye($booking, $eye);
            $suggested = self::suggest($booking, $eye);
            $answers = self::validate($input, $suggested['date'] ?? null);
            $row = Database::one('SELECT answers_enc, row_version FROM theatre_cataract_forms WHERE booking_id = :b AND eye = :e FOR UPDATE',
                ['b' => $bookingId, 'e' => $eye]);
            if ((int) ($row['row_version'] ?? 0) !== $rowVersion) {
                throw HttpException::conflict('stale_record', 'Someone else saved this form while you had it open. Open it again to see their changes.');
            }
            $document = Crypto::encrypt(json_encode(['answers' => $answers, 'suggested' => $suggested], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE),
                'theatre_cataract_forms.answers');
            if ($row === null) {
                Database::execute(
                    'INSERT INTO theatre_cataract_forms (booking_id, eye, patient_id, answers_enc, created_at, created_by)
                     VALUES (:b, :e, :p, :a, UTC_TIMESTAMP(3), :by)',
                    ['b' => $bookingId, 'e' => $eye, 'p' => (int) $booking['patient_id'], 'a' => $document, 'by' => $ctx->userId]
                );
                return array_keys($answers);
            }
            Database::execute(
                'UPDATE theatre_cataract_forms SET answers_enc = :a, updated_at = UTC_TIMESTAMP(3), updated_by = :by, row_version = row_version + 1
                  WHERE booking_id = :b AND eye = :e',
                ['a' => $document, 'by' => $ctx->userId, 'b' => $bookingId, 'e' => $eye]
            );
            $before = self::decode($row['answers_enc'])['answers'];
            return array_values(array_filter(array_keys($before + $answers), static fn (string $k) => ($before[$k] ?? null) !== ($answers[$k] ?? null)));
        });
    }

    private static function booking(int $id): array
    {
        $booking = TheatreService::find($id);
        if (!(bool) $booking['is_cataract']) {
            throw HttpException::conflict('not_cataract', 'The Cataract Form is only for cataract operations.');
        }
        return $booking;
    }

    /** @return list<string> */
    private static function eyes(string $eye): array
    {
        return $eye === 'both' ? ['right', 'left'] : [$eye];
    }

    private static function eye(array $booking, ?string $eye): string
    {
        $eyes = self::eyes($booking['eye']);
        if ($eye === null || $eye === '') {
            return $eyes[0];
        }
        return in_array($eye, $eyes, true) ? $eye : throw HttpException::validation(['eye' => 'This eye is not part of the operation.']);
    }

    private static function decode(string $blob): array
    {
        return json_decode((string) Crypto::decrypt($blob, 'theatre_cataract_forms.answers'), true, 8, JSON_THROW_ON_ERROR);
    }

    /** Only answered questions are kept; every value is text, as written on the form. */
    private static function validate(array $input, ?string $operatedOn): array
    {
        $answers = $errors = [];
        foreach (self::rules() as $key => $rule) {
            $value = $input[$key] ?? null;
            if ($value === null || $value === '') {
                continue;
            }
            if (!is_scalar($value) || is_bool($value) || !mb_check_encoding((string) $value, 'UTF-8')) {
                $errors[$key] = 'Invalid value.';
                continue;
            }
            $value = trim((string) $value);
            if ($value === '') {
                continue;
            }
            $error = match ($rule[0]) {
                'text' => mb_strlen($value) > $rule[1] ? "Use at most {$rule[1]} characters." : null,
                'list' => in_array($value, $rule[1], true) ? null : 'Choose an answer from the form.',
                'date' => !Format::isDate($value) ? 'Use a valid date.' : ($value > Format::localToday() ? 'This date is in the future.' : null),
                'int' => preg_match('/^\d{1,3}$/', $value) && (int) $value >= $rule[1] && (int) $value <= $rule[2]
                    ? null : "Use a whole number from {$rule[1]} to {$rule[2]}.",
                'decimal' => preg_match('/^[+-]?\d{1,3}(\.\d{1,2})?$/', $value) && (float) $value >= $rule[1] && (float) $value <= $rule[2]
                    ? null : "Use a number from {$rule[1]} to {$rule[2]}, with at most two decimals.",
            };
            // The box on the paper holds no more, and the form must stay on one page.
            if ($key === 'clin' && substr_count($value, "\n") >= 25) {
                $error = 'Use at most 25 lines.';
            }
            if ($error !== null) {
                $errors[$key] = $error;
            } else {
                $answers[$key] = $rule[0] === 'int' ? (string) (int) $value : $value;
            }
        }
        $operatedOn = $answers['date'] ?? $operatedOn;
        foreach (self::VISITS as $visit) {
            $date = $answers["{$visit}date"] ?? null;
            if ($date !== null && $operatedOn !== null && $date < $operatedOn) {
                $errors["{$visit}date"] = 'This date is before the operation.';
            }
        }
        if ($errors) {
            throw HttpException::validation($errors);
        }
        return $answers;
    }

    // ─── What the records already say ────────────────────────────────────

    /** @return array<string, string> */
    private static function suggest(array $booking, string $eye): array
    {
        $id = (int) $booking['id'];
        $patient = PatientService::brief($booking);
        $address = Crypto::decrypt(Database::value('SELECT address_enc FROM patients WHERE id = :id', ['id' => (int) $booking['patient_id']]), 'patients.address');
        $operated = $booking['operation_status'] === 'completed' ? Format::localDate($booking['ended_at'] ?? $booking['started_at']) : null;
        $dob = (string) Crypto::decrypt($booking['date_of_birth_enc'], 'patients.date_of_birth');
        // One set of measurements cannot serve two eyes: with both on the booking, each takes Optometry's own.
        $biometry = $booking['eye'] === 'both'
            ? TheatreService::optometryBiometry((int) $booking['patient_id'])[$eye]
            : TheatreService::biometryFor($booking);
        $preop = Database::one('SELECT va_right, va_left FROM theatre_preop_assessments WHERE booking_id = :b', ['b' => $id]);
        $names = implode(' ', array_column(Database::all(
            'SELECT pi.name FROM theatre_booking_procedures tp JOIN price_items pi ON pi.id = tp.price_item_id WHERE tp.booking_id = :b', ['b' => $id]
        ), 'name')) . ' ' . $booking['surgery_name'];

        $out = [
            'name' => $patient['full_name'],
            'address' => $address,
            'sex' => ['male' => '1', 'female' => '2'][$booking['gender']] ?? null,
            'reg' => $booking['reg_no'],
            'age' => $dob === '' ? null : (string) max(0, Format::ageOn($dob, $operated ?? (string) Format::localDate($booking['scheduled_for']))),
            'vaPR' => self::vaCategory($preop['va_right'] ?? null),
            'vaPL' => self::vaCategory($preop['va_left'] ?? null),
            'k1' => self::number($biometry['flat_k'] ?? null),
            'k2' => self::number($biometry['steep_k'] ?? null),
            'al' => self::number($biometry['axial_length'] ?? null),
            'ioltype' => ($biometry['iol_model'] ?? '') ?: null,
            'iolpow' => self::number($biometry['iol_power'] ?? null),
            'date' => $operated,
            'type' => match (true) {
                (bool) preg_match('/phaco/i', $names) => '4', (bool) preg_match('/sics/i', $names) => '3',
                (bool) preg_match('/\becce\b/i', $names) => '2', (bool) preg_match('/\bicce\b/i', $names) => '1', default => null,
            },
            'hosp' => self::hospitalId(),
            'surgeon' => $booking['performed_name'] ?: $booking['surgeon_name'],
        ];
        return array_map('strval', array_filter($out + self::reviews($id, $eye, $operated), static fn (?string $v) => $v !== null && $v !== ''));
    }

    /** Section D from the completed Post-Op reviews: the first review with a vision in each period after the operation. */
    private static function reviews(int $bookingId, string $eye, ?string $operated): array
    {
        $out = [];
        if ($operated === null) {
            return $out;
        }
        foreach (Database::all(
            "SELECT visit_date, va_$eye AS va FROM theatre_postop_visits WHERE booking_id = :b AND status = 'completed' ORDER BY visit_date, visit_number",
            ['b' => $bookingId]
        ) as $review) {
            $days = (int) (new \DateTimeImmutable($operated))->diff(new \DateTimeImmutable($review['visit_date']))->format('%r%a');
            $va = self::vaCategory($review['va']);
            if ($va === null || $days < 0) {
                continue;
            }
            $visit = match (true) { $days < 7 => 'd', $days < 28 => 'w1', $days < 84 => 'w4', default => 'w12' };
            if (!isset($out["{$visit}p"])) {
                $out["{$visit}p"] = $va;
                $out[$visit === 'd' ? 'days' : "{$visit}date"] = $visit === 'd' ? (string) $days : $review['visit_date'];
            }
        }
        return $out;
    }

    private static function vaCategory(?string $va): ?string
    {
        $category = self::VA_CATEGORY[mb_strtoupper(trim((string) $va))] ?? null;
        return $category === null ? null : (string) $category;
    }

    private static function number(mixed $value): ?string
    {
        return $value === null || $value === '' ? null : (string) round((float) $value, 2);
    }
}
