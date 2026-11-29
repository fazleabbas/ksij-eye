-- UAT: authorised users may remove an item from the Store Inventory. The item is taken out of
-- the inventory and the pick-lists but kept, because requisitions, orders, deliveries and stock
-- movements still name it; it can be restored. Who removed it, when and why are kept here and
-- in the audit log. Only an item with no stock and no open document may be removed.

ALTER TABLE store_items
  ADD COLUMN removed_at     DATETIME(3)  NULL COMMENT 'set while the item is removed from the inventory' AFTER is_active,
  ADD COLUMN removed_by     INT UNSIGNED NULL AFTER removed_at,
  ADD COLUMN removed_reason VARCHAR(500) NULL AFTER removed_by,
  ADD CONSTRAINT fk_store_items_removed_by FOREIGN KEY (removed_by) REFERENCES users (id);
