<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\AuthContext;
use App\Core\Crypto;
use App\Core\Database;
use App\Core\Format;
use App\Core\Http\HttpException;

/**
 * Nursing Interaction: irrigation, subconjunctival injection and IM medication written down by the
 * nurses. There is no charge. Whoever wrote an entry may correct it for as long as a clinical record.
 */
final class NursingService
{
    public const FIELDS = ['irrigation', 'subconjunctival', 'im_medication'];

    private const SELECT = "SELECT n.*, v.visit_no, p.reg_no, TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) AS created_by_name
           FROM nursing_interactions n JOIN users u ON u.id = n.created_by JOIN patients p ON p.id = n.patient_id LEFT JOIN visits v ON v.id = n.visit_id";

    /** Today's patients, whatever the visit is for, with how many entries they have today. */
    public static function today(string $search): array
    {
        $where = ['v.visit_date = :d', "v.status <> 'cancelled'"];
        $params = ['d' => Format::localToday(), 'start' => Format::localTodayUtcStart()];
        if ($condition = PatientService::searchCondition($search)) {
            [$where[], $found] = $condition;
            $params += $found;
        }
        $seen = [];
        foreach (Database::all(
            'SELECT v.id, v.visit_no, v.status, p.id AS patient_id, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc, p.gender, p.date_of_birth_enc,
                    (SELECT COUNT(*) FROM nursing_interactions n WHERE n.patient_id = p.id AND n.created_at >= :start) AS entries
               FROM visits v JOIN patients p ON p.id = v.patient_id
              WHERE ' . implode(' AND ', $where) . ' ORDER BY v.id DESC LIMIT 300',
            $params
        ) as $r) {
            // A patient with two visits today is listed once, with the latest.
            $seen[(int) $r['patient_id']] ??= [
                'patient' => PatientService::clinicalBrief($r), 'visit_no' => $r['visit_no'], 'status' => $r['status'], 'entries' => (int) $r['entries'],
            ];
        }
        return array_values($seen);
    }

    /** Newest first; with $ctx, also until when that person may correct each entry. */
    public static function forPatient(int $patientId, ?AuthContext $ctx = null): array
    {
        return array_map(static fn (array $r) => self::present($r, $ctx), Database::all(
            self::SELECT . ' WHERE n.patient_id = :p ORDER BY n.created_at DESC, n.id DESC LIMIT 100', ['p' => $patientId]
        ));
    }

    /** @param array<string, ?string> $texts */
    public static function record(int $patientId, array $texts, AuthContext $ctx): array
    {
        if (!Database::value('SELECT 1 FROM patients WHERE id = :id', ['id' => $patientId])) {
            throw HttpException::notFound('Patient not found.');
        }
        self::assertSomething($texts);
        $visitId = Database::value(
            "SELECT id FROM visits WHERE patient_id = :p AND visit_date = :d AND status <> 'cancelled' ORDER BY id DESC LIMIT 1",
            ['p' => $patientId, 'd' => Format::localToday()]
        );
        $id = Database::insert(
            'INSERT INTO nursing_interactions (patient_id, visit_id, irrigation_enc, subconjunctival_enc, im_medication_enc, created_at, created_by)
             VALUES (:p, :v, :irrigation, :subconjunctival, :im_medication, UTC_TIMESTAMP(3), :by)',
            self::encrypted($texts) + ['p' => $patientId, 'v' => $visitId ? (int) $visitId : null, 'by' => $ctx->userId]
        );
        return self::find($id, $ctx);
    }

    /**
     * @param array<string, ?string> $texts
     * @return array{0: array, 1: string[]} the entry and the fields that changed
     */
    public static function correct(int $id, array $texts, int $rowVersion, AuthContext $ctx): array
    {
        self::assertSomething($texts);
        $row = Database::one('SELECT * FROM nursing_interactions WHERE id = :id FOR UPDATE', ['id' => $id])
            ?? throw HttpException::notFound('Entry not found.');
        if (self::correctableUntil($row, $ctx) === null) {
            throw HttpException::conflict('record_locked', 'Only the person who wrote this entry can correct it, for a limited time. Add a new entry instead.');
        }
        if ($rowVersion !== (int) $row['row_version']) {
            throw HttpException::conflict('stale_record', 'This entry was changed meanwhile. Reload it and try again.');
        }
        $before = self::texts($row);
        Database::execute(
            'UPDATE nursing_interactions SET irrigation_enc = :irrigation, subconjunctival_enc = :subconjunctival, im_medication_enc = :im_medication,
                    updated_at = UTC_TIMESTAMP(3), updated_by = :by, row_version = row_version + 1 WHERE id = :id',
            self::encrypted($texts) + ['by' => $ctx->userId, 'id' => $id]
        );
        return [self::find($id, $ctx), ClinicalService::changedFields($before, $texts)];
    }

    // ─── Internals ───────────────────────────────────────────────────────

    private static function find(int $id, AuthContext $ctx): array
    {
        return self::present(Database::one(self::SELECT . ' WHERE n.id = :id', ['id' => $id]), $ctx);
    }

    private static function present(array $r, ?AuthContext $ctx): array
    {
        return self::texts($r) + [
            'id' => (int) $r['id'], 'patient_id' => (int) $r['patient_id'], 'reg_no' => $r['reg_no'], 'visit_no' => $r['visit_no'],
            'created_at' => Format::utc($r['created_at']), 'created_by' => $r['created_by_name'], 'updated_at' => Format::utc($r['updated_at']),
            'correctable_until' => $ctx === null ? null : Format::utc(self::correctableUntil($r, $ctx)),
            'row_version' => (int) $r['row_version'],
        ];
    }

    private static function correctableUntil(array $row, AuthContext $ctx): ?string
    {
        return $ctx->can('nursing.record')
            ? ClinicalService::correctableUntil(['status' => 'completed', 'completed_by' => $row['created_by'], 'completed_at' => $row['created_at']], $ctx)
            : null;
    }

    /** @return array<string, ?string> */
    private static function texts(array $row): array
    {
        $out = [];
        foreach (self::FIELDS as $field) {
            $out[$field] = Crypto::decrypt($row["{$field}_enc"], "nursing_interactions.$field");
        }
        return $out;
    }

    private static function encrypted(array $texts): array
    {
        $out = [];
        foreach (self::FIELDS as $field) {
            $out[$field] = Crypto::encrypt($texts[$field], "nursing_interactions.$field");
        }
        return $out;
    }

    private static function assertSomething(array $texts): void
    {
        if (array_filter($texts, static fn (?string $t) => $t !== null) === []) {
            throw HttpException::validation(['irrigation' => 'Write what was done in at least one of the boxes.']);
        }
    }
}
