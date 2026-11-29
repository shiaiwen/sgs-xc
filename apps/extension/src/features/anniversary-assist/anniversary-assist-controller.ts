import { createLayaObjectLocator, type LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import { ANNIVERSARY_ASSIST_REFRESH_EVENT,
  ANNIVERSARY_ASSIST_WAIT_LOBBY_MESSAGE, ANNIVERSARY_ASSIST_WINDOW_END_MS,
  ANNIVERSARY_ASSIST_WINDOW_START_MS, ANNIVERSARY_ASSIST_CONTEXT_CHECK_MS,
  ANNIVERSARY_ASSIST_MAX_SYNC_PASSES, ANNIVERSARY_ASSIST_DAILY_BIND_LIMIT } from '../../const/anniversary-assist.ts';
import { CONFIG_ACCOUNT_SYNC_EVENT, type XiaochaoConfigStore } from '../../config/config-store.ts';
import type { GameEventBus } from '../../runtime/game-event-bus.ts';
import { everyInterval } from '../../runtime/shared-ticker.ts';
import { claimAnniversaryAssistJob, fetchAnniversaryAssistStatus, leaveAnniversaryAssist,
  rejectAnniversaryAssistJob, syncAnniversaryAssist } from './anniversary-assist-api.ts';
import { resolveAnniversaryLedgerScope, type AnniversaryLedgerScope } from './anniversary-assist-scope.ts';
import { ANNIVERSARY_ASSIST_ENABLED_KEY,
  isAnniversaryAssistEnabledValue } from './anniversary-assist-settings.ts';
import type { AnniversaryAssistBindAttempt, AnniversaryAssistReceipt, AnniversaryAssistUiStatus,
  AnniversaryAssistStatusResponse } from './anniversary-assist-types.ts';
import { bindQualifiesForVerify, ensureAnniversaryAssistActivityReady, ensureDailyBindReadyReport, findDailyBindManager,
  isAnniversaryAssistLobbyScene, normalizeBindAttemptResult, readDailyBindProgress, requestDailyBind } from './daily-bind-game-bridge.ts';
import { verifyAnniversaryAssistItems } from './daily-bind-list-verify.ts';

type UnknownRecord = Record<string, unknown>;

export interface AnniversaryAssistController {
  refresh(): void;
  setEnabled(next: boolean): Promise<void>;
  getStatus(): AnniversaryAssistUiStatus;
  subscribe(listener: (status: AnniversaryAssistUiStatus) => void): () => void;
  dispose(): void;
}

const DEFAULT_UI: AnniversaryAssistUiStatus = {
  phase: 'idle', message: '互助已关闭', totals: { given: 0, received: 0, pending: 0 },
  todayUsed: '0/3', activityOpen: false, enabled: false,
};

/** 错误码由自有服务提供，界面不直接暴露数据库或网络堆栈。 */
function errorMessage(code?: string): string {
  const messages: Record<string, string> = {
    activity_closed: '活动已结束或服务暂未开放', schema_not_ready: '互助服务尚未完成数据迁移',
    storage_unavailable: '互助服务暂不可用，请手动刷新',
    participation_conflict: '互助状态已在其他设备更新，请手动刷新', ready_invalid: '活动进度未就绪，请手动刷新',
    job_claimed: '任务已被领取，等待核验或任务到期', job_expired: '任务已过期，请手动刷新',
    scope_invalid: '游戏账号信息不完整', scope_conflict: '游戏账号作用域不匹配', rate_limited: '同步过于频繁，稍后手动刷新',
    network_failed: '无法连接互助服务，检查网络后刷新', request_aborted: '同步已取消，请手动刷新',
    body_invalid: '请求格式无效',
  };
  if (code?.startsWith('HTTP ')) {
    const status = code.slice(5);
    if (status === '404') return '互助接口未找到，请更新小抄或联系维护';
    if (status === '503') return '互助服务暂不可用，请手动刷新';
    return `互助服务异常：${status}`;
  }
  return messages[code || ''] || '暂时无法同步，请手动刷新';
}

/** 开关、账号、场景变化统一取消旧等待，真正的绑定始终只走大厅中的一次发送。 */
export function installAnniversaryAssistController(
  configStore: XiaochaoConfigStore, gameEvents: GameEventBus,
  globalObject: LayaRuntimeWindow = window as LayaRuntimeWindow
): AnniversaryAssistController {
  const locator = createLayaObjectLocator(globalObject);
  const listeners = new Set<(status: AnniversaryAssistUiStatus) => void>();
  let ui = { ...DEFAULT_UI };
  let disposed = false;
  let running = false;
  let rerun = false;
  let epoch = 0;
  let participationVersion = 0;
  let writingRemote = false;
  let gameRunning = false;
  let lastScopeKey = '';
  let lastHall = false;
  let runAbort: AbortController | undefined;
  let runTimer: number | undefined;
  let endTimer: number | undefined;
  let sceneTimer: number | undefined;
  let sceneSubscription: (() => void) | undefined;
  let sceneLayer: UnknownRecord | null = null;
  const pendingReceipts: AnniversaryAssistReceipt[] = [];
  const pendingAttempts: AnniversaryAssistBindAttempt[] = [];
  const enabled = () => isAnniversaryAssistEnabledValue(configStore.get(ANNIVERSARY_ASSIST_ENABLED_KEY));
  const hasWork = () => configStore.get(ANNIVERSARY_ASSIST_ENABLED_KEY) === 'leaving' || enabled();
  const hall = () => !gameRunning && isAnniversaryAssistLobbyScene(locator);
  const setUi = (patch: Partial<AnniversaryAssistUiStatus>) => {
    if (disposed) return;
    ui = { ...ui, ...patch };
    listeners.forEach((listener) => listener(ui));
  };

  /** 游戏编号与配置桶必须一致，避免刚切号时用上一个账号的开关发请求。 */
  function currentScope(): AnniversaryLedgerScope | null {
    try {
      const scope = resolveAnniversaryLedgerScope(globalObject);
      return scope && configStore.account() === scope.gameUserId ? scope : null;
    } catch { return null; }
  }

  function sameAccount(scope: AnniversaryLedgerScope): boolean {
    return !disposed && currentScope()?.scopeKey === scope.scopeKey;
  }

  function invalidate(): void {
    epoch += 1;
    runAbort?.abort();
    if (runTimer !== undefined) globalObject.clearTimeout(runTimer);
    runTimer = undefined;
  }

  /** 多次触发合并为当前一轮加一次重跑，不递归启动并行请求。 */
  function queueRun(): void {
    if (disposed || !hasWork()) return;
    if (running) { rerun = true; return; }
    if (runTimer !== undefined) return;
    runTimer = globalObject.setTimeout(() => { runTimer = undefined; void runOnce(); }, 0);
  }

  function applyStatus(scope: AnniversaryLedgerScope, status: AnniversaryAssistStatusResponse): void {
    if (!sameAccount(scope)) return;
    participationVersion = status.participationVersion ?? participationVersion;
    setUi({ totals: status.totals ?? ui.totals });
  }

  /** 时间结束只做本地收尾；服务端届时也拒绝所有动作，不再尝试绑定或退出请求。 */
  function activityEnded(message = '活动已结束'): void {
    invalidate();
    if (endTimer !== undefined) globalObject.clearTimeout(endTimer);
    endTimer = undefined;
    writingRemote = true;
    try { configStore.set(ANNIVERSARY_ASSIST_ENABLED_KEY, false); } finally { writingRemote = false; }
    setUi({ phase: 'idle', enabled: false, activityOpen: false, activityEnded: true, message });
  }

  async function runOnce(): Promise<void> {
    if (disposed || !hasWork()) return;
    if (running) { rerun = true; return; }
    const baseScope = currentScope();
    if (!baseScope) { setUi({ phase: 'idle', message: '等待登录游戏' }); return; }
    if (Date.now() > ANNIVERSARY_ASSIST_WINDOW_END_MS) { activityEnded(); return; }
    if (Date.now() < ANNIVERSARY_ASSIST_WINDOW_START_MS) { setUi({ message: '活动暂未开放' }); return; }
    const token = epoch;
    runAbort = new AbortController();
    const scope = { ...baseScope, signal: runAbort.signal };
    const alive = () => token === epoch && sameAccount(scope) && !scope.signal.aborted;
    const bindContext = () => alive() && enabled() && hall() && !ui.activityEnded;
    running = true;
    try {
      // 重启发现 leaving 也必须补发退出；失败不会把配置伪装成已经关闭。
      if (configStore.get(ANNIVERSARY_ASSIST_ENABLED_KEY) === 'leaving') {
        const result = await leaveAnniversaryAssist(scope);
        if (!alive() || configStore.get(ANNIVERSARY_ASSIST_ENABLED_KEY) !== 'leaving') return;
        if (!result.ok) throw new Error(errorMessage((result as { error?: string }).error));
        writingRemote = true;
        try { configStore.set(ANNIVERSARY_ASSIST_ENABLED_KEY, false); } finally { writingRemote = false; }
        pendingReceipts.length = 0; pendingAttempts.length = 0;
        setUi({ phase: 'idle', enabled: false, message: '已退出互助' });
        return;
      }
      // 关闭且不在大厅时不联网；开启时至少要拉 status 刷新统计。
      if (!enabled() && !hall()) {
        setUi({ phase: 'idle', message: ANNIVERSARY_ASSIST_WAIT_LOBBY_MESSAGE }); return;
      }
      setUi({ phase: 'syncing', message: '正在加载互助信息' });
      const status = await fetchAnniversaryAssistStatus(scope);
      if (!alive()) return;
      if (!status.ok) {
        if (status.error === 'activity_closed') { activityEnded(errorMessage(status.error)); return; }
        throw new Error(errorMessage(status.error));
      }
      applyStatus(scope, status);
      if (!enabled() || !hall()) {
        setUi({ phase: 'idle', message: enabled() ? ANNIVERSARY_ASSIST_WAIT_LOBBY_MESSAGE : '互助已关闭' });
        return;
      }
      const manager = findDailyBindManager(locator);
      if (!manager) {
        if (alive()) setUi({ phase: 'idle', activityOpen: false, message: '未找到互绑管理器，请手动刷新' });
        return;
      }
      if (!await ensureAnniversaryAssistActivityReady(manager, globalObject, scope.signal) || !bindContext()) {
        if (alive()) {
          setUi({ phase: 'idle', activityOpen: false, message: '活动暂未开放或游戏内互绑未开启，请手动刷新' });
        }
        return;
      }
      setUi({ activityOpen: true });
      for (let pass = 0; pass < ANNIVERSARY_ASSIST_MAX_SYNC_PASSES && bindContext(); pass += 1) {
        const ready = await ensureDailyBindReadyReport(manager, globalObject, scope.signal, bindContext);
        if (!bindContext()) return;
        if (!ready) { setUi({ phase: 'idle', message: '活动进度未就绪，请手动刷新' }); return; }
        setUi({ todayUsed: `${ready.used}/${ANNIVERSARY_ASSIST_DAILY_BIND_LIMIT}` });
        const receipts = pendingReceipts.slice();
        const attempts = pendingAttempts.slice();
        const sync = await syncAnniversaryAssist(scope, { ready, receipts, bindAttempts: attempts,
          participationVersion, claimBeforeBind: true });
        if (!bindContext()) return;
        if (!sync.ok) {
          if (sync.error === 'activity_closed') { activityEnded(errorMessage(sync.error)); return; }
          throw new Error(errorMessage(sync.error));
        }
        // 请求失败时保留待交数据；只有明确收到成功响应才移除本批次。
        for (const receipt of receipts) {
          const index = pendingReceipts.findIndex((item) => item.id === receipt.id);
          if (index >= 0) pendingReceipts.splice(index, 1);
        }
        for (const attempt of attempts) {
          const index = pendingAttempts.findIndex((item) => item.jobId === attempt.jobId);
          if (index >= 0) pendingAttempts.splice(index, 1);
        }
        applyStatus(scope, sync);
        if (sync.rejectedReceipts) { setUi({ phase: 'error', message: '核验凭据不匹配，请手动刷新' }); return; }
        if (sync.verify?.length) {
          setUi({ phase: 'syncing', message: '正在同步互助信息' });
          const resolved = await verifyAnniversaryAssistItems(manager, sync.verify, bindContext, globalObject, scope.signal);
          if (!bindContext()) return;
          for (const receipt of resolved) if (!pendingReceipts.some((item) => item.id === receipt.id)) pendingReceipts.push(receipt);
          if (resolved.length) continue;
          rerun = true;
          return;
        }
        const job = sync.job;
        if (!job) {
          setUi({ phase: 'idle', message: `今天已绑 ${ui.todayUsed}${ready.canBind ? ' · 暂无互助任务' : ''}` });
          return;
        }
        const claim = await claimAnniversaryAssistJob(scope, job.id);
        if (!bindContext()) return;
        if (!claim.ok || !claim.code) throw new Error(errorMessage(claim.error));
        setUi({ phase: 'binding', message: '正在帮别人绑定' });
        const usedBefore = ready.used;
        const bound = await requestDailyBind(manager, globalObject, claim.code, bindContext, job.expiresAt, scope.signal);
        const usedAfter = readDailyBindProgress(manager)?.used ?? usedBefore;
        const qualifies = bindQualifiesForVerify(bound.sent, bound.result, usedBefore, usedAfter);
        const attemptResult = normalizeBindAttemptResult(bound.result, usedBefore, usedAfter);
        // 发送已经发生就不能再次发送。仍是原账号时保留事实，回大厅后再报告；切号则丢弃。
        if (qualifies && sameAccount(scope) && enabled()) {
          if (!pendingAttempts.some((item) => item.jobId === job.id)) pendingAttempts.push({
            jobId: job.id, partnerUserId: String(claim.partnerUserId ?? job.partnerUserId ?? ''),
            attemptedAt: bound.attemptedAt || Date.now(),
            result: attemptResult,
          });
        }
        if (!bindContext()) return;
        if (!qualifies) {
          const rejected = await rejectAnniversaryAssistJob(scope, job.id, bound.sent ? bound.result : 'not_sent');
          if (!bindContext()) return;
          if (!rejected.ok) throw new Error(errorMessage(rejected.error));
          setUi({
            phase: 'idle',
            message: bound.sent ? '绑定未成功，请手动刷新' : '绑定前条件已变化，任务已释放',
          });
          return;
        }
        rerun = true;
        setUi({ phase: 'syncing', message: '正在同步互助信息' });
        return;
      }
      if (pendingReceipts.length) rerun = true;
    } catch (error) {
      const message = error instanceof Error && /[\u4e00-\u9fff]/.test(error.message) ? error.message : '暂时无法同步，请手动刷新';
      if (error instanceof Error && error.name === 'AnniversaryAssistClosed' && alive()) activityEnded(message);
      if (alive()) setUi({ phase: 'error', message });
    } finally {
      running = false;
      if (rerun && !disposed) { rerun = false; queueRun(); }
    }
  }

  /** 游戏场景事件优先触发，慢速只读观察补足账号就绪和事件早于实际切换的情况。 */
  function observeContext(): void {
    if (disposed) return;
    const layer = locator.layer('BottomLayer');
    if (layer !== sceneLayer) {
      sceneSubscription?.(); sceneSubscription = undefined; sceneLayer = layer;
      const event = (layer?.constructor as unknown as UnknownRecord)?.EXECUTE_SWITCH_SCENE;
      if (layer && typeof event === 'string' && typeof layer.on === 'function' && typeof layer.off === 'function') {
        const owner = {};
        const onScene = () => {
          if (sceneTimer !== undefined) globalObject.clearTimeout(sceneTimer);
          sceneTimer = globalObject.setTimeout(() => { sceneTimer = undefined; observeContext(); }, 0);
        };
        (layer.on as Function).call(layer, event, owner, onScene);
        sceneSubscription = () => (layer.off as Function).call(layer, event, owner, onScene);
      }
    }
    const scopeKey = currentScope()?.scopeKey ?? '';
    const inHall = hall();
    if (scopeKey !== lastScopeKey) {
      invalidate();
      lastScopeKey = scopeKey; participationVersion = 0;
      pendingReceipts.length = 0; pendingAttempts.length = 0;
      setUi({ ...DEFAULT_UI, enabled: enabled() });
      if (scopeKey) queueRun();
    }
    if (inHall !== lastHall) {
      lastHall = inHall; invalidate();
      if (!inHall && enabled()) setUi({ phase: 'idle', message: ANNIVERSARY_ASSIST_WAIT_LOBBY_MESSAGE });
      // 待退出允许在非大厅收尾，自动绑定仍由大厅守卫拦住。
      queueRun();
    }
    if (Date.now() > ANNIVERSARY_ASSIST_WINDOW_END_MS && !ui.activityEnded) activityEnded();
  }

  const unsubscribes = [
    configStore.subscribe(ANNIVERSARY_ASSIST_ENABLED_KEY, () => {
      if (writingRemote) return;
      invalidate();
      setUi(configStore.get(ANNIVERSARY_ASSIST_ENABLED_KEY) === 'leaving'
        ? { enabled: false, phase: 'syncing', message: '正在退出互助' } : { enabled: enabled() });
      queueRun();
    }),
    gameEvents.subscribe((event) => {
      if (event.type === 'game-started') {
        gameRunning = true;
        invalidate();
        setUi({ phase: 'idle', message: ANNIVERSARY_ASSIST_WAIT_LOBBY_MESSAGE });
      }
      if (event.type === 'game-ended') { gameRunning = false; observeContext(); queueRun(); }
    }),
    everyInterval('anniversary-assist-context', ANNIVERSARY_ASSIST_CONTEXT_CHECK_MS, observeContext, {}, globalObject)
  ];
  const onRefresh = () => { observeContext(); queueRun(); };
  globalObject.addEventListener(ANNIVERSARY_ASSIST_REFRESH_EVENT, onRefresh);
  globalObject.addEventListener(CONFIG_ACCOUNT_SYNC_EVENT, onRefresh);
  observeContext();
  const untilEnd = ANNIVERSARY_ASSIST_WINDOW_END_MS - Date.now();
  if (untilEnd > 0) endTimer = globalObject.setTimeout(() => activityEnded(), untilEnd);
  queueRun();

  return {
    refresh: onRefresh,
    async setEnabled(next) {
      if (next && ui.activityEnded) throw new Error('活动已结束');
      configStore.set(ANNIVERSARY_ASSIST_ENABLED_KEY, next ? true : 'leaving');
      queueRun();
    },
    getStatus: () => ui,
    subscribe(listener) { listeners.add(listener); listener(ui); return () => listeners.delete(listener); },
    dispose() {
      disposed = true; invalidate();
      if (endTimer !== undefined) globalObject.clearTimeout(endTimer);
      if (sceneTimer !== undefined) globalObject.clearTimeout(sceneTimer);
      sceneSubscription?.();
      unsubscribes.forEach((unsubscribe) => unsubscribe());
      globalObject.removeEventListener(ANNIVERSARY_ASSIST_REFRESH_EVENT, onRefresh);
      globalObject.removeEventListener(CONFIG_ACCOUNT_SYNC_EVENT, onRefresh);
      listeners.clear();
    }
  };
}