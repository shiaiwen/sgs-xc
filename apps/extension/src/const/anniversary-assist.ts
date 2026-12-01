/** 本届周年庆每日互绑活动编号，换届时改这里和活动时间。 */
export const ANNIVERSARY_ASSIST_ACT_ID = 1;

/** 开关开着但尚未解析出游戏账号时的面板提示；登录后任意场景均可自动参与。 */
export const ANNIVERSARY_ASSIST_WAIT_LOGIN_MESSAGE = '等待登录游戏';

/** 北京时间。 */
export const ANNIVERSARY_ASSIST_WINDOW_START_MS = Date.parse('2026-11-24T10:00:00+08:00');
export const ANNIVERSARY_ASSIST_WINDOW_END_MS = Date.parse('2026-12-13T23:59:59+08:00');
export const ANNIVERSARY_ASSIST_SETTLEMENT_END_MS = ANNIVERSARY_ASSIST_WINDOW_END_MS + 48 * 60 * 60_000;

export const ANNIVERSARY_ASSIST_DAILY_BIND_LIMIT = 3;
export const ANNIVERSARY_ASSIST_DAILY_RECEIVE_LIMIT = 3;

export const ANNIVERSARY_ASSIST_INVITE_CODE_PATTERN = /^[A-Za-z0-9]{8}$/;

/** 游戏 RequestBind 回包中表示本次发送可登记核验的结果。 */
export const ANNIVERSARY_BIND_RESULTS_SEND_OK = [-1, 0] as const;

/** 游戏弹「已绑定过该码」等仍应对单日互绑结单的结果码，按实机观测补充。 */
export const ANNIVERSARY_BIND_RESULTS_ALREADY_BOUND = [1, 2, 3] as const;

export const ANNIVERSARY_BIND_WAIT_MS = 16_000;
export const ANNIVERSARY_BIND_POLL_MS = 200;
export const ANNIVERSARY_LIST_VERIFY_DIRECTIONS = [2, 1] as const;

export const ANNIVERSARY_ASSIST_REFRESH_EVENT = 'xc:anniversary-binding-refresh';

/** 本地观察与联网调度分别计时，等待匹配时不需要用户反复刷新。 */
export const ANNIVERSARY_ASSIST_CONTEXT_CHECK_MS = 5_000;
export const ANNIVERSARY_ASSIST_MATCH_RETRY_MS = 60_000;
export const ANNIVERSARY_ASSIST_VERIFY_RETRY_MS = 30_000;
export const ANNIVERSARY_ASSIST_HEARTBEAT_MS = 5 * 60_000;
export const ANNIVERSARY_ASSIST_ERROR_RETRY_MS = 30_000;
export const ANNIVERSARY_ASSIST_MAX_RETRY_MS = 5 * 60_000;
export const ANNIVERSARY_ASSIST_PENDING_TTL_MS = 2 * 24 * 60 * 60_000;
export const ANNIVERSARY_ASSIST_MAX_SYNC_PASSES = 4;
export const ANNIVERSARY_ASSIST_REQUEST_TIMEOUT_MS = 20_000;
export const ANNIVERSARY_PROGRESS_WAIT_MS = 15_000;
export const ANNIVERSARY_CONFIG_BATCH_ID = 0;
export const ANNIVERSARY_TIME_SECOND_MS = 1_000;
export const ANNIVERSARY_TIMESTAMP_MILLISECOND_MIN = 1_000_000_000_000;
