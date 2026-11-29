import type { LayaObjectLocator, LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import {
  ANNIVERSARY_ASSIST_ACT_ID, ANNIVERSARY_ASSIST_DAILY_BIND_LIMIT,
  ANNIVERSARY_ASSIST_INVITE_CODE_PATTERN, ANNIVERSARY_ASSIST_LOBBY_SCENE_NAMES,
  ANNIVERSARY_ASSIST_WINDOW_END_MS, ANNIVERSARY_ASSIST_WINDOW_START_MS,
  ANNIVERSARY_BIND_RESULTS_ALREADY_BOUND, ANNIVERSARY_BIND_RESULTS_SEND_OK,
  ANNIVERSARY_BIND_WAIT_MS, ANNIVERSARY_PROGRESS_WAIT_MS, ANNIVERSARY_CONFIG_BATCH_ID,
  ANNIVERSARY_TIME_SECOND_MS, ANNIVERSARY_TIMESTAMP_MILLISECOND_MIN
} from '../../const/anniversary-assist.ts';
import type { AnniversaryAssistReadyReport } from './anniversary-assist-types.ts';

type UnknownRecord = Record<string, unknown>;

/** 只读管理器方法允许缺失或抛错，缺失值不能冒充计数零。 */
export function readDailyBindValue<T>(manager: UnknownRecord | null, method: string, ...args: unknown[]): T | undefined {
  if (typeof manager?.[method] !== 'function') return undefined;
  try { return (manager[method] as Function).apply(manager, args) as T; } catch { return undefined; }
}

/** Laya 管理器布尔值常为 0/1，不能只用 === true。 */
function readDailyBindBool(manager: UnknownRecord | null, method: string, ...args: unknown[]): boolean {
  const value = readDailyBindValue(manager, method, ...args);
  return value === true || value === 1;
}

/** 每次等待只订阅一次、触发一次；命中、超时、取消都会同时撤销监听与计时器。 */
export function waitForDailyBindEvent(
  manager: UnknownRecord, eventName: string, match: (...args: unknown[]) => unknown,
  trigger: () => void, timeoutMs: number, globalObject: LayaRuntimeWindow, signal?: AbortSignal
): Promise<unknown | null> {
  const ctor = manager.constructor as unknown as UnknownRecord;
  const event = ctor?.[eventName];
  if (signal?.aborted || typeof event !== 'string' || typeof manager.on !== 'function' || typeof manager.off !== 'function') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const owner = {};
    let settled = false;
    let timer: number | undefined;
    const finish = (value: unknown) => {
      if (settled) return;
      settled = true;
      try { (manager.off as Function).call(manager, event, owner, onEvent); } catch { /* 场景已释放时仍要清理自己的计时器。 */ }
      if (timer !== undefined) globalObject.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onEvent = (...args: unknown[]) => {
      // 本功能的读取异常不能抛回游戏的事件分发栈。
      try {
        const value = match(...args);
        if (value !== undefined) finish(value);
      } catch { finish(null); }
    };
    const onAbort = () => finish(null);
    try { (manager.on as Function).call(manager, event, owner, onEvent); }
    catch { finish(null); return; }
    timer = globalObject.setTimeout(() => finish(null), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) { finish(null); return; }
    try { trigger(); } catch { finish(null); }
  });
}

/** 按能力定位已有管理器，不创建游戏窗口，也不在定位时发请求。 */
export function findDailyBindManager(locator: LayaObjectLocator): UnknownRecord | null {
  return locator.findManagerByPredicate((manager) => typeof manager.GetDailyBindUsed === 'function'
    && typeof manager.GetDailyBoundUsed === 'function' && typeof manager.RequestBind === 'function');
}

/** 时间只允许转换为同一毫秒时点，配置不匹配本届时间窗就不能执行。 */
function configurationTime(value: unknown): number {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return numeric < ANNIVERSARY_TIMESTAMP_MILLISECOND_MIN ? numeric * ANNIVERSARY_TIME_SECOND_MS : numeric;
}

/**
 * 活动是否在当前时刻开放：以游戏 GetConfig 时间窗为准，常量时间窗只做兜底；
 * 不要求配置时间与常量毫秒级完全一致。
 */
