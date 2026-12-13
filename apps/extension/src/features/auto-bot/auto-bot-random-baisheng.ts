/** 身份场武将战绩来自游戏自己的“我的武将”榜单；完整读完后才用于百胜判断。 */
import type { LayaObjectLocator, LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import { readUserDataSelf } from '../../runtime/game-account-session.ts';

type RecordLike = Record<string, unknown>;
const EVENT = 'USEINFO_MY_GENERAL';
const IDENTITY_MODEL = 1;
const PAGE_SIZE = 50;
const REQUEST_TIMEOUT_MS = 5000;
const RETRY_MS = 15000;

function asRecord(value: unknown): RecordLike | null {
  return value && typeof value === 'object' ? value as RecordLike : null;
}

export interface RandomBaiShengRecord {
  readonly completedIds: ReadonlySet<number> | null;
  readonly winCounts: ReadonlyMap<number, number> | null;
  tick(): void;
  reset(): void;
}

export function createRandomBaiShengRecord(locator: LayaObjectLocator, globalObject: LayaRuntimeWindow): RandomBaiShengRecord {
  let manager: RecordLike | null = null;
  let accountId = '';
  let nickname = '';
  let start = 1;
  let requestedAt = 0;
  let retryAt = 0;
  let total = 0;
  let complete: ReadonlySet<number> | null = null;
  let completeWinCounts: ReadonlyMap<number, number> | null = null;
  const completed = new Set<number>();
  const winCounts = new Map<number, number>();
  const caller = {};

  function onPage(count: unknown, _rankDesc: unknown, rawItems: unknown): void {
    if (!requestedAt || !Array.isArray(rawItems)) return;
    const countNumber = Number(count);
    if (!Number.isSafeInteger(countNumber) || countNumber < 0) return;
    const items = rawItems.map(asRecord);
    if (items.some((item) => !item)) return;
    const firstRank = Number(items[0]?.rank_id ?? start);
    // 游戏的个人资料窗口也监听同一事件；只收本次请求的页。
    if (items.length && firstRank !== start) return;
    requestedAt = 0;
    total = countNumber;
    for (const item of items) {
      const id = Number(item?.general_id);
      const wins = Number(item?.win_count);
      if (Number.isSafeInteger(id) && id > 0 && item?.win_count != null && Number.isSafeInteger(wins) && wins >= 0) {
        winCounts.set(id, wins);
      }
      if (Number.isSafeInteger(id) && id > 0 && Number.isFinite(wins) && wins >= 100) completed.add(id);
    }
    start += items.length;
    if (start > total) {
      complete = new Set(completed);
      completeWinCounts = new Map(winCounts);
    }
    else if (!items.length) retryAt = Date.now() + RETRY_MS;
  }

  function reset(): void {
    if (manager && typeof manager.off === 'function') {
      try { (manager.off as (event: string, caller: object, handler: typeof onPage) => void).call(manager, EVENT, caller, onPage); } catch { /* 游戏重载后可能已销毁 */ }
    }
    manager = null;
    accountId = '';
    nickname = '';
    start = 1;
    requestedAt = retryAt = total = 0;
    complete = null;
    completeWinCounts = null;
    completed.clear();
    winCounts.clear();
  }

  function tick(): void {
    const self = readUserDataSelf(globalObject);
    const id = String(self?.ClientId ?? self?.clientId ?? '');
    const name = String(self?.NickNameForLocal ?? self?.Nickname ?? self?.nickname ?? '').trim();
    if (!id || !name) return;
    if (accountId && accountId !== id) reset();
    if (complete) return;
    const found = locator.manager('UserInfoManger');
    if (!found) return;
    if (manager && manager !== found) reset();
    accountId = id;
    nickname = name;
    if (!manager) {
      if (typeof found.on !== 'function') return;
      try { (found.on as (event: string, caller: object, handler: typeof onPage) => void).call(found, EVENT, caller, onPage); } catch { return; }
      manager = found;
    }
    const now = Date.now();
    if (now < retryAt || requestedAt && now - requestedAt < REQUEST_TIMEOUT_MS) return;
    if (requestedAt) requestedAt = 0;
    const methodName = typeof manager.getGeneralRankReq === 'function'
      ? 'getGeneralRankReq'
      : locator.obfuscatedMethodName(manager, 'UserInfoManger', 'getGeneralRankReq');
    const request = methodName && manager[methodName];
    if (typeof request !== 'function') return;
    try {
      requestedAt = now;
      (request as (...args: unknown[]) => void).call(manager, false, 0, start, PAGE_SIZE, nickname, IDENTITY_MODEL, 0);
    } catch {
      requestedAt = 0;
      retryAt = now + RETRY_MS;
    }
  }

  return {
    get completedIds() { return complete; },
    get winCounts() { return completeWinCounts; },
    tick,
    reset
  };
}
