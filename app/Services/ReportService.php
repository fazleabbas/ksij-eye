<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\AuthContext;
use App\Core\Crypto;
use App\Core\Database;
use App\Core\Format;
use App\Core\Http\HttpException;

/**
 * Reports over the live data.
 *
 * Money is counted the same way everywhere: **billed** is what was charged, **collected** is what
 * was actually received, and **outstanding** is what is still owed. A patient counts as VIP for a
 * day if they had a fast-track visit or were operated on in a theatre room marked VIP, so every
 * charge of theirs that day is read the same way.
 *
 * Each report returns the same shape: title, kpis, columns and rows, so one screen renders them
 * all and one exporter writes them all to CSV.
 */
final class ReportService
{
    /** Every report, what it needs to be seen, and how far back it looks by default (all open on today). */
    public const REPORTS = [
        'collections' => ['title' => 'Daily Collections', 'permission' => 'reports.financial', 'days' => 0],
        'financial' => ['title' => 'Financial Summary', 'permission' => 'reports.financial', 'days' => 0],
        'reception' => ['title' => 'Reception and Visits', 'permission' => 'reports.view', 'days' => 0],
        'patients' => ['title' => 'Patients', 'permission' => 'reports.view', 'days' => 0],
        'diagnostics' => ['title' => 'Diagnostic Tests', 'permission' => 'reports.clinical', 'days' => 0],
        'theatre' => ['title' => 'Surgery', 'permission' => 'reports.clinical', 'days' => 0],
        'optical' => ['title' => 'Optical Orders', 'permission' => 'reports.view', 'days' => 0],
        'pharmacy' => ['title' => 'Pharmacy', 'permission' => 'reports.view', 'days' => 0],
        'stores' => ['title' => 'Stores and Procurement', 'permission' => 'reports.view', 'days' => 0],
        // Stock at one moment, not over a period: now, or at the end of a chosen day ('live').
        'doctors' => ['title' => "Doctors' and Optometry Queues and Patients Attended", 'permission' => 'reports.doctors', 'days' => 0],
        'stock' => ['title' => 'Stock Report', 'permission' => 'reports.view', 'days' => 0, 'live' => true],
        'mtuha_main' => ['title' => 'Main MTUHA Register', 'permission' => 'mtuha.view', 'days' => 0],
        'mtuha_surgery' => ['title' => 'Surgery MTUHA Register', 'permission' => 'mtuha.view', 'days' => 0],
        'pediatric' => ['title' => 'Pediatric Report', 'permission' => 'mtuha.view', 'days' => 0],
        'glaucoma' => ['title' => 'Glaucoma Report', 'permission' => 'mtuha.view', 'days' => 0],
    ];

    public static function run(string $type, array $filters, AuthContext $ctx): array
    {
        $definition = self::REPORTS[$type] ?? throw HttpException::notFound('Unknown report.');
        if (!$ctx->can($definition['permission'])) {
            throw new \App\Core\Http\HttpException(403, 'forbidden', 'You cannot see this report.');
        }
        [$from, $to] = empty($definition['live'])
            ? self::period($filters, (int) $definition['days'])
            : array_fill(0, 2, self::asAt($filters));
        $report = match ($type) {
            'collections' => self::collections($from, $to, $filters),
            'financial' => self::financial($from, $to, $filters),
            'reception' => self::reception($from, $to, $filters),
            'patients' => self::patients($from, $to, $filters),
            'diagnostics' => self::diagnostics($from, $to, $filters),
            'theatre' => self::theatre($from, $to, $filters),
            'optical' => self::optical($from, $to, $filters),
            'pharmacy' => self::pharmacy($from, $to, $filters),
            'stores' => self::stores($from, $to, $filters),
            'doctors' => self::doctors($from, $to, $filters),
            'stock' => self::stock($to, $filters),
            'mtuha_main' => self::mtuhaMain($from, $to, $filters),
            'mtuha_surgery' => self::mtuhaSurgery($from, $to, $filters),
            'pediatric' => self::clinicRegister('pediatric', $from, $to, $filters),
            'glaucoma' => self::clinicRegister('glaucoma', $from, $to, $filters),
        };
        return $report + [
            'type' => $type,
            'title' => $definition['title'],
            'live' => !empty($definition['live']),
            'from' => $from,
            'to' => $to,
            'generated_at' => Format::utc(gmdate('Y-m-d H:i:s')),
        ];
    }

    /** @return array{0:string,1:string} the local dates the report covers */
    private static function period(array $filters, int $days): array
    {
        $to = Format::isDate((string) ($filters['to'] ?? '')) ? (string) $filters['to'] : Format::localToday();
        $from = Format::isDate((string) ($filters['from'] ?? '')) ? (string) $filters['from'] : Format::localToday(-$days);
        if ($from > $to) {
            [$from, $to] = [$to, $from];
        }
        return [$from, $to];
    }

    /** The day a live report is as at: the chosen date, never later than today. */
    private static function asAt(array $filters): string
    {
        $today = Format::localToday();
        $day = (string) ($filters['to'] ?? '');
        return Format::isDate($day) && $day < $today ? $day : $today;
    }

    private static function utcRange(string $from, string $to): array
    {
        return ['from' => Format::localDateToUtc($from), 'to' => Format::localDateToUtc($to, true)];
    }

    /** Patients who were fast-tracked or operated on in a VIP theatre, by local date. */
    private static function vipDays(string $from, string $to): array
    {
        $range = self::utcRange($from, $to);
        $rows = Database::all(
            "SELECT DISTINCT v.patient_id, DATE(CONVERT_TZ(v.created_at, '+00:00', '+03:00')) AS day
               FROM visits v
              WHERE v.is_fast_track = 1 AND v.created_at >= :from AND v.created_at < :to
              UNION
             SELECT DISTINCT b.patient_id, DATE(CONVERT_TZ(b.scheduled_for, '+00:00', '+03:00')) AS day
               FROM theatre_bookings b
               JOIN lookup_values room ON room.id = b.theatre_room_id
              WHERE room.label LIKE '%VIP%' AND b.scheduled_for >= :from2 AND b.scheduled_for < :to2",
            ['from' => $range['from'], 'to' => $range['to'], 'from2' => $range['from'], 'to2' => $range['to']]
        );
        $vip = [];
        foreach ($rows as $row) {
            $vip[$row['patient_id'] . '|' . $row['day']] = true;
        }
        return $vip;
    }

    private const COLLECTED_HINT = 'Received in these dates, less refunds, plus sponsor payments.';

    /** "2026-12" -> "December 2026" */
    private static function monthName(string $month): string
    {
        return date('F Y', (int) strtotime("$month-01"));
    }

    private static function money(mixed $value): float
    {
        return round((float) $value, 2);
    }

    // ─── Daily collections ───────────────────────────────────────────────

    /**
     * The cash sheet: one row per patient per day, with a money column for each kind of bill.
     * Columns follow the bill categories, so they always match what the clinic actually sells.
     * A refund counts against the day it was paid out; a sponsor's payment has a row of its own.
     */
    private static function collections(string $from, string $to, array $filters): array
    {
        $types = array_column(Database::all('SELECT DISTINCT bill_type FROM bills ORDER BY bill_type'), 'bill_type');
        if ($types === []) {
            $types = ['consultation', 'investigation', 'optical', 'surgery', 'pharmacy', 'other'];
        }
        $rows = MoneyReceived::fromPatients($from, $to);
        $vip = self::vipDays($from, $to);
        $sheet = [];
        foreach ($rows as $r) {
            $walkIn = $r['patient_id'] === null;
            $key = ($walkIn ? 'w' . $r['walkin_id'] : $r['patient_id']) . '|' . $r['day'];
            if (!isset($sheet[$key])) {
                $patient = $walkIn ? [
                    'reg_no' => (string) $r['walkin_no'],
                    'full_name' => (string) Crypto::decrypt($r['walkin_name_enc'], 'pharmacy_walkins.name'),
                    'gender' => $r['walkin_gender'],
                    'age' => $r['age_years'] === null ? '' : (int) $r['age_years'],
                ] : PatientService::brief($r);
                $sheet[$key] = [
                    'date' => $r['day'],
                    'reg_no' => $patient['reg_no'],
                    'patient' => $patient['full_name'],
                    'gender' => $patient['gender'],
                    'age' => $patient['age'],
                    'phone' => $walkIn
                        ? Crypto::decrypt($r['walkin_phone_enc'], 'pharmacy_walkins.phone')
                        : Crypto::decrypt($r['phone_enc'], 'patients.phone'),
                    'is_vip' => isset($vip[$key]) ? 'Yes' : '',
                    'receipts' => [],
                    'reference' => [],
                    'tags' => [],
                    'sponsors' => [],
                    'details' => [],
                    'cashiers' => [],
                    'billed' => 0.0,
                    'discount' => 0.0,
                    'invoiced' => 0.0,
                    'refunded' => 0.0,
                    'collected' => 0.0,
                    'is_sponsor' => false,
                ];
                foreach ($types as $type) {
                    $sheet[$key][$type] = 0.0;
                }
            }
            $row = &$sheet[$key];
            $row[$r['bill_type']] = self::money(($row[$r['bill_type']] ?? 0) + (float) $r['amount']);
            $row['collected'] = self::money($row['collected'] + (float) $r['amount']);
            if ($r['kind'] === 'refund') {
                $row['refunded'] = self::money($row['refunded'] - (float) $r['amount']);
            } else {
                $row['billed'] = self::money($row['billed'] + (float) $r['gross_amount']);
                $row['discount'] = self::money($row['discount'] + (float) $r['discount_amount'] - (float) $r['sponsor_amount']);
                $row['invoiced'] = self::money($row['invoiced'] + (float) $r['sponsor_amount']);
            }
            $row['receipts'][$r['receipt_no']] = true;
            if ($r['reference']) {
                $row['reference'][$r['reference']] = true;
            }
            if ($r['discount_type']) {
                $row['tags'][$r['discount_type']] = true;
            }
            if ($r['discount_sponsor']) {
                $row['sponsors'][$r['discount_sponsor']] = true;
            }
            $row['details'][($r['kind'] === 'refund' ? 'Refund: ' : '') . $r['description']] = true;
            $row['cashiers'][$r['cashier']] = true;
            unset($row);
        }
        $out = [];
        foreach ($sheet as $row) {
            foreach (['receipts', 'reference', 'tags', 'sponsors', 'details', 'cashiers'] as $list) {
                $row[$list] = implode(', ', array_keys($row[$list]));
            }
            $out[] = $row;
        }
        foreach (MoneyReceived::fromSponsors($from, $to) as $paid) {
            $out[] = array_fill_keys($types, 0.0) + [
                'date' => $paid['paid_on'], 'reg_no' => '', 'patient' => "Sponsor payment: {$paid['sponsor']}", 'gender' => '', 'age' => '', 'phone' => '', 'is_vip' => '',
                'receipts' => '', 'reference' => (string) $paid['reference'], 'tags' => '', 'sponsors' => $paid['sponsor'],
                'details' => 'Invoice of ' . self::monthName($paid['invoice_month']), 'cashiers' => $paid['recorded_by'],
                'billed' => 0.0, 'discount' => 0.0, 'invoiced' => 0.0, 'refunded' => 0.0, 'collected' => self::money($paid['amount']), 'is_sponsor' => true,
            ];
        }
        usort($out, static fn (array $a, array $b) => $b['date'] <=> $a['date']);
        $out = self::search($out, $filters['search'] ?? '', ['reg_no', 'patient', 'details']);
        $sponsorRows = array_filter($out, static fn (array $row) => $row['is_sponsor']);
        $patientRows = array_filter($out, static fn (array $row) => !$row['is_sponsor']);
        $refunded = array_sum(array_column($patientRows, 'refunded'));

        $columns = [
            ['key' => 'date', 'label' => 'Date'],
            ['key' => 'reg_no', 'label' => 'File no.'],
            ['key' => 'patient', 'label' => 'Patient'],
            ['key' => 'gender', 'label' => 'Sex'],
            ['key' => 'age', 'label' => 'Age'],
            ['key' => 'phone', 'label' => 'Phone'],
            ['key' => 'is_vip', 'label' => 'VIP'],
        ];
        foreach ($types as $type) {
            $columns[] = ['key' => $type, 'label' => ucfirst($type), 'money' => true];
        }
        $columns = array_merge($columns, [
            ['key' => 'billed', 'label' => 'Value of bills paid', 'money' => true],
            ['key' => 'discount', 'label' => 'Discount', 'money' => true],
            ['key' => 'invoiced', 'label' => 'Invoiced to sponsor', 'money' => true],
            ['key' => 'refunded', 'label' => 'Refunded', 'money' => true],
            ['key' => 'collected', 'label' => 'Collected', 'money' => true],
            ['key' => 'reference', 'label' => 'Reference'],
            ['key' => 'tags', 'label' => 'Discount type'],
            ['key' => 'sponsors', 'label' => 'Sponsor'],
            ['key' => 'details', 'label' => 'Details'],
            ['key' => 'receipts', 'label' => 'Receipts'],
            ['key' => 'cashiers', 'label' => 'Taken by'],
        ]);
        return [
            'kpis' => [
                ['label' => 'Collected', 'value' => self::money(array_sum(array_column($out, 'collected'))), 'money' => true, 'hint' => self::COLLECTED_HINT],
                ['label' => 'Received from patients', 'value' => self::money(array_sum(array_column($patientRows, 'collected')) + $refunded), 'money' => true],
                ['label' => 'Refunds paid out', 'value' => self::money($refunded), 'money' => true],
                ['label' => 'Sponsor payments', 'value' => self::money(array_sum(array_column($sponsorRows, 'collected'))), 'money' => true],
                ['label' => 'Value of bills paid', 'value' => self::money(array_sum(array_column($out, 'billed'))), 'money' => true],
                ['label' => 'Discounts on those bills', 'value' => self::money(array_sum(array_column($out, 'discount'))), 'money' => true],
                ['label' => 'Patient days', 'value' => count($patientRows)],
            ],
            'columns' => $columns,
            'rows' => $out,
        ];
    }