export function isAnniversaryAssistActivityOpen(manager: UnknownRecord | null, now = Date.now()): boolean {
  if (now < ANNIVERSARY_ASSIST_WINDOW_START_MS || now > ANNIVERSARY_ASSIST_WINDOW_END_MS) return false;
  const config = readDailyBindValue<UnknownRecord>(manager, 'GetConfig', ANNIVERSARY_ASSIST_ACT_ID);
  if (!config) return false;
  const limit = Number(config.dailyBindLimit);
  const bindLimit = Number.isInteger(limit) && limit > 0 ? limit : ANNIVERSARY_ASSIST_DAILY_BIND_LIMIT;
  if (bindLimit !== ANNIVERSARY_ASSIST_DAILY_BIND_LIMIT) return false;
  const start = configurationTime(config.startTime);
  const end = configurationTime(config.endTime);
  const windowStart = Number.isFinite(start) && start > 0 ? start : ANNIVERSARY_ASSIST_WINDOW_START_MS;
  const windowEnd = Number.isFinite(end) && end > 0 ? end : ANNIVERSARY_ASSIST_WINDOW_END_MS;
  if (now < windowStart || now > windowEnd) return false;
  return readDailyBindBool(manager, 'IsOpen', ANNIVERSARY_ASSIST_ACT_ID)
    && readDailyBindBool(manager, 'IsInTime', ANNIVERSARY_ASSIST_ACT_ID);
}

/** 房间列表加载中间态：列表可见但还不能 Reload，此时不发互助请求。 */
function hallRoomListStillLoading(scene: UnknownRecord): boolean {
  const roomList = scene.roomListView;
  if (!roomList || typeof roomList !== 'object') return false;
  const list = roomList as UnknownRecord;
  return list.visible !== false && typeof list.ReloadRoomList !== 'function';
}

/**
 * 互助允许的「非牌局」场景：ModeScene 选模式首页、HallScene 房间列表。
 * 有 gamescene 或房间列表尚在加载时不算就绪。
 */
export function isAnniversaryAssistLobbyScene(locator: LayaObjectLocator): boolean {
  if (locator.gameScene()) return false;
  const scene = locator.scene();
  const record = scene && typeof scene === 'object' ? (scene as UnknownRecord) : null;
  if (!record) return false;
  const sceneName = String(record.SceneName ?? record.sceneName ?? '');
  if (!(ANNIVERSARY_ASSIST_LOBBY_SCENE_NAMES as readonly string[]).includes(sceneName)) return false;
  if (sceneName === 'HallScene' && hallRoomListStillLoading(record)) return false;
  return true;
}

/** @deprecated 请用 isAnniversaryAssistLobbyScene */
export function isModeSceneHall(locator: LayaObjectLocator): boolean {
  return isAnniversaryAssistLobbyScene(locator);
}

/** 已有批量配置就直接读，未加载时只请求一次批量配置，不能把活动编号当批量编号。 */
export async function ensureDailyBindConfigReady(
  manager: UnknownRecord | null, globalObject: LayaRuntimeWindow, signal?: AbortSignal
): Promise<boolean> {
  if (!manager || signal?.aborted) return false;
  if (readDailyBindBool(manager, 'IsBatchConfigLoaded')) return true;
  if (typeof manager.RequestConfig !== 'function') return false;
  await waitForDailyBindEvent(manager, 'CONFIG_CHANGE',
    (batchId) => batchId === ANNIVERSARY_CONFIG_BATCH_ID ? true : undefined,
    () => (manager.RequestConfig as Function).call(manager, ANNIVERSARY_CONFIG_BATCH_ID),
    ANNIVERSARY_BIND_WAIT_MS, globalObject, signal);
  return !signal?.aborted && readDailyBindBool(manager, 'IsBatchConfigLoaded');
}

/**
 * 批量配置加载后，部分页面仍需 RequestProgress 才会刷新 IsOpen/IsInTime。
 * 房间列表与选模式页都走这一入口，避免还没拉进度就误判「配置不匹配」。
 */
