/** 本届周年庆每日互绑活动编号，换届时改这里和活动时间。 */
export const ANNIVERSARY_ASSIST_ACT_ID = 1;

/** 自动互助允许的 SceneName：选模式首页与模式内房间列表，不含牌桌。 */
export const ANNIVERSARY_ASSIST_LOBBY_SCENE_NAMES = ['ModeScene', 'HallScene'] as const;

/** 开关开着但当前场景不允许自动帮绑时的面板提示。 */
export const ANNIVERSARY_ASSIST_WAIT_LOBBY_MESSAGE = '请在选模式页或房间列表继续';

/** 北京时间。 */
export const ANNIVERSARY_ASSIST_WINDOW_START_MS = Date.parse('2026-11-24T10:00:00+08:00');
export const ANNIVERSARY_ASSIST_WINDOW_END_MS = Date.parse('2026-12-13T23:59:59+08:00');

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

/** 仅观察账号与场景变化，不定时向互助服务派发空同步。 */
export const ANNIVERSARY_ASSIST_CONTEXT_CHECK_MS = 5_000;
export const ANNIVERSARY_ASSIST_MAX_SYNC_PASSES = 4;
export const ANNIVERSARY_ASSIST_REQUEST_TIMEOUT_MS = 20_000;
export const ANNIVERSARY_PROGRESS_WAIT_MS = 15_000;
export const ANNIVERSARY_CONFIG_BATCH_ID = 0;
export const ANNIVERSARY_TIME_SECOND_MS = 1_000;
export const ANNIVERSARY_TIMESTAMP_MILLISECOND_MIN = 1_000_000_000_000;
