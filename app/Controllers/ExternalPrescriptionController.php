<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Format;
use App\Core\Http\Request;
use App\Core\Validator;
use App\Services\ClinicalInput;
use App\Services\ExternalPrescriptionService;

/** Spectacle prescriptions the Optical Room records for people who are not patients. */
final class ExternalPrescriptionController
{
    public function index(Request $request): array
    {
        return ExternalPrescriptionService::list((string) $request->query('search'), $request->page(), $request->perPage(10, 100));
    }

    public function show(Request $request, array $params): array
    {
        return ['prescription' => ExternalPrescriptionService::show((int) $params['id'])];
    }

    public function store(Request $request): array
    {
        [$customer, $on, $rx] = self::input($request);
        $saved = ExternalPrescriptionService::create($customer, $on, $rx, Auth::require());
        self::log('recorded', 'Recorded', $saved);
        return ['prescription' => $saved];
    }

    public function update(Request $request, array $params): array
    {
        [$customer, $on, $rx] = self::input($request);
        $version = Validator::make($request->all())->int('row_version', true, 1)->validate()['row_version'];
        $saved = ExternalPrescriptionService::update((int) $params['id'], $customer, $on, $rx, (int) $version, Auth::require());
        self::log('updated', 'Changed', $saved);
        return ['prescription' => $saved];
    }

    /** What the printer gets; who printed it goes in the audit log. */
    public function printed(Request $request, array $params): array
    {
        $rx = ExternalPrescriptionService::show((int) $params['id']);
        self::log('printed', 'Printed', $rx);
        return ['prescription' => $rx];
    }

    private static function log(string $action, string $verb, array $rx): void
    {
        Audit::log('optical', "optical.external_rx_$action", "$verb external prescription {$rx['rx_no']} ({$rx['patient']['reg_no']})", 'external_prescription', $rx['rx_no']);
    }

    /** The customer and the prescription, the powers held to the same limits as Optometry's. */
    private static function input(Request $request): array
    {
        $in = new ClinicalInput($request->all());
        $customer = [
            'name' => $in->text('name', 160), 'phone' => $in->text('phone', 20),
            'gender' => $in->enum('gender', ['male', 'female']), 'age' => $in->int('age', 0, 120),
        ];
        if (mb_strlen((string) $customer['name']) < 2) {
            $in->error('name', 'Enter the customer\'s name.');
        }
        if (!preg_match(OpticalController::PHONE, (string) $customer['phone'])) {
            $in->error('phone', OpticalController::PHONE_MESSAGE);
        }
        $rx = [
            'refraction' => OptometryController::refractionRow($in, 'refraction'),
            'prescribed_by' => $in->text('prescribed_by', 160),
            'remarks' => $in->text('remarks', 500),
        ];
        $on = $in->date('prescribed_on') ?? Format::localToday();
        if ($on > Format::localToday()) {
            $in->error('prescribed_on', 'This date is in the future.');
        }
        $r = $rx['refraction'];
        if ($r['sph_right'] === null && $r['sph_left'] === null && !$in->hasError('refraction.sph_right') && !$in->hasError('refraction.sph_left')) {
            $in->error('refraction.sph_right', 'Record the SPH for at least one eye (0 for plano).');
        }
        foreach (['right', 'left'] as $eye) {
            if ($r["cyl_$eye"] && $r["axis_$eye"] === null && !$in->hasError("refraction.axis_$eye")) {
                $in->error("refraction.axis_$eye", 'A CYL needs its AXIS.');
            }
        }
        $in->throwIfInvalid();
        return [$customer, $on, $rx];
    }
}
