-- ═══════════════════════════════════════════════════════════════════════
-- 047_external_prescriptions — spectacle prescriptions the Optical Room
-- records for people who are not patients. Customer details stay on the
-- walk-in record; the prescription itself is one encrypted document. An
-- order may be made from it.
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE optical_external_prescriptions (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  rx_no          VARCHAR(24)     NOT NULL,
  walkin_id      BIGINT UNSIGNED NOT NULL,
  prescribed_on  DATE            NOT NULL,
  rx_enc         BLOB            NOT NULL,
  row_version    INT UNSIGNED    NOT NULL DEFAULT 1,
  created_at     DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by     INT UNSIGNED    NOT NULL,
  updated_at     DATETIME(3)     NULL,
  updated_by     INT UNSIGNED    NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_optical_external_prescriptions_no (rx_no),
  KEY ix_optical_external_prescriptions_walkin (walkin_id),
  CONSTRAINT fk_optical_external_rx_walkin FOREIGN KEY (walkin_id) REFERENCES pharmacy_walkins (id),
  CONSTRAINT fk_optical_external_rx_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT fk_optical_external_rx_updated_by FOREIGN KEY (updated_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE optical_orders
  ADD COLUMN external_rx_id BIGINT UNSIGNED NULL AFTER assessment_id,
  ADD KEY ix_optical_orders_external_rx (external_rx_id),
  ADD CONSTRAINT fk_optical_orders_external_rx FOREIGN KEY (external_rx_id) REFERENCES optical_external_prescriptions (id);
