<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\AuthContext;
use App\Core\Crypto;
use App\Core\Database;
use App\Core\Format;
use App\Core\Http\HttpException;

/**
 * "Invoice Discount": the part of a bill a sponsor pays later (bills.sponsor_amount). All the bills of
 * one sponsor raised in one month are one invoice. Marking it paid records one sponsor payment covering
 * every bill still owed; the money then counts as collected on the day it was received.
 */
final class SponsorInvoiceService
{
    /** The fixed value of the discount type; administrators may still change its label. */
    public const DISCOUNT_TYPE = 'Invoice Discount';
    public const NOT_STATED = 'Sponsor not stated';
    public const METHODS = ['bank_transfer', 'cheque', 'lipa_number', 'cash'];

    /** Bills on an invoice: still owed (a cancelled bill is not), or covered by a payment. */
    public const COUNTED = "(b.sponsor_amount > 0 AND (b.status <> 'cancelled' OR b.sponsor_payment_id IS NOT NULL))";

    private const MONTH = "DATE_FORMAT(CONVERT_TZ(b.created_at, '+00:00', '+03:00'), '%Y-%m')";

    /** Discount types reach us as the list's value (cashier) or its label (optical). */
    public static function isInvoiceType(?string $type): bool
    {
        if ($type === null || $type === '') {
            return false;
        }
        return $type === self::DISCOUNT_TYPE || $type === (string) Database::value(
            "SELECT label FROM lookup_values WHERE list_code = 'discount_type' AND value = :v", ['v' => self::DISCOUNT_TYPE]
        );
    }

    /**
     * The sponsor for a discount request. An Invoice Discount needs one from the list; any other
     * discount keeps the free-text sponsor / authority.
     * @return array{id: ?int, name: ?string}
     */
    public static function forRequest(string $discountType, mixed $sponsorId, ?string $typed, array $bill): array
    {
        if (!self::isInvoiceType($discountType)) {
            return ['id' => null, 'name' => $typed === '' ? null : $typed];
        }
        $sponsor = self::sponsor($sponsorId);
        self::assertBillTakes($bill, $sponsor['id']);
        return $sponsor;
    }

    /** One bill has one sponsor, and nothing is added to it once that sponsor has paid. */
    public static function assertBillTakes(array $bill, ?int $sponsorId): void
    {
        if ($bill['sponsor_payment_id'] !== null) {
            throw HttpException::conflict('sponsor_paid', 'The sponsor has already paid its part of this bill, so no more can be put on that invoice.');
        }
        if ((float) $bill['sponsor_amount'] > 0 && $bill['sponsor_id'] !== null && (int) $bill['sponsor_id'] !== $sponsorId) {
            throw HttpException::validation(['sponsor_id' => 'This bill is already invoiced to another sponsor.']);
        }
    }

    /** @return array{id: int, name: string} an active sponsor from the list */
    private static function sponsor(mixed $id): array
    {
        $row = is_numeric($id) ? Database::one(
            "SELECT id, label FROM lookup_values WHERE id = :id AND list_code = 'discount_sponsor' AND is_active = 1", ['id' => (int) $id]
        ) : null;
        if ($row === null) {
            throw HttpException::validation(['sponsor_id' => 'Choose the sponsor who will pay this invoice.']);
        }
        return ['id' => (int) $row['id'], 'name' => $row['label']];
    }

    public static function sponsors(): array
    {
        return array_map(static fn (array $r) => ['id' => (int) $r['id'], 'name' => $r['label']], Database::all(
            "SELECT id, label FROM lookup_values WHERE list_code = 'discount_sponsor' AND is_active = 1 ORDER BY sort_order, label"
        ));
    }

    /** One row per sponsor and month, newest month first. $status: '', 'unpaid' (something is owed) or 'paid'. */
    public static function invoices(string $status = '', string $month = '', ?int $sponsorId = null): array
    {
        $where = [self::COUNTED];
        $params = [];
        if ($month !== '') {
            $where[] = self::MONTH . ' = :month';
            $params['month'] = $month;
        }
        if ($sponsorId !== null) {
            $where[] = $sponsorId === 0 ? 'b.sponsor_id IS NULL' : 'b.sponsor_id = :sponsor';
            if ($sponsorId !== 0) {
                $params['sponsor'] = $sponsorId;
            }
        }
        $rows = Database::all(
            'SELECT COALESCE(b.sponsor_id, 0) AS sponsor_id, MAX(s.label) AS sponsor, ' . self::MONTH . " AS month, COUNT(*) AS bills,
                    COUNT(DISTINCT COALESCE(CONCAT('p', b.patient_id), CONCAT('w', b.walkin_id))) AS patients,
                    SUM(b.sponsor_amount) AS total, SUM(IF(b.sponsor_payment_id IS NULL, 0, b.sponsor_amount)) AS paid,
                    MAX(sp.paid_on) AS paid_on
               FROM bills b
               LEFT JOIN lookup_values s ON s.id = b.sponsor_id
               LEFT JOIN sponsor_payments sp ON sp.id = b.sponsor_payment_id
              WHERE " . implode(' AND ', $where) . '
              GROUP BY COALESCE(b.sponsor_id, 0), month
              ORDER BY month DESC, sponsor',
            $params
        );
        $invoices = array_map(self::presentInvoice(...), $rows);
        return array_values(array_filter($invoices, static fn (array $i) => match ($status) {
            'unpaid' => $i['owed'] > 0,
            'paid' => $i['owed'] <= 0,
            default => true,
        }));
    }

