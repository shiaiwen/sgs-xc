import { createLayaObjectLocator, type LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import { ANNIVERSARY_ASSIST_REFRESH_EVENT,
  ANNIVERSARY_ASSIST_WAIT_LOGIN_MESSAGE, ANNIVERSARY_ASSIST_WINDOW_END_MS,
  ANNIVERSARY_ASSIST_SETTLEMENT_END_MS,
  ANNIVERSARY_ASSIST_WINDOW_START_MS, ANNIVERSARY_ASSIST_CONTEXT_CHECK_MS,
  ANNIVERSARY_ASSIST_MAX_SYNC_PASSES, ANNIVERSARY_ASSIST_DAILY_BIND_LIMIT,
  ANNIVERSARY_ASSIST_MATCH_RETRY_MS, ANNIVERSARY_ASSIST_VERIFY_RETRY_MS,
  ANNIVERSARY_ASSIST_HEARTBEAT_MS, ANNIVERSARY_ASSIST_ERROR_RETRY_MS,
  ANNIVERSARY_ASSIST_MAX_RETRY_MS } from '../../const/anniversary-assist.ts';
import { CONFIG_ACCOUNT_SYNC_EVENT, type XiaochaoConfigStore } from '../../config/config-store.ts';
import type { GameEventBus } from '../../runtime/game-event-bus.ts';
import { everyInterval } from '../../runtime/shared-ticker.ts';
import { claimAnniversaryAssistJob, fetchAnniversaryAssistStatus, leaveAnniversaryAssist,
  rejectAnniversaryAssistJob, syncAnniversaryAssist } from './anniversary-assist-api.ts';
import { resolveAnniversaryLedgerScope, type AnniversaryLedgerScope } from './anniversary-assist-scope.ts';
import { ANNIVERSARY_ASSIST_ENABLED_KEY,
  isAnniversaryAssistEnabledValue } from './anniversary-assist-settings.ts';
import type { AnniversaryAssistBindAttempt, AnniversaryAssistReceipt, AnniversaryAssistUiStatus,
  AnniversaryAssistStatusResponse, AnniversaryAssistSyncResponse } from './anniversary-assist-types.ts';
import { bindQualifiesForVerify, ensureAnniversaryAssistActivityReady, ensureDailyBindReadyReport, findDailyBindManager,
  normalizeBindAttemptResult, readDailyBindProgress, requestDailyBind } from './daily-bind-game-bridge.ts';
import { verifyAnniversaryAssistItems } from './daily-bind-list-verify.ts';
import { readPendingAssistWork, writePendingAssistWork } from './anniversary-assist-pending.ts';

type UnknownRecord = Record<string, unknown>;

export interface AnniversaryAssistController {
  refresh(): Promise<void>;
  setEnabled(next: boolean): Promise<void>;
  getStatus(): AnniversaryAssistUiStatus;
  subscribe(listener: (status: AnniversaryAssistUiStatus) => void): () => void;
  dispose(): void;
}

const DEFAULT_UI: AnniversaryAssistUiStatus = {
  phase: 'idle', state: 'off', message: '互助已关闭', totals: { given: 0, received: 0, pending: 0 },
  todayUsed: '—/3', activityOpen: false, enabled: false,
};

/** 错误码由自有服务提供，界面不直接暴露数据库或网络堆栈。 */
function errorMessage(code?: string): string {
  const messages: Record<string, string> = {
    activity_closed: '活动已结束或服务暂未开放', schema_not_ready: '互助服务尚未完成数据迁移',
    storage_unavailable: '互助服务暂不可用',
    participation_conflict: '互助状态已在其他设备更新', ready_invalid: '活动进度未就绪',
    job_claimed: '任务已被领取，等待核验或任务到期', job_expired: '任务已过期',
    scope_invalid: '游戏账号信息不完整', scope_conflict: '游戏账号作用域不匹配', rate_limited: '同步过于频繁',
    network_failed: '无法连接互助服务，请检查网络', request_aborted: '同步已取消',
    body_invalid: '请求格式无效',
  };
  if (code?.startsWith('HTTP ')) {
    const status = code.slice(5);
    if (status === '404') return '互助接口未找到，请更新小抄或联系维护';
    if (status === '503') return '互助服务暂不可用';
    return `互助服务异常：${status}`;
  }
  return messages[code || ''] || '暂时无法同步';
}

/** 开关、账号、场景变化统一取消旧等待；登录后即可同步与发绑，切场景会中断进行中的游戏事件等待。 */
export function installAnniversaryAssistController(
  configStore: XiaochaoConfigStore, gameEvents: GameEventBus,
  globalObject: LayaRuntimeWindow = window as LayaRuntimeWindow
): AnniversaryAssistController {
  const locator = createLayaObjectLocator(globalObject);
  const listeners = new Set<(status: AnniversaryAssistUiStatus) => void>();
  const refreshWaiters = new Set<() => void>();
  let ui = { ...DEFAULT_UI };
  let disposed = false;
  let running = false;
  let rerun = false;
  let epoch = 0;
  let participationVersion = 0;
  let writingRemote = false;
  let lastScopeKey = '';
  let lastLoggedIn = false;
  let runAbort: AbortController | undefined;
  let runTimer: number | undefined;
  let endTimer: number | undefined;
  let sceneTimer: number | undefined;
  let autoTimer: number | undefined;
  let retryFailures = 0;
  let readyResetAt = 0;
  let sceneSubscription: (() => void) | undefined;
  let sceneLayer: UnknownRecord | null = null;
  const pendingReceipts: AnniversaryAssistReceipt[] = [];
  const pendingAttempts: AnniversaryAssistBindAttempt[] = [];
  const pendingStorage = (() => { try { return globalObject.localStorage; } catch { return undefined; } })();
  const savePending = (scopeKey: string) => writePendingAssistWork(pendingStorage, scopeKey, pendingAttempts, pendingReceipts);
  const enabled = () => isAnniversaryAssistEnabledValue(configStore.get(ANNIVERSARY_ASSIST_ENABLED_KEY));
  const hasWork = () => configStore.get(ANNIVERSARY_ASSIST_ENABLED_KEY) === 'leaving' || enabled();
  /** 与 runOnce 入口一致：能解析 scope 即视为已登录，不再校验 SceneName 或是否在牌局。 */
  const loggedIn = () => currentScope() !== null;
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
    clearAutoSync();
    if (!running) finishRefresh();
  }

  function clearAutoSync(): void {
    if (autoTimer !== undefined) globalObject.clearTimeout(autoTimer);
    autoTimer = undefined;
    if (ui.nextSyncAt !== undefined) setUi({ nextSyncAt: undefined });
  }

  function scheduleAutoSync(delayMs: number): void {
    clearAutoSync();
    if (disposed || !hasWork() || !currentScope() || Date.now() > ANNIVERSARY_ASSIST_SETTLEMENT_END_MS) return;
    const now = Date.now();
    const delay = readyResetAt > now ? Math.min(delayMs, readyResetAt - now + 1000) : delayMs;
    setUi({ nextSyncAt: now + delay });
    autoTimer = globalObject.setTimeout(() => {
      autoTimer = undefined;
      setUi({ nextSyncAt: undefined });
      queueRun();
    }, delay);
  }

  function finishRefresh(): void {
    refreshWaiters.forEach((resolve) => resolve());
    refreshWaiters.clear();
  }

  async function runQueued(): Promise<void> {
    try { await runOnce(); }
    finally { if (!running && runTimer === undefined) finishRefresh(); }
  }

  /** 多次触发合并为当前一轮加一次重跑，不递归启动并行请求。 */
  function queueRun(): void {
    if (disposed || !hasWork()) return;
    clearAutoSync();
    if (running) { rerun = true; return; }
    if (runTimer !== undefined) return;
    runTimer = globalObject.setTimeout(() => { runTimer = undefined; void runQueued(); }, 0);
  }

  function applyStatus(scope: AnniversaryLedgerScope, status: AnniversaryAssistStatusResponse): void {
    if (!sameAccount(scope)) return;
    participationVersion = status.participationVersion ?? participationVersion;
    setUi({ totals: status.totals ?? ui.totals });
  }

  /** 只有服务端逐条确认的发送事实才能从本地队列删除；拒绝或缺回执的记录保留待查。 */
  function applySyncAcknowledgements(
    scope: AnniversaryLedgerScope, sync: AnniversaryAssistSyncResponse,
    receipts: AnniversaryAssistReceipt[], attempts: AnniversaryAssistBindAttempt[]
  ): void {
    const receiptIds = new Set(sync.acknowledgedReceipts ?? []);
    const attemptIds = new Set(sync.acknowledgedAttempts ?? []);
    for (const receipt of receipts.filter((item) => receiptIds.has(item.id))) {
      const index = pendingReceipts.findIndex((item) => item.id === receipt.id);
      if (index >= 0) pendingReceipts.splice(index, 1);
    }
    for (const attempt of attempts.filter((item) => attemptIds.has(item.jobId))) {
      const index = pendingAttempts.findIndex((item) => item.jobId === attempt.jobId);
      if (index >= 0) pendingAttempts.splice(index, 1);
    }
    savePending(scope.scopeKey);
    if (attempts.some((item) => !attemptIds.has(item.jobId))) {
      throw new Error('绑定结果未被服务端确认，已保留记录并将自动重试');
    }
    if (sync.rejectedReceipts || receipts.some((item) => !receiptIds.has(item.id))) {
      // 旧凭据可能已失效，下轮重新核对游戏列表。
      for (const receipt of receipts.filter((item) => !receiptIds.has(item.id))) {
        const index = pendingReceipts.findIndex((item) => item.id === receipt.id);
        if (index >= 0) pendingReceipts.splice(index, 1);
      }
      savePending(scope.scopeKey);
      throw new Error('核验凭据未被确认，将自动重新核对游戏记录');
    }
  }

  /** 补核验期结束后关闭本地参与开关。 */
  function activityEnded(message = '活动已结束'): void {
    invalidate();
    if (endTimer !== undefined) globalObject.clearTimeout(endTimer);
    endTimer = undefined;
    writingRemote = true;
    try { configStore.set(ANNIVERSARY_ASSIST_ENABLED_KEY, false); } finally { writingRemote = false; }
    setUi({ phase: 'idle', state: 'ended', enabled: false, activityOpen: false, activityEnded: true, message });
  }

  /** 活动结束即停止派单和游戏绑定，已有发送记录继续在后台结算。 */
  function startSettlement(): void {
    if (ui.activityEnded) return;
    invalidate();
    setUi({ phase: 'idle', state: 'ended', enabled: false, activityOpen: false,
      activityEnded: true, message: '活动已结束，已有绑定记录仍会自动核对' });
    queueRun();
  }

  async function runSettlementOnce(): Promise<void> {
    const baseScope = currentScope();
    if (!baseScope) return;
    if (globalObject.navigator?.onLine === false) {
      scheduleAutoSync(ANNIVERSARY_ASSIST_ERROR_RETRY_MS);
      return;
    }
    const token = epoch;
    runAbort = new AbortController();
    const scope = { ...baseScope, signal: runAbort.signal };
    const alive = () => token === epoch && sameAccount(scope) && !scope.signal.aborted;
    running = true;
    let nextDelay = ANNIVERSARY_ASSIST_VERIFY_RETRY_MS;
    try {
      const status = await fetchAnniversaryAssistStatus(scope);
      if (!alive()) return;
      if (!status.ok) throw new Error(errorMessage(status.error));
      applyStatus(scope, status);
      const receipts = pendingReceipts.slice();
      const attempts = pendingAttempts.slice();
      const sync = await syncAnniversaryAssist(scope, { receipts, bindAttempts: attempts, participationVersion });
      if (!alive()) return;
      if (!sync.ok) throw new Error(errorMessage(sync.error));
      applySyncAcknowledgements(scope, sync, receipts, attempts);
      applyStatus(scope, sync);
      retryFailures = 0;
      setUi({ lastSyncedAt: Date.now() });
      const resolved = await verifyAnniversaryAssistItems(findDailyBindManager(locator), sync.verify ?? [],
        alive, globalObject, scope.signal);
      if (!alive()) return;
      for (const receipt of resolved) if (!pendingReceipts.some((item) => item.id === receipt.id)) pendingReceipts.push(receipt);
      savePending(scope.scopeKey);
      if (resolved.length) rerun = true;
      else if (!sync.verify?.length && !pendingAttempts.length && !pendingReceipts.length) nextDelay = ANNIVERSARY_ASSIST_HEARTBEAT_MS;
    } catch (error) {
      if (alive()) {
        retryFailures += 1;
        nextDelay = Math.min(ANNIVERSARY_ASSIST_MAX_RETRY_MS,
          ANNIVERSARY_ASSIST_ERROR_RETRY_MS * 2 ** Math.min(retryFailures - 1, 4));
        setUi({ message: error instanceof Error ? error.message : '结算同步失败，将自动重试' });
      }
    } finally {
      running = false;
      if (rerun && !disposed) { rerun = false; queueRun(); }
      else if (alive()) scheduleAutoSync(nextDelay);
    }
  }

  async function runOnce(): Promise<void> {
    if (disposed || !hasWork()) return;
    if (running) { rerun = true; return; }
    const baseScope = currentScope();
    if (!baseScope) { setUi({ phase: 'idle', state: 'waiting_login', message: '等待登录游戏' }); return; }
    if (Date.now() > ANNIVERSARY_ASSIST_SETTLEMENT_END_MS) { activityEnded(); return; }
    if (Date.now() > ANNIVERSARY_ASSIST_WINDOW_END_MS) {
      if (!ui.activityEnded) { startSettlement(); return; }
      await runSettlementOnce();
      return;
    }
    if (Date.now() < ANNIVERSARY_ASSIST_WINDOW_START_MS) {
      setUi({ phase: 'idle', state: 'unavailable', message: '活动暂未开放' });
      scheduleAutoSync(ANNIVERSARY_ASSIST_HEARTBEAT_MS);
      return;
    }
    if (globalObject.navigator?.onLine === false) {
      setUi({ phase: 'error', state: 'error', message: '网络已断开，恢复连接后自动重试' });
      scheduleAutoSync(ANNIVERSARY_ASSIST_ERROR_RETRY_MS);
      return;
    }
    const token = epoch;
    runAbort = new AbortController();
    const scope = { ...baseScope, signal: runAbort.signal };
    const alive = () => token === epoch && sameAccount(scope) && !scope.signal.aborted;
    const bindContext = () => alive() && enabled() && loggedIn() && !ui.activityEnded;
    running = true;
    let nextDelay = ANNIVERSARY_ASSIST_MATCH_RETRY_MS;
    try {
      // 重启发现 leaving 也必须补发退出；失败不会把配置伪装成已经关闭。
      if (configStore.get(ANNIVERSARY_ASSIST_ENABLED_KEY) === 'leaving') {
        const result = await leaveAnniversaryAssist(scope);
        if (!alive() || configStore.get(ANNIVERSARY_ASSIST_ENABLED_KEY) !== 'leaving') return;
        if (!result.ok) throw new Error(errorMessage((result as { error?: string }).error));
        writingRemote = true;
        try { configStore.set(ANNIVERSARY_ASSIST_ENABLED_KEY, false); } finally { writingRemote = false; }
        pendingReceipts.length = 0; pendingAttempts.length = 0;
        savePending(scope.scopeKey);
        retryFailures = 0;
        setUi({ phase: 'idle', state: 'off', enabled: false, message: '已退出互助' });
        return;
      }
      // 关闭且未登录时不联网；已登录时即使关闭开关也拉 status 刷新统计。
      if (!enabled() && !loggedIn()) {
        setUi({ phase: 'idle', message: ANNIVERSARY_ASSIST_WAIT_LOGIN_MESSAGE }); return;
      }
      setUi({ phase: 'syncing', state: 'loading', message: '正在加载互助信息' });
      const status = await fetchAnniversaryAssistStatus(scope);
      if (!alive()) return;
      if (!status.ok) {
        if (status.error === 'activity_closed') { activityEnded(errorMessage(status.error)); return; }
        throw new Error(errorMessage(status.error));
      }
      applyStatus(scope, status);
      if (!enabled() || !loggedIn()) {
        setUi({ phase: 'idle', state: enabled() ? 'waiting_login' : 'off', message: enabled() ? ANNIVERSARY_ASSIST_WAIT_LOGIN_MESSAGE : '互助已关闭' });
        return;
      }
      const manager = findDailyBindManager(locator);
      if (!manager) {
        if (alive()) setUi({ phase: 'idle', state: 'unavailable', activityOpen: false, message: '游戏互绑尚未就绪，将自动重试' });
        return;
      }
      if (!await ensureAnniversaryAssistActivityReady(manager, globalObject, scope.signal) || !bindContext()) {
        if (alive()) {
          setUi({ phase: 'idle', state: 'unavailable', activityOpen: false, message: '游戏内互绑暂未就绪，将自动重试' });
        }
        return;
      }
      setUi({ activityOpen: true });
      for (let pass = 0; pass < ANNIVERSARY_ASSIST_MAX_SYNC_PASSES && bindContext(); pass += 1) {
        const ready = await ensureDailyBindReadyReport(manager, globalObject, scope.signal, bindContext, pass === 0);
        if (!bindContext()) return;
        if (!ready) { setUi({ phase: 'idle', state: 'unavailable', message: '活动进度未就绪，将自动重试' }); return; }
        readyResetAt = ready.resetAt;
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
        retryFailures = 0;
        setUi({ lastSyncedAt: Date.now() });
        applySyncAcknowledgements(scope, sync, receipts, attempts);
        applyStatus(scope, sync);
        if (sync.verify?.length) {
          const activeVerify = sync.verify.some((item) => !item.released);
          if (activeVerify) setUi({ phase: 'verifying', state: 'verifying', message: '正在核对游戏绑定记录' });
          const resolved = await verifyAnniversaryAssistItems(manager, sync.verify, bindContext, globalObject, scope.signal);
          if (!bindContext()) return;
          for (const receipt of resolved) if (!pendingReceipts.some((item) => item.id === receipt.id)) pendingReceipts.push(receipt);
          savePending(scope.scopeKey);
          if (resolved.length) continue;
          if (activeVerify) nextDelay = ANNIVERSARY_ASSIST_VERIFY_RETRY_MS;
          if (activeVerify && !sync.job) {
            setUi({ phase: 'idle', state: 'verifying', message: '等待游戏记录确认，30秒后自动核验；不会重复发送绑定' });
            return;
          }
          // 别人帮自己的记录尚未到达时，仍可执行服务端已派给本人的独立帮出任务。
        }
        const job = sync.job;
        if (!job) {
          if ((sync.totals?.pending ?? 0) > 0) {
            nextDelay = ANNIVERSARY_ASSIST_VERIFY_RETRY_MS;
            setUi({ phase: 'idle', state: 'verifying', message: '已有任务处理中，将自动检查进度' });
          } else if (ready.used >= ANNIVERSARY_ASSIST_DAILY_BIND_LIMIT
            || (sync.totals?.given ?? 0) >= ANNIVERSARY_ASSIST_DAILY_BIND_LIMIT) {
            nextDelay = ANNIVERSARY_ASSIST_HEARTBEAT_MS;
            setUi(ready.canReceive
              ? { phase: 'idle', state: 'receiving', message: '今日帮绑次数已用完，仍在等待别人帮你；每5分钟自动续报' }
              : { phase: 'idle', state: 'limit_reached', message: '今日帮绑与接收次数已用完，重置后自动恢复' });
          } else if (!ready.canBind) {
            nextDelay = ANNIVERSARY_ASSIST_VERIFY_RETRY_MS;
            setUi({ phase: 'idle', state: 'unavailable', message: '游戏忙碌或核验能力未就绪，稍后自动重试' });
          } else {
            setUi({ phase: 'idle', state: 'waiting', message: '暂无可匹配对象，每分钟自动重新匹配；今天被帮得少的人优先' });
          }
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
        // 发送已经发生就不能再次发送。仍是原账号时保留事实，等后续 sync 再报告；切号则丢弃。
        if (qualifies && sameAccount(scope) && enabled()) {
          if (!pendingAttempts.some((item) => item.jobId === job.id)) pendingAttempts.push({
            jobId: job.id, partnerUserId: String(claim.partnerUserId ?? job.partnerUserId ?? ''),
            attemptedAt: bound.attemptedAt || Date.now(),
            result: attemptResult,
          });
          savePending(scope.scopeKey);
        }
        if (!bindContext()) return;
        if (!qualifies) {
          const rejected = await rejectAnniversaryAssistJob(scope, job.id,
            bound.sent && typeof bound.result === 'number' && bound.result > 0 ? 'game_rejected'
              : bound.sent ? bound.result : 'not_sent');
          if (!bindContext()) return;
          if (!rejected.ok) throw new Error(errorMessage(rejected.error));
          setUi({
            phase: 'idle', state: 'waiting',
            message: bound.sent ? '本次绑定未成功，稍后自动重新匹配' : '绑定前条件已变化，任务已释放，稍后自动重试',
          });
          if (bound.sent) rerun = true;
          return;
        }
        rerun = true;
        setUi({ phase: 'syncing', message: '正在同步互助信息' });
        return;
      }
      if (pendingReceipts.length) rerun = true;
    } catch (error) {
      const message = error instanceof Error && /[\u4e00-\u9fff]/.test(error.message) ? error.message : '暂时无法同步';
      if (error instanceof Error && error.name === 'AnniversaryAssistClosed' && alive()) { activityEnded(message); return; }
      if (alive()) {
        retryFailures += 1;
        nextDelay = Math.min(ANNIVERSARY_ASSIST_MAX_RETRY_MS,
          ANNIVERSARY_ASSIST_ERROR_RETRY_MS * 2 ** Math.min(retryFailures - 1, 4));
        setUi({ phase: 'error', state: 'error', message: `${message}；${Math.ceil(nextDelay / 1000)}秒后自动重试` });
      }
    } finally {
      running = false;
      if (rerun && !disposed) { rerun = false; queueRun(); }
      else if (alive()) scheduleAutoSync(nextDelay);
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
        layer.on(event, owner, onScene)
        sceneSubscription = () =>
          (layer.off as (...args: unknown[]) => void).call(
            layer,
            event,
            owner,
            onScene,
          )
      }
    }
    const scopeKey = currentScope()?.scopeKey ?? '';
    const signedIn = Boolean(scopeKey);
    if (scopeKey !== lastScopeKey) {
      invalidate();
      if (lastScopeKey) savePending(lastScopeKey);
      lastScopeKey = scopeKey; participationVersion = 0;
      retryFailures = 0;
      readyResetAt = 0;
      pendingReceipts.length = 0; pendingAttempts.length = 0;
      if (scopeKey) {
        const saved = readPendingAssistWork(pendingStorage, scopeKey);
        pendingReceipts.push(...saved.receipts);
        pendingAttempts.push(...saved.attempts);
      }
      setUi({ ...DEFAULT_UI, enabled: enabled() });
      if (scopeKey) queueRun();
    }
    if (signedIn !== lastLoggedIn) {
      lastLoggedIn = signedIn; invalidate();
      if (!signedIn && enabled()) setUi({ phase: 'idle', state: 'waiting_login', message: ANNIVERSARY_ASSIST_WAIT_LOGIN_MESSAGE });
      queueRun();
    }
    if (Date.now() > ANNIVERSARY_ASSIST_SETTLEMENT_END_MS && enabled()) activityEnded();
    else if (Date.now() > ANNIVERSARY_ASSIST_WINDOW_END_MS && !ui.activityEnded) startSettlement();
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
      // 进出局仅打断进行中的游戏事件等待，不再禁止互助；登录态不变时下一轮会继续 sync。
      if (event.type === 'game-started' || event.type === 'game-ended') {
        invalidate();
        observeContext();
        queueRun();
      }
    }),
    everyInterval('anniversary-assist-context', ANNIVERSARY_ASSIST_CONTEXT_CHECK_MS, observeContext, {}, globalObject)
  ];
  const refresh = (): Promise<void> => {
    observeContext();
    if (disposed || !hasWork()) return Promise.resolve();
    retryFailures = 0;
    return new Promise((resolve) => { refreshWaiters.add(resolve); queueRun(); });
  };
  const onRefresh = () => { void refresh(); };
  const onResume = () => {
    if (hasWork()) { retryFailures = 0; observeContext(); queueRun(); }
  };
  const onVisibility = () => { if (globalObject.document?.visibilityState === 'visible') onResume(); };
  const onOffline = () => {
    if (!hasWork()) return;
    invalidate();
    setUi({ phase: 'error', state: 'error', message: '网络已断开，恢复连接后自动重试' });
    scheduleAutoSync(ANNIVERSARY_ASSIST_ERROR_RETRY_MS);
  };
  globalObject.addEventListener(ANNIVERSARY_ASSIST_REFRESH_EVENT, onRefresh);
  globalObject.addEventListener(CONFIG_ACCOUNT_SYNC_EVENT, onRefresh);
  globalObject.addEventListener('online', onResume);
  globalObject.addEventListener('offline', onOffline);
  globalObject.document?.addEventListener('visibilitychange', onVisibility);
  observeContext();
  const untilEnd = ANNIVERSARY_ASSIST_WINDOW_END_MS - Date.now();
  if (untilEnd > 0) endTimer = globalObject.setTimeout(() => startSettlement(), untilEnd);
  queueRun();

  return {
    refresh,
    async setEnabled(next) {
      if (next && Date.now() > ANNIVERSARY_ASSIST_WINDOW_END_MS) throw new Error('活动已结束');
      if (!next && Date.now() > ANNIVERSARY_ASSIST_WINDOW_END_MS) {
        configStore.set(ANNIVERSARY_ASSIST_ENABLED_KEY, false);
        setUi({ phase: 'idle', state: 'ended', enabled: false, activityOpen: false, activityEnded: true });
        return;
      }
      configStore.set(ANNIVERSARY_ASSIST_ENABLED_KEY, next ? true : 'leaving');
      queueRun();
    },
    getStatus: () => ui,
    subscribe(listener) { listeners.add(listener); listener(ui); return () => listeners.delete(listener); },
    dispose() {
      if (lastScopeKey) savePending(lastScopeKey);
      disposed = true; invalidate();
      finishRefresh();
      if (endTimer !== undefined) globalObject.clearTimeout(endTimer);
      if (sceneTimer !== undefined) globalObject.clearTimeout(sceneTimer);
      sceneSubscription?.();
      unsubscribes.forEach((unsubscribe) => unsubscribe());
      globalObject.removeEventListener(ANNIVERSARY_ASSIST_REFRESH_EVENT, onRefresh);
      globalObject.removeEventListener(CONFIG_ACCOUNT_SYNC_EVENT, onRefresh);
      globalObject.removeEventListener('online', onResume);
      globalObject.removeEventListener('offline', onOffline);
      globalObject.document?.removeEventListener('visibilitychange', onVisibility);
      listeners.clear();
    }
  };
}
