import { randomBytes } from 'node:crypto';
import { inTransaction } from '../db.js';
import {
  ACT_ID, ACTIVITY_LOCK_NAMESPACE, DAILY_BIND_LIMIT, JOB_TTL_MS, READY_TTL_MS,
  VERIFY_BEFORE_MS, VERIFY_AFTER_MS, VERIFY_GRACE_MS, TERMINAL_RETENTION_MS,
  MAX_RESET_DISTANCE_MS, CLOCK_SKEW_MS, VERIFY_DIRECTION_GIVE, VERIFY_DIRECTION_RECEIVE, MAX_BATCH_ITEMS,
  USER_ID_PATTERN, INVITE_CODE_PATTERN, isActivityOpen, ledgerDayKey, DAY_MS, BEIJING_OFFSET_MS
} from './constants.js';

const PENDING_STATUSES = ['open', 'claimed', 'attempted'];
const ACTIONS = new Set(['status', 'sync', 'claim', 'reject', 'leave']);
const fail = (error) => ({ ok: false, error });
const identifier = () => randomBytes(18).toString('hex');

/** 客户端身份仍为自报；严格重建作用域只能防串号，不能证明游戏账号所有权。 */
export function validateAnniversaryIdentity(body) {
  if (!body || body.actId !== ACT_ID || typeof body.account !== 'string' || typeof body.userId !== 'string') return null;
  const account = body.account.trim().toLowerCase();
  const userId = body.userId;
  const regionKey = body.regionKey ?? '';
  if (!account || account.length > 128 || /[\s:\x00-\x1f]/.test(account) || account !== body.account
    || !USER_ID_PATTERN.test(userId) || /^0+$/.test(userId)
    || typeof regionKey !== 'string' || regionKey.length > 128 || /[\x00-\x1f]/.test(regionKey)) return null;
  const scopeKey = regionKey
    ? `${ACT_ID}:${encodeURIComponent(regionKey)}:${encodeURIComponent(account)}:${userId}`
    : `${ACT_ID}:${account}:${userId}`;
  return scopeKey === body.scopeKey ? { scopeKey, account, userId, regionKey } : null;
}

/** 就绪报告必须包含真实计数和重置时间；缺字段不能被 Number(null) 转成可用的零。 */
function validReady(ready, now) {
  return ready && typeof ready.code === 'string' && INVITE_CODE_PATTERN.test(ready.code)
    && Number.isInteger(ready.used) && ready.used >= 0 && ready.used <= DAILY_BIND_LIMIT
    && Number.isInteger(ready.boundUsed) && ready.boundUsed >= 0
    && (ready.receiveLimit === null || (Number.isInteger(ready.receiveLimit) && ready.receiveLimit > 0))
    && Number.isFinite(ready.resetAt) && ready.resetAt > now && ready.resetAt <= now + MAX_RESET_DISTANCE_MS
    && Number.isFinite(ready.observedAt) && ready.observedAt >= now - READY_TTL_MS && ready.observedAt <= now + CLOCK_SKEW_MS
    && typeof ready.canBind === 'boolean' && typeof ready.canReceive === 'boolean';
}

/** 所有写动作共用活动事务锁；真实表和唯一约束负责幂等，不再读写整份快照。 */
async function ensureScope(client, identity, now) {
  await client.query(`INSERT INTO anniversary_scope
    (scope_key, act_id, login_account, game_user_id, region_key, created_at, updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$6) ON CONFLICT (scope_key) DO NOTHING`,
  [identity.scopeKey, ACT_ID, identity.account, identity.userId, identity.regionKey, now]);
}

