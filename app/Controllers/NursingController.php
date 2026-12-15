<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Database;
use App\Core\Http\Request;
use App\Core\Validator;
use App\Services\ClinicalInput;
use App\Services\NursingService;

/** Nursing Interaction (Clinical): irrigation, subconjunctival injection and IM medication. No charge. */
final class NursingController
{
    public function today(Request $request): array
    {
        return ['patients' => NursingService::today((string) $request->query('search', ''))];
    }

    public function patient(Request $request, array $params): array
    {
        $ctx = Auth::require();
        $entries = NursingService::forPatient((int) $params['id'], $ctx);
        if ($entries !== []) {
            Audit::access((int) $params['id'], 'nursing', 'view', 'nursing_interactions', (int) $params['id']);
        }
        return ['interactions' => $entries];
    }

    public function store(Request $request): array
    {
        $ctx = Auth::require();
        $v = Validator::make($request->all())->int('patient_id', true, 1)->validate();
        $texts = $this->texts($request);
        $entry = Database::transaction(static fn () => NursingService::record((int) $v['patient_id'], $texts, $ctx));
        Audit::log('nursing', 'nursing.recorded', "Recorded a nursing interaction for {$entry['reg_no']}", 'nursing_interaction', $entry['id']);
        return ['interaction' => $entry];
    }

    public function update(Request $request, array $params): array
    {
        $ctx = Auth::require();
        $v = Validator::make($request->all())->int('row_version', true, 1)->validate();
        $texts = $this->texts($request);
        [$entry, $changed] = Database::transaction(static fn () => NursingService::correct((int) $params['id'], $texts, (int) $v['row_version'], $ctx));
        Audit::log('nursing', 'nursing.corrected', "Corrected a nursing interaction of {$entry['reg_no']}", 'nursing_interaction', $entry['id'],
            $changed ? ['fields' => $changed] : null);
        return ['interaction' => $entry];
    }

    /** @return array<string, ?string> */
    private function texts(Request $request): array
    {
        $in = new ClinicalInput($request->all());
        $texts = [];
        foreach (NursingService::FIELDS as $field) {
            $texts[$field] = $in->text($field, 2000);
        }
        $in->throwIfInvalid();
        return $texts;
    }
}
