-- Client request, December 2026: a test's bill goes to the cashier when the test is booked, and the
-- test reaches Diagnosis Report once it is paid (app/Services/DiagnosticService.php). Test bills used
-- to be marked "pay later", which the cashier sees as Emergency; only those of emergency visits are now.

ALTER TABLE diagnostic_bookings
  MODIFY COLUMN bill_id BIGINT UNSIGNED NULL COMMENT 'raised when the test is booked';

UPDATE bills b
  LEFT JOIN visits v ON v.id = b.visit_id
   SET b.is_deferred = 0
 WHERE b.source_type = 'diagnostic_booking' AND b.is_deferred = 1
   AND b.status IN ('pending', 'discount_requested', 'cancellation_requested')
   AND COALESCE(v.is_emergency, 0) = 0;
