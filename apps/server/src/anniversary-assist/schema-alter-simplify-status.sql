-- 增量：8 个任务状态收成 ongoing/done/closed + closed_reason；核验收成 open/confirmed/closed。不重建表。
ALTER TABLE anniversary_job ADD COLUMN IF NOT EXISTS closed_reason TEXT;
ALTER TABLE anniversary_verify ADD COLUMN IF NOT EXISTS closed_reason TEXT;

ALTER TABLE anniversary_job DROP CONSTRAINT IF EXISTS anniversary_job_status_check;
ALTER TABLE anniversary_job DROP CONSTRAINT IF EXISTS anniversary_job_closed_reason_check;
ALTER TABLE anniversary_verify DROP CONSTRAINT IF EXISTS anniversary_verify_status_check;
ALTER TABLE anniversary_verify DROP CONSTRAINT IF EXISTS anniversary_verify_closed_reason_check;

UPDATE anniversary_job SET
  closed_reason = CASE
    WHEN status = 'rejected' THEN 'reject'
    WHEN status = 'expired' THEN 'expire'
    WHEN status = 'left' THEN 'leave'
    WHEN status = 'missing' THEN 'missing'
    ELSE NULL
  END,
  status = CASE
    WHEN status IN ('open', 'claimed', 'attempted') THEN 'ongoing'
    WHEN status = 'done' THEN 'done'
    WHEN status IN ('rejected', 'expired', 'missing', 'left') THEN 'closed'
    ELSE status
  END;

UPDATE anniversary_verify SET
  closed_reason = CASE
    WHEN status = 'expired' THEN 'expire'
    WHEN status = 'left' THEN 'leave'
    WHEN status = 'missing' THEN 'missing'
    ELSE NULL
  END,
  status = CASE WHEN status IN ('missing', 'expired', 'left') THEN 'closed' ELSE status END;

ALTER TABLE anniversary_job ADD CONSTRAINT anniversary_job_status_check
  CHECK (status IN ('ongoing', 'done', 'closed'));
ALTER TABLE anniversary_job ADD CONSTRAINT anniversary_job_closed_reason_check
  CHECK (
    (status = 'closed' AND closed_reason IN ('reject', 'expire', 'missing', 'leave'))
    OR (status IN ('ongoing', 'done') AND closed_reason IS NULL)
  );

ALTER TABLE anniversary_verify ADD CONSTRAINT anniversary_verify_status_check
  CHECK (status IN ('open', 'confirmed', 'closed'));
ALTER TABLE anniversary_verify ADD CONSTRAINT anniversary_verify_closed_reason_check
  CHECK (
    (status = 'closed' AND closed_reason IN ('expire', 'missing', 'leave'))
    OR (status IN ('open', 'confirmed') AND closed_reason IS NULL)
  );

DROP INDEX IF EXISTS anniversary_one_pending_job;
CREATE UNIQUE INDEX IF NOT EXISTS anniversary_one_pending_job
  ON anniversary_job(assignee_scope) WHERE status = 'ongoing';

UPDATE anniversary_job SET closed_reason = 'expire' WHERE closed_reason = 'expired';
UPDATE anniversary_verify SET closed_reason = 'expire' WHERE closed_reason = 'expired';