    // ─── Financial summary ───────────────────────────────────────────────

    /**
     * Billed, discounts and what is owed follow the day the bill was raised; Collected follows the day the
     * money moved (MoneyReceived), exactly as in Daily Collections. So a bill is listed when it was raised in
     * the period, or when money for it was received or paid back in the period.
     */
    private static function financial(string $from, string $to, array $filters): array
    {
        $range = self::utcRange($from, $to);
        $moved = [];
        $received = $refunded = $fromSponsors = 0.0;
        foreach (MoneyReceived::fromPatients($from, $to) as $m) {
            $moved[(int) $m['bill_id']]['patient'] = ($moved[(int) $m['bill_id']]['patient'] ?? 0.0) + (float) $m['amount'];
            if ($m['kind'] === 'refund') {
                $refunded -= (float) $m['amount'];
            } else {
                $received += (float) $m['amount'];
            }
        }
        $sponsorPayments = [];
        foreach (MoneyReceived::fromSponsors($from, $to) as $paid) {
            $fromSponsors += (float) $paid['amount'];
            $sponsorPayments[(int) $paid['id']] = $paid + ['vip' => 0.0, 'normal' => 0.0, 'bills' => 0];
        }
        if ($sponsorPayments !== []) {
            [$in, $inParams] = Database::in('sp', array_keys($sponsorPayments));
            foreach (Database::all("SELECT id, sponsor_amount FROM bills WHERE sponsor_payment_id IN ($in)", $inParams) as $b) {
                $moved[(int) $b['id']]['sponsor'] = (float) $b['sponsor_amount'];
            }
        }
        [$movedIn, $movedParams] = Database::in('mv', array_keys($moved));
        $bills = Database::all(
            "SELECT b.id, b.bill_no, b.bill_type, b.status, b.gross_amount, b.discount_amount, b.sponsor_amount, b.sponsor_id, b.sponsor_payment_id,
                    b.net_amount, b.paid_amount, b.description, b.created_at, b.patient_id, s.label AS sponsor,
                    (b.created_at >= :from AND b.created_at < :to) AS raised_now,
                    DATE(CONVERT_TZ(b.created_at, '+00:00', '+03:00')) AS day,
                    p.id AS patient_id_joined, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc,
                    p.gender, p.date_of_birth_enc, w.walkin_no
               FROM bills b
               LEFT JOIN patients p ON p.id = b.patient_id
               LEFT JOIN pharmacy_walkins w ON w.id = b.walkin_id
               LEFT JOIN lookup_values s ON s.id = b.sponsor_id
              WHERE (b.created_at >= :from2 AND b.created_at < :to2) OR b.id IN ($movedIn)
              ORDER BY b.created_at DESC",
            $range + ['from2' => $range['from'], 'to2' => $range['to']] + $movedParams
        );
        // VIP goes by the day of the bill, which may be before the period for money received later.
        $vip = self::vipDays($bills === [] ? $from : min($from, min(array_column($bills, 'day'))), $to);
        $lines = self::byKey(
            'SELECT bi.bill_id, COALESCE(pi.name, bi.description) AS item, bi.line_total
               FROM bill_items bi LEFT JOIN price_items pi ON pi.id = bi.price_item_id WHERE bi.bill_id IN (:ids)',
            array_map(static fn ($b) => (int) $b['id'], $bills), 'bill_id');
        $byType = [];
        $byItem = [];
        $invoices = [];
        $billed = $outstanding = $discounts = $invoiced = 0.0;
        $rows = [];
        foreach ($bills as $b) {
            $isVip = $b['patient_id'] !== null && isset($vip[$b['patient_id'] . '|' . $b['day']]);
            $tier = $isVip ? 'vip' : 'normal';
            $fromPatient = (float) ($moved[(int) $b['id']]['patient'] ?? 0);
            $fromSponsor = (float) ($moved[(int) $b['id']]['sponsor'] ?? 0);
            // A cancelled bill is no longer billed; money that did move on it still counts.
            $raised = (bool) $b['raised_now'] && $b['status'] !== 'cancelled';
            $givenUp = (float) $b['discount_amount'] - (float) $b['sponsor_amount'];
            if ($raised || $fromPatient != 0.0) {
                // What was collected on a bill is shared across its lines by their value.
                $billLines = $lines[$b['id']] ?? [];
                $lineTotal = array_sum(array_column($billLines, 'line_total'));
                if ($lineTotal <= 0) {
                    $billLines = [['item' => $b['description'], 'line_total' => 1]];
                    $lineTotal = 1;
                }
                foreach ($billLines as $line) {
                    $share = $fromPatient * (float) $line['line_total'] / $lineTotal;
                    $item = &$byItem[$b['bill_type']][$line['item']];
                    $item ??= ['vip' => 0.0, 'normal' => 0.0, 'total' => 0.0, 'bills' => []];
                    $item[$tier] += $share;
                    $item['total'] += $share;
                    if ($raised) {
                        $item['bills'][$b['id']] = true;
                    }
                    unset($item);
                }
                $type = $b['bill_type'];
                $byType[$type] ??= ['type' => ucfirst($type), 'vip' => 0.0, 'normal' => 0.0, 'total' => 0.0, 'bills' => 0];
                $byType[$type][$tier] += $fromPatient;
                $byType[$type]['total'] += $fromPatient;
                $byType[$type]['bills'] += $raised ? 1 : 0;
            }
            if ($fromSponsor > 0) {
                $sponsorPayments[(int) $b['sponsor_payment_id']][$tier] += $fromSponsor;
                $sponsorPayments[(int) $b['sponsor_payment_id']]['bills']++;
            }
            if ($raised) {
                $billed += (float) $b['gross_amount'];
                $discounts += $givenUp;
                if (in_array($b['status'], ['pending', 'discount_requested', 'cancellation_requested'], true)) {
                    $outstanding += (float) $b['net_amount'] - (float) $b['paid_amount'];
                }
                if ((float) $b['sponsor_amount'] > 0) {
                    $invoiced += (float) $b['sponsor_amount'];
                    $month = substr($b['day'], 0, 7);
                    $invoice = &$invoices["$month|" . (int) $b['sponsor_id']];
                    $invoice ??= ['sponsor' => $b['sponsor'] ?? SponsorInvoiceService::NOT_STATED, 'month' => self::monthName($month), 'bills' => 0,
                        'amount' => 0.0, 'paid' => 0.0, 'owed' => 0.0, 'invoice' => ['sponsor_id' => (int) $b['sponsor_id'], 'month' => $month]];
                    $invoice['bills']++;
                    $invoice['amount'] += (float) $b['sponsor_amount'];
                    $invoice[$b['sponsor_payment_id'] === null ? 'owed' : 'paid'] += (float) $b['sponsor_amount'];
                    unset($invoice);
                }
            }
            if (($filters['status'] ?? '') !== '' && $b['status'] !== $filters['status']) {
                continue;
            }
            // Raised before the period: only its money belongs here, so the columns add up to the totals above.
            $rows[] = [
                'date' => $b['day'],
                'bill_no' => $b['bill_no'],
                'patient' => $b['patient_id'] === null ? 'Counter sale' : PatientService::brief($b)['full_name'],
                'reg_no' => $b['patient_id'] === null ? (string) $b['walkin_no'] : $b['reg_no'],
                'type' => ucfirst($b['bill_type']),
                'tier' => $isVip ? 'VIP' : 'Normal',
                'description' => $b['description'],
                'billed' => $raised ? self::money($b['gross_amount']) : null,
                'discount' => $raised ? self::money($givenUp) : null,
                'invoiced' => $raised ? self::money($b['sponsor_amount']) : null,
                'collected' => self::money($fromPatient + $fromSponsor),
                'status' => $b['status'],
            ];
        }
        $rows = self::search($rows, $filters['search'] ?? '', ['reg_no', 'patient', 'bill_no', 'description']);
        // Each category's total, then what it was made of: one line per item with its number of cases.
        $summary = [];
        foreach ($byType as $type => $group) {
            $summary[] = ['type' => "{$group['type']} — total", 'level' => 0, 'vip' => self::money($group['vip']),
                'normal' => self::money($group['normal']), 'total' => self::money($group['total']), 'bills' => $group['bills']];
            $items = $byItem[$type] ?? [];
            uasort($items, static fn (array $a, array $b) => $b['total'] <=> $a['total']);
            foreach ($items as $name => $item) {
                $cases = count($item['bills']);
                $summary[] = ['type' => $cases === 0 ? "$name (billed earlier)" : "$name ($cases " . ($cases === 1 ? 'case' : 'cases') . ')', 'level' => 1,
                    'vip' => self::money($item['vip']), 'normal' => self::money($item['normal']),
                    'total' => self::money($item['total']), 'bills' => $cases];
            }
        }
        if ($sponsorPayments !== []) {
            $summary[] = ['type' => 'Sponsor payments — total', 'level' => 0, 'vip' => self::money(array_sum(array_column($sponsorPayments, 'vip'))),
                'normal' => self::money(array_sum(array_column($sponsorPayments, 'normal'))), 'total' => self::money($fromSponsors),
                'bills' => array_sum(array_column($sponsorPayments, 'bills'))];
            foreach ($sponsorPayments as $paid) {
                $summary[] = ['type' => "{$paid['sponsor']}, " . self::monthName($paid['invoice_month']) . " (paid {$paid['paid_on']})", 'level' => 1,
                    'vip' => self::money($paid['vip']), 'normal' => self::money($paid['normal']), 'total' => self::money($paid['amount']), 'bills' => $paid['bills']];
            }
        }
        krsort($invoices);
        $invoices = array_map(static fn (array $i) => ['amount' => self::money($i['amount']), 'paid' => self::money($i['paid']), 'owed' => self::money($i['owed']),
            'status' => $i['paid'] <= 0 ? 'unpaid' : ($i['owed'] > 0.004 ? 'part_paid' : 'paid')] + $i, array_values($invoices));
        // The clinic asked for the discounts to be part of this report rather than a report of their own.
        $discountSection = self::discounts($from, $to, $filters);
        return [
            'kpis' => [
                ['label' => 'Collected', 'value' => self::money($received - $refunded + $fromSponsors), 'money' => true, 'hint' => self::COLLECTED_HINT],
                ['label' => 'Received from patients', 'value' => self::money($received), 'money' => true],
                ['label' => 'Refunds paid out', 'value' => self::money($refunded), 'money' => true],
                ['label' => 'Sponsor payments', 'value' => self::money($fromSponsors), 'money' => true],
                ['label' => 'Billed', 'value' => self::money($billed), 'money' => true,
                    'hint' => 'Bills raised in these dates, before discounts. They may be paid on another day.'],
                ['label' => 'Discounts given', 'value' => self::money($discounts), 'money' => true],
                ['label' => 'Invoiced to sponsors', 'value' => self::money($invoiced), 'money' => true],
                ['label' => 'Owed by sponsors', 'value' => self::money(array_sum(array_column($invoices, 'owed'))), 'money' => true,
                    'hint' => 'Invoices of these dates not paid yet.'],
                ['label' => 'Not yet paid', 'value' => self::money($outstanding), 'money' => true,
                    'hint' => 'Bills of these dates still waiting at the cashier.'],
                ...$discountSection['kpis'],
            ],
            'summaries' => [
                [
                    'title' => 'Sponsor invoices',
                    'columns' => [
                        ['key' => 'sponsor', 'label' => 'Sponsor', 'invoice' => true],
                        ['key' => 'month', 'label' => 'Invoice'],
                        ['key' => 'bills', 'label' => 'Bills in these dates'],
                        ['key' => 'amount', 'label' => 'Invoiced', 'money' => true],
                        ['key' => 'paid', 'label' => 'Paid', 'money' => true],
                        ['key' => 'owed', 'label' => 'Owed', 'money' => true],
                        ['key' => 'status', 'label' => 'Status', 'label_group' => 'invoiceStatus'],
                    ],
                    'rows' => $invoices,
                ],
                ...$discountSection['summaries'],
            ],
            'summary' => [
                'title' => 'Collected by category and item — VIP and normal',
                'columns' => [
                    ['key' => 'type', 'label' => 'Category / item'],
                    ['key' => 'vip', 'label' => 'VIP', 'money' => true],
                    ['key' => 'normal', 'label' => 'Normal', 'money' => true],
                    ['key' => 'total', 'label' => 'Total', 'money' => true],
                    ['key' => 'bills', 'label' => 'Bills'],
                ],
                'rows' => $summary,
            ],
            'columns' => [
                ['key' => 'date', 'label' => 'Bill date'],
                ['key' => 'bill_no', 'label' => 'Bill'],
                ['key' => 'patient', 'label' => 'Patient'],
                ['key' => 'reg_no', 'label' => 'File no.'],
                ['key' => 'type', 'label' => 'Category'],
                ['key' => 'tier', 'label' => 'Tier'],
                ['key' => 'description', 'label' => 'For'],
                ['key' => 'billed', 'label' => 'Billed', 'money' => true],
                ['key' => 'discount', 'label' => 'Discount', 'money' => true],
                ['key' => 'invoiced', 'label' => 'Invoiced to sponsor', 'money' => true],
                ['key' => 'collected', 'label' => 'Collected', 'money' => true],
                ['key' => 'status', 'label' => 'Status', 'label_group' => 'billStatus'],
            ],
            'rows' => $rows,
        ];
    }

