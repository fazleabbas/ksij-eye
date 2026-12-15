-- Client requests, December 2026 (fourth batch).

-- Nursing Interaction: what the nurses did for a patient (no charge). One row per occasion; the text
-- is clinical detail, so it is encrypted. Linked to the patient's visit of that day when there is one.
CREATE TABLE nursing_interactions (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  patient_id          BIGINT UNSIGNED NOT NULL,
  visit_id            BIGINT UNSIGNED NULL,
  irrigation_enc      VARBINARY(8100) NULL,
  subconjunctival_enc VARBINARY(8100) NULL,
  im_medication_enc   VARBINARY(8100) NULL,
  row_version         INT UNSIGNED    NOT NULL DEFAULT 1,
  created_at          DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by          INT UNSIGNED    NOT NULL,
  updated_at          DATETIME(3)     NULL,
  updated_by          INT UNSIGNED    NULL,
  PRIMARY KEY (id),
  KEY ix_nursing_interactions_patient (patient_id, created_at),
  KEY ix_nursing_interactions_created (created_at),
  CONSTRAINT fk_nursing_interactions_patient FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_nursing_interactions_visit FOREIGN KEY (visit_id) REFERENCES visits (id),
  CONSTRAINT fk_nursing_interactions_created_by FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- "Send to Optometry for Biometry": set while the patient is with Optometry for it; the doctor's
-- consultation stays a draft to continue when the patient comes back.
ALTER TABLE ophthalmology_consultations
  ADD COLUMN refer_biometry TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'with Optometry for biometry now' AFTER refer_optometry;
