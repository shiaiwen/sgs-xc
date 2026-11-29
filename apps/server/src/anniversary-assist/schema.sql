-- 只由显式迁移执行；服务启动和普通请求不自动修改数据库结构。
CREATE TABLE IF NOT EXISTS anniversary_scope (
  scope_key TEXT PRIMARY KEY,
  act_id INTEGER NOT NULL,
  login_account TEXT NOT NULL,
  game_user_id TEXT NOT NULL,
  region_key TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT FALSE,
  participation_version INTEGER NOT NULL DEFAULT 0,
  ready JSONB,
  ready_at BIGINT NOT NULL DEFAULT 0,
  credit_account_id TEXT NOT NULL DEFAULT '',
  credit_version INTEGER NOT NULL DEFAULT 0,
  accept_credit_transfers BOOLEAN NOT NULL DEFAULT FALSE,
  last_served_at BIGINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE (act_id, region_key, game_user_id)
);
CREATE TABLE IF NOT EXISTS anniversary_job (
  id TEXT PRIMARY KEY,
  act_id INTEGER NOT NULL,
  assignee_scope TEXT NOT NULL REFERENCES anniversary_scope(scope_key),
  partner_scope TEXT NOT NULL REFERENCES anniversary_scope(scope_key),
  partner_code TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','claimed','attempted','rejected','expired','done','missing','left')),
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  bind_expires_at BIGINT NOT NULL,
  reset_at BIGINT NOT NULL,
  day_key BIGINT NOT NULL,
  claimed_at BIGINT,
  attempted_at BIGINT,
  settled_at BIGINT,
  result JSONB
);
CREATE UNIQUE INDEX IF NOT EXISTS anniversary_one_pending_job
  ON anniversary_job(assignee_scope) WHERE status IN ('open','claimed','attempted');
CREATE INDEX IF NOT EXISTS anniversary_partner_reservations ON anniversary_job(partner_scope, status);
CREATE TABLE IF NOT EXISTS anniversary_verify (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE REFERENCES anniversary_job(id) ON DELETE CASCADE,
  scope_key TEXT NOT NULL REFERENCES anniversary_scope(scope_key),
  other_account_id TEXT NOT NULL,
  direction INTEGER NOT NULL,
  since_at BIGINT NOT NULL,
  until_at BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','confirmed','missing','expired','left')),
  created_at BIGINT NOT NULL,
  settled_at BIGINT
);
CREATE INDEX IF NOT EXISTS anniversary_scope_verifies ON anniversary_verify(scope_key, status);
-- 账本只追加，任务及核验清理后仍能通过 verify_id 和游戏记录幂等键阻止重放。
CREATE TABLE IF NOT EXISTS anniversary_ledger (
  entry_id TEXT PRIMARY KEY,
  verify_id TEXT NOT NULL UNIQUE,
  giver_scope TEXT NOT NULL REFERENCES anniversary_scope(scope_key),
  receiver_scope TEXT NOT NULL REFERENCES anniversary_scope(scope_key),
  credited_scope TEXT NOT NULL REFERENCES anniversary_scope(scope_key),
  transferred BOOLEAN NOT NULL,
  credit_version_at_confirm INTEGER NOT NULL,
  reset_at BIGINT NOT NULL,
  day_key BIGINT NOT NULL,
  bind_time BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  UNIQUE (giver_scope, receiver_scope, day_key, bind_time)
);
CREATE INDEX IF NOT EXISTS anniversary_credited_ledger ON anniversary_ledger(credited_scope);
CREATE INDEX IF NOT EXISTS anniversary_receiver_ledger ON anniversary_ledger(receiver_scope);