    private static function presentInvoice(array $r): array
    {
        $total = round((float) $r['total'], 2);
        $paid = round((float) $r['paid'], 2);
        return [
            'sponsor_id' => (int) $r['sponsor_id'],
            'sponsor' => $r['sponsor'] ?? self::NOT_STATED,
            'month' => $r['month'],
            'bills' => (int) $r['bills'],
            'patients' => (int) $r['patients'],
            'total' => $total,
            'paid' => $paid,
            'owed' => round($total - $paid, 2),
            'paid_on' => $r['paid_on'],
            'status' => $paid <= 0 ? 'unpaid' : ($total - $paid > 0.004 ? 'part_paid' : 'paid'),
        ];
    }

    /** The invoice with every patient and bill on it, and the payments recorded (undone ones too). */
    public static function detail(int $sponsorId, string $month): array
    {
        $invoice = self::invoices('', $month, $sponsorId)[0] ?? null;
        $payments = $sponsorId === 0 ? [] : Database::all(
            "SELECT sp.*, TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) AS recorded_by,
                    TRIM(CONCAT_WS(' ', ru.first_name, ru.last_name)) AS undone_by
               FROM sponsor_payments sp JOIN users u ON u.id = sp.created_by LEFT JOIN users ru ON ru.id = sp.reversed_by
              WHERE sp.sponsor_id = :s AND sp.invoice_month = :m ORDER BY sp.id DESC",
            ['s' => $sponsorId, 'm' => $month]
        );
        if ($invoice === null && $payments === []) {
            throw HttpException::notFound('Invoice not found.');
        }
        $lines = Database::all(
            'SELECT b.id, b.bill_no, b.bill_type, b.description, b.gross_amount, b.sponsor_amount, b.sponsor_payment_id, b.row_version, b.patient_id,
                    ' . "DATE(CONVERT_TZ(b.created_at, '+00:00', '+03:00')) AS day, sp.paid_on,
                    p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc, p.gender, p.date_of_birth_enc,
                    w.walkin_no, w.name_enc AS walkin_name_enc
               FROM bills b
               LEFT JOIN patients p ON p.id = b.patient_id
               LEFT JOIN pharmacy_walkins w ON w.id = b.walkin_id
               LEFT JOIN sponsor_payments sp ON sp.id = b.sponsor_payment_id
              WHERE " . self::COUNTED . ' AND COALESCE(b.sponsor_id, 0) = :s AND ' . self::MONTH . ' = :m
              ORDER BY b.created_at, b.id',
            ['s' => $sponsorId, 'm' => $month]
        );
        return [
            'invoice' => $invoice,
            'bills' => array_map(static function (array $b): array {
                $patient = $b['patient_id'] === null
                    ? ['full_name' => (string) Crypto::decrypt($b['walkin_name_enc'], 'pharmacy_walkins.name'), 'reg_no' => (string) $b['walkin_no']]
                    : PatientService::brief($b);
                return [
                    'id' => (int) $b['id'], 'bill_no' => $b['bill_no'], 'date' => $b['day'],
                    'patient' => $patient['full_name'], 'reg_no' => $patient['reg_no'],
                    'type' => $b['bill_type'], 'service' => $b['description'],
                    'billed' => round((float) $b['gross_amount'], 2), 'amount' => round((float) $b['sponsor_amount'], 2),
                    'is_paid' => $b['sponsor_payment_id'] !== null, 'paid_on' => $b['paid_on'], 'row_version' => (int) $b['row_version'],
                ];
            }, $lines),
            'payments' => array_map(static fn (array $p) => [
                'id' => (int) $p['id'], 'amount' => round((float) $p['amount'], 2), 'paid_on' => $p['paid_on'], 'method' => $p['method'],
                'reference' => $p['reference'], 'recorded_by' => $p['recorded_by'], 'recorded_at' => Format::utc($p['created_at']),
                'row_version' => (int) $p['row_version'], 'undone' => $p['reversed_at'] !== null,
                'undone_by' => $p['undone_by'] ?: null, 'undone_at' => Format::utc($p['reversed_at']), 'undo_reason' => $p['reverse_reason'],
            ], $payments),
        ];
    }

