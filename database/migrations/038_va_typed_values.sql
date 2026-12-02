-- Client request: visual acuity can be typed as well as chosen from the list (e.g. "6/9 partial"),
-- at Triage and Optometry. Up to 20 characters.

ALTER TABLE triage_assessments
  MODIFY va_unaided_right VARCHAR(20) NULL,
  MODIFY va_unaided_left  VARCHAR(20) NULL,
  MODIFY va_aided_right   VARCHAR(20) NULL,
  MODIFY va_aided_left    VARCHAR(20) NULL;

ALTER TABLE optometry_assessments
  MODIFY va_right VARCHAR(20) NULL,
  MODIFY va_left  VARCHAR(20) NULL;

ALTER TABLE optometry_refractions
  MODIFY cva_right VARCHAR(20) NULL,
  MODIFY cva_left  VARCHAR(20) NULL;