/** 过期和退出通过任务状态回收预留；账本保留，已结算任务与核验项七天后删除。 */
async function expireWork(client, now) {
  await client.query(`UPDATE anniversary_job SET status='expired', settled_at=$1
    WHERE act_id=$2 AND status=ANY($3::text[]) AND expires_at<=$1`, [now, ACT_ID, PENDING_STATUSES]);
  await client.query(`UPDATE anniversary_verify AS verification SET status='expired', settled_at=$1
    FROM anniversary_job AS job WHERE verification.job_id=job.id AND verification.status='open'
    AND job.status='expired' AND job.act_id=$2`, [now, ACT_ID]);
  await client.query(`DELETE FROM anniversary_job WHERE act_id=$1 AND settled_at<$2
    AND NOT (status=ANY($3::text[]))`, [ACT_ID, now - TERMINAL_RETENTION_MS, PENDING_STATUSES]);
}

/** 汇总与明细均从只追加账本计算，改大号不会挪动历史贡献或再次转出转入的贡献。 */
async function statusFor(client, row, now) {
  if (!row) return { ok: true, active: false, totals: { given: 0, received: 0, pending: 0 }, participationVersion: 0 };
  const totals = await client.query(`SELECT
    (SELECT count(*)::int FROM anniversary_ledger WHERE credited_scope=$1) AS given,
    (SELECT count(*)::int FROM anniversary_ledger WHERE receiver_scope=$1) AS received,
    (SELECT count(*)::int FROM anniversary_job WHERE assignee_scope=$1 AND status=ANY($2::text[]) AND expires_at>$3) AS pending`,
  [row.scope_key, PENDING_STATUSES, now]);
  const counts = totals.rows[0];
  return { ok: true, active: row.active, totals: { given: counts.given, received: counts.received, pending: counts.pending },
    participationVersion: row.participation_version };
}

/** 同一天内已互绑的记录也可能早于本单创建，核对窗口须覆盖当日而不只从派单起算。 */
function verifyWindowBounds(attemptedAt, resetAt, now) {
  const dayStart = ledgerDayKey(now) * DAY_MS - BEIJING_OFFSET_MS;
  const since = Math.min(attemptedAt - VERIFY_BEFORE_MS, dayStart);
  const until = Math.max(attemptedAt + VERIFY_AFTER_MS, Number.isFinite(resetAt) && resetAt > 0 ? resetAt : attemptedAt + VERIFY_AFTER_MS,
    now + CLOCK_SKEW_MS);
  return { since, until };
}

/** 未结核验随就绪报告放宽时间窗，避免旧数据卡在过窄区间。 */
async function widenOpenVerifyWindows(client, row, now) {
  const resetAt = Number(row.ready?.resetAt ?? 0);
  const dayStart = ledgerDayKey(now) * DAY_MS - BEIJING_OFFSET_MS;
  await client.query(`UPDATE anniversary_verify SET since_at=LEAST(since_at, $2)
    WHERE scope_key=$1 AND status='open'`, [row.scope_key, dayStart]);
  const untilCap = Math.max(resetAt, now + VERIFY_AFTER_MS);
  await client.query(`UPDATE anniversary_verify SET until_at=GREATEST(until_at, $2)
    WHERE scope_key=$1 AND status='open'`, [row.scope_key, untilCap]);
}

