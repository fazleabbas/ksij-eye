-- UAT: the Store Manager may change a requisition a department has already sent to the store
-- (before it is approved or refused). When the store changes someone else's requisition it
-- must say why; the department sees who changed it, when and why. What changed, line by line,
-- goes to the audit log.

ALTER TABLE store_requisitions
  ADD COLUMN store_edited_at   DATETIME(3)  NULL COMMENT 'last time the store changed the request' AFTER decision_reason,
  ADD COLUMN store_edited_by   INT UNSIGNED NULL AFTER store_edited_at,
  ADD COLUMN store_edit_reason VARCHAR(500) NULL AFTER store_edited_by,
  ADD CONSTRAINT fk_store_requisitions_store_edited_by FOREIGN KEY (store_edited_by) REFERENCES users (id);
