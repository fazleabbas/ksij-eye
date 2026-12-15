<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\Database;
use App\Core\Format;
use App\Core\Http\HttpException;

/**
 * Fixed charges raised for a patient with one button: the written Medical History report a patient
 * asks the doctor for, and the replacement of a lost patient card. The amount is the Price List's.
 */
final class PatientCharge
{
    /** Bill source_type => the price item and what the bill says. */
    public const KINDS = [
        'medical_history' => ['price' => 'OTH-MEDICAL-HISTORY', 'label' => 'Medical History report'],
        'lost_card' => ['price' => 'OTH-LOST-CARD', 'label' => 'Lost patient card'],
    ];

    /** The amount to confirm, with an unpaid bill of the same kind and the last one raised, if any. */
    public static function quote(string $kind, int $patientId): array
    {
        self::patient($patientId);
        $item = self::item($kind);
        $last = self::lastBill($kind, $patientId);
        return [
            'kind' => $kind,
            'label' => self::KINDS[$kind]['label'],
            'amount' => (float) $item['unit_price'],
            'unpaid_bill' => $last !== null && in_array($last['status'], BillingService::ACTIVE_STATUSES, true) ? $last['bill_no'] : null,
            'last' => $last === null ? null : ['bill_no' => $last['bill_no'], 'status' => $last['status'], 'created_at' => Format::utc($last['created_at'])],
        ];
    }

    /** Sends the bill to the cashier. One unpaid bill of a kind per patient, so a second click cannot charge twice. */
    public static function raise(string $kind, int $patientId, ?int $visitId, int $userId): array
    {
        return Database::transaction(static function () use ($kind, $patientId, $visitId, $userId): array {
            $patient = self::patient($patientId, true);
            $item = self::item($kind);
            $last = self::lastBill($kind, $patientId);
            if ($last !== null && in_array($last['status'], BillingService::ACTIVE_STATUSES, true)) {
                throw HttpException::conflict('already_billed',
                    "Bill {$last['bill_no']} for this patient's " . self::KINDS[$kind]['label'] . ' is already waiting at the cashier.');
            }
            if ($visitId !== null && !Database::value(
                "SELECT 1 FROM visits WHERE id = :v AND patient_id = :p AND status <> 'cancelled'", ['v' => $visitId, 'p' => $patientId]
            )) {
                throw HttpException::validation(['visit_id' => 'This visit belongs to another patient or was cancelled.']);
            }
            $billId = BillingService::createBill(
                $patientId, $visitId, 'other', $item['name'],
                [['price_item_id' => (int) $item['id'], 'description' => $item['name'], 'quantity' => 1, 'unit_price' => (float) $item['unit_price']]],
                false, null, false, $userId, $kind, $patientId
            );
            $bill = Database::one('SELECT id, bill_no, net_amount, status FROM bills WHERE id = :id', ['id' => $billId]);
            return [
                'id' => (int) $bill['id'], 'bill_no' => $bill['bill_no'], 'amount' => (float) $bill['net_amount'],
                'status' => $bill['status'], 'label' => self::KINDS[$kind]['label'], 'reg_no' => $patient['reg_no'],
            ];
        });
    }

    private static function patient(int $id, bool $lock = false): array
    {
        $patient = Database::one('SELECT id, reg_no, status FROM patients WHERE id = :id' . ($lock ? ' FOR UPDATE' : ''), ['id' => $id])
            ?? throw HttpException::notFound('Patient not found.');
        if ($patient['status'] !== 'active') {
            throw HttpException::conflict('patient_inactive', 'This patient record is not active.');
        }
        return $patient;
    }

    private static function item(string $kind): array
    {
        $item = Database::one(
            'SELECT id, name, unit_price FROM price_items WHERE code = :c AND is_active = 1', ['c' => self::KINDS[$kind]['price']]
        );
        if ($item === null || (float) $item['unit_price'] <= 0) {
            throw HttpException::conflict('price_not_configured',
                'There is no active price for "' . self::KINDS[$kind]['label'] . '". An administrator must set it in the Price List.');
        }
        return $item;
    }

    private static function lastBill(string $kind, int $patientId): ?array
    {
        return Database::one(
            "SELECT bill_no, status, created_at FROM bills
              WHERE patient_id = :p AND source_type = :k AND status <> 'cancelled' ORDER BY id DESC LIMIT 1",
            ['p' => $patientId, 'k' => $kind]
        );
    }
}
