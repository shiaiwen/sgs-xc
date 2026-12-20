import type { LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import { ANNIVERSARY_ASSIST_ACT_ID, ANNIVERSARY_BIND_WAIT_MS, ANNIVERSARY_LIST_VERIFY_DIRECTIONS,
  ANNIVERSARY_TIME_SECOND_MS } from '../../const/anniversary-assist.ts';
import { ANNIVERSARY_LIST_VERIFY_MAX_PAGES } from '../../const/anniversary-assist-list.ts';
import type { AnniversaryAssistReceipt, AnniversaryAssistVerifyItem } from './anniversary-assist-types.ts';
import { readDailyBindValue, waitForDailyBindEvent } from './daily-bind-game-bridge.ts';

type UnknownRecord = Record<string, unknown>;

/** 只读已经存在的列表，不从未知字段猜账号或绑定时间。 */
function entries(state: UnknownRecord | null): UnknownRecord[] {
  return Array.isArray(state?.list) ? state.list as UnknownRecord[] : [];
}

/** 每个方向从新首页开始，分页中途换代、游标停住、超时均不能产出“没有记录”。 */
async function verifyDirection(
  manager: UnknownRecord, direction: number, items: AnniversaryAssistVerifyItem[], guard: () => boolean,
  globalObject: LayaRuntimeWindow, signal?: AbortSignal
): Promise<AnniversaryAssistReceipt[]> {
  const pending = new Map(items.map((item) => [item.id, item]));
  const receipts: AnniversaryAssistReceipt[] = [];
  const actId = ANNIVERSARY_ASSIST_ACT_ID;
  const ctor = manager.constructor as unknown as UnknownRecord;
  const parseTime = ctor?.GetBindTimeSeconds;
  if (typeof parseTime !== 'function' || typeof manager.RequestList !== 'function') return receipts;
  let generation: unknown;
  for (let page = 0; page < ANNIVERSARY_LIST_VERIFY_MAX_PAGES && pending.size && guard() && !signal?.aborted; page += 1) {
    const firstPage = page === 0;
    const previous = readDailyBindValue<UnknownRecord>(manager, 'GetListState', actId, direction);
    const previousLength = entries(previous ?? null).length;
    // 游戏会原地修改同一个状态对象，必须在发请求前保存值，不能在回调中再读 previous。
    const previousGeneration = previous?.generation;
    const previousCursor = previous?.nextCursor;
    const refreshed = await waitForDailyBindEvent(manager, 'LIST_CHANGE', (eventActId, eventDirection) => {
      if (!guard() || eventActId !== actId || eventDirection !== direction) return undefined;
      const state = readDailyBindValue<UnknownRecord>(manager, 'GetListState', actId, direction);
      if (!state?.loaded || state.loading || state.refreshing) return undefined;
      if (firstPage && state.generation === previousGeneration) return undefined;
      if (!firstPage && state.nextCursor === previousCursor && state.hasMore) return undefined;
      return state;
    }, () => {
      if (!guard() || signal?.aborted) throw new Error('核验会话已失效');
      ;(manager.RequestList as (...args: unknown[]) => void).call(
        manager,
        actId,
        direction,
        firstPage,
      )
    }, ANNIVERSARY_BIND_WAIT_MS, globalObject, signal) as UnknownRecord | null;
    if (!refreshed || !guard() || signal?.aborted) break;
    if (firstPage) generation = refreshed.generation;
    else if (refreshed.generation !== generation) break;
    const list = entries(refreshed);
    const freshEntries = firstPage ? list : list.slice(previousLength);
    for (const entry of freshEntries) {
      const otherId = String(entry.otherUid ?? '');
      let seconds: unknown;
      try { seconds = parseTime.call(ctor, entry); } catch { continue; }
      if (typeof seconds !== 'number' || !Number.isFinite(seconds)) continue;
      const bindTime = seconds * ANNIVERSARY_TIME_SECOND_MS;
      // 以核验 id 为键，不能用对端编号覆盖同一伙伴的不同时间窗。
      for (const item of pending.values()) {
        if (item.otherAccountId !== otherId || bindTime < item.since || bindTime >= item.until) continue;
        receipts.push({ id: item.id, otherAccountId: otherId, direction, bindTime });
        pending.delete(item.id);
      }
    }
    if (refreshed.hasMore === false) {
      if (refreshed.totalCount === list.length && guard()) {
        for (const item of pending.values()) {
          // 核验窗口未结束时不提前否认仍可能到达的绑定记录。
          if (item.checkMissing && Date.now() >= item.until) {
            receipts.push({ id: item.id, otherAccountId: item.otherAccountId, direction, bindTime: 0, missing: true });
          }
        }
      }
      break;
    }
    if (refreshed.hasMore !== true) break;
  }
  return receipts;
}

/** 仅核验服务端指定的 id、方向和时间窗，守卫失效后不再翻页或报告缺失。 */
export async function verifyAnniversaryAssistItems(
  manager: UnknownRecord | null, items: AnniversaryAssistVerifyItem[], guard: () => boolean,
  globalObject: LayaRuntimeWindow, signal?: AbortSignal
): Promise<AnniversaryAssistReceipt[]> {
  if (!manager || !guard() || signal?.aborted) return [];
  const receipts: AnniversaryAssistReceipt[] = [];
  for (const direction of ANNIVERSARY_LIST_VERIFY_DIRECTIONS) {
    if (!guard() || signal?.aborted) break;
    const subset = items.filter((item) => item.id && item.otherAccountId && item.direction === direction);
    if (subset.length) receipts.push(...await verifyDirection(manager, direction, subset, guard, globalObject, signal));
  }
  return receipts;
}
