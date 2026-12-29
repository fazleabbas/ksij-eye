# Tests

Run everything:

    sh tests/run-all.sh

`reset.sh` empties the local database and recreates the `sysadmin` administrator,
writing its password to `tests/admin-pass.txt` for the suites to read. Both are
local-development only — the installer refuses to reset a production database,
and the web server's whitelist keeps this whole folder unreachable from a browser.

| File | What it covers |
|---|---|
| `uat-round1.mjs` | The corrections the clinic asked for after reviewing the system (API side) |
| `uat-round1-browser.mjs` | The same corrections, seen on screen |
| `uat-round4.mjs` | Reception → Optometry, doctor's Clinical History and referral to Optometry (reopening the optometry record), discounts inside the Financial Summary |
| `uat-round4-browser.mjs` | The same, on screen (form order, rooms, Optometry after a doctor's referral, report tables) |
| `stock-report.mjs` | Stock Report: store and pharmacy side by side, grouped, totals add up; as at an earlier day |
| `stock-report-browser.mjs` | The same on screen |
| `copy-to-final-browser.mjs` | Copy to Final on the doctor's form |
| `test-colours-browser.mjs` | Each diagnostic test has its own colour |
| `va-typing-browser.mjs` | Visual acuity chosen or typed at Triage and Optometry |
| `booking-count-browser.mjs` | How many are booked on a day and each patient's number |
| `glaucoma-label-browser.mjs` | GL label on clinical screens for glaucoma patients |
| `room-change.mjs` | Reception changes a waiting visit's consultation or optometry room (reason, history, audit); locked once the clinician starts |
| `room-change-browser.mjs` | The Change Room window on screen |
| `doctors-report.mjs` | Doctors' and Optometry Queues report: waiting by room, who each doctor and optometrist is with, patients each attended; permission `reports.doctors` |
| `doctors-report-browser.mjs` | The same on screen |
| `efd.mjs` | Fiscal (EFD) receipt file: the guide's format, names cleaned, a discount spread so the lines add up to R_PM1; sent once; a re-send needs the `efd.resend` right (Admin only by default) and a reason, and is logged; voided receipts and other roles refused |
| `efd-browser.mjs` | Print EFD on the receipt window saves the file; "Send to EFD Again" asks first and takes a reason; a cashier without `efd.resend` does not see it |
| `results-history.mjs` | Doctors read test results (consultation, history, bell alerts); fuller patient history; nurses see status only |
| `results-history-browser.mjs` | The same on screen, signed in as a Doctor and as a nurse |
| `optometry-orders.mjs` | Optometry books investigations and reads results (Optometrist role), records biometry; Theatre uses the latest biometry |
| `optometry-orders-browser.mjs` | The same on screen: Optometry cards and a new cataract booking filling its biometry |
| `lens-change.mjs` | Optical changes the lens (confirm page, or unpaid order not with the supplier; bill re-raised); blocked once paid or sent |
| `lens-change-browser.mjs` | The same on screen |
| `pharmacy-balance.mjs` | Take part of a prescription now, collect the balance later at the locked price; cancelled part returns to the balance; close balance |
| `pharmacy-balance-browser.mjs` | The same on screen: review note, Balance to Collect, Supply balance |
| `optical-waiting.mjs` | Order some spectacle pairs now, the rest later at the locked lens price; cancelled later order returns its pair; close waiting pairs |
| `optical-waiting-browser.mjs` | The same on screen: Order now ticks, waiting pair in Incoming |
| `operation-templates.mjs` | Operation templates: the clinic's five loaded, edited in Settings, joined on a booking, seeding never overwrites edits |
| `operation-templates-browser.mjs` | Intra-op notes and the first post-op review start from the template; the Settings editor |
| `pharmacy-refill.mjs` | Paid refills: own order at today's price, pay first, hand over; old free refill closed |
| `pharmacy-refill-browser.mjs` | The Refill window on screen |
| `theatre-errors-browser.mjs` | Pre-op errors show under the right box; unplaced errors name their field |
| `postop-layout-browser.mjs` | Post-Op: case list with filters and last/next review; a case opens with its reviews and New Post-Op Visit on the left, the review on the right, filling the screen |
| `postop-from-doctor-browser.mjs` | The doctor's form shows the patient's surgeries and opens the case on Post-Op for a new review; Post-Op lists discharged cases, which open read only |
| `diagnostic-prescriptions.mjs` | A diagnostic report prescribes medicine: sent with the report, pharmacy review, billed, paid, handed over; only once per report; can be added within the correction window |
| `diagnostic-prescriptions-browser.mjs` | The Medicines section on the report screen, and what was sent shown after saving |
| `theatre-billing-flow.mjs` | The doctor books theatre from the consultation on a chosen date; clearing at Pre-Op sends the bill to the cashier; the patient reaches Intra-Op once paid (or allowed through as an emergency); hold and cancellation leave the bill alone |
| `booking-date-browser.mjs` | The Booking date on the doctor's surgery and procedure rows |
| `theatre-worklists-browser.mjs` | Pre-Op lists only patients waiting for clearance and In Theatre only those waiting for their operation; the "Sent" switch shows those already moved on |
| `diagnostic-payment-browser.mjs` | A diagnostic report needs the test paid (or No charge approved; free tests are exempt): refused while unpaid and while No charge waits; Diagnosis Report lists paid tests only |
| `walkin-approvals.mjs` | A walk-in counter-sale bill (no patient) can be discounted, cancelled and refunded; the refund is found by bill, receipt or EXT number; a walk-in's approval, attachment, receipt, pharmacy order and external spectacle order all open |
| `walkin-refund-browser.mjs` | New Refund on screen: "Walk-in counter sale?" finds the paid bill by EXT or receipt number, Change clears it, the request is saved for the walk-in |
| `discount-documents.mjs` | A document attached to one discount request is on file for the patient: listed for the next request (cashier, optical, diagnostics "no charge") and shown to the approver with it; scoped to that patient; refused to users who neither request nor approve discounts |
| `discount-documents-browser.mjs` | The same on screen: the on-file list in the optical, diagnostics and cashier discount windows, and "Already on File" in the approver's view |
| `visit-discharge.mjs` | A visit is discharged automatically once the day's services are done (doctor, a test booked for today, medicines handed over), waits as "Awaiting Other Services" until then; Reception ends a visit by hand with a reason, or re-admits it (same visit, no new fee, the stage's record reopens as a draft); the limits and permissions |
| `visit-discharge-browser.mjs` | The registration form keeps what was typed through a stray click, closing and changing screens (Start over clears it; nothing stored in the browser); End Visit and Re-admit from the visit window; the doctor's banner shows the re-admission |
| `clinical-transfer.mjs` | To and fro between the doctor and Optometry: the optometrist refers back (the consultation reopens, its referral cleared), repeatedly; the doctor's queue lists patients with Optometry under their own filter and the doctor calls one over (one being seen there only with take-over; the optometry draft is kept) |
| `clinical-transfer-browser.mjs` | The same on screen: the unlocked Ophthalmology box at Optometry, the At Optometry list, Call to Doctor, "Back from Optometry" |
| `investigation-review.mjs` | Once an investigation is reported the patient goes to the doctor's queue ("From Investigation") whoever sent them: reception test visits, doctor-requested tests (consultation reopens; waits for the last checked-in test), a test from an earlier visit or the Diagnostics desk opens a free "Investigation review" visit; a patient elsewhere (e.g. Triage) stays there; an unpaid consultation goes to the doctor once paid; corrections do not re-queue; laser is not queued |
| `icd10-picker-browser.mjs` | The full ICD-10 list (about 14,000 codes): the diagnosis box searches by code (also typed without the dot) or words, offers the short list before typing, skips codes already chosen; the Settings table draws 300 and searches all |
| `store-item-removal.mjs` | Removing a store item (stores.stock.delete): refused while it has stock or is on an open document, needs a reason, leaves the inventory and pick-lists but stays on past records, audited; restored from Removed items |
| `store-item-removal-browser.mjs` | The same on screen: Remove button and reason window, Removed items filter with who and why, Restore |
| `paediatric-va.mjs` | Free-text Paediatric VA per eye at Triage and Optometry: stored encrypted, max 40 characters, counts as the VA triage needs, passed on to Optometry |
| `paediatric-va-browser.mjs` | The same on screen: boxes shown for a child (14 and under), hidden for an adult, Triage value read at Optometry |
| `client-requests-dec.mjs` | 14-day free return visit for either visit type, counted from the last paid visit (fast track always pays); Post-Op, filters and history name the surgeon who operated; laser items marked on the Price List |
| `client-requests-dec-browser.mjs` | On screen: + and − on lens powers (screen, print, history), the Backups tab, the laser tick and Retina options |
| `client-requests-billing.mjs` | Tests are billed when booked (doctor, optometry, desk; today or later) and reach Diagnosis Report once paid, emergencies at once; Medical History 20,000 and lost card 2,000 with one button, never twice while unpaid; new bills for the cashier; who may do each |
| `client-requests-billing-browser.mjs` | The same on screen: the confirmation, the cashier's pop-up (never over a payment being taken), Lost Card on the patient record |
| `client-requests-history.mjs` | Treatments counted per eye (Avastin; only what was done), vital signs from triage, pre-op and post-op, past prescriptions, additional findings in the patient's history; who may read it |
| `client-requests-history-browser.mjs` | The history panel beside Pre-Op, In Theatre, Post-Op, the theatre booking and Diagnosis Report; history and additional findings shown as they are typed in Ophthalmology and Optometry |
| `client-requests-nursing.mjs` | Nursing Interaction (who may write, read and correct; no bill; in the history); sending to Optometry for biometry and back to the doctor's draft; "Completed by me" counts; counter sales to a registered patient under their file number |
| `client-requests-nursing-browser.mjs` | The same on screen, and finishing a requisition draft from its window |
| `client-requests-quick.mjs` | 29 December requests, step 1: the "Completed by me" permission and Pre-Op/Post-Op in a doctor's number; Discount History by discount type; blood sugar in letters; Optometry's biometry attached to theatre bookings made without it; requisition drafts |
| `client-requests-quick-browser.mjs` | The same on screen |
| `client-requests-invoices.mjs` | 29 December requests, step 2: Daily Collections and the Financial Summary agree (late payments, refunds, sponsor payments); sponsor invoices with their patients; marking one paid, undoing it, correcting a sponsor; who may |
| `client-requests-invoices-browser.mjs` | The same on screen |
| `client-requests-surgery-review.mjs` | 29 December requests, step 3: every review within 14 days of a completed operation is a Free Consultation (day 14 in, day 15 out, hospital date); fast track and tests still charged; the period in Settings |
| `client-requests-surgery-review-browser.mjs` | The same on screen: the review date offered in Post-Op and in the doctor's Follow-Up box, Reception, Settings |
| `cataract-form.mjs` | 29 December requests, step 4: the MOH Cataract Form, filled in from the records, one per operated eye, encrypted, open after discharge, who may read and write, the hospital ID setting |
| `cataract-form-browser.mjs` | The same on screen: opened from Pre-Op, Post-Op and its list, saved, printed filled in and blank |
| `external-prescription.mjs` | 29 December requests, step 5: spectacle prescriptions of external customers (recorded, corrected, printed, ordered, encrypted, permissions), and K1–K7 in Optometry's vision list only |
| `external-prescription-browser.mjs` | The same on screen: the External Customer form, its list, the print, the order, K1–K7 at Optometry and not Triage |
| `backup.mjs` | Automatic backups: encrypted, copied to each place, opened only with the recovery password, restored into an empty database and compared; missing drive, failed dump, damaged file, retention; the restore test, changing places, the nightly task |
| `smoke-modules.mjs` | Opens every screen and fails on any script error |

The earlier per-phase suites (diagnostics, optical, pharmacy, theatre, stores,
reports) lived in a temporary folder that Windows cleaned out, so they are gone.
That is why these live in the project now.
