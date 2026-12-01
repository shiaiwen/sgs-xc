-- 增量迁移：在现有表上删大号归集列，不 DROP 表、不重建。列已不存在时 DROP IF EXISTS 可重复执行。
ALTER TABLE anniversary_scope DROP COLUMN IF EXISTS credit_account_id;
ALTER TABLE anniversary_scope DROP COLUMN IF EXISTS credit_version;
ALTER TABLE anniversary_scope DROP COLUMN IF EXISTS accept_credit_transfers;
DROP INDEX IF EXISTS anniversary_credited_ledger;
ALTER TABLE anniversary_ledger DROP COLUMN IF EXISTS credited_scope;
ALTER TABLE anniversary_ledger DROP COLUMN IF EXISTS transferred;
ALTER TABLE anniversary_ledger DROP COLUMN IF EXISTS credit_version_at_confirm;
CREATE INDEX IF NOT EXISTS anniversary_giver_ledger ON anniversary_ledger(giver_scope);