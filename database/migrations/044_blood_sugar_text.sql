-- Client request, 29 December 2026: Blood Sugar takes letters as well as numbers (a meter shows
-- "HI" or "LO"). Up to 20 characters, like the typed visual acuity. Figures already recorded are
-- kept, without the zeros the old number columns added (7.40 -> 7.4, 7.0 -> 7).

ALTER TABLE triage_assessments MODIFY blood_sugar_mmol VARCHAR(20) NULL COMMENT 'mmol/L, or as the meter shows it';
ALTER TABLE theatre_preop_assessments MODIFY blood_sugar VARCHAR(20) NULL COMMENT 'mmol/L, or as the meter shows it';
ALTER TABLE theatre_postop_visits MODIFY blood_sugar VARCHAR(20) NULL COMMENT 'mmol/L, or as the meter shows it';

UPDATE triage_assessments SET blood_sugar_mmol = TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM blood_sugar_mmol)) WHERE blood_sugar_mmol LIKE '%.%';
UPDATE theatre_preop_assessments SET blood_sugar = TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM blood_sugar)) WHERE blood_sugar LIKE '%.%';
UPDATE theatre_postop_visits SET blood_sugar = TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM blood_sugar)) WHERE blood_sugar LIKE '%.%';
