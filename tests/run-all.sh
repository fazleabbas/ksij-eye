#!/bin/sh
# Every suite, in the order each one's data needs. Run from anywhere.
cd "$(dirname "$0")"
run() { name="$1"; echo "== $name"; shift; "$@" || { echo "FAILED: $name"; FAILED="$FAILED
  $name"; }; }

sh reset.sh >/dev/null 2>&1
run "file numbers"        node file-numbers.mjs
run "uat round 1 api"     node uat-round1.mjs
run "uat round 1 browser" node uat-round1-browser.mjs
run "uat round 2 api"     node uat-round2.mjs
run "uat round 2 browser" node uat-round2-browser.mjs
run "mtuha api"           node mtuha.mjs
run "mtuha browser"       node mtuha-browser.mjs
run "uat round 3 api"     node uat-round3.mjs
run "uat round 3 browser" node uat-round3-browser.mjs
run "frames api"          node frames.mjs
run "frames browser"      node frames-browser.mjs
run "stock report api"    node stock-report.mjs
run "stock report browser" node stock-report-browser.mjs
run "copy to final"       node copy-to-final-browser.mjs
run "test colours"        node test-colours-browser.mjs
run "va typing"           node va-typing-browser.mjs
run "booking count"       node booking-count-browser.mjs
run "glaucoma label"      node glaucoma-label-browser.mjs
run "room change api"     node room-change.mjs
run "room change browser" node room-change-browser.mjs
run "doctors report api"  node doctors-report.mjs
run "doctors report browser" node doctors-report-browser.mjs
run "multi rx browser"    node multi-rx-browser.mjs
run "self approval"       node self-approval.mjs
run "searchable dropdowns" node searchable-select-browser.mjs
run "fast track api"      node fast-track.mjs
run "fast track browser"  node fast-track-browser.mjs
run "default dates"       node default-dates-browser.mjs
run "form errors"         node form-errors-browser.mjs
run "theatre print"       node theatre-print-browser.mjs
run "theatre billing flow" node theatre-billing-flow.mjs
run "booking date browser" node booking-date-browser.mjs
run "uat round 4 api"     node uat-round4.mjs
run "uat round 4 browser" node uat-round4-browser.mjs
run "results api"         node results-history.mjs
run "results browser"     node results-history-browser.mjs
run "optometry orders"     node optometry-orders.mjs
run "optometry browser"    node optometry-orders-browser.mjs
run "lens change api"     node lens-change.mjs
run "lens change browser" node lens-change-browser.mjs
run "pharmacy balance api" node pharmacy-balance.mjs
run "pharmacy balance browser" node pharmacy-balance-browser.mjs
run "optical waiting api"  node optical-waiting.mjs
run "optical waiting browser" node optical-waiting-browser.mjs
run "operation templates api" node operation-templates.mjs
run "operation templates browser" node operation-templates-browser.mjs
run "pharmacy refill api"  node pharmacy-refill.mjs
run "pharmacy refill browser" node pharmacy-refill-browser.mjs
run "theatre errors browser" node theatre-errors-browser.mjs
run "post-op layout browser" node postop-layout-browser.mjs
run "post-op from the doctor browser" node postop-from-doctor-browser.mjs
run "diagnostic rx api"   node diagnostic-prescriptions.mjs
run "diagnostic rx browser" node diagnostic-prescriptions-browser.mjs
run "theatre worklists"   node theatre-worklists-browser.mjs
run "diagnostic payment"  node diagnostic-payment-browser.mjs
run "walk-in approvals"   node walkin-approvals.mjs
run "walk-in refund browser" node walkin-refund-browser.mjs
run "discount documents api" node discount-documents.mjs
run "discount documents browser" node discount-documents-browser.mjs
run "visit discharge api"  node visit-discharge.mjs
run "visit discharge browser" node visit-discharge-browser.mjs
run "clinical transfer api" node clinical-transfer.mjs
run "clinical transfer browser" node clinical-transfer-browser.mjs
run "investigation review" node investigation-review.mjs
run "icd-10 picker browser" node icd10-picker-browser.mjs
run "requisition store edit" node requisition-store-edit.mjs
run "requisition store edit browser" node requisition-store-edit-browser.mjs
run "store item removal"      node store-item-removal.mjs
run "store item removal browser" node store-item-removal-browser.mjs
run "paediatric va"           node paediatric-va.mjs
run "paediatric va browser"   node paediatric-va-browser.mjs
run "efd receipts api"       node efd.mjs
run "efd receipts browser"   node efd-browser.mjs
run "client requests dec"     node client-requests-dec.mjs
run "client requests dec browser" node client-requests-dec-browser.mjs
run "client requests billing" node client-requests-billing.mjs
run "client requests billing browser" node client-requests-billing-browser.mjs
run "client requests history" node client-requests-history.mjs
run "client requests history browser" node client-requests-history-browser.mjs
run "client requests nursing" node client-requests-nursing.mjs
run "client requests nursing browser" node client-requests-nursing-browser.mjs
run "client requests quick"   node client-requests-quick.mjs
run "client requests quick browser" node client-requests-quick-browser.mjs
run "client requests invoices" node client-requests-invoices.mjs
run "client requests invoices browser" node client-requests-invoices-browser.mjs
run "client requests surgery review" node client-requests-surgery-review.mjs
run "client requests surgery review browser" node client-requests-surgery-review-browser.mjs
run "cataract form"            node cataract-form.mjs
run "cataract form browser"    node cataract-form-browser.mjs
run "external prescription"            node external-prescription.mjs
run "external prescription browser"    node external-prescription-browser.mjs
run "backups"                 node backup.mjs
run "all screens"         node smoke-modules.mjs

if [ -n "$FAILED" ]; then printf "\nSuites that failed or crashed:%b\n" "$FAILED"; exit 1; fi
echo "All suites passed."
