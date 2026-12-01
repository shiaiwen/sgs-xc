-- 结束只保留 status=closed，不存展示用不到的 closed_reason。
ALTER TABLE anniversary_job DROP CONSTRAINT IF EXISTS anniversary_job_closed_reason_check;
ALTER TABLE anniversary_verify DROP CONSTRAINT IF EXISTS anniversary_verify_closed_reason_check;
ALTER TABLE anniversary_job DROP COLUMN IF EXISTS closed_reason;
ALTER TABLE anniversary_verify DROP COLUMN IF EXISTS closed_reason;