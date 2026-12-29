-- ═══════════════════════════════════════════════════════════════════════
-- 046_cataract_forms — the Ministry of Health Cataract Form of a theatre
-- case, one per operated eye. The answers are one encrypted document.
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE theatre_cataract_forms (
  booking_id   BIGINT UNSIGNED NOT NULL,
  eye          ENUM('right','left') NOT NULL,
  patient_id   BIGINT UNSIGNED NOT NULL,
  answers_enc  BLOB            NOT NULL,
  row_version  INT UNSIGNED    NOT NULL DEFAULT 1,
  created_at   DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by   INT UNSIGNED    NOT NULL,
  updated_at   DATETIME(3)     NULL,
  updated_by   INT UNSIGNED    NULL,
  PRIMARY KEY (booking_id, eye),
  KEY ix_theatre_cataract_forms_patient (patient_id),
  CONSTRAINT fk_theatre_cataract_forms_booking FOREIGN KEY (booking_id) REFERENCES theatre_bookings (id),
  CONSTRAINT fk_theatre_cataract_forms_patient FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_theatre_cataract_forms_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT fk_theatre_cataract_forms_updated_by FOREIGN KEY (updated_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
