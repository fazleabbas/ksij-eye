-- Client request: a free-text Paediatric Visual Acuity per eye at Triage and Optometry, beside the
-- standard VA list, for children's tests that do not fit it (Fix & follow, CSM, Teller, Lea, Kay
-- and the like). Free text, so kept encrypted like the other clinical notes. Up to 40 characters.

ALTER TABLE triage_assessments
  ADD COLUMN paed_va_right_enc VARBINARY(300) NULL AFTER va_aided_left,
  ADD COLUMN paed_va_left_enc  VARBINARY(300) NULL AFTER paed_va_right_enc;

ALTER TABLE optometry_assessments
  ADD COLUMN paed_va_right_enc VARBINARY(300) NULL AFTER va_left,
  ADD COLUMN paed_va_left_enc  VARBINARY(300) NULL AFTER paed_va_right_enc;
