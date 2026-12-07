-- Client request: the cashier prints the fiscal (EFD) receipt from the system. The cashier's
-- browser downloads a text file into C:\dpool\in on the PC the EFD machine is attached to, and
-- the EFD service prints it (stuffs/efd/EFD_Integration_Guide.pdf).
--
-- Every file handed out is logged here. Each one becomes a fiscal receipt, so a second file for
-- the same payment is a deliberate re-send with a reason (e.g. the EFD was off). The file itself
-- is not kept, since it carries the patient's name: its SHA-256 shows which content went out.

CREATE TABLE efd_prints (
  id              BIGINT UNSIGNED   NOT NULL AUTO_INCREMENT,
  payment_id      BIGINT UNSIGNED   NOT NULL,
  attempt_no      SMALLINT UNSIGNED NOT NULL COMMENT '1 = first file for the receipt; higher = re-sent',
  file_name       VARCHAR(80)       NOT NULL,
  total_amount    DECIMAL(12,2)     NOT NULL COMMENT 'R_PM1',
  content_sha256  CHAR(64)          NOT NULL,
  resend_reason   VARCHAR(255)      NULL,
  created_at      DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by      INT UNSIGNED      NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_efd_prints_attempt (payment_id, attempt_no),
  KEY ix_efd_prints_created (created_at),
  CONSTRAINT fk_efd_prints_payment FOREIGN KEY (payment_id) REFERENCES payments (id),
  CONSTRAINT fk_efd_prints_created_by FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
