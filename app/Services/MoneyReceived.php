<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\Database;
use App\Core\Format;

/**
 * The one rule for "Collected", used by Daily Collections, the Financial Summary and the dashboard so
 * their figures always agree: payments on the day they were received, less refunds on the day they were
 * paid out, plus sponsor payments on the day the sponsor paid. Dates are local (YYYY-MM-DD), inclusive.
 */
final class MoneyReceived
{
    /**
     * Payments (positive) and refunds paid out (negative), one row each, with their bill.
     * Counter sales are paid by walk-in customers, who are not patients; they still count.
     */
    public static function fromPatients(string $from, string $to): array
    {
        $range = ['from' => Format::localDateToUtc($from), 'to' => Format::localDateToUtc($to, true)];
        return Database::all(
            "SELECT m.kind, m.bill_id, m.amount, m.receipt_no, m.reference, DATE(CONVERT_TZ(m.at, '+00:00', '+03:00')) AS day,
                    p.id AS patient_id, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc, p.gender, p.date_of_birth_enc, p.phone_enc,
                    w.id AS walkin_id, w.walkin_no, w.name_enc AS walkin_name_enc, w.phone_enc AS walkin_phone_enc, w.gender AS walkin_gender, w.age_years,
                    b.bill_type, b.gross_amount, b.discount_amount, b.sponsor_amount, b.discount_type, b.discount_sponsor, b.description,
                    TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) AS cashier
               FROM (SELECT 'payment' AS kind, bill_id, amount, receipt_no, txn_ref AS reference, received_at AS at, received_by AS user_id
                       FROM payments WHERE voided_at IS NULL AND received_at >= :from AND received_at < :to
                      UNION ALL
                     SELECT 'refund', bill_id, -approved_amount, refund_no, payout_ref, paid_out_at, paid_out_by
                       FROM refunds WHERE status = 'paid_out' AND paid_out_at >= :from2 AND paid_out_at < :to2) m
               JOIN bills b ON b.id = m.bill_id
               LEFT JOIN patients p ON p.id = b.patient_id
               LEFT JOIN pharmacy_walkins w ON w.id = b.walkin_id
               JOIN users u ON u.id = m.user_id
              ORDER BY day DESC, COALESCE(p.reg_no, w.walkin_no), m.at",
            $range + ['from2' => $range['from'], 'to2' => $range['to']]
        );
    }

    /** Sponsor invoices paid in the period, one row per payment. */
    public static function fromSponsors(string $from, string $to): array
    {
        return Database::all(
            "SELECT sp.id, sp.sponsor_id, sp.invoice_month, sp.amount, sp.paid_on, sp.reference, s.label AS sponsor,
                    TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) AS recorded_by
               FROM sponsor_payments sp
               JOIN lookup_values s ON s.id = sp.sponsor_id
               JOIN users u ON u.id = sp.created_by
              WHERE sp.reversed_at IS NULL AND sp.paid_on >= :from AND sp.paid_on <= :to
              ORDER BY sp.paid_on DESC, sp.id DESC",
            ['from' => $from, 'to' => $to]
        );
    }

    /** Everything collected in the period, as one figure. */
    public static function total(string $from, string $to): float
    {
        $range = ['from' => Format::localDateToUtc($from), 'to' => Format::localDateToUtc($to, true)];
        return round(
            (float) Database::value('SELECT COALESCE(SUM(amount), 0) FROM payments WHERE voided_at IS NULL AND received_at >= :from AND received_at < :to', $range)
            - (float) Database::value("SELECT COALESCE(SUM(approved_amount), 0) FROM refunds WHERE status = 'paid_out' AND paid_out_at >= :from AND paid_out_at < :to", $range)
            + (float) Database::value('SELECT COALESCE(SUM(amount), 0) FROM sponsor_payments WHERE reversed_at IS NULL AND paid_on >= :from AND paid_on <= :to', ['from' => $from, 'to' => $to]),
            2
        );
    }
}