export async function ensureAnniversaryAssistActivityReady(
  manager: UnknownRecord | null,
  globalObject: LayaRuntimeWindow,
  signal?: AbortSignal
): Promise<boolean> {
  if (!manager || signal?.aborted) return false;
  if (!await ensureDailyBindConfigReady(manager, globalObject, signal)) return false;
  if (isAnniversaryAssistActivityOpen(manager)) return true;
  const actId = ANNIVERSARY_ASSIST_ACT_ID;
  if (typeof manager.RequestProgress === 'function') {
    await waitForDailyBindEvent(manager, 'PROGRESS_CHANGE',
      (value) => value === actId ? true : undefined,
      () => (manager.RequestProgress as Function).call(manager, actId),
      ANNIVERSARY_PROGRESS_WAIT_MS, globalObject, signal);
  }
  if (!signal?.aborted && isAnniversaryAssistActivityOpen(manager)) return true;
  if (!readDailyBindValue<UnknownRecord>(manager, 'GetConfig', actId) && typeof manager.RequestConfig === 'function') {
    await waitForDailyBindEvent(manager, 'CONFIG_CHANGE',
      (batchId) => batchId === ANNIVERSARY_CONFIG_BATCH_ID ? true : undefined,
      () => (manager.RequestConfig as Function).call(manager, ANNIVERSARY_CONFIG_BATCH_ID),
      ANNIVERSARY_BIND_WAIT_MS, globalObject, signal);
  }
  return !signal?.aborted && isAnniversaryAssistActivityOpen(manager);
}

/** 必须同时拿到两种计数与下一次重置时间；接收上限缺失或零表示不限。 */
function progressCounts(manager: UnknownRecord | null): { used: number; boundUsed: number; resetAt: number } | null {
  const used = readDailyBindValue<number>(manager, 'GetDailyBindUsed', ANNIVERSARY_ASSIST_ACT_ID);
  const boundUsed = readDailyBindValue<number>(manager, 'GetDailyBoundUsed', ANNIVERSARY_ASSIST_ACT_ID);
  const reset = readDailyBindValue<number>(manager, 'GetDailyResetTime', ANNIVERSARY_ASSIST_ACT_ID);
  if (!Number.isInteger(used) || used! < 0 || !Number.isInteger(boundUsed) || boundUsed! < 0
    || typeof reset !== 'number' || !Number.isFinite(reset) || reset * ANNIVERSARY_TIME_SECOND_MS <= Date.now()) return null;
  return { used: used!, boundUsed: boundUsed!, resetAt: reset * ANNIVERSARY_TIME_SECOND_MS };
}

export function readDailyBindProgress(manager: UnknownRecord | null): AnniversaryAssistReadyReport | null {
  const counts = progressCounts(manager);
  const config = readDailyBindValue<UnknownRecord>(manager, 'GetConfig', ANNIVERSARY_ASSIST_ACT_ID);
  const code = readDailyBindValue<string>(manager, 'GetCode', ANNIVERSARY_ASSIST_ACT_ID);
  if (!counts || !config || config.dailyBindLimit !== ANNIVERSARY_ASSIST_DAILY_BIND_LIMIT
    || typeof code !== 'string' || !ANNIVERSARY_ASSIST_INVITE_CODE_PATTERN.test(code)) return null;
  const boundLimit = config.dailyBoundLimit;
  if (boundLimit != null && (!Number.isInteger(boundLimit) || Number(boundLimit) < 0)) return null;
  const receiveLimit = boundLimit ? Number(boundLimit) : null;
  const ctor = manager?.constructor as unknown as UnknownRecord | undefined;
  // 核验所需的方法与事件未就绪时不发绑定，不能先产生游戏操作再发现无法核验。
  const canVerify = typeof ctor?.GetBindTimeSeconds === 'function' && typeof ctor?.LIST_CHANGE === 'string'
    && typeof ctor?.BIND_RESULT === 'string' && typeof manager?.RequestList === 'function'
    && typeof manager?.GetListState === 'function';
  return { code, ...counts, receiveLimit, observedAt: Date.now(),
    canBind: canVerify && counts.used < ANNIVERSARY_ASSIST_DAILY_BIND_LIMIT
      && !readDailyBindBool(manager, 'IsBusy', ANNIVERSARY_ASSIST_ACT_ID),
    canReceive: receiveLimit === null || counts.boundUsed < receiveLimit };
}