    // ─── Discounts (part of the Financial Summary) ───────────────────────

    /**
     * Discounted bills of the period, by scheme and one by one with who approved them. The scheme
     * and age filters (the children's scheme) narrow this section only. Cancelled bills gave
     * nothing up, so they are left out, as in the Financial Summary's own totals. What a sponsor pays
     * later (sponsor_amount) was not given up either: it is under Sponsor invoices.
     */
    private static function discounts(string $from, string $to, array $filters): array
    {
        $range = self::utcRange($from, $to);
        $where = ['b.created_at >= :from', 'b.created_at < :to', 'b.discount_amount - b.sponsor_amount > 0', "b.status <> 'cancelled'"];
        $params = $range;
        if (($filters['scheme'] ?? '') !== '') {
            $where[] = 'b.discount_type = :scheme';
            $params['scheme'] = $filters['scheme'];
        }
        $bills = Database::all(
            "SELECT b.bill_no, b.bill_type, b.status, b.gross_amount, b.discount_amount - b.sponsor_amount AS discount_amount, b.net_amount,
                    b.paid_amount - b.refunded_amount AS paid_amount,
                    b.discount_type, IF(b.sponsor_amount > 0, NULL, b.discount_sponsor) AS discount_sponsor, b.description, b.patient_id,
                    DATE(CONVERT_TZ(b.created_at, '+00:00', '+03:00')) AS day,
                    (SELECT CONCAT(IF(ar.requested_by = ar.decided_by, 'Self-approved — ', ''), TRIM(CONCAT_WS(' ', du.first_name, du.last_name)))
                       FROM approval_requests ar JOIN users du ON du.id = ar.decided_by
                      WHERE ar.bill_id = b.id AND ar.type = 'discount' AND ar.status = 'approved'
                      ORDER BY ar.decided_at DESC LIMIT 1) AS approved_by,
                    p.id AS patient_id_joined, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc,
                    p.gender, p.date_of_birth_enc
               FROM bills b
               LEFT JOIN patients p ON p.id = b.patient_id
              WHERE " . implode(' AND ', $where) . '
              ORDER BY b.created_at DESC',
            $params
        );
        $maxAge = ($filters['max_age'] ?? '') === '' ? null : (int) $filters['max_age'];
        $rows = [];
        $schemes = [];
        $patients = [];
        foreach ($bills as $b) {
            $patient = $b['patient_id'] === null ? null : PatientService::brief($b);
            if ($maxAge !== null && ($patient === null || $patient['age'] > $maxAge)) {
                continue;
            }
            $scheme = $b['discount_type'] ?: 'Not stated';
            $schemes[$scheme] ??= ['scheme' => $scheme, 'patients' => [], 'bills' => 0, 'billed' => 0.0, 'discount' => 0.0, 'collected' => 0.0];
            $schemes[$scheme]['bills']++;
            $schemes[$scheme]['billed'] += (float) $b['gross_amount'];
            $schemes[$scheme]['discount'] += (float) $b['discount_amount'];
            $schemes[$scheme]['collected'] += (float) $b['paid_amount'];
            if ($b['patient_id'] !== null) {
                $schemes[$scheme]['patients'][$b['patient_id']] = true;
                $patients[$b['patient_id']] = true;
            }
            $rows[] = [
                'date' => $b['day'],
                'bill_no' => $b['bill_no'],
                'patient' => $patient['full_name'] ?? 'Counter sale',
                'reg_no' => $patient['reg_no'] ?? '',
                'age' => $patient['age'] ?? '',
                'scheme' => $scheme,
                'sponsor' => $b['discount_sponsor'],
                'type' => ucfirst($b['bill_type']),
                'description' => $b['description'],
                'billed' => self::money($b['gross_amount']),
                'discount' => self::money($b['discount_amount']),
                'collected' => self::money($b['paid_amount']),
                'approved_by' => (string) $b['approved_by'],
                'status' => $b['status'],
            ];
        }
        $rows = self::search($rows, $filters['search'] ?? '', ['reg_no', 'patient', 'bill_no', 'scheme', 'approved_by']);
        $summary = array_map(static fn (array $s) => [
            'scheme' => $s['scheme'],
            'patients' => count($s['patients']),
            'bills' => $s['bills'],
            'billed' => self::money($s['billed']),
            'discount' => self::money($s['discount']),
            'collected' => self::money($s['collected']),
        ], array_values($schemes));
        $approvedBy = array_column($rows, 'approved_by');
        return [
            'kpis' => [
                ['label' => 'Discounted bills', 'value' => count($rows)],
                ['label' => 'Patients given a discount', 'value' => count($patients)],
                ['label' => 'Self-approved discounts', 'value' => count(array_filter($approvedBy, static fn (string $a) => str_starts_with($a, 'Self-approved')))],
            ],
            'summaries' => [
                [
                    'title' => 'Discounts by scheme',
                    'columns' => [
                        ['key' => 'scheme', 'label' => 'Scheme'],
                        ['key' => 'patients', 'label' => 'Patients'],
                        ['key' => 'bills', 'label' => 'Bills'],
                        ['key' => 'billed', 'label' => 'Billed', 'money' => true],
                        ['key' => 'discount', 'label' => 'Given up', 'money' => true],
                        ['key' => 'collected', 'label' => 'Paid so far', 'money' => true],
                    ],
                    'rows' => $summary,
                ],
                [
                    'title' => 'Discounted bills',
                    'columns' => [
                        ['key' => 'date', 'label' => 'Date'],
                        ['key' => 'bill_no', 'label' => 'Bill'],
                        ['key' => 'patient', 'label' => 'Patient'],
                        ['key' => 'reg_no', 'label' => 'File no.'],
                        ['key' => 'age', 'label' => 'Age'],
                        ['key' => 'scheme', 'label' => 'Scheme'],
                        ['key' => 'sponsor', 'label' => 'Sponsor'],
                        ['key' => 'type', 'label' => 'Category'],
                        ['key' => 'description', 'label' => 'For'],
                        ['key' => 'billed', 'label' => 'Billed', 'money' => true],
                        ['key' => 'discount', 'label' => 'Given up', 'money' => true],
                        ['key' => 'collected', 'label' => 'Paid so far', 'money' => true],
                        ['key' => 'approved_by', 'label' => 'Approved by'],
                        ['key' => 'status', 'label' => 'Status', 'label_group' => 'billStatus'],
                    ],
                    'rows' => $rows,
                ],
            ],
        ];
    }

    // ─── Reception and visits ────────────────────────────────────────────

