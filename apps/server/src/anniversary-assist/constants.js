/** 本届活动边界只在这里维护；服务端关停后，任何动作都不能继续派单或记账。 */
export const ACT_ID = 1;
export const ACTIVITY_START_MS = Date.parse('2026-11-24T10:00:00+08:00');
export const ACTIVITY_END_MS = Date.parse('2026-12-13T23:59:59+08:00');
export const DAILY_BIND_LIMIT = 3;
export const JOB_TTL_MS = 10 * 60 * 1000;
export const READY_TTL_MS = 15 * 60 * 1000;
export const VERIFY_BEFORE_MS = 60_000;
export const VERIFY_AFTER_MS = 5 * 60_000;
export const VERIFY_GRACE_MS = 15 * 60_000;
export const TERMINAL_RETENTION_MS = 7 * 24 * 60 * 60_000;
export const MAX_RESET_DISTANCE_MS = 36 * 60 * 60_000;
export const CLOCK_SKEW_MS = 5_000;
export const VERIFY_DIRECTION_GIVE = 2;
export const VERIFY_DIRECTION_RECEIVE = 1;
export const ACTIVITY_LOCK_NAMESPACE = 195287;
export const REQUEST_LIMIT_BYTES = 64 * 1024;
export const REQUEST_WINDOW_MS = 60_000;
export const REQUESTS_PER_WINDOW = 60;
export const MAX_BATCH_ITEMS = 40;
export const DAY_MS = 24 * 60 * 60_000;
export const BEIJING_OFFSET_MS = 8 * 60 * 60_000;
export const USER_ID_PATTERN = /^[0-9]{1,32}$/;
export const INVITE_CODE_PATTERN = /^[A-Za-z0-9]{8}$/;

/** 活动时间和运维开关必须同时允许，客户端不能用自报时间延长活动。 */
export function isActivityOpen(now = Date.now()) {
  return process.env.ANNIVERSARY_ASSIST_ENABLED !== 'false' && now >= ACTIVITY_START_MS && now <= ACTIVITY_END_MS;
}

/** 服务自己的每日上限使用固定北京时间日界，不能由客户端改变 resetAt 来重置。 */
export function ledgerDayKey(now) {
  return Math.floor((now + BEIJING_OFFSET_MS) / DAY_MS);
}