/** 本人已领任务才能登记发送；重复、过期、对端不符和不确定时点均不能创建新核验。 */
async function registerAttempts(client, row, attempts, now) {
  for (const attempt of Array.isArray(attempts) ? attempts.slice(0, MAX_BATCH_ITEMS) : []) {
    const jobs = await client.query(`SELECT job.*, partner.game_user_id AS partner_user_id FROM anniversary_job AS job
      JOIN anniversary_scope AS partner ON partner.scope_key=job.partner_scope
      WHERE job.id=$1 AND job.assignee_scope=$2 FOR UPDATE OF job`, [String(attempt?.jobId || ''), row.scope_key]);
    const job = jobs.rows[0];
    if (!job || job.status !== 'claimed' || job.partner_user_id !== attempt.partnerUserId
      || ![null, -1, 0].includes(attempt.result) || !Number.isFinite(attempt.attemptedAt)
      || attempt.attemptedAt < Number(job.claimed_at) - CLOCK_SKEW_MS
      || attempt.attemptedAt > now + CLOCK_SKEW_MS || attempt.attemptedAt >= Number(job.bind_expires_at)) continue;
    const { since, until } = verifyWindowBounds(attempt.attemptedAt, Number(job.reset_at), now);
    await client.query(`INSERT INTO anniversary_verify
      (id,job_id,scope_key,other_account_id,direction,since_at,until_at,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
    [`${job.id}:give`, job.id, row.scope_key, job.partner_user_id, VERIFY_DIRECTION_GIVE, since, until, now]);
    await client.query(`UPDATE anniversary_job SET status='attempted',attempted_at=$2,expires_at=$3,result=$4::jsonb WHERE id=$1`,
    [job.id, attempt.attemptedAt, until + VERIFY_GRACE_MS, JSON.stringify(attempt.result)]);
  }
}

/** 双方都可从自己的游戏列表核验同一任务，账本始终归属实际帮出者与接收者。 */
async function applyReceipts(client, row, receipts, now) {
  const acknowledged = [];
  let rejectedReceipts = 0;
  for (const receipt of Array.isArray(receipts) ? receipts.slice(0, MAX_BATCH_ITEMS) : []) {
    const found = await client.query(`SELECT verification.*, job.assignee_scope, job.partner_scope,
      giver.game_user_id AS giver_user_id, job.reset_at, job.day_key, job.status AS job_status,
      job.attempted_at, job.expires_at
      FROM anniversary_verify AS verification JOIN anniversary_job AS job ON job.id=verification.job_id
      JOIN anniversary_scope AS giver ON giver.scope_key=job.assignee_scope
      WHERE verification.id=$1 AND (verification.scope_key=$2 OR job.partner_scope=$2) FOR UPDATE OF verification,job`,
    [String(receipt?.id || ''), row.scope_key]);
    const verification = found.rows[0];
    const receiving = verification?.partner_scope === row.scope_key;
    const expectedOther = receiving ? verification?.giver_user_id : verification?.other_account_id;
    const expectedDirection = receiving ? VERIFY_DIRECTION_RECEIVE : VERIFY_DIRECTION_GIVE;
    // 兼容旧版退出时误取消的已发送任务：只恢复仍在核验期内的真实列表凭据，不恢复参与开关。
    const recoverable = verification?.job_status === 'left' && verification.attempted_at !== null
      && Number(verification.expires_at) > now;
    if (!verification || expectedOther !== receipt.otherAccountId || receipt.direction !== expectedDirection
      || (receiving && receipt.missing === true)) {
      rejectedReceipts += 1;
      continue;
    }
    // 已确认的重传只返回确认回执，不会重复追加账本。
    if (verification.status !== 'open' && !(verification.status === 'left' && recoverable)) { acknowledged.push(receipt.id); continue; }
    if ((verification.job_status !== 'attempted' && !recoverable) || (recoverable && receipt.missing === true)) {
      rejectedReceipts += 1;
      continue;
    }
    if (receipt.missing === true) {
      // 时间窗尚未结束时，“当前列表没有”不等于本次绑定最终没有发生。
      if (now < Number(verification.until_at)) { rejectedReceipts += 1; continue; }
      await client.query("UPDATE anniversary_verify SET status='missing',settled_at=$2 WHERE id=$1", [verification.id, now]);
      await client.query("UPDATE anniversary_job SET status='missing',settled_at=$2 WHERE id=$1", [verification.job_id, now]);
      acknowledged.push(receipt.id);
      continue;
    }
    if (!Number.isFinite(receipt.bindTime) || receipt.bindTime < Number(verification.since_at)
      || receipt.bindTime >= Number(verification.until_at) || receipt.bindTime > now + CLOCK_SKEW_MS) {
      rejectedReceipts += 1;
      continue;
    }
    const daily = await client.query('SELECT count(*)::int AS count FROM anniversary_ledger WHERE giver_scope=$1 AND day_key=$2',
      [verification.assignee_scope, verification.day_key]);
    if (daily.rows[0].count >= DAILY_BIND_LIMIT) { rejectedReceipts += 1; continue; }
    await client.query(`INSERT INTO anniversary_ledger
      (entry_id,verify_id,giver_scope,receiver_scope,credited_scope,transferred,credit_version_at_confirm,reset_at,bind_time,created_at,day_key)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
    [identifier(), verification.id, verification.assignee_scope, verification.partner_scope, verification.assignee_scope,
      false, 0, verification.reset_at, receipt.bindTime, now, verification.day_key]);
    await client.query("UPDATE anniversary_verify SET status='confirmed',settled_at=$2 WHERE id=$1", [verification.id, now]);
    await client.query("UPDATE anniversary_job SET status='done',settled_at=$2 WHERE id=$1", [verification.job_id, now]);
    acknowledged.push(receipt.id);
  }
  return { acknowledged, rejectedReceipts };
}