/** 开启后才加载配置、进度和邀请码；每次等待结束都检查取消信号，不会在切号后继续请求。 */
export async function ensureDailyBindReadyReport(
  manager: UnknownRecord | null, globalObject: LayaRuntimeWindow, signal?: AbortSignal, guard: () => boolean = () => true
): Promise<AnniversaryAssistReadyReport | null> {
  if (!manager || !guard() || !await ensureDailyBindConfigReady(manager, globalObject, signal) || signal?.aborted || !guard()) return null;
  if (!isAnniversaryAssistActivityOpen(manager)) return null;
  const actId = ANNIVERSARY_ASSIST_ACT_ID;
  if (!progressCounts(manager) && readDailyBindValue(manager, 'GetDailyResetTime', actId) === 0) {
    await waitForDailyBindEvent(manager, 'PROGRESS_CHANGE', (value) => value === actId ? true : undefined,
      () => {}, ANNIVERSARY_PROGRESS_WAIT_MS, globalObject, signal);
  }
  if (signal?.aborted || !guard()) return null;
  if (!progressCounts(manager)) {
    if (typeof manager.RequestProgress !== 'function') return null;
    await waitForDailyBindEvent(manager, 'PROGRESS_CHANGE', (value) => value === actId ? true : undefined,
      () => { if (guard()) (manager.RequestProgress as Function).call(manager, actId); }, ANNIVERSARY_BIND_WAIT_MS, globalObject, signal);
  }
  if (signal?.aborted || !guard() || !progressCounts(manager)) return null;
  const code = readDailyBindValue<string>(manager, 'GetCode', actId);
  if (typeof code !== 'string' || !ANNIVERSARY_ASSIST_INVITE_CODE_PATTERN.test(code)) {
    if (typeof manager.RequestCode !== 'function') return null;
    await waitForDailyBindEvent(manager, 'CODE_CHANGE', (value) => value === actId ? true : undefined,
      () => { if (guard()) (manager.RequestCode as Function).call(manager, actId); }, ANNIVERSARY_BIND_WAIT_MS, globalObject, signal);
  }
  return signal?.aborted || !guard() ? null : readDailyBindProgress(manager);
}

function bindUsedIncreased(usedBefore: number, usedAfter: number): boolean {
  return Number.isInteger(usedAfter) && usedAfter > usedBefore;
}

/** 已绑过或发送成功都应走列表核验，不能当拒单。 */
export function bindQualifiesForVerify(
  sent: boolean, result: number | null, usedBefore: number, usedAfter: number
): boolean {
  if (!sent) return false;
  if (result === null || (ANNIVERSARY_BIND_RESULTS_SEND_OK as readonly number[]).includes(result)) return true;
  if (bindUsedIncreased(usedBefore, usedAfter)) return true;
  if (typeof result === 'number' && (ANNIVERSARY_BIND_RESULTS_ALREADY_BOUND as readonly number[]).includes(result)) {
    return true;
  }
  // 今日帮绑次数已占用且游戏仍返回正数错误时，多为「已绑定过该码」；应按列表结单。
  if (typeof result === 'number' && result > 0 && usedAfter >= 1) return true;
  return false;
}

/** 服务端只接受 null、-1、0，已绑过等情形统一落成 0 走核验。 */
export function normalizeBindAttemptResult(
  result: number | null, usedBefore: number, usedAfter: number
): number | null {
  if (result === null) return null;
  if ((ANNIVERSARY_BIND_RESULTS_SEND_OK as readonly number[]).includes(result)) return result;
  if (bindQualifiesForVerify(true, result, usedBefore, usedAfter)) return 0;
  return result;
}

/** 未发送与发送后无回包分开返回，避免把忙碌或守卫失败登记成一次绑定。 */
export async function requestDailyBind(
  manager: UnknownRecord | null, globalObject: LayaRuntimeWindow, inviteCode: string,
  guard: () => boolean, expiresAt: number, signal?: AbortSignal
): Promise<{ sent: boolean; result: number | null; attemptedAt: number }> {
  let sent = false;
  let attemptedAt = 0;
  if (!manager || typeof manager.RequestBind !== 'function' || !ANNIVERSARY_ASSIST_INVITE_CODE_PATTERN.test(inviteCode)) {
    return { sent, result: null, attemptedAt };
  }
  const result = await waitForDailyBindEvent(manager, 'BIND_RESULT',
    (actId, value) => actId === ANNIVERSARY_ASSIST_ACT_ID && typeof value === 'number' ? value : undefined,
    () => {
      // 监听安装完成后、真正调用前再查一遍游戏计数、忙碌、活动、任务和会话。
      if (!guard() || signal?.aborted || Date.now() >= expiresAt || !isAnniversaryAssistActivityOpen(manager)
        || !readDailyBindProgress(manager)?.canBind) throw new Error('绑定前复核未通过');
      attemptedAt = Date.now();
      sent = true;
      (manager.RequestBind as Function).call(manager, ANNIVERSARY_ASSIST_ACT_ID, inviteCode);
    }, ANNIVERSARY_BIND_WAIT_MS, globalObject, signal);
  return { sent, result: typeof result === 'number' ? result : null, attemptedAt };
}
