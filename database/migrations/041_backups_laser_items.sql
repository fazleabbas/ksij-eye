-- Client requests, December 2026.
-- 1. Automatic backups (bin/backup.php): one row per run, so administrators see in Settings →
--    Backups when the last one ran, where its copies went and whether anything went wrong. The
--    row is written by the maintenance account; the application only reads it.
-- 2. Laser therapy sold as separate price items (one eye, two eyes) asked for the laser type on
--    the original item only. Which items are laser is now a tick on the Price List; the items
--    already named "Laser Therapy…" are ticked here.

CREATE TABLE backup_runs (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  started_at     DATETIME(3)     NOT NULL,
  finished_at    DATETIME(3)     NULL,
  status         ENUM('running','ok','warning','failed') NOT NULL DEFAULT 'running',
  file_name      VARCHAR(80)     NULL,
  size_bytes     BIGINT UNSIGNED NULL,
  patient_files  INT UNSIGNED    NULL COMMENT 'uploaded patient files on the server when it ran',
  copies         TEXT            NULL COMMENT 'JSON: each place a copy goes, and whether it got there',
  message        VARCHAR(500)    NULL,
  PRIMARY KEY (id),
  KEY ix_backup_runs_started (started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

UPDATE price_items SET is_laser = 1 WHERE category = 'investigation' AND name LIKE 'Laser Therapy%';