/** 游戏已用次数、报告之后确认的次数和当前预留相加，不能超过接收上限。 */
async function hasReceiveCapacity(client, row) {
  const ready = row.ready;
  if (!ready?.canReceive) return false;
  if (ready.receiveLimit === null) return true;
  const usage = await client.query(`SELECT
    (SELECT count(*)::int FROM anniversary_job WHERE partner_scope=$1 AND status=ANY($2::text[])) AS reserved,
    (SELECT count(*)::int FROM anniversary_ledger WHERE receiver_scope=$1 AND created_at>=$3) AS confirmed`,
  [row.scope_key, PENDING_STATUSES, row.ready.observedAt - CLOCK_SKEW_MS]);
  return ready.boundUsed + usage.rows[0].reserved + usage.rows[0].confirmed < ready.receiveLimit;
}

/** 净贡献高者优先，同分按上次被服务时间、稳定作用域排序；过期报告不参与。 */
async function pickPartner(client, row, now) {
  const candidates = await client.query(`SELECT candidate.* FROM anniversary_scope AS candidate
    WHERE candidate.act_id=$1 AND candidate.region_key=$2 AND candidate.active
    AND candidate.scope_key<>$3 AND candidate.game_user_id<>$4 AND candidate.ready_at>$5
    AND (candidate.ready->>'resetAt')::bigint>$6 AND (candidate.ready->>'canReceive')::boolean
    AND NOT EXISTS (SELECT 1 FROM anniversary_ledger AS completed
      WHERE completed.giver_scope=$3 AND completed.receiver_scope=candidate.scope_key AND completed.day_key=$7)
    ORDER BY ((SELECT count(*) FROM anniversary_ledger WHERE credited_scope=candidate.scope_key)
      - (SELECT count(*) FROM anniversary_ledger WHERE receiver_scope=candidate.scope_key)) DESC,
      candidate.last_served_at, candidate.scope_key FOR UPDATE OF candidate`,
  [ACT_ID, row.region_key, row.scope_key, row.game_user_id, now - READY_TTL_MS, now, ledgerDayKey(now)]);
  for (const candidate of candidates.rows) {
    if (await hasReceiveCapacity(client, candidate)) return candidate;
  }
  return null;
}

