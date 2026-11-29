-- Client request: the doctor chooses the booking date when recommending surgery or a procedure on
-- the consultation form, and the theatre booking is made for that date when the consultation is
-- completed. Kept on the recommendation so a draft keeps the date the doctor chose.

ALTER TABLE surgery_recommendations
  ADD COLUMN booking_date DATE NULL COMMENT 'theatre date chosen by the doctor' AFTER urgency;
