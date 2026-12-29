<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Format;
use App\Core\Http\HttpException;
use App\Core\Http\Request;
use App\Core\Validator;
use App\Services\SponsorInvoiceService;

/** Sponsor invoices: seen by those with the financial reports, marked paid only with sponsor_invoices.manage. */
final class SponsorInvoiceController
{
    public function index(Request $request): array
    {
        $ctx = Auth::requireAny('sponsor_invoices.manage', 'reports.financial');
        $month = (string) $request->query('month');
        $sponsor = (string) $request->query('sponsor_id');
        return [
            'invoices' => SponsorInvoiceService::invoices(
                (string) $request->query('status'),
                $month === '' ? '' : $this->month($month),
                ctype_digit($sponsor) ? (int) $sponsor : null
            ),
            'sponsors' => SponsorInvoiceService::sponsors(),
            'can_manage' => $ctx->can('sponsor_invoices.manage'),
        ];
    }

    public function show(Request $request): array
    {
        $ctx = Auth::requireAny('sponsor_invoices.manage', 'reports.financial');
        $sponsorId = (int) $request->query('sponsor_id');
        $month = $this->month((string) $request->query('month'));
        $detail = SponsorInvoiceService::detail($sponsorId, $month);
        $name = $detail['invoice']['sponsor'] ?? "sponsor $sponsorId";
        // The list names patients, so opening it is recorded like a report is.
        Audit::log('cashier', 'sponsor_invoice.viewed', "Opened the invoice of $name for $month", 'sponsor_invoice', "$sponsorId/$month");
        return $detail + ['sponsors' => SponsorInvoiceService::sponsors(), 'today' => Format::localToday(), 'can_manage' => $ctx->can('sponsor_invoices.manage')];
    }

    public function pay(Request $request): array
    {
        $ctx = Auth::require();
        $v = Validator::make($request->all())
            ->int('sponsor_id', true, 1)
            ->string('month', true, 7)
            ->decimal('amount', true, 0.01, 9999999999)
            ->string('paid_on', true, 10)
            ->enum('method', SponsorInvoiceService::METHODS)
            ->string('reference', false, 60)
            ->validate();
        $month = $this->month($v['month']);
        if (!Format::isDate($v['paid_on']) || $v['paid_on'] > Format::localToday()) {
            throw HttpException::validation(['paid_on' => 'Give the day the money was received, today or earlier.']);
        }
        if (substr($v['paid_on'], 0, 7) < $month) {
            throw HttpException::validation(['paid_on' => 'The payment cannot be earlier than the month of the invoice.']);
        }
        $reference = trim((string) ($v['reference'] ?? ''));
        if ($v['method'] !== 'cash' && $reference === '') {
            throw HttpException::validation(['reference' => 'Enter the transfer, cheque or transaction reference.']);
        }
        $paid = SponsorInvoiceService::markPaid($v['sponsor_id'], $month, (float) $v['amount'], $v['paid_on'], $v['method'], $reference === '' ? null : $reference, $ctx);
        Audit::log('cashier', 'sponsor_invoice.paid',
            "Marked the invoice of {$paid['sponsor']} for $month as paid: TZS " . number_format($paid['amount']) . ", {$paid['bills']} bill(s), received {$v['paid_on']}",
            'sponsor_payment', $paid['id'], ['method' => $v['method'], 'reference' => $reference]);
        return SponsorInvoiceService::detail($v['sponsor_id'], $month);
    }

    public function undo(Request $request, array $params): array
    {
        $ctx = Auth::require();
        $v = Validator::make($request->all())->string('reason', true, 255, 5)->int('row_version', true, 1)->validate();
        $payment = SponsorInvoiceService::undo((int) $params['id'], $v['reason'], $v['row_version'], $ctx);
        Audit::log('cashier', 'sponsor_invoice.payment_undone',
            "Undid the payment of {$payment['sponsor']} for {$payment['invoice_month']}: TZS " . number_format((float) $payment['amount']) . " received {$payment['paid_on']}",
            'sponsor_payment', (int) $payment['id'], ['reason' => $v['reason']]);
        return SponsorInvoiceService::detail((int) $payment['sponsor_id'], $payment['invoice_month']);
    }

    public function changeSponsor(Request $request, array $params): array
    {
        $ctx = Auth::require();
        $v = Validator::make($request->all())->int('sponsor_id', true, 1)->int('row_version', true, 1)->validate();
        $change = SponsorInvoiceService::changeSponsor((int) $params['id'], $v['sponsor_id'], $v['row_version'], $ctx);
        Audit::log('cashier', 'sponsor_invoice.sponsor_changed', "Changed the sponsor of {$change['bill_no']} to {$change['to']}",
            'bill', $change['bill_no'], ['sponsor' => ['from' => $change['from'], 'to' => $change['to']]]);
        return ['sponsor_id' => $change['sponsor_id'], 'month' => $change['month']];
    }

    private function month(string $month): string
    {
        if (!preg_match('/^20\d{2}-(0[1-9]|1[0-2])$/', $month)) {
            throw HttpException::validation(['month' => 'Choose a month.']);
        }
        return $month;
    }
}