/** 同一帮出者最多一个未结任务；候选预留和任务占用同事务完成，重复同步返回原任务。 */
async function syncScope(client, row, body, now) {
  if (body.participationVersion !== row.participation_version) return fail('participation_conflict');
  if (!validReady(body.ready, now)) return fail('ready_invalid');
  let ready = { ...body.ready, canBind: body.ready.canBind && body.ready.used < DAILY_BIND_LIMIT,
    canReceive: body.ready.canReceive && (body.ready.receiveLimit === null || body.ready.boundUsed < body.ready.receiveLimit) };
  // 迟到的报告不覆盖更新的就绪状态，同日计数只能增加；跨日则使用新重置窗口。
  if (row.ready && row.ready.observedAt > ready.observedAt && row.ready.resetAt > now) ready = row.ready;
  if (row.ready?.resetAt === ready.resetAt) {
    ready.used = Math.max(ready.used, row.ready.used);
    ready.boundUsed = Math.max(ready.boundUsed, row.ready.boundUsed);
    ready.canBind = ready.canBind && ready.used < DAILY_BIND_LIMIT;
    ready.canReceive = ready.canReceive && (ready.receiveLimit === null || ready.boundUsed < ready.receiveLimit);
  }
  await client.query('UPDATE anniversary_scope SET active=true,ready=$2::jsonb,ready_at=$3,updated_at=$4 WHERE scope_key=$1',
    [row.scope_key, JSON.stringify(ready), Math.min(now, ready.observedAt), now]);
  Object.assign(row, { active: true, ready, ready_at: Math.min(now, ready.observedAt) });
  // 先接收旧凭据，再登记本轮发送；尚未下发的核验项不能由同一次上报自行造出凭据。
  const receiptResult = await applyReceipts(client, row, body.receipts, now);
  await registerAttempts(client, row, body.bindAttempts, now);
  await widenOpenVerifyWindows(client, row, now);
  const jobs = await client.query('SELECT * FROM anniversary_job WHERE assignee_scope=$1 AND status=ANY($2::text[])',
    [row.scope_key, PENDING_STATUSES]);
  let job = jobs.rows[0];
  const daily = await client.query('SELECT count(*)::int AS count FROM anniversary_ledger WHERE giver_scope=$1 AND day_key=$2',
    [row.scope_key, ledgerDayKey(now)]);
  if (!job && ready.canBind && daily.rows[0].count < DAILY_BIND_LIMIT) {
    const partner = await pickPartner(client, row, now);
    if (partner) {
      const created = await client.query(`INSERT INTO anniversary_job
        (id,act_id,assignee_scope,partner_scope,partner_code,status,created_at,expires_at,reset_at,bind_expires_at,day_key)
        VALUES ($1,$2,$3,$4,$5,'open',$6,$7,$8,$7,$9) RETURNING *`,
      [identifier(), ACT_ID, row.scope_key, partner.scope_key, partner.ready.code, now,
        Math.min(now + JOB_TTL_MS, ready.resetAt, partner.ready.resetAt, (ledgerDayKey(now) + 1) * DAY_MS - BEIJING_OFFSET_MS),
        ready.resetAt, ledgerDayKey(now)]);
      job = created.rows[0];
      await client.query('UPDATE anniversary_scope SET last_served_at=$2 WHERE scope_key=$1', [partner.scope_key, now]);
    }
  }
  // 一份核验项向双方展示各自列表方向；任一方确认后共用同一幂等账本，不要求帮出者持续在线。
  const verification = await client.query(`SELECT verification.id,
    CASE WHEN verification.scope_key=$1 THEN verification.other_account_id ELSE giver.game_user_id END AS "otherAccountId",
    CASE WHEN verification.scope_key=$1 THEN verification.direction ELSE $2::integer END AS direction,
    verification.since_at::double precision AS since,verification.until_at::double precision AS until,
    (verification.scope_key=$1 AND job.status='attempted') AS "checkMissing"
    FROM anniversary_verify AS verification JOIN anniversary_job AS job ON job.id=verification.job_id
    JOIN anniversary_scope AS giver ON giver.scope_key=job.assignee_scope
    WHERE (verification.scope_key=$1 OR job.partner_scope=$1) AND
      ((verification.status='open' AND job.status='attempted') OR
       (verification.status='left' AND job.status='left' AND job.attempted_at IS NOT NULL AND job.expires_at>$3))`,
  [row.scope_key, VERIFY_DIRECTION_RECEIVE, now]);
  let publicJob = null;
  if (job && job.status === 'open') {
    const partner = await client.query('SELECT game_user_id FROM anniversary_scope WHERE scope_key=$1', [job.partner_scope]);
    publicJob = { id: job.id, actId: ACT_ID, expiresAt: Number(job.bind_expires_at), partnerUserId: partner.rows[0].game_user_id };
    // 同步不公开邀请码，只有领取任务时才返回。
  }
  return { ...await statusFor(client, row, now), job: publicJob,
    verify: verification.rows,
    acknowledgedReceipts: receiptResult.acknowledged, rejectedReceipts: receiptResult.rejectedReceipts };
}

