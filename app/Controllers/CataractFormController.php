<?php
declare(strict_types=1);

namespace App\Controllers;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Http\HttpException;
use App\Core\Http\Request;
use App\Services\CataractFormService;

/** The Ministry of Health Cataract Form of a theatre case: read with theatre access, written by whoever records Pre-Op, Intra-Op or Post-Op. */
final class CataractFormController
{
    private const WRITERS = ['theatre.preop.record', 'theatre.intraop.record', 'theatre.postop.record'];

    public function index(Request $request): array
    {
        return CataractFormService::cases($request->query('search'), (string) $request->query('state', ''), $request->page(), $request->perPage(25, 100));
    }

    public function show(Request $request, array $params): array
    {
        return ['form' => $this->read((int) $params['id'], $request->query('eye'), 'view')];
    }

    /** The saved form for the printer; the print goes on the patient's access log. */
    public function printed(Request $request, array $params): array
    {
        return ['form' => $this->read((int) $params['id'], $request->all()['eye'] ?? null, 'print')];
    }

    public function save(Request $request, array $params): array
    {
        $ctx = Auth::requireAny(...self::WRITERS);
        $body = $request->all();
        if (!is_array($body['answers'] ?? null)) {
            throw HttpException::validation(['answers' => 'Nothing to save.']);
        }
        $eye = is_string($body['eye'] ?? null) ? $body['eye'] : null;
        $changed = CataractFormService::save((int) $params['id'], $eye, $body['answers'], (int) ($body['row_version'] ?? 0), $ctx);
        $form = CataractFormService::show((int) $params['id'], $eye);
        // Which boxes changed, never what was written in them.
        Audit::log('theatre', 'theatre.cataract_form_saved', "Saved the MOH Cataract Form of {$form['booking_no']} ({$form['eye']} eye)",
            'theatre_booking', $form['booking_no'], array_fill_keys($changed, ['changed' => true]));
        return ['form' => $form + ['can_edit' => true]];
    }

    private function read(int $bookingId, mixed $eye, string $action): array
    {
        $ctx = Auth::require();
        $form = CataractFormService::show($bookingId, is_string($eye) ? $eye : null);
        Audit::access($form['patient_id'], 'theatre', $action, 'cataract_form', $form['booking_no']);
        $writes = array_filter(self::WRITERS, static fn (string $p) => $ctx->can($p)) !== [];
        return $form + ['can_edit' => $writes && $form['case_status'] !== 'cancelled'];
    }
}