    /** Marks everything still owed on an invoice as paid. $expected is the amount the person saw and agreed to. */
    public static function markPaid(int $sponsorId, string $month, float $expected, string $paidOn, string $method, ?string $reference, AuthContext $ctx): array
    {
        return Database::transaction(function () use ($sponsorId, $month, $expected, $paidOn, $method, $reference, $ctx): array {
            $sponsor = Database::value("SELECT label FROM lookup_values WHERE id = :id AND list_code = 'discount_sponsor'", ['id' => $sponsorId])
                ?: throw HttpException::notFound('Sponsor not found.');
            $bills = Database::all(
                "SELECT b.id, b.sponsor_amount FROM bills b
                  WHERE b.sponsor_id = :s AND b.sponsor_amount > 0 AND b.status <> 'cancelled' AND b.sponsor_payment_id IS NULL
                    AND " . self::MONTH . ' = :m ORDER BY b.id FOR UPDATE',
                ['s' => $sponsorId, 'm' => $month]
            );
            if ($bills === []) {
                throw HttpException::conflict('invoice_paid', 'Nothing is owed on this invoice: it is already marked as paid.');
            }
            $amount = round(array_sum(array_map(static fn (array $b) => (float) $b['sponsor_amount'], $bills)), 2);
            if (abs($amount - $expected) > 0.004) {
                throw HttpException::conflict('stale_record', 'This invoice changed meanwhile: TZS ' . number_format($amount) . ' is now owed. Open it again and check the bills.');
            }
            $id = Database::insert(
                'INSERT INTO sponsor_payments (sponsor_id, invoice_month, amount, paid_on, method, reference, created_at, created_by)
                 VALUES (:s, :m, :a, :on, :method, :ref, UTC_TIMESTAMP(3), :by)',
                ['s' => $sponsorId, 'm' => $month, 'a' => $amount, 'on' => $paidOn, 'method' => $method, 'ref' => $reference, 'by' => $ctx->userId]
            );
            [$in, $params] = Database::in('b', array_map(static fn (array $b) => (int) $b['id'], $bills));
            Database::execute(
                "UPDATE bills SET sponsor_payment_id = :p, updated_at = UTC_TIMESTAMP(3), updated_by = :by, row_version = row_version + 1 WHERE id IN ($in)",
                $params + ['p' => $id, 'by' => $ctx->userId]
            );
            return ['id' => $id, 'sponsor' => $sponsor, 'amount' => $amount, 'bills' => count($bills)];
        });
    }

    /** Undoes a payment recorded by mistake: its bills are owed again and the money leaves the reports. */
    public static function undo(int $paymentId, string $reason, int $rowVersion, AuthContext $ctx): array
    {
        return Database::transaction(function () use ($paymentId, $reason, $rowVersion, $ctx): array {
            $payment = Database::one(
                'SELECT sp.*, s.label AS sponsor FROM sponsor_payments sp JOIN lookup_values s ON s.id = sp.sponsor_id WHERE sp.id = :id FOR UPDATE',
                ['id' => $paymentId]
            ) ?? throw HttpException::notFound('Payment not found.');
            if ($payment['reversed_at'] !== null || (int) $payment['row_version'] !== $rowVersion) {
                throw HttpException::conflict('stale_record', 'This payment has already been changed. Open the invoice again.');
            }
            Database::execute(
                'UPDATE sponsor_payments SET reversed_at = UTC_TIMESTAMP(3), reversed_by = :by, reverse_reason = :r, row_version = row_version + 1 WHERE id = :id',
                ['by' => $ctx->userId, 'r' => $reason, 'id' => $paymentId]
            );
            Database::execute(
                'UPDATE bills SET sponsor_payment_id = NULL, updated_at = UTC_TIMESTAMP(3), updated_by = :by, row_version = row_version + 1 WHERE sponsor_payment_id = :id',
                ['by' => $ctx->userId, 'id' => $paymentId]
            );
            return $payment;
        });
    }

    /** Corrects (or fills in) the sponsor of one bill that has not been paid by a sponsor yet. */
    public static function changeSponsor(int $billId, mixed $sponsorId, int $rowVersion, AuthContext $ctx): array
    {
        return Database::transaction(function () use ($billId, $sponsorId, $rowVersion, $ctx): array {
            $bill = BillingService::lockBill($billId);
            if ((float) $bill['sponsor_amount'] <= 0 || $bill['status'] === 'cancelled') {
                throw HttpException::conflict('no_sponsor_amount', 'This bill is not on a sponsor invoice.');
            }
            if ((int) $bill['row_version'] !== $rowVersion) {
                throw HttpException::conflict('stale_record', 'This bill changed meanwhile. Open the invoice again.');
            }
            if ($bill['sponsor_payment_id'] !== null) {
                throw HttpException::conflict('sponsor_paid', 'This bill is on a paid invoice. Undo the payment first.');
            }
            $sponsor = self::sponsor($sponsorId);
            Database::execute(
                'UPDATE bills SET sponsor_id = :s, discount_sponsor = :n, updated_at = UTC_TIMESTAMP(3), updated_by = :by, row_version = row_version + 1 WHERE id = :id',
                ['s' => $sponsor['id'], 'n' => $sponsor['name'], 'by' => $ctx->userId, 'id' => $billId]
            );
            return ['bill_no' => $bill['bill_no'], 'from' => $bill['discount_sponsor'], 'to' => $sponsor['name'], 'sponsor_id' => $sponsor['id'],
                'month' => substr((string) Format::localDate($bill['created_at']), 0, 7)];
        });
    }
}
