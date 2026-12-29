-- Client requests, 29 December 2026 (financial reports, invoices and their payment status).
-- "Invoice Discount" is money a sponsor pays later, not money given up. The sponsor's part of a bill is
-- kept apart from real discounts; a sponsor's bills of one month are one invoice, paid in one go.

CREATE TABLE sponsor_payments (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  sponsor_id     INT UNSIGNED    NOT NULL,
  invoice_month  CHAR(7)         NOT NULL COMMENT 'YYYY-MM, local month the bills were raised',
  amount         DECIMAL(12,2)   NOT NULL,
  paid_on        DATE            NOT NULL COMMENT 'local day the money arrived; reports count it on this day',
  method         ENUM('cash','lipa_number','bank_transfer','cheque') NOT NULL,
  reference      VARCHAR(60)     NULL,
  row_version    INT UNSIGNED    NOT NULL DEFAULT 1,
  created_at     DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by     INT UNSIGNED    NOT NULL,
  reversed_at    DATETIME(3)     NULL,
  reversed_by    INT UNSIGNED    NULL,
  reverse_reason VARCHAR(255)    NULL,
  PRIMARY KEY (id),
  KEY ix_sponsor_payments_invoice (sponsor_id, invoice_month),
  KEY ix_sponsor_payments_paid_on (paid_on),
  CONSTRAINT fk_sponsor_payments_sponsor FOREIGN KEY (sponsor_id) REFERENCES lookup_values (id),
  CONSTRAINT fk_sponsor_payments_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT fk_sponsor_payments_reversed_by FOREIGN KEY (reversed_by) REFERENCES users (id),
  CONSTRAINT ck_sponsor_payments_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- sponsor_amount is part of discount_amount: what the sponsor owes. The rest is a real discount.
ALTER TABLE bills
  ADD COLUMN sponsor_amount DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT 'part of discount_amount a sponsor pays later' AFTER discount_sponsor,
  ADD COLUMN sponsor_id INT UNSIGNED NULL AFTER sponsor_amount,
  ADD COLUMN sponsor_payment_id BIGINT UNSIGNED NULL COMMENT 'set while the sponsor has paid it' AFTER sponsor_id,
  ADD KEY ix_bills_sponsor (sponsor_id, created_at),
  ADD CONSTRAINT fk_bills_sponsor FOREIGN KEY (sponsor_id) REFERENCES lookup_values (id),
  ADD CONSTRAINT fk_bills_sponsor_payment FOREIGN KEY (sponsor_payment_id) REFERENCES sponsor_payments (id);

ALTER TABLE approval_requests
  ADD COLUMN sponsor_id INT UNSIGNED NULL AFTER sponsor,
  ADD CONSTRAINT fk_approval_requests_sponsor FOREIGN KEY (sponsor_id) REFERENCES lookup_values (id);

-- Invoice discounts already approved become sponsor money.
UPDATE bills b
  JOIN (SELECT ar.bill_id, SUM(ar.approved_amount) AS amount, MAX(NULLIF(TRIM(ar.sponsor), '')) AS sponsor
          FROM approval_requests ar
         WHERE ar.type = 'discount' AND ar.status = 'approved' AND ar.approved_amount > 0
           AND EXISTS (SELECT 1 FROM lookup_values t WHERE t.list_code = 'discount_type' AND t.value = 'Invoice Discount'
                          AND ar.discount_type IN (t.value, t.label))
         GROUP BY ar.bill_id) inv ON inv.bill_id = b.id
   SET b.sponsor_amount = LEAST(b.discount_amount, inv.amount),
       b.discount_sponsor = COALESCE(inv.sponsor, b.discount_sponsor);

-- The sponsors typed so far start the list administrators then keep (names typed two ways can be corrected on the invoice).
INSERT IGNORE INTO lookup_values (list_code, value, label, sort_order, created_at)
SELECT 'discount_sponsor', names.name, names.name, 10, UTC_TIMESTAMP(3)
  FROM (SELECT DISTINCT LEFT(TRIM(discount_sponsor), 100) AS name FROM bills WHERE sponsor_amount > 0 AND TRIM(COALESCE(discount_sponsor, '')) <> ''
        UNION
        SELECT DISTINCT LEFT(TRIM(ar.sponsor), 100) FROM approval_requests ar
          JOIN lookup_values t ON t.list_code = 'discount_type' AND t.value = 'Invoice Discount' AND ar.discount_type IN (t.value, t.label)
         WHERE ar.type = 'discount' AND ar.status = 'pending' AND TRIM(COALESCE(ar.sponsor, '')) <> '') names;

UPDATE bills b JOIN lookup_values s ON s.list_code = 'discount_sponsor' AND s.value = LEFT(TRIM(b.discount_sponsor), 100)
   SET b.sponsor_id = s.id WHERE b.sponsor_amount > 0;

UPDATE approval_requests ar
  JOIN lookup_values t ON t.list_code = 'discount_type' AND t.value = 'Invoice Discount' AND ar.discount_type IN (t.value, t.label)
  JOIN lookup_values s ON s.list_code = 'discount_sponsor' AND s.value = LEFT(TRIM(ar.sponsor), 100)
   SET ar.sponsor_id = s.id WHERE ar.type = 'discount' AND ar.status = 'pending';
