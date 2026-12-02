-- Client request: every diagnostic and theatre booking shows the patient's number for its day.
-- One number per patient per day (two tests on one day share it). A number is never reused, so
-- a cancellation does not renumber anyone else.

ALTER TABLE diagnostic_bookings
  ADD COLUMN day_date DATE NULL COMMENT 'local date the number belongs to' AFTER scheduled_for,
  ADD COLUMN day_no SMALLINT UNSIGNED NULL AFTER day_date,
  ADD KEY ix_diagnostic_bookings_day (day_date, day_no);

ALTER TABLE theatre_bookings
  ADD COLUMN day_date DATE NULL COMMENT 'local date the number belongs to' AFTER scheduled_for,
  ADD COLUMN day_no SMALLINT UNSIGNED NULL AFTER day_date,
  ADD KEY ix_theatre_bookings_day (day_date, day_no);

UPDATE diagnostic_bookings b
  JOIN (SELECT f.day, f.patient_id, ROW_NUMBER() OVER (PARTITION BY f.day ORDER BY f.first_id) AS n
          FROM (SELECT DATE(CONVERT_TZ(scheduled_for, '+00:00', '+03:00')) AS day, patient_id, MIN(id) AS first_id
                  FROM diagnostic_bookings WHERE status <> 'cancelled' GROUP BY day, patient_id) f) x
    ON x.patient_id = b.patient_id AND x.day = DATE(CONVERT_TZ(b.scheduled_for, '+00:00', '+03:00'))
   SET b.day_date = x.day, b.day_no = x.n
 WHERE b.status <> 'cancelled';

UPDATE theatre_bookings b
  JOIN (SELECT f.day, f.patient_id, ROW_NUMBER() OVER (PARTITION BY f.day ORDER BY f.first_id) AS n
          FROM (SELECT DATE(CONVERT_TZ(scheduled_for, '+00:00', '+03:00')) AS day, patient_id, MIN(id) AS first_id
                  FROM theatre_bookings WHERE status <> 'cancelled' GROUP BY day, patient_id) f) x
    ON x.patient_id = b.patient_id AND x.day = DATE(CONVERT_TZ(b.scheduled_for, '+00:00', '+03:00'))
   SET b.day_date = x.day, b.day_no = x.n
 WHERE b.status <> 'cancelled';