/** 每个动作使用数据库事务，异常交给路由明确返回，不再静默回退本地文件。 */
export async function runAnniversaryAssistAction(body) {
  if (!isActivityOpen()) return fail('activity_closed');
  const identity = validateAnniversaryIdentity(body);
  if (!identity) return fail('scope_invalid');
  if (!ACTIONS.has(body.action)) return fail('action_invalid');
  return inTransaction(async (client) => {
    // 活动级锁覆盖跨账号撮合，避免双方按相反顺序锁行产生死锁。
    await client.query('SELECT pg_advisory_xact_lock($1,$2)', [ACTIVITY_LOCK_NAMESPACE, ACT_ID]);
    const now = Date.now();
    if (!isActivityOpen(now)) return fail('activity_closed');
    if (body.action !== 'status') {
      await expireWork(client, now);
      await ensureScope(client, identity, now);
    }
    const found = await client.query('SELECT * FROM anniversary_scope WHERE scope_key=$1 FOR UPDATE', [identity.scopeKey]);
    const row = found.rows[0];
    if (body.action === 'status') return statusFor(client, row, now);
    if (body.action === 'sync') return syncScope(client, row, body, now);
    if (body.action === 'leave') {
      await client.query(`UPDATE anniversary_scope SET active=false,ready=NULL,ready_at=0,
        participation_version=participation_version+1,updated_at=$2 WHERE scope_key=$1`, [row.scope_key, now]);
      // 退出仅撤销未发送任务，已经发送的事实继续允许双方按游戏列表核验。
      await client.query(`UPDATE anniversary_job SET status='left',settled_at=$2 WHERE
        (assignee_scope=$1 OR partner_scope=$1) AND status IN ('open','claimed')`,
      [row.scope_key, now]);
      await client.query(`UPDATE anniversary_verify AS verification SET status='left',settled_at=$2 FROM anniversary_job AS job
        WHERE verification.job_id=job.id AND job.status='left' AND verification.status='open'
        AND (job.assignee_scope=$1 OR job.partner_scope=$1)`, [row.scope_key, now]);
      return { ok: true };
    }
    const jobs = await client.query('SELECT * FROM anniversary_job WHERE id=$1 AND assignee_scope=$2 FOR UPDATE', [String(body.id || ''), row.scope_key]);
    const job = jobs.rows[0];
    if (!job) return body.action === 'reject' ? { ok: true } : fail('job_not_found');
    if (body.action === 'reject') {
      // 已发送或已完成任务不能被迟到的拒绝回包撤销事实及账本。
      if (['open', 'claimed'].includes(job.status)) {
        await client.query("UPDATE anniversary_job SET status='rejected',settled_at=$2,result=$3::jsonb WHERE id=$1",
          [job.id, now, JSON.stringify(body.result ?? null)]);
      }
      return { ok: true };
    }
    if (!['open', 'claimed'].includes(job.status) || Number(job.bind_expires_at) <= now) return fail('job_expired');
    if (job.status === 'claimed') return fail('job_claimed');
    // 发送截止时间不延长，预留多留一段时间接收已发送但晚回报的事实，尤其跨日边界。
    await client.query("UPDATE anniversary_job SET status='claimed',claimed_at=$2,expires_at=bind_expires_at+$3 WHERE id=$1",
      [job.id, now, VERIFY_GRACE_MS]);
    const partner = await client.query('SELECT game_user_id FROM anniversary_scope WHERE scope_key=$1', [job.partner_scope]);
    return { ok: true, code: job.partner_code, partnerUserId: partner.rows[0].game_user_id };
  });
}
