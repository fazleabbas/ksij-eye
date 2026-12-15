<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Http\Request;
use App\Core\Validator;
use App\Services\PatientCharge;

/** Medical History (doctors' pages) and lost card (Reception): confirm the amount, then bill at the cashier. */
final class PatientChargeController
{
    public function medicalHistoryQuote(Request $request, array $params): array
    {
        return ['charge' => PatientCharge::quote('medical_history', (int) $params['id'])];
    }

    public function medicalHistory(Request $request, array $params): array
    {
        return $this->raise('medical_history', $request, $params);
    }

    public function lostCardQuote(Request $request, array $params): array
    {
        return ['charge' => PatientCharge::quote('lost_card', (int) $params['id'])];
    }

    public function lostCard(Request $request, array $params): array
    {
        return $this->raise('lost_card', $request, $params);
    }

    private function raise(string $kind, Request $request, array $params): array
    {
        $ctx = Auth::require();
        $v = Validator::make($request->all())->int('visit_id', false, 1)->validate();
        $bill = PatientCharge::raise($kind, (int) $params['id'], $v['visit_id'] ?? null, $ctx->userId);
        Audit::log('cashier', "bill.$kind", "Sent {$bill['bill_no']} to the cashier: {$bill['label']} for {$bill['reg_no']}, TZS "
            . number_format($bill['amount']), 'bill', $bill['bill_no']);
        return ['bill' => $bill];
    }
}