    private static function reception(string $from, string $to, array $filters): array
    {
        $range = self::utcRange($from, $to);
        $where = ['v.created_at >= :from', 'v.created_at < :to'];
        $params = $range;
        if (($filters['status'] ?? '') !== '') {
            $where[] = 'v.status = :status';
            $params['status'] = $filters['status'];
        }
        $visits = Database::all(
            "SELECT v.visit_no, v.visit_type, v.sub_type, v.destination, v.room, v.status, v.is_emergency, v.created_at,
                    DATE(CONVERT_TZ(v.created_at, '+00:00', '+03:00')) AS day,
                    p.id AS patient_id, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc, p.gender,
                    p.date_of_birth_enc, p.phone_enc,
                    TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) AS registered_by,
                    (SELECT COALESCE(SUM(b.gross_amount), 0) FROM bills b WHERE b.visit_id = v.id) AS billed,
                    (SELECT COALESCE(SUM(b.paid_amount), 0) FROM bills b WHERE b.visit_id = v.id) AS collected
               FROM visits v
               JOIN patients p ON p.id = v.patient_id
               JOIN users u ON u.id = v.created_by
              WHERE " . implode(' AND ', $where) . '
              ORDER BY v.created_at DESC',
            $params
        );
        $rows = array_map(static function (array $v): array {
            $patient = PatientService::brief($v);
            return [
                'date' => $v['day'],
                'visit_no' => $v['visit_no'],
                'patient' => $patient['full_name'],
                'reg_no' => $patient['reg_no'],
                'gender' => $patient['gender'],
                'age' => $patient['age'],
                'phone' => Crypto::decrypt($v['phone_enc'], 'patients.phone'),
                'visit_type' => $v['visit_type'],
                'sub_type' => $v['sub_type'],
                'destination' => $v['destination'],
                'room' => $v['room'],
                'emergency' => $v['is_emergency'] ? 'Yes' : '',
                'registered_by' => $v['registered_by'],
                'billed' => self::money($v['billed']),
                'collected' => self::money($v['collected']),
                'status' => $v['status'],
            ];
        }, $visits);
        $rows = self::search($rows, $filters['search'] ?? '', ['reg_no', 'patient', 'visit_no']);
        $newPatients = (int) Database::value(
            'SELECT COUNT(*) FROM patients WHERE registered_at >= :from AND registered_at < :to',
            $range
        );
        return [
            'kpis' => [
                ['label' => 'Visits', 'value' => count($rows)],
                ['label' => 'New patients', 'value' => $newPatients],
                ['label' => 'Still in progress', 'value' => count(array_filter($rows, static fn (array $r) => !in_array($r['status'], ['completed', 'cancelled'], true)))],
                ['label' => 'Collected', 'value' => self::money(array_sum(array_column($rows, 'collected'))), 'money' => true],
            ],
            'columns' => [
                ['key' => 'date', 'label' => 'Date'],
                ['key' => 'visit_no', 'label' => 'Visit'],
                ['key' => 'patient', 'label' => 'Patient'],
                ['key' => 'reg_no', 'label' => 'File no.'],
                ['key' => 'gender', 'label' => 'Sex', 'label_group' => 'gender'],
                ['key' => 'age', 'label' => 'Age'],
                ['key' => 'phone', 'label' => 'Phone'],
                ['key' => 'visit_type', 'label' => 'Type', 'label_group' => 'visitType'],
                ['key' => 'sub_type', 'label' => 'Sub-type', 'label_group' => 'subType'],
                ['key' => 'destination', 'label' => 'Sent to', 'label_group' => 'destination'],
                ['key' => 'room', 'label' => 'Room'],
                ['key' => 'emergency', 'label' => 'Emergency'],
                ['key' => 'registered_by', 'label' => 'Registered by'],
                ['key' => 'billed', 'label' => 'Billed', 'money' => true],
                ['key' => 'collected', 'label' => 'Collected', 'money' => true],
                ['key' => 'status', 'label' => 'Status', 'label_group' => 'visitStatus'],
            ],
            'rows' => $rows,
        ];
    }

    // ─── Patients ────────────────────────────────────────────────────────

    private static function patients(string $from, string $to, array $filters): array
    {
        $range = self::utcRange($from, $to);
        $patients = Database::all(
            "SELECT p.id, p.id AS patient_id, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc, p.gender,
                    p.date_of_birth_enc, p.phone_enc, p.address_enc, p.status, p.registered_at,
                    DATE(CONVERT_TZ(p.registered_at, '+00:00', '+03:00')) AS day,
                    (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id) AS visits,
                    (SELECT MAX(v.created_at) FROM visits v WHERE v.patient_id = p.id) AS last_visit
               FROM patients p
              WHERE p.registered_at >= :from AND p.registered_at < :to
              ORDER BY p.registered_at DESC",
            $range
        );
        $rows = array_map(static function (array $p): array {
            $brief = PatientService::brief($p);
            return [
                'registered' => $p['day'],
                'reg_no' => $brief['reg_no'],
                'patient' => $brief['full_name'],
                'gender' => $brief['gender'],
                'age' => $brief['age'],
                'phone' => Crypto::decrypt($p['phone_enc'], 'patients.phone'),
                'address' => Crypto::decrypt($p['address_enc'], 'patients.address'),
                'visits' => (int) $p['visits'],
                'last_visit' => $p['last_visit'] === null ? '' : substr((string) $p['last_visit'], 0, 10),
                'status' => $p['status'],
            ];
        }, $patients);
        $rows = self::search($rows, $filters['search'] ?? '', ['reg_no', 'patient', 'phone']);
        $total = (int) Database::value('SELECT COUNT(*) FROM patients');
        return [
            'kpis' => [
                ['label' => 'Registered in this period', 'value' => count($rows)],
                ['label' => 'Female', 'value' => count(array_filter($rows, static fn (array $r) => $r['gender'] === 'female'))],
                ['label' => 'Male', 'value' => count(array_filter($rows, static fn (array $r) => $r['gender'] === 'male'))],
                ['label' => 'Patients on file', 'value' => $total],
                // The paper series and the system series are one: the top number is how far it has reached.
                ['label' => 'Highest file number', 'value' => max(
                    (int) (Database::value('SELECT MAX(CAST(reg_no AS UNSIGNED)) FROM patients') ?? 0),
                    (int) (Database::value("SELECT setting_value FROM settings WHERE setting_key = 'patients.paper_max'") ?? 0)
                )],
            ],
            'columns' => [
                ['key' => 'registered', 'label' => 'Registered'],
                ['key' => 'reg_no', 'label' => 'File no.'],
                ['key' => 'patient', 'label' => 'Patient'],
                ['key' => 'gender', 'label' => 'Sex', 'label_group' => 'gender'],
                ['key' => 'age', 'label' => 'Age'],
                ['key' => 'phone', 'label' => 'Phone'],
                ['key' => 'address', 'label' => 'Address'],
                ['key' => 'visits', 'label' => 'Visits'],
                ['key' => 'last_visit', 'label' => 'Last seen'],
                ['key' => 'status', 'label' => 'Status'],
            ],
            'rows' => $rows,
        ];
    }

    // ─── Clinical and module reports ─────────────────────────────────────

    private static function diagnostics(string $from, string $to, array $filters): array
    {
        $range = self::utcRange($from, $to);
        $where = ['b.scheduled_for >= :from', 'b.scheduled_for < :to'];
        $params = $range;
        if (($filters['status'] ?? '') !== '') {
            $where[] = 'b.status = :status';
            $params['status'] = $filters['status'];
        }
        $bookings = Database::all(
            "SELECT b.booking_no, b.status, b.eye, b.source, b.scheduled_for, b.completed_at,
                    DATE(CONVERT_TZ(b.scheduled_for, '+00:00', '+03:00')) AS day,
                    pi.name AS procedure_name, lt.label AS laser_type,
                    p.id AS patient_id, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc, p.gender, p.date_of_birth_enc,
                    TRIM(CONCAT_WS(' ', ru.first_name, ru.last_name)) AS referred_by,
                    TRIM(CONCAT_WS(' ', dr.first_name, dr.last_name)) AS reported_by,
                    bill.status AS bill_status, bill.net_amount
               FROM diagnostic_bookings b
               JOIN price_items pi ON pi.id = b.price_item_id
               JOIN patients p ON p.id = b.patient_id
          LEFT JOIN users ru ON ru.id = b.referring_user_id
               LEFT JOIN lookup_values lt ON lt.id = b.laser_type_id
               LEFT JOIN diagnostic_results r ON r.booking_id = b.id
               LEFT JOIN users dr ON dr.id = r.reporting_user_id
               LEFT JOIN bills bill ON bill.id = b.bill_id
              WHERE " . implode(' AND ', $where) . '
              ORDER BY b.scheduled_for DESC',
            $params
        );
        $rows = array_map(static function (array $b): array {
            $patient = PatientService::brief($b);
            return [
                'date' => $b['day'],
                'booking_no' => $b['booking_no'],
                'patient' => $patient['full_name'],
                'reg_no' => $patient['reg_no'],
                'test' => $b['procedure_name'] . ($b['laser_type'] ? " ({$b['laser_type']})" : ''),
                'eye' => $b['eye'],
                'source' => $b['source'],
                'referred_by' => $b['referred_by'],
                'reported_by' => $b['reported_by'] ?? '',
                'charged' => self::money($b['net_amount'] ?? 0),
                'bill_status' => $b['bill_status'] ?? '',
                'status' => $b['status'],
            ];
        }, $bookings);
        $rows = self::search($rows, $filters['search'] ?? '', ['reg_no', 'patient', 'booking_no', 'test']);
        $byTest = [];
        foreach ($rows as $row) {
            $byTest[$row['test']] ??= ['test' => $row['test'], 'count' => 0, 'charged' => 0.0];
            $byTest[$row['test']]['count']++;
            $byTest[$row['test']]['charged'] = self::money($byTest[$row['test']]['charged'] + $row['charged']);
        }
        return [
            'kpis' => [
                ['label' => 'Tests booked', 'value' => count($rows)],
                ['label' => 'Reported', 'value' => count(array_filter($rows, static fn (array $r) => $r['status'] === 'completed'))],
                ['label' => 'Still to do', 'value' => count(array_filter($rows, static fn (array $r) => in_array($r['status'], ['scheduled', 'arrived'], true)))],
                ['label' => 'Charged', 'value' => self::money(array_sum(array_column($rows, 'charged'))), 'money' => true],
            ],
            'summary' => [
                'title' => 'By test',
                'columns' => [
                    ['key' => 'test', 'label' => 'Test'],
                    ['key' => 'count', 'label' => 'Number'],
                    ['key' => 'charged', 'label' => 'Charged', 'money' => true],
                ],
                'rows' => array_values($byTest),
            ],
            'columns' => [
                ['key' => 'date', 'label' => 'Scheduled'],
                ['key' => 'booking_no', 'label' => 'Booking'],
                ['key' => 'patient', 'label' => 'Patient'],
                ['key' => 'reg_no', 'label' => 'File no.'],
                ['key' => 'test', 'label' => 'Test'],
                ['key' => 'eye', 'label' => 'Eye', 'label_group' => 'eye'],
                ['key' => 'source', 'label' => 'Booked by', 'label_group' => 'diagnosticSource'],
                ['key' => 'referred_by', 'label' => 'Referred by'],
                ['key' => 'reported_by', 'label' => 'Reported by'],
                ['key' => 'charged', 'label' => 'Charged', 'money' => true],
                ['key' => 'bill_status', 'label' => 'Bill', 'label_group' => 'billStatus'],
                ['key' => 'status', 'label' => 'Status', 'label_group' => 'diagnosticStatus'],
            ],
            'rows' => $rows,
        ];
    }

    /**
     * The clinic's Surgery report: every theatre case scheduled in the period, with the team,
     * the retrobulbar block, the medicine given in theatre and where the bill stands.
     */
    private static function theatre(string $from, string $to, array $filters): array
    {
        $range = self::utcRange($from, $to);
        $where = ['b.scheduled_for >= :from', 'b.scheduled_for < :to'];
        $params = $range;
        if (($filters['status'] ?? '') !== '') {
            $where[] = 'b.status = :status';
            $params['status'] = $filters['status'];
        }
        $cases = Database::all(
            "SELECT b.id AS booking_id, b.booking_no, b.status, b.total_amount,
                    DATE(CONVERT_TZ(b.scheduled_for, '+00:00', '+03:00')) AS day,
                    si.name AS surgery,
                    p.id AS patient_id, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc, p.gender,
                    p.date_of_birth_enc, p.address_enc,
                    TRIM(CONCAT_WS(' ', su.first_name, su.last_name)) AS booked_surgeon,
                    o.id AS operation_id, o.retrobulbar_notes_enc, o.prescription_id,
                    pre.retrobulbar_notes_enc AS preop_retrobulbar_enc,
                    bill.status AS bill_status
               FROM theatre_bookings b
               JOIN patients p ON p.id = b.patient_id
               JOIN users su ON su.id = b.surgeon_user_id
               LEFT JOIN price_items si ON si.id = b.surgery_item_id
               LEFT JOIN theatre_operations o ON o.booking_id = b.id
               LEFT JOIN theatre_preop_assessments pre ON pre.booking_id = b.id
               LEFT JOIN bills bill ON bill.id = b.bill_id
              WHERE " . implode(' AND ', $where) . '
              ORDER BY b.scheduled_for DESC',
            $params
        );
        $bookingIds = array_map(static fn ($c) => (int) $c['booking_id'], $cases);
        $procedures = self::byKey(
            'SELECT tp.booking_id, pi.name FROM theatre_booking_procedures tp JOIN price_items pi ON pi.id = tp.price_item_id
              WHERE tp.booking_id IN (:ids) ORDER BY pi.name', $bookingIds, 'booking_id');
        $team = self::byKey(
            "SELECT t.operation_id, t.role, TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) AS name
               FROM theatre_operation_team t JOIN users u ON u.id = t.user_id WHERE t.operation_id IN (:ids)",
            array_values(array_filter(array_map(static fn ($c) => (int) $c['operation_id'], $cases))), 'operation_id');
        $medicines = self::byKey(
            "SELECT i.prescription_id, d.name, i.dose, i.frequency FROM prescription_items i JOIN drugs d ON d.id = i.drug_id
              WHERE i.prescription_id IN (:ids) ORDER BY i.sort_order",
            array_values(array_filter(array_map(static fn ($c) => (int) $c['prescription_id'], $cases))), 'prescription_id');

        $rows = array_map(static function (array $c) use ($procedures, $team, $medicines): array {
            $members = static fn (string $role) => implode(', ', array_column(
                array_filter($team[$c['operation_id']] ?? [], static fn ($t) => $t['role'] === $role), 'name'));
            $retrobulbar = Crypto::decrypt($c['retrobulbar_notes_enc'], 'theatre_operations.retrobulbar_notes')
                ?? Crypto::decrypt($c['preop_retrobulbar_enc'], 'theatre_preop.retrobulbar_notes');
            $day = (string) $c['day'];
            return ['date' => $day] + self::registerPatient($c, $day) + [
                'booking_no' => $c['booking_no'],
                'surgery' => $c['surgery'] ?? 'Procedure only',
                'procedure' => implode(', ', array_filter([$c['surgery'], ...array_column($procedures[$c['booking_id']] ?? [], 'name')])),
                'surgeon' => $members('surgeon') ?: $c['booked_surgeon'],
                'assistant' => $members('assistant'),
                'runner' => $members('runner'),
                'retrobulbar' => self::clip($retrobulbar, 120),
                'medicine' => implode(', ', array_map(static fn ($m) => trim("{$m['name']} " . ($m['dose'] ?? '') . ' ' . ($m['frequency'] ?? '')),
                    $medicines[$c['prescription_id']] ?? [])),
                'payment' => $c['bill_status'] ?? 'no_bill',
                'charged' => self::money($c['total_amount']),
                'status' => $c['status'],
            ];
        }, $cases);
        $rows = self::search($rows, $filters['search'] ?? '', ['reg_no', 'name', 'booking_no', 'procedure', 'surgeon', 'date']);

        $bySurgery = [];
        foreach ($rows as $row) {
            $bySurgery[$row['surgery']] ??= ['surgery' => $row['surgery'], 'count' => 0, 'charged' => 0.0];
            $bySurgery[$row['surgery']]['count']++;
            $bySurgery[$row['surgery']]['charged'] = self::money($bySurgery[$row['surgery']]['charged'] + $row['charged']);
        }
        $operated = array_filter($rows, static fn (array $r) => in_array($r['status'], ['post_op', 'discharged'], true));
        $unpaid = array_filter($rows, static fn (array $r) => in_array($r['payment'], ['pending', 'discount_requested', 'no_bill'], true));
        return [
            'kpis' => [
                ['label' => 'Cases', 'value' => count($rows)],
                ['label' => 'Operated', 'value' => count($operated)],
                ['label' => 'Not yet paid', 'value' => count($unpaid)],
                ['label' => 'Charged', 'value' => self::money(array_sum(array_column($rows, 'charged'))), 'money' => true],
            ],
            'summary' => [
                'title' => 'By operation',
                'columns' => [
                    ['key' => 'surgery', 'label' => 'Operation'],
                    ['key' => 'count', 'label' => 'Number'],
                    ['key' => 'charged', 'label' => 'Charged', 'money' => true],
                ],
                'rows' => array_values($bySurgery),
            ],
            'columns' => [
                ['key' => 'date', 'label' => 'Date'],
                ['key' => 'reg_no', 'label' => 'Reg no'],
                ['key' => 'name', 'label' => 'Name'],
                ['key' => 'age', 'label' => 'Age'],
                ['key' => 'gender', 'label' => 'Sex'],
                ['key' => 'procedure', 'label' => 'Procedure'],
                ['key' => 'surgeon', 'label' => 'Surgeon'],
                ['key' => 'assistant', 'label' => 'Assistant nurse'],
                ['key' => 'runner', 'label' => 'Runner'],
                ['key' => 'retrobulbar', 'label' => 'Retrobulbar'],
                ['key' => 'medicine', 'label' => 'Medicine'],
                ['key' => 'payment', 'label' => 'Payment (status)', 'label_group' => 'billStatus'],
            ],
            'rows' => $rows,
        ];
    }

    private static function optical(string $from, string $to, array $filters): array
    {
        $range = self::utcRange($from, $to);
        $where = ['o.created_at >= :from', 'o.created_at < :to'];
        $params = $range;
        if (($filters['status'] ?? '') !== '') {
            $where[] = 'o.status = :status';
            $params['status'] = $filters['status'];
        }
        $orders = Database::all(
            "SELECT o.order_no, o.status, o.total_amount, o.supplier_order_date, o.lens_received_date, o.dispensed_at,
                    DATE(CONVERT_TZ(o.created_at, '+00:00', '+03:00')) AS day,
                    sup.label AS supplier,
                    p.id AS patient_id, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc, p.gender, p.date_of_birth_enc,
                    bill.status AS bill_status, bill.paid_amount,
                    (SELECT GROUP_CONCAT(i.description SEPARATOR ', ') FROM optical_order_items i WHERE i.order_id = o.id) AS lenses
               FROM optical_orders o
               JOIN patients p ON p.id = o.patient_id
               LEFT JOIN lookup_values sup ON sup.id = o.supplier_id
               LEFT JOIN bills bill ON bill.id = o.bill_id
              WHERE " . implode(' AND ', $where) . '
              ORDER BY o.created_at DESC',
            $params
        );
        $rows = array_map(static function (array $o): array {
            $patient = PatientService::brief($o);
            return [
                'date' => $o['day'],
                'order_no' => $o['order_no'],
                'patient' => $patient['full_name'],
                'reg_no' => $patient['reg_no'],
                'lenses' => $o['lenses'],
                'supplier' => $o['supplier'] ?? '',
                'sent_on' => $o['supplier_order_date'] ?? '',
                'received_on' => $o['lens_received_date'] ?? '',
                'handed_over' => $o['dispensed_at'] === null ? '' : substr((string) $o['dispensed_at'], 0, 10),
                'charged' => self::money($o['total_amount']),
                'collected' => self::money($o['paid_amount'] ?? 0),
                'status' => $o['status'],
            ];
        }, $orders);
        $rows = self::search($rows, $filters['search'] ?? '', ['reg_no', 'patient', 'order_no', 'lenses']);
        return [
            'kpis' => [
                ['label' => 'Orders', 'value' => count($rows)],
                ['label' => 'Handed over', 'value' => count(array_filter($rows, static fn (array $r) => $r['status'] === 'dispensed'))],
                ['label' => 'Waiting', 'value' => count(array_filter($rows, static fn (array $r) => !in_array($r['status'], ['dispensed', 'cancelled'], true)))],
                ['label' => 'Collected', 'value' => self::money(array_sum(array_column($rows, 'collected'))), 'money' => true],
            ],
            'columns' => [
                ['key' => 'date', 'label' => 'Ordered'],
                ['key' => 'order_no', 'label' => 'Order'],
                ['key' => 'patient', 'label' => 'Patient'],
                ['key' => 'reg_no', 'label' => 'File no.'],
                ['key' => 'lenses', 'label' => 'Lens'],
                ['key' => 'supplier', 'label' => 'Supplier'],
                ['key' => 'sent_on', 'label' => 'Sent to supplier'],
                ['key' => 'received_on', 'label' => 'Lens received'],
                ['key' => 'handed_over', 'label' => 'Handed over'],
                ['key' => 'charged', 'label' => 'Charged', 'money' => true],
                ['key' => 'collected', 'label' => 'Collected', 'money' => true],
                ['key' => 'status', 'label' => 'Status', 'label_group' => 'opticalStatus'],
            ],
            'rows' => $rows,
        ];
    }

    private static function pharmacy(string $from, string $to, array $filters): array
    {
        $range = self::utcRange($from, $to);
        $where = ['o.created_at >= :from', 'o.created_at < :to'];
        $params = $range;
        if (($filters['status'] ?? '') !== '') {
            $where[] = 'o.status = :status';
            $params['status'] = $filters['status'];
        }
        $orders = Database::all(
            "SELECT o.order_no, o.source, o.status, o.total_amount, o.refill_count, o.created_at,
                    DATE(CONVERT_TZ(o.created_at, '+00:00', '+03:00')) AS day,
                    p.id AS patient_id, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc, p.gender, p.date_of_birth_enc,
                    w.walkin_no, w.name_enc AS walkin_name_enc,
                    bill.status AS bill_status, bill.paid_amount,
                    (SELECT GROUP_CONCAT(CONCAT(i.description, ' x', i.quantity) SEPARATOR ', ')
                       FROM pharmacy_order_items i WHERE i.order_id = o.id) AS medicines
               FROM pharmacy_orders o
               LEFT JOIN patients p ON p.id = o.patient_id
               LEFT JOIN pharmacy_walkins w ON w.id = o.walkin_id
               LEFT JOIN bills bill ON bill.id = o.bill_id
              WHERE " . implode(' AND ', $where) . '
              ORDER BY o.created_at DESC',
            $params
        );
        $rows = array_map(static function (array $o): array {
            $isWalkIn = $o['walkin_no'] !== null;
            return [
                'date' => $o['day'],
                'order_no' => $o['order_no'],
                'customer' => $isWalkIn
                    ? (string) Crypto::decrypt($o['walkin_name_enc'], 'pharmacy_walkins.name')
                    : PatientService::brief($o)['full_name'],
                'reference' => $isWalkIn ? (string) $o['walkin_no'] : (string) $o['reg_no'],
                'source' => $o['source'] === 'walk_in' ? 'Counter sale' : 'Prescription',
                'medicines' => $o['medicines'],
                'refills' => (int) $o['refill_count'],
                'charged' => self::money($o['total_amount']),
                'collected' => self::money($o['paid_amount'] ?? 0),
                'status' => $o['status'],
            ];
        }, $orders);
        $rows = self::search($rows, $filters['search'] ?? '', ['reference', 'customer', 'order_no', 'medicines']);
        return [
            'kpis' => [
                ['label' => 'Orders', 'value' => count($rows)],
                ['label' => 'Counter sales', 'value' => count(array_filter($rows, static fn (array $r) => $r['source'] === 'Counter sale'))],
                ['label' => 'Completed', 'value' => count(array_filter($rows, static fn (array $r) => $r['status'] === 'completed'))],
                ['label' => 'Collected', 'value' => self::money(array_sum(array_column($rows, 'collected'))), 'money' => true],
            ],
            'columns' => [
                ['key' => 'date', 'label' => 'Date'],
                ['key' => 'order_no', 'label' => 'Order'],
                ['key' => 'customer', 'label' => 'Patient or buyer'],
                ['key' => 'reference', 'label' => 'Reference'],
                ['key' => 'source', 'label' => 'From'],
                ['key' => 'medicines', 'label' => 'Medicines'],
                ['key' => 'refills', 'label' => 'Refills'],
                ['key' => 'charged', 'label' => 'Charged', 'money' => true],
                ['key' => 'collected', 'label' => 'Collected', 'money' => true],
                ['key' => 'status', 'label' => 'Status', 'label_group' => 'pharmacyStatus'],
            ],
            'rows' => $rows,
        ];
    }

    // ─── Doctors' and optometry queues ───────────────────────────────────

    /** The departments in the queues report: their clinical stage, room list, record table and staff. */
    private const QUEUE_DEPARTMENTS = [
        'ophthalmology' => ['label' => 'Ophthalmology', 'rooms' => 'consultation_room',
            'table' => 'ophthalmology_consultations', 'designations' => ['ophthalmologist', 'surgeon']],
        'optometry' => ['label' => 'Optometry', 'rooms' => 'optometry_room',
            'table' => 'optometry_assessments', 'designations' => ['optometrist']],
    ];

    /**
     * Each consultation and optometry room's queue right now (today's visits), who each doctor and
     * optometrist is with, and how many patients each attended (completed records) in the period.
     * Patients wait for a room, not a named person: the clinician owns a patient once they start.
     */
    private static function doctors(string $from, string $to, array $filters): array
    {
        $search = $filters['search'] ?? '';
        $roomRows = [];
        $seeingAll = [];
        $staffRows = [];
        $kpis = [];
        $totals = static fn (array $rows, string $key) => array_sum(array_column(array_filter($rows, static fn (array $r) => !isset($r['level'])), $key));

        foreach (self::QUEUE_DEPARTMENTS as $stage => $dept) {
            $label = $dept['label'];
            $table = $dept['table'];
            $waiting = ClinicalService::STAGES[$stage]['waiting'];
            [$waitingIn, $params] = Database::in('w', $waiting);
            [$queuedIn, $queuedParams] = Database::in('q', $waiting);
            $now = Database::all(
                "SELECT v.id, v.visit_no, v.room, v.status, v.is_emergency, v.is_fast_track, v.attending_user_id,
                        TIMESTAMPDIFF(MINUTE, v.attending_since, UTC_TIMESTAMP(3)) AS with_minutes,
                        DATE_FORMAT(CONVERT_TZ(v.attending_since, '+00:00', '+03:00'),
                            IF(DATE(CONVERT_TZ(v.attending_since, '+00:00', '+03:00')) = :today2, '%H:%i', '%Y-%m-%d %H:%i')) AS with_since,
                        TIMESTAMPDIFF(MINUTE, (SELECT MAX(h.changed_at) FROM visit_status_history h
                                                WHERE h.visit_id = v.id AND h.to_status IN ($queuedIn)), UTC_TIMESTAMP(3)) AS wait_minutes,
                        TRIM(CONCAT_WS(' ', au.first_name, au.last_name)) AS doctor,
                        p.id AS patient_id, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc, p.gender, p.date_of_birth_enc
                   FROM visits v
                   JOIN patients p ON p.id = v.patient_id
                   LEFT JOIN users au ON au.id = v.attending_user_id
                  WHERE (v.status IN ($waitingIn) AND v.visit_date = :today)
                     OR (v.status = 'in_progress' AND v.clinical_stage = :stage)
                  ORDER BY v.attending_since, v.id",
                $params + $queuedParams + ['today' => Format::localToday(), 'today2' => Format::localToday(), 'stage' => $stage]
            );

            // Waiting now, by room: every listed room, even when empty, then any other room in use.
            $blank = static fn (string $room) => ['department' => $label, 'room' => $room, 'waiting' => 0, 'emergency' => 0,
                'fast_track' => 0, 'longest' => null, 'doctors' => []];
            $rooms = [];
            foreach (Database::all('SELECT value FROM lookup_values WHERE list_code = :l AND is_active = 1 ORDER BY sort_order, value', ['l' => $dept['rooms']]) as $r) {
                $rooms[$r['value']] = $blank($r['value']);
            }
            $seeing = [];
            // A patient sent on from the other department keeps that department's room: not one of these.
            $otherRooms = array_column(Database::all('SELECT value FROM lookup_values WHERE list_code IN (:a, :b) AND list_code <> :own',
                ['a' => 'consultation_room', 'b' => 'optometry_room', 'own' => $dept['rooms']]), 'value');
            foreach ($now as $v) {
                $room = (string) $v['room'];
                if ($room === '' || (!isset($rooms[$room]) && in_array($room, $otherRooms, true))) {
                    $room = $stage === 'optometry' ? 'No optometry room' : 'No consultation room';
                }
                $rooms[$room] ??= $blank($room);
                if ($v['status'] === 'in_progress') {
                    $rooms[$room]['doctors'][$v['doctor']] = true;
                    $patient = PatientService::brief($v);
                    $seeing[] = [
                        'department' => $label, 'doctor' => $v['doctor'], 'patient' => $patient['full_name'], 'reg_no' => $patient['reg_no'],
                        'visit_no' => $v['visit_no'], 'room' => $room, 'since' => $v['with_since'],
                        'minutes' => self::minutes($v['with_minutes']), 'doctor_id' => (int) $v['attending_user_id'],
                    ];
                    continue;
                }
                $rooms[$room]['waiting']++;
                $rooms[$room]['emergency'] += (int) $v['is_emergency'];
                $rooms[$room]['fast_track'] += (int) $v['is_fast_track'];
                $rooms[$room]['longest'] = max($rooms[$room]['longest'] ?? 0, (int) $v['wait_minutes']);
            }
            $deptRooms = array_map(static fn (array $r) => [
                'department' => $r['department'], 'room' => $r['room'], 'waiting' => $r['waiting'], 'emergency' => $r['emergency'],
                'fast_track' => $r['fast_track'], 'longest' => $r['waiting'] ? self::minutes($r['longest']) : '',
                'doctors' => implode(', ', array_keys($r['doctors'])),
            ], array_values($rooms));
            $deptWaiting = $totals($deptRooms, 'waiting');
            $roomRows = [...$roomRows, ...$deptRooms, ['level' => 0, 'department' => $label, 'room' => "All $label rooms",
                'waiting' => $deptWaiting, 'emergency' => $totals($deptRooms, 'emergency'), 'fast_track' => $totals($deptRooms, 'fast_track'),
                'longest' => '', 'doctors' => count($seeing) . ' being seen']];
            $kpis[] = ['label' => $stage === 'optometry' ? 'Waiting for Optometry now' : 'Waiting for a doctor now', 'value' => $deptWaiting];

            // Attended in the period: records each clinician completed.
            $done = Database::all(
                "SELECT c.completed_by AS id, COUNT(*) AS attended, COUNT(DISTINCT c.patient_id) AS patients,
                        SUM(v.visit_type = 'consultation') AS consultations, SUM(v.visit_type = 'follow_up') AS follow_ups,
                        SUM(v.is_emergency) AS emergencies,
                        DATE_FORMAT(CONVERT_TZ(MIN(c.completed_at), '+00:00', '+03:00'), '%Y-%m-%d %H:%i') AS first_done,
                        DATE_FORMAT(CONVERT_TZ(MAX(c.completed_at), '+00:00', '+03:00'), '%Y-%m-%d %H:%i') AS last_done
                   FROM $table c
                   JOIN visits v ON v.id = c.visit_id
                  WHERE c.status = 'completed' AND c.completed_at >= :from AND c.completed_at < :to
                  GROUP BY c.completed_by",
                self::utcRange($from, $to)
            );
            $drafts = Database::all(
                "SELECT c.created_by AS id, COUNT(*) AS n FROM $table c
                   JOIN visits v ON v.id = c.visit_id
                  WHERE c.status = 'draft' AND v.status NOT IN ('completed', 'cancelled')
                  GROUP BY c.created_by"
            );
            // Every active clinician of the department is listed, with noughts on a day they saw no one.
            [$desigIn, $desigParams] = Database::in('d', $dept['designations']);
            $staff = Database::all(
                "SELECT DISTINCT u.id, TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) AS name
                   FROM users u
                   LEFT JOIN user_designations ud ON ud.user_id = u.id
                   LEFT JOIN designations d ON d.id = ud.designation_id
                  WHERE (u.status = 'active' AND d.code IN ($desigIn))
                     OR u.id IN (SELECT completed_by FROM $table
                                  WHERE status = 'completed' AND completed_at >= :from AND completed_at < :to)
                     OR u.id IN (SELECT attending_user_id FROM visits WHERE status = 'in_progress' AND clinical_stage = :stage)",
                $desigParams + self::utcRange($from, $to) + ['stage' => $stage]
            );
            $doneBy = array_column($done, null, 'id');
            $draftsBy = array_column($drafts, 'n', 'id');
            $withBy = array_count_values(array_column($seeing, 'doctor_id'));
            $rows = array_map(static function (array $u) use ($label, $doneBy, $draftsBy, $withBy): array {
                $d = $doneBy[$u['id']] ?? [];
                return [
                    'department' => $label,
                    'doctor' => $u['name'],
                    'attended' => (int) ($d['attended'] ?? 0),
                    'patients' => (int) ($d['patients'] ?? 0),
                    'consultations' => (int) ($d['consultations'] ?? 0),
                    'follow_ups' => (int) ($d['follow_ups'] ?? 0),
                    'emergencies' => (int) ($d['emergencies'] ?? 0),
                    'with_now' => $withBy[(int) $u['id']] ?? 0,
                    'drafts' => (int) ($draftsBy[$u['id']] ?? 0),
                    'first_done' => $d['first_done'] ?? '',
                    'last_done' => $d['last_done'] ?? '',
                ];
            }, $staff);
            $rows = self::search($rows, $search, ['doctor']);
            usort($rows, static fn (array $a, array $b) => [$b['attended'], $a['doctor']] <=> [$a['attended'], $b['doctor']]);
            if ($rows) {
                $rows[] = self::attendedTotal($rows, 1, "All $label");
            }
            $staffRows = [...$staffRows, ...$rows];
            $seeingAll = [...$seeingAll, ...self::search($seeing, $search, ['doctor'])];
        }

        $roomRows[] = ['level' => 0, 'department' => '', 'room' => 'All rooms', 'waiting' => $totals($roomRows, 'waiting'),
            'emergency' => $totals($roomRows, 'emergency'), 'fast_track' => $totals($roomRows, 'fast_track'),
            'longest' => '', 'doctors' => count($seeingAll) . ' being seen'];
        $individuals = array_values(array_filter($staffRows, static fn (array $r) => !isset($r['level'])));
        if ($individuals) {
            $staffRows[] = self::attendedTotal($individuals, 0, 'All doctors and optometrists');
        }

        return [
            'kpis' => [
                ...$kpis,
                ['label' => 'Being seen now', 'value' => count($seeingAll)],
                ['label' => 'Patients attended in the period', 'value' => $totals($staffRows, 'attended')],
                ['label' => 'Doctors and optometrists who attended patients', 'value' => count(array_filter($individuals, static fn (array $r) => $r['attended'] > 0))],
            ],
            'summaries' => [
                ['title' => "Waiting now, by room (today's visits)", 'columns' => [
                    ['key' => 'department', 'label' => 'Department'],
                    ['key' => 'room', 'label' => 'Room'],
                    ['key' => 'waiting', 'label' => 'Waiting'],
                    ['key' => 'emergency', 'label' => 'Emergency'],
                    ['key' => 'fast_track', 'label' => 'Fast track'],
                    ['key' => 'longest', 'label' => 'Longest wait'],
                    ['key' => 'doctors', 'label' => 'Seeing a patient from this room'],
                ], 'rows' => $roomRows],
                ['title' => 'Being seen now', 'columns' => [
                    ['key' => 'department', 'label' => 'Department'],
                    ['key' => 'doctor', 'label' => 'Doctor / optometrist'],
                    ['key' => 'patient', 'label' => 'Patient'],
                    ['key' => 'reg_no', 'label' => 'File no.'],
                    ['key' => 'visit_no', 'label' => 'Visit'],
                    ['key' => 'room', 'label' => 'Room'],
                    ['key' => 'since', 'label' => 'Started'],
                    ['key' => 'minutes', 'label' => 'For'],
                ], 'rows' => array_map(static fn (array $s) => array_diff_key($s, ['doctor_id' => 1]), $seeingAll)],
            ],
            'columns' => [
                ['key' => 'department', 'label' => 'Department'],
                ['key' => 'doctor', 'label' => 'Doctor / optometrist'],
                ['key' => 'attended', 'label' => 'Patients attended', 'number' => true],
                ['key' => 'patients', 'label' => 'Different patients', 'number' => true],
                ['key' => 'consultations', 'label' => 'Consultations', 'number' => true],
                ['key' => 'follow_ups', 'label' => 'Follow-ups', 'number' => true],
                ['key' => 'emergencies', 'label' => 'Emergencies', 'number' => true],
                ['key' => 'with_now', 'label' => 'With them now', 'number' => true],
                ['key' => 'drafts', 'label' => 'Unfinished forms', 'number' => true],
                ['key' => 'first_done', 'label' => 'First finished'],
                ['key' => 'last_done', 'label' => 'Last finished'],
            ],
            'rows' => $staffRows,
            'row_count' => count($individuals),
        ];
    }

    /** A totals row for the attended table over the given (individual) rows. */
    private static function attendedTotal(array $rows, int $level, string $name): array
    {
        $sum = static fn (string $key) => array_sum(array_column(array_filter($rows, static fn (array $r) => !isset($r['level'])), $key));
        return ['level' => $level, 'department' => '', 'doctor' => $name, 'attended' => $sum('attended'), 'patients' => $sum('patients'),
            'consultations' => $sum('consultations'), 'follow_ups' => $sum('follow_ups'), 'emergencies' => $sum('emergencies'),
            'with_now' => $sum('with_now'), 'drafts' => $sum('drafts'), 'first_done' => '', 'last_done' => ''];
    }

    private static function minutes(mixed $minutes): string
    {
        $m = max(0, (int) $minutes);
        return $m < 60 ? "$m min" : intdiv($m, 60) . ' h ' . ($m % 60) . ' min';
    }

    /**
     * What the store and the pharmacy hold now, item by item, under Medicine (by form: tablets,
     * eye drops …, and surgical supplies) and Other (every other store category).
     * A store item linked to a medicine shares that medicine's line; null means "not kept there".
     * For an earlier day, each balance is today's less every movement made after that day ended,
     * and the items are those that existed then: added by that day and not yet removed.
     * Movements are kept in UTC and compared with the end of the local day.
     */
    private static function stock(string $asAt, array $filters): array
    {
        $past = $asAt < Format::localToday();
        $end = Format::localDateToUtc($asAt, true);
        $items = $past
            ? Database::all(
                'SELECT i.name, i.category, i.unit, i.drug_id, d.name AS drug_name, d.dosage_form,
                        i.quantity - COALESCE((SELECT SUM(m.change_qty) FROM store_stock_movements m
                                                WHERE m.item_id = i.id AND m.created_at >= :end), 0) AS quantity
                   FROM store_items i LEFT JOIN drugs d ON d.id = i.drug_id
                  WHERE i.created_at < :end2 AND (i.is_active = 1 OR i.removed_at >= :end3) ORDER BY i.id',
                ['end' => $end, 'end2' => $end, 'end3' => $end]
            )
            : Database::all(
                'SELECT i.name, i.category, i.unit, i.quantity, i.drug_id, d.name AS drug_name, d.dosage_form
                   FROM store_items i LEFT JOIN drugs d ON d.id = i.drug_id
                  WHERE i.is_active = 1 ORDER BY i.id'
            );
        $medicines = Database::all(
            'SELECT * FROM (
                SELECT d.id, d.name, d.dosage_form, d.is_active,
                       s.quantity - COALESCE((SELECT SUM(m.change_qty) FROM pharmacy_stock_movements m
                                               WHERE m.drug_id = s.drug_id AND m.created_at >= :end), 0) AS quantity
                  FROM pharmacy_stock s JOIN drugs d ON d.id = s.drug_id
                 WHERE d.created_at < :end2
             ) x WHERE x.is_active = 1 OR x.quantity > 0',
            ['end' => $end, 'end2' => $end]
        );
        $form = static fn (?string $name): string => trim((string) $name) === '' ? 'Other medicines' : trim((string) $name);
        $lines = [];
        foreach ($items as $n => $i) {
            $key = $i['drug_id'] === null ? "item$n" : 'drug' . $i['drug_id'];
            [$main, $group] = match ($i['category']) {
                'Medicines' => ['Medicine', $form($i['dosage_form'])],
                'Surgical Supplies' => ['Medicine', 'Surgical Supplies'],
                default => ['Other', $i['category'] === 'Other' ? 'Other items' : $i['category']],
            };
            $lines[$key] ??= ['main' => $main, 'group' => $group, 'name' => $i['drug_name'] ?? $i['name'],
                'units' => [], 'search' => '', 'store' => 0, 'pharmacy' => null];
            $lines[$key]['store'] += (int) $i['quantity'];
            $lines[$key]['units'][$i['unit']] = true;
            $lines[$key]['search'] .= ' ' . $i['name'];
        }
        foreach ($medicines as $m) {
            $key = 'drug' . $m['id'];
            $lines[$key] ??= ['main' => 'Medicine', 'group' => $form($m['dosage_form']), 'name' => $m['name'],
                'units' => [], 'search' => '', 'store' => null, 'pharmacy' => null];
            $lines[$key]['pharmacy'] = (int) $m['quantity'];
        }
        foreach ($lines as &$line) {
            $line['item'] = $line['name'] . ($line['units'] === [] ? '' : ' (' . implode(', ', array_keys($line['units'])) . ')');
        }
        unset($line);
        $lines = self::search(array_values($lines), $filters['search'] ?? '', ['item', 'search', 'group', 'main']);
        usort($lines, static fn (array $a, array $b) => [$a['main'], mb_strtolower($a['group']), mb_strtolower($a['name'])]
            <=> [$b['main'], mb_strtolower($b['group']), mb_strtolower($b['name'])]);

        $total = static function (string $label, array $set, int $level): array {
            $sum = static function (string $place) use ($set): ?int {
                $held = array_filter(array_column($set, $place), static fn ($q) => $q !== null);
                return $held === [] ? null : array_sum($held);
            };
            $store = $sum('store');
            $pharmacy = $sum('pharmacy');
            return ['item' => $label, 'store' => $store, 'pharmacy' => $pharmacy,
                'total' => (int) $store + (int) $pharmacy, 'level' => $level];
        };
        $rows = [];
        foreach (['Medicine', 'Other'] as $main) {
            $inMain = array_values(array_filter($lines, static fn (array $l) => $l['main'] === $main));
            if ($inMain === []) {
                continue;
            }
            $rows[] = $total(mb_strtoupper($main), $inMain, 0);
            foreach (array_unique(array_column($inMain, 'group')) as $group) {
                $inGroup = array_values(array_filter($inMain, static fn (array $l) => $l['group'] === $group));
                $rows[] = $total($group, $inGroup, 1);
                foreach ($inGroup as $l) {
                    $rows[] = $total($l['item'], [$l], 2);
                }
            }
        }
        $all = $total('GRAND TOTAL', $lines, 0);
        if ($lines !== []) {
            $rows[] = $all;
        }
        return [
            'kpis' => [
                ['label' => 'Items', 'value' => count($lines)],
                ['label' => 'In the store', 'value' => (int) $all['store']],
                ['label' => 'In the pharmacy', 'value' => (int) $all['pharmacy']],
                ['label' => 'Out of stock in both', 'value' => count(array_filter($lines,
                    static fn (array $l) => (int) $l['store'] + (int) $l['pharmacy'] === 0))],
            ],
            'columns' => [
                ['key' => 'item', 'label' => 'Category / Item'],
                ['key' => 'store', 'label' => 'Store', 'number' => true],
                ['key' => 'pharmacy', 'label' => 'Pharmacy', 'number' => true],
                ['key' => 'total', 'label' => 'Total', 'number' => true],
            ],
            'rows' => $rows,
            'row_count' => count($lines),
        ];
    }

    private static function stores(string $from, string $to, array $filters): array
    {
        $range = self::utcRange($from, $to);
        $requisitions = Database::all(
            "SELECT r.requisition_no, r.status, r.priority, r.created_at,
                    DATE(CONVERT_TZ(r.created_at, '+00:00', '+03:00')) AS day,
                    d.name AS department,
                    TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) AS raised_by,
                    (SELECT COUNT(*) FROM store_requisition_items i WHERE i.requisition_id = r.id) AS line_count,
                    (SELECT COALESCE(SUM(i.qty_issued * si.cost_price), 0)
                       FROM store_requisition_items i JOIN store_items si ON si.id = i.item_id
                      WHERE i.requisition_id = r.id) AS issued_value
               FROM store_requisitions r
               JOIN departments d ON d.id = r.department_id
               JOIN users u ON u.id = r.created_by
              WHERE r.created_at >= :from AND r.created_at < :to
              ORDER BY r.created_at DESC",
            $range
        );
        $rows = array_map(static fn (array $r) => [
            'date' => $r['day'],
            'requisition_no' => $r['requisition_no'],
            'department' => $r['department'],
            'raised_by' => $r['raised_by'],
            'priority' => $r['priority'],
            'lines' => (int) $r['line_count'],
            'issued_value' => self::money($r['issued_value']),
            'status' => $r['status'],
        ], $requisitions);
        $rows = self::search($rows, $filters['search'] ?? '', ['requisition_no', 'department', 'raised_by']);
        $purchases = Database::all(
            "SELECT COALESCE(SUM(o.total_amount), 0) AS ordered,
                    COUNT(*) AS orders
               FROM store_purchase_orders o
              WHERE o.created_at >= :from AND o.created_at < :to AND o.status <> 'cancelled'",
            $range
        )[0];
        $lowStock = (int) Database::value(
            'SELECT COUNT(*) FROM store_items WHERE is_active = 1 AND quantity <= reorder_level'
        );
        return [
            'kpis' => [
                ['label' => 'Requisitions', 'value' => count($rows)],
                ['label' => 'Value issued', 'value' => self::money(array_sum(array_column($rows, 'issued_value'))), 'money' => true],
                ['label' => 'Purchase orders', 'value' => (int) $purchases['orders']],
                ['label' => 'Ordered from suppliers', 'value' => self::money($purchases['ordered']), 'money' => true],
                ['label' => 'Items at or below reorder level', 'value' => $lowStock],
            ],
            'columns' => [
                ['key' => 'date', 'label' => 'Raised'],
                ['key' => 'requisition_no', 'label' => 'Number'],
                ['key' => 'department', 'label' => 'Department'],
                ['key' => 'raised_by', 'label' => 'Raised by'],
                ['key' => 'priority', 'label' => 'Priority', 'label_group' => 'requisitionPriority'],
                ['key' => 'lines', 'label' => 'Items'],
                ['key' => 'issued_value', 'label' => 'Value issued', 'money' => true],
                ['key' => 'status', 'label' => 'Status', 'label_group' => 'requisitionStatus'],
            ],
            'rows' => $rows,
        ];
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    // ─── MTUHA registers ─────────────────────────────────────────────────

    /** Statuses the Main MTUHA outcome filter offers. */
    public const MTUHA_OUTCOMES = ['admission', 'referral', 'follow_up', 'discharged', 'pending', 'cancelled'];

    private const MTUHA_OUTCOME_LABELS = [
        'admission' => 'Admission (surgery)', 'referral' => 'Referral', 'follow_up' => 'Discharged — follow-up',
        'discharged' => 'Discharged', 'pending' => 'In queue / pending', 'cancelled' => 'Cancelled',
    ];

    private static function clip(?string $text, int $length): string
    {
        $text = trim((string) preg_replace('/\s+/', ' ', (string) $text));
        return mb_strlen($text) > $length ? mb_substr($text, 0, $length - 1) . '…' : $text;
    }

    /** Patient identity as the register shows it: name, place, and age on the day of the entry. */
    private static function registerPatient(array $r, string $day): array
    {
        $patient = PatientService::brief($r);
        $dob = (string) Crypto::decrypt($r['date_of_birth_enc'], 'patients.date_of_birth');
        return [
            'name' => $patient['full_name'],
            'reg_no' => $patient['reg_no'],
            'place' => (string) Crypto::decrypt($r['address_enc'], 'patients.address'),
            'age' => $dob === '' ? '' : Format::ageOn($dob, $day),
            'gender' => ucfirst((string) $r['gender']),
        ];
    }

    /** ✓ under RE and/or LE for a right / left / both eye. */
    private static function eyeTicks(array $eyes): array
    {
        $right = in_array('right', $eyes, true) || in_array('both', $eyes, true);
        $left = in_array('left', $eyes, true) || in_array('both', $eyes, true);
        return ['eye_re' => $right ? '✓' : '', 'eye_le' => $left ? '✓' : ''];
    }

    /** Rows of a query over a list of ids, grouped by one column. */
    private static function byKey(string $sql, array $ids, string $key, array $params = []): array
    {
        if ($ids === []) {
            return [];
        }
        [$in, $inParams] = Database::in('k', $ids);
        $grouped = [];
        foreach (Database::all(str_replace(':ids', $in, $sql), $params + $inParams) as $row) {
            $grouped[$row[$key]][] = $row;
        }
        return $grouped;
    }

    /**
     * One row per patient per day, built from that day's visits only (triage, optometry, the
     * doctor, investigations, prescriptions, optical and payments). The outpatient registers
     * (Main MTUHA, Pediatric, Glaucoma) are this, filtered and laid out their own way.
     */
    private static function visitDays(string $from, string $to): array
    {
        $range = self::utcRange($from, $to);
        $visits = Database::all(
            "SELECT v.id, v.status, DATE(CONVERT_TZ(v.created_at, '+00:00', '+03:00')) AS day,
                    p.id AS patient_id, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc, p.gender,
                    p.date_of_birth_enc, p.address_enc
               FROM visits v JOIN patients p ON p.id = v.patient_id
              WHERE v.created_at >= :from AND v.created_at < :to
              ORDER BY v.created_at",
            $range
        );
        $days = [];
        foreach ($visits as $visit) {
            $key = $visit['patient_id'] . '|' . $visit['day'];
            $days[$key] ??= ['first' => $visit, 'visits' => []];
            $days[$key]['visits'][] = $visit;
        }
        $ids = array_map(static fn (array $v) => (int) $v['id'], $visits);

        $triage = self::byKey('SELECT visit_id, weight_kg, height_m, va_unaided_right, va_unaided_left FROM triage_assessments WHERE visit_id IN (:ids)', $ids, 'visit_id');
        $optometry = self::byKey('SELECT visit_id, va_right, va_left, management_plan_enc FROM optometry_assessments WHERE visit_id IN (:ids)', $ids, 'visit_id');
        $consults = self::byKey('SELECT visit_id, clinical_notes_enc, referred_out, referral_facility_enc FROM ophthalmology_consultations WHERE visit_id IN (:ids)', $ids, 'visit_id');
        $diagnoses = self::byKey(
            "SELECT d.visit_id, d.source, d.kind, c.code, c.description FROM clinical_diagnoses d
               JOIN icd10_codes c ON c.id = d.icd10_code_id WHERE d.visit_id IN (:ids) ORDER BY d.id", $ids, 'visit_id');
        $abnormalEyes = self::byKey(
            'SELECT oc.visit_id, f.eye FROM ophthalmology_findings f
               JOIN exam_findings e ON e.id = f.finding_id AND e.is_normal = 0
               JOIN ophthalmology_consultations oc ON oc.id = f.consultation_id WHERE oc.visit_id IN (:ids)', $ids, 'visit_id');
        $surgery = self::byKey(
            "SELECT s.visit_id, i.name, s.urgency FROM surgery_recommendations s JOIN price_items i ON i.id = s.price_item_id
              WHERE s.status IN ('recommended', 'booked') AND s.visit_id IN (:ids)", $ids, 'visit_id');
        $medicines = self::byKey(
            "SELECT p.visit_id, COALESCE(d.name, CONCAT(i.outside_name, ' (buy outside)')) AS name, i.dose, i.frequency FROM prescriptions p
               JOIN prescription_items i ON i.prescription_id = p.id LEFT JOIN drugs d ON d.id = i.drug_id
              WHERE p.status = 'issued' AND p.visit_id IN (:ids) ORDER BY i.sort_order", $ids, 'visit_id');
        $followUps = self::byKey("SELECT source_visit_id FROM follow_ups WHERE status IN ('due', 'booked') AND source_visit_id IN (:ids)", $ids, 'source_visit_id');
        $requested = self::byKey(
            "SELECT r.visit_id, i.name FROM investigation_requests r JOIN price_items i ON i.id = r.price_item_id
              WHERE r.status IN ('awaiting_payment', 'paid') AND r.visit_id IN (:ids)", $ids, 'visit_id');
        $tests = self::byKey(
            "SELECT COALESCE(b.visit_id, r.visit_id) AS visit_id, b.request_id, b.status, i.name, res.result_enc
               FROM diagnostic_bookings b
               JOIN price_items i ON i.id = b.price_item_id
               LEFT JOIN investigation_requests r ON r.id = b.request_id
               LEFT JOIN diagnostic_results res ON res.booking_id = b.id
              WHERE b.status <> 'cancelled' AND COALESCE(b.visit_id, r.visit_id) IN (:ids)", $ids, 'visit_id');
        $bills = self::byKey(
            "SELECT b.visit_id, b.status, b.discount_amount, b.discount_type, pay.method FROM bills b
               LEFT JOIN payments pay ON pay.bill_id = b.id
              WHERE b.status NOT IN ('cancelled') AND b.visit_id IN (:ids)", $ids, 'visit_id');
        $opticalOrders = self::byKey(
            "SELECT o.visit_id, o.status, GROUP_CONCAT(i.description ORDER BY i.id SEPARATOR ', ') AS lenses
               FROM optical_orders o JOIN optical_order_items i ON i.order_id = o.id
              WHERE o.status <> 'cancelled' AND o.visit_id IN (:ids) GROUP BY o.id", $ids, 'visit_id');
        $lensPrescribed = self::byKey(
            "SELECT a.visit_id, CONCAT(COALESCE(CONCAT(r.label, ': '), ''), pi.name) AS name FROM optometry_assessments a
               JOIN optometry_lens_items l ON l.assessment_id = a.id JOIN price_items pi ON pi.id = l.price_item_id
               LEFT JOIN optometry_refractions r ON r.assessment_id = a.id AND r.kind = 'final' AND r.set_no = l.set_no
              WHERE a.refer_optical = 1 AND a.visit_id IN (:ids) ORDER BY l.set_no", $ids, 'visit_id');
        // Tests and procedures actually done, by patient and day: desk bookings carry no visit.
        $done = [];
        foreach (Database::all(
            "SELECT b.patient_id, DATE(CONVERT_TZ(b.completed_at, '+00:00', '+03:00')) AS day, i.name, lt.label AS laser
               FROM diagnostic_bookings b JOIN price_items i ON i.id = b.price_item_id
               LEFT JOIN lookup_values lt ON lt.id = b.laser_type_id
              WHERE b.status = 'completed' AND b.completed_at >= :from AND b.completed_at < :to",
            $range
        ) as $test) {
            $done[$test['patient_id'] . '|' . $test['day']][] = $test['name'] . ($test['laser'] ? " ({$test['laser']})" : '');
        }

        $rows = [];
        foreach ($days as $group) {
            $first = $group['first'];
            $day = (string) $first['day'];
            $take = static function (array $source) use ($group): array {
                $out = [];
                foreach ($group['visits'] as $v) {
                    array_push($out, ...($source[$v['id']] ?? []));
                }
                return $out;
            };
            $firstValue = static fn (array $records, string $field) => array_values(array_filter(array_column($records, $field), static fn ($x) => $x !== null && $x !== ''))[0] ?? null;

            $tri = $take($triage);
            $opt = $take($optometry);
            $con = $take($consults);
            $vaRight = $firstValue($opt, 'va_right') ?? $firstValue($tri, 'va_unaided_right');
            $vaLeft = $firstValue($opt, 'va_left') ?? $firstValue($tri, 'va_unaided_left');

            // The doctor's final diagnosis, else the provisional one, else what optometry recorded.
            $dx = $take($diagnoses);
            $pick = static fn (string $source, string $kind) => array_values(array_filter($dx, static fn ($d) => $d['source'] === $source && $d['kind'] === $kind));
            $chosen = $pick('ophthalmology', 'final') ?: $pick('ophthalmology', 'provisional') ?: $pick('optometry', 'final') ?: $pick('optometry', 'provisional');
            $diagnosis = implode('; ', array_unique(array_map(static fn ($d) => "{$d['code']} {$d['description']}", $chosen)));

            $treatments = [];
            foreach ($take($surgery) as $s) {
                $treatments[] = "Surgery — {$s['name']}" . ($s['urgency'] !== 'elective' ? " ({$s['urgency']})" : '');
            }
            $meds = array_map(static fn ($m) => trim("{$m['name']} " . ($m['dose'] ?? '') . ' ' . ($m['frequency'] ?? '')), $take($medicines));
            if ($meds) {
                $treatments[] = implode(', ', $meds);
            }
            if (!$treatments && $opt) {
                $plan = Crypto::decrypt($firstValue($opt, 'management_plan_enc'), 'optometry_assessments.management_plan');
                if ($plan) {
                    $treatments[] = self::clip($plan, 120);
                }
            }

            $testRows = $take($tests);
            $ordered = array_merge(array_column($take($requested), 'name'),
                array_column(array_filter($testRows, static fn ($t) => $t['request_id'] === null), 'name'));
            $results = array_map(static function (array $t): string {
                $result = Crypto::decrypt($t['result_enc'], 'diagnostic_results.result');
                return $t['name'] . ': ' . ($result ? self::clip($result, 70) : ($t['status'] === 'completed' ? 'done' : 'not yet done'));
            }, $testRows);

            // Outcome, most decisive first: surgery, referral, follow-up, then where the visit ended.
            $referral = array_values(array_filter($con, static fn ($c) => (int) $c['referred_out'] === 1))[0] ?? null;
            $statuses = array_column($group['visits'], 'status');
            $outcome = match (true) {
                (bool) $take($surgery) => 'admission',
                $referral !== null => 'referral',
                (bool) $take($followUps) => 'follow_up',
                !array_diff($statuses, ['cancelled']) => 'cancelled',
                !array_diff($statuses, ['completed', 'cancelled']) => 'discharged',
                default => 'pending',
            };
            $outcomeText = self::MTUHA_OUTCOME_LABELS[$outcome];
            if ($referral !== null) {
                $outcomeText .= ' — ' . Crypto::decrypt($referral['referral_facility_enc'], 'ophthalmology_consultations.referral_facility');
            }

            $billRows = $take($bills);
            $payment = [];
            foreach ($billRows as $b) {
                if ($b['method'] === 'cash') {
                    $payment['Cash'] = true;
                } elseif ($b['method'] === 'lipa_number') {
                    $payment['Mobile (Lipa)'] = true;
                }
                if ((float) $b['discount_amount'] > 0 || $b['status'] === 'exempted') {
                    $payment['Discount' . ($b['discount_type'] ? " ({$b['discount_type']})" : '')] = true;
                }
                if (in_array($b['status'], ['pending', 'discount_requested'], true)) {
                    $payment['Not paid'] = true;
                }
            }

            $optical = array_map(static fn ($o) => "{$o['lenses']} — " . str_replace('_', ' ', $o['status']), $take($opticalOrders));
            if (!$optical && ($lenses = array_column($take($lensPrescribed), 'name'))) {
                $optical[] = implode(', ', $lenses) . ' — prescribed, not ordered';
            }

            $notes = Crypto::decrypt($firstValue($con, 'clinical_notes_enc'), 'ophthalmology_consultations.clinical_notes');
            $rows[] = ['date' => $day] + self::registerPatient($first, $day) + [
                'weight' => $firstValue($tri, 'weight_kg') ?? '',
                'height' => $firstValue($tri, 'height_m') ?? '',
                'va_re' => $vaRight ?? '',
                'va_le' => $vaLeft ?? '',
                'tests_ordered' => implode(', ', array_unique($ordered)),
                'test_results' => implode(' | ', $results),
                'diagnosis' => $diagnosis,
            ] + self::eyeTicks(array_column($take($abnormalEyes), 'eye')) + [
                'treatments' => implode(' | ', $treatments),
                'outcome_code' => $outcome,
                'outcome' => $outcomeText,
                'payment' => implode(' + ', array_keys($payment)),
                'suggestion' => self::clip($notes, 120),
                'medicine' => implode(', ', $meds),
                'procedures_done' => implode(', ', $done[$first['patient_id'] . '|' . $day] ?? []),
                'optical' => implode(' | ', $optical),
                'codes' => array_values(array_unique(array_column($dx, 'code'))),
            ];
        }
        return $rows;
    }

    /** The outpatient register: one row per patient per day. */
    private static function mtuhaMain(string $from, string $to, array $filters): array
    {
        $rows = self::visitDays($from, $to);

        usort($rows, static fn (array $a, array $b) => strcmp($b['date'], $a['date']) ?: strcmp($a['name'], $b['name']));
        $rows = self::search($rows, $filters['search'] ?? '', ['name', 'reg_no', 'diagnosis', 'place', 'date']);
        if (in_array($filters['status'] ?? '', self::MTUHA_OUTCOMES, true)) {
            $rows = array_values(array_filter($rows, static fn (array $r) => $r['outcome_code'] === $filters['status']));
        }
        $count = static fn (string ...$codes) => count(array_filter($rows, static fn (array $r) => in_array($r['outcome_code'], $codes, true)));
        return [
            'kpis' => [
                ['label' => 'Patients', 'value' => count($rows)],
                ['label' => 'Admissions (surgery)', 'value' => $count('admission')],
                ['label' => 'Referrals', 'value' => $count('referral')],
                ['label' => 'Discharged / follow-up', 'value' => $count('discharged', 'follow_up')],
                ['label' => 'In queue / pending', 'value' => $count('pending')],
            ],
            'columns' => [
                ['key' => 'date', 'label' => 'Date'],
                ['key' => 'reg_no', 'label' => 'Reg no'],
                ['key' => 'name', 'label' => 'Patient name'],
                ['key' => 'place', 'label' => 'Place'],
                ['key' => 'age', 'label' => 'Age'],
                ['key' => 'gender', 'label' => 'Gender'],
                ['key' => 'weight', 'label' => 'Weight (kg)'],
                ['key' => 'height', 'label' => 'Height (m)'],
                ['key' => 'va_re', 'label' => 'RE', 'group' => 'Visual acuity'],
                ['key' => 'va_le', 'label' => 'LE', 'group' => 'Visual acuity'],
                ['key' => 'tests_ordered', 'label' => 'Investigation ordered'],
                ['key' => 'test_results', 'label' => 'Investigation results'],
                ['key' => 'diagnosis', 'label' => 'Diagnosis'],
                ['key' => 'eye_re', 'label' => 'RE', 'group' => 'Eye'],
                ['key' => 'eye_le', 'label' => 'LE', 'group' => 'Eye'],
                ['key' => 'treatments', 'label' => 'Treatments'],
                ['key' => 'optical', 'label' => 'Optical'],
                ['key' => 'outcome', 'label' => 'Outcome'],
                ['key' => 'payment', 'label' => 'Payment'],
                ['key' => 'suggestion', 'label' => 'Suggestion'],
            ],
            'rows' => $rows,
        ];
    }

    /** Diagnosis codes that make a visit a glaucoma visit: H40, H42, and congenital glaucoma Q15.0. */
    private static function isGlaucoma(array $codes): bool
    {
        foreach ($codes as $code) {
            if (preg_match('/^(H40|H42|Q15\.0)/', (string) $code)) {
                return true;
            }
        }
        return false;
    }

    /**
     * The clinic's Pediatric (aged 14 and under on the day) and Glaucoma registers: one row
     * per patient per day, in the clinic's own columns.
     */
    private static function clinicRegister(string $kind, string $from, string $to, array $filters): array
    {
        $rows = array_values(array_filter(self::visitDays($from, $to), static fn (array $r) => $kind === 'pediatric'
            ? $r['age'] !== '' && $r['age'] <= 14
            : self::isGlaucoma($r['codes'])));
        usort($rows, static fn (array $a, array $b) => strcmp($b['date'], $a['date']) ?: strcmp($a['name'], $b['name']));
        $rows = self::search($rows, $filters['search'] ?? '', ['name', 'reg_no', 'diagnosis', 'date']);
        return [
            'kpis' => [
                ['label' => 'Visits', 'value' => count($rows)],
                ['label' => 'Patients', 'value' => count(array_unique(array_column($rows, 'reg_no')))],
                ['label' => 'Given medicine', 'value' => count(array_filter($rows, static fn ($r) => $r['medicine'] !== ''))],
                ['label' => 'Optical', 'value' => count(array_filter($rows, static fn ($r) => $r['optical'] !== ''))],
            ],
            'columns' => [
                ['key' => 'date', 'label' => 'Date'],
                ['key' => 'reg_no', 'label' => 'Reg no'],
                ['key' => 'name', 'label' => 'Name'],
                ['key' => 'age', 'label' => 'Age'],
                ['key' => 'gender', 'label' => 'Sex'],
                ['key' => 'diagnosis', 'label' => 'Diagnosis'],
                ['key' => 'medicine', 'label' => 'Medicine'],
                ['key' => 'procedures_done', 'label' => 'Procedure'],
                ['key' => 'optical', 'label' => 'Optical'],
                ['key' => 'payment', 'label' => 'Payment'],
            ],
            'rows' => $rows,
        ];
    }

    /** The theatre register: one row per operation performed, dated by the day of surgery. */
    private static function mtuhaSurgery(string $from, string $to, array $filters): array
    {
        $range = self::utcRange($from, $to);
        $operations = Database::all(
            "SELECT o.id AS operation_id, o.booking_id, o.completed_as_planned, o.actual_procedure_enc, o.complications_enc, o.remarks_enc,
                    DATE(CONVERT_TZ(COALESCE(o.started_at, b.scheduled_for), '+00:00', '+03:00')) AS day,
                    b.eye, b.discharge_remarks_enc, si.name AS surgery,
                    TRIM(CONCAT_WS(' ', su.first_name, su.last_name)) AS booked_surgeon,
                    p.id AS patient_id, p.reg_no, p.first_name_enc, p.middle_name_enc, p.last_name_enc, p.gender,
                    p.date_of_birth_enc, p.address_enc
               FROM theatre_operations o
               JOIN theatre_bookings b ON b.id = o.booking_id
               JOIN patients p ON p.id = b.patient_id
               JOIN users su ON su.id = b.surgeon_user_id
               LEFT JOIN price_items si ON si.id = b.surgery_item_id
              WHERE b.status <> 'cancelled' AND (o.started_at IS NOT NULL OR o.status = 'completed')
                AND COALESCE(o.started_at, b.scheduled_for) >= :from AND COALESCE(o.started_at, b.scheduled_for) < :to
              ORDER BY COALESCE(o.started_at, b.scheduled_for) DESC",
            $range
        );
        $team = self::byKey(
            "SELECT t.operation_id, t.role, TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) AS name
               FROM theatre_operation_team t JOIN users u ON u.id = t.user_id WHERE t.operation_id IN (:ids)",
            array_map(static fn ($o) => (int) $o['operation_id'], $operations), 'operation_id');
        $postOp = self::byKey(
            "SELECT booking_id, complications_enc, recovery_notes_enc FROM theatre_postop_visits
              WHERE status = 'completed' AND booking_id IN (:ids) ORDER BY visit_number DESC",
            array_map(static fn ($o) => (int) $o['booking_id'], $operations), 'booking_id');

        $rows = [];
        foreach ($operations as $o) {
            $members = static fn (string $role) => implode(', ', array_column(
                array_filter($team[$o['operation_id']] ?? [], static fn ($t) => $t['role'] === $role), 'name'));
            $actual = Crypto::decrypt($o['actual_procedure_enc'], 'theatre_operations.actual_procedure');
            $notes = [];
            if ($text = Crypto::decrypt($o['complications_enc'], 'theatre_operations.complications')) {
                $notes[] = 'Intra-op: ' . self::clip($text, 80);
            }
            if ($text = Crypto::decrypt($o['remarks_enc'], 'theatre_operations.remarks')) {
                $notes[] = self::clip($text, 80);
            }
            $latest = ($postOp[$o['booking_id']] ?? [])[0] ?? null;
            if ($latest && ($text = Crypto::decrypt($latest['complications_enc'], 'theatre_postop.complications'))) {
                $notes[] = 'Post-op: ' . self::clip($text, 80);
            }
            if ($latest && ($text = Crypto::decrypt($latest['recovery_notes_enc'], 'theatre_postop.recovery_notes'))) {
                $notes[] = self::clip($text, 80);
            }
            if ($text = Crypto::decrypt($o['discharge_remarks_enc'], 'theatre_bookings.discharge_remarks')) {
                $notes[] = 'Discharge: ' . self::clip($text, 80);
            }
            $day = (string) $o['day'];
            $rows[] = ['date' => $day, 'year' => substr($day, 0, 4)] + self::registerPatient($o, $day) + [
                'surgery' => $actual ?: ($o['surgery'] ?? 'Procedure only'),
            ] + self::eyeTicks([$o['eye']]) + [
                'surgeon' => $members('surgeon') ?: $o['booked_surgeon'],
                'scrub_nurse' => $members('scrub_nurse'),
                'anaesthesia_nurse' => $members('anaesthesia_nurse'),
                'results' => implode(' | ', $notes) ?: ($o['completed_as_planned'] === null ? '' : ((int) $o['completed_as_planned'] ? 'Completed as planned' : 'Not as planned')),
                'complicated' => $notes !== [] && str_contains(implode(' ', $notes), '-op:'),
            ];
        }
        $rows = self::search($rows, $filters['search'] ?? '', ['name', 'reg_no', 'surgery', 'place', 'surgeon']);

        $bySurgery = [];
        foreach ($rows as $row) {
            $bySurgery[$row['surgery']] = ($bySurgery[$row['surgery']] ?? 0) + 1;
        }
        arsort($bySurgery);
        $top = array_key_first($bySurgery);
        return [
            'kpis' => [
                ['label' => 'Operations', 'value' => count($rows)],
                ['label' => 'With complications', 'value' => count(array_filter($rows, static fn ($r) => $r['complicated']))],
                ['label' => 'Most common', 'value' => $top === null ? '—' : "$top ({$bySurgery[$top]})"],
            ],
            'summary' => [
                'title' => 'By operation',
                'columns' => [['key' => 'surgery', 'label' => 'Operation'], ['key' => 'count', 'label' => 'Number']],
                'rows' => array_map(static fn ($name, $count) => ['surgery' => $name, 'count' => $count], array_keys($bySurgery), $bySurgery),
            ],
            'columns' => [
                ['key' => 'date', 'label' => 'Date'],
                ['key' => 'year', 'label' => 'Year'],
                ['key' => 'name', 'label' => 'Patient name'],
                ['key' => 'place', 'label' => 'Place'],
                ['key' => 'age', 'label' => 'Age'],
                ['key' => 'gender', 'label' => 'Gender'],
                ['key' => 'surgery', 'label' => 'Surgery type'],
                ['key' => 'eye_re', 'label' => 'RE', 'group' => 'Eye'],
                ['key' => 'eye_le', 'label' => 'LE', 'group' => 'Eye'],
                ['key' => 'surgeon', 'label' => 'Surgeon doctor'],
                ['key' => 'scrub_nurse', 'label' => 'Scrub nurse'],
                ['key' => 'anaesthesia_nurse', 'label' => 'Anaesthesia nurse'],
                ['key' => 'results', 'label' => 'Results and remarks'],
            ],
            'rows' => $rows,
        ];
    }

    private static function search(array $rows, string $search, array $fields): array
    {
        $search = trim($search);
        if ($search === '') {
            return $rows;
        }
        $needle = mb_strtolower($search);
        return array_values(array_filter($rows, static function (array $row) use ($needle, $fields): bool {
            foreach ($fields as $field) {
                if (str_contains(mb_strtolower((string) ($row[$field] ?? '')), $needle)) {
                    return true;
                }
            }
            return false;
        }));
    }

    /** The report as CSV, summary panel included — the prototype's export dropped it. */
    public static function csv(array $report): string
    {
        $out = fopen('php://temp', 'r+');
        fputcsv($out, [$report['title']]);
        fputcsv($out, empty($report['live']) ? ['Period', $report['from'] . ' to ' . $report['to']] : ['Stock as at', $report['to']]);
        fputcsv($out, ['Produced', $report['generated_at']]);
        fputcsv($out, []);
        foreach ($report['kpis'] as $kpi) {
            fputcsv($out, [$kpi['label'], $kpi['value']]);
        }
        fputcsv($out, []);
        if (isset($report['summary'])) {
            fputcsv($out, [$report['summary']['title']]);
            fputcsv($out, array_column($report['summary']['columns'], 'label'));
            foreach ($report['summary']['rows'] as $row) {
                fputcsv($out, array_map(static fn (array $c) => $row[$c['key']] ?? '', $report['summary']['columns']));
            }
            fputcsv($out, []);
        }
        foreach ($report['summaries'] ?? [] as $extra) {
            fputcsv($out, [$extra['title']]);
            fputcsv($out, array_column($extra['columns'], 'label'));
            foreach ($extra['rows'] as $row) {
                fputcsv($out, array_map(static fn (array $c) => $row[$c['key']] ?? '', $extra['columns']));
            }
            fputcsv($out, []);
        }
        // A grouped column (Visual acuity → RE / LE) is written as "Visual acuity RE".
        fputcsv($out, array_map(static fn (array $c) => trim(($c['group'] ?? '') . ' ' . $c['label']), $report['columns']));
        foreach ($report['rows'] as $row) {
            fputcsv($out, array_map(static fn (array $c) => $row[$c['key']] ?? '', $report['columns']));
        }
        rewind($out);
        return (string) stream_get_contents($out);
    }
}
