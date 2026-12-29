<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\AuthContext;
use App\Core\Crypto;
use App\Core\Database;
use App\Core\Format;
use App\Core\Http\HttpException;
use App\Core\Sequence;

/**
 * Spectacle prescriptions the Optical Room records for people who are not patients: tested here
 * by the optician, or brought from elsewhere. It may be printed on its own, or an order made from it.
 */
final class ExternalPrescriptionService
{
    private const CONTEXT = 'optical_external_prescriptions.rx';

    /** Once spectacles are being made from it, a prescription stands as it is. */
    private const IN_WORK = "EXISTS (SELECT 1 FROM optical_orders o WHERE o.external_rx_id = x.id AND o.status NOT IN ('ordered', 'cancelled'))";

    private const SELECT = 'SELECT x.*, w.walkin_no, w.name_enc, w.phone_enc, w.gender, w.age_years, ' . self::IN_WORK . " AS in_work,
            (SELECT GROUP_CONCAT(o.order_no ORDER BY o.id SEPARATOR ', ') FROM optical_orders o WHERE o.external_rx_id = x.id AND o.status <> 'cancelled') AS orders,
            TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) AS created_by_name
       FROM optical_external_prescriptions x
       JOIN pharmacy_walkins w ON w.id = x.walkin_id
       JOIN users u ON u.id = x.created_by";

    /** Newest first. Names are encrypted, so a search is matched after reading them. */
    public static function list(string $search, int $page, int $perPage): array
    {
        $offset = ($page - 1) * $perPage;
        $needle = mb_strtolower(trim($search));
        if ($needle === '') {
            $rows = array_map(self::present(...), Database::all(self::SELECT . " ORDER BY x.id DESC LIMIT $perPage OFFSET $offset"));
            $total = (int) Database::value('SELECT COUNT(*) FROM optical_external_prescriptions');
        } else {
            $digits = ltrim((string) preg_replace('/\D/', '', $needle), '0');
            $found = [];
            foreach (Database::all('SELECT x.id, x.rx_no, w.walkin_no, w.name_enc, w.phone_enc FROM optical_external_prescriptions x
                JOIN pharmacy_walkins w ON w.id = x.walkin_id ORDER BY x.id DESC') as $r) {
                $phone = (string) preg_replace('/\D/', '', (string) Crypto::decrypt($r['phone_enc'], 'pharmacy_walkins.phone'));
                $text = mb_strtolower("{$r['rx_no']} {$r['walkin_no']} " . Crypto::decrypt($r['name_enc'], 'pharmacy_walkins.name'));
                if (str_contains($text, $needle) || (strlen($digits) >= 3 && !preg_match('/\pL/u', $needle) && str_contains($phone, $digits))) {
                    $found[] = (int) $r['id'];
                }
            }
            $total = count($found);
            $rows = [];
            if ($ids = array_slice($found, $offset, $perPage)) {
                [$in, $params] = Database::in('i', $ids);
                $rows = array_map(self::present(...), Database::all(self::SELECT . " WHERE x.id IN ($in) ORDER BY x.id DESC", $params));
            }
        }
        return ['prescriptions' => $rows, 'total' => $total, 'page' => $page, 'per_page' => $perPage];
    }

    public static function show(int $id): array
    {
        return self::present(self::find($id));
    }

    /** The prescription, locked, for an order that is being made from it. */
    public static function lock(int $id): array
    {
        Database::one('SELECT id FROM optical_external_prescriptions WHERE id = :id FOR UPDATE', ['id' => $id]);
        return self::find($id);
    }

    /**
     * @param array{name:string, phone:string, gender:?string, age:?int} $customer
     * @param array{refraction:array, prescribed_by:?string, remarks:?string} $rx
     */
    public static function create(array $customer, string $prescribedOn, array $rx, AuthContext $ctx): array
    {
        return Database::transaction(static function () use ($customer, $prescribedOn, $rx, $ctx): array {
            $key = Format::localDateKey();
            return self::show(Database::insert(
                'INSERT INTO optical_external_prescriptions (rx_no, walkin_id, prescribed_on, rx_enc, created_at, created_by)
                 VALUES (:no, :walkin, :on, :rx, UTC_TIMESTAMP(3), :by)',
                ['no' => sprintf('ERX-%s-%03d', $key, Sequence::next("external_rx:$key")), 'walkin' => PharmacyService::createWalkin($customer, $ctx->userId),
                 'on' => $prescribedOn, 'rx' => self::encode($rx), 'by' => $ctx->userId]
            ));
        });
    }

    public static function update(int $id, array $customer, string $prescribedOn, array $rx, int $rowVersion, AuthContext $ctx): array
    {
        return Database::transaction(static function () use ($id, $customer, $prescribedOn, $rx, $rowVersion, $ctx): array {
            $row = self::lock($id);
            if ((int) $row['row_version'] !== $rowVersion) {
                throw HttpException::conflict('stale_record', 'Someone else changed this prescription while you had it open. Open it again to see their changes.');
            }
            if ((bool) $row['in_work']) {
                throw HttpException::conflict('rx_in_work', 'Spectacles are already being made from this prescription, so it can no longer be changed. Record a new one instead.');
            }
            PharmacyService::updateWalkin((int) $row['walkin_id'], $customer);
            Database::execute(
                'UPDATE optical_external_prescriptions SET prescribed_on = :on, rx_enc = :rx, updated_at = UTC_TIMESTAMP(3), updated_by = :by, row_version = row_version + 1 WHERE id = :id',
                ['on' => $prescribedOn, 'rx' => self::encode($rx), 'by' => $ctx->userId, 'id' => $id]
            );
            return self::show($id);
        });
    }

    private static function find(int $id): array
    {
        return Database::one(self::SELECT . ' WHERE x.id = :id', ['id' => $id]) ?? throw HttpException::notFound('Prescription not found.');
    }

    private static function encode(array $rx): string
    {
        return (string) Crypto::encrypt(json_encode($rx, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE), self::CONTEXT);
    }

    /** In the shape the Optical Room already shows a prescription from Optometry. */
    private static function present(array $r): array
    {
        $rx = json_decode((string) Crypto::decrypt($r['rx_enc'], self::CONTEXT), true, 8, JSON_THROW_ON_ERROR);
        return [
            'external_rx_id' => (int) $r['id'],
            'rx_no' => $r['rx_no'],
            'final' => $rx['refraction'],
            'prescribed_on' => $r['prescribed_on'],
            'prescribed_by' => $rx['prescribed_by'],
            'remarks' => $rx['remarks'],
            'recorded_by' => $r['created_by_name'],
            'recorded_at' => Format::utc($r['created_at']),
            'orders' => $r['orders'],
            'can_edit' => !(bool) $r['in_work'],
            'row_version' => (int) $r['row_version'],
            'patient' => [
                'id' => null, 'reg_no' => $r['walkin_no'], 'gender' => $r['gender'],
                'full_name' => (string) Crypto::decrypt($r['name_enc'], 'pharmacy_walkins.name'),
                'age' => $r['age_years'] === null ? null : (int) $r['age_years'],
                'phone' => Crypto::decrypt($r['phone_enc'], 'pharmacy_walkins.phone'),
            ],
        ];
    }
}
