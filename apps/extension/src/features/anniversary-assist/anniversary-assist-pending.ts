import { ANNIVERSARY_ASSIST_PENDING_TTL_MS } from '../../const/anniversary-assist.ts';
import type { AnniversaryAssistBindAttempt, AnniversaryAssistReceipt } from './anniversary-assist-types.ts';

type PendingStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type PendingWork = { attempts: AnniversaryAssistBindAttempt[]; receipts: AnniversaryAssistReceipt[] };
const keyFor = (scopeKey: string) => `xc:anniversary-assist-pending:${scopeKey}`;
const empty = (): PendingWork => ({ attempts: [], receipts: [] });

/** 待交事实按账号保存；刷新网页只重传，不重新发送游戏绑定。禁用存储时退回内存队列。 */
export function readPendingAssistWork(storage: PendingStorage | undefined, scopeKey: string): PendingWork {
  try {
    const text = storage?.getItem(keyFor(scopeKey));
    if (!text) return empty();
    const value = JSON.parse(text);
    if (value?.version !== 1 || value.scopeKey !== scopeKey || !Number.isFinite(value.savedAt)
      || Date.now() - value.savedAt > ANNIVERSARY_ASSIST_PENDING_TTL_MS) {
      storage?.removeItem(keyFor(scopeKey));
      return empty();
    }
    return {
      attempts: (Array.isArray(value.attempts) ? value.attempts : []).slice(0, 40).filter((item: AnniversaryAssistBindAttempt) =>
        item && typeof item.jobId === 'string' && typeof item.partnerUserId === 'string'
        && Number.isFinite(item.attemptedAt) && [null, -1, 0].includes(item.result)),
      receipts: (Array.isArray(value.receipts) ? value.receipts : []).slice(0, 40).filter((item: AnniversaryAssistReceipt) =>
        item && typeof item.id === 'string' && typeof item.otherAccountId === 'string'
        && [1, 2].includes(item.direction) && Number.isFinite(item.bindTime)),
    };
  } catch { return empty(); }
}

export function writePendingAssistWork(
  storage: PendingStorage | undefined, scopeKey: string, attempts: AnniversaryAssistBindAttempt[], receipts: AnniversaryAssistReceipt[]
): void {
  if (!scopeKey) return;
  try {
    if (!attempts.length && !receipts.length) storage?.removeItem(keyFor(scopeKey));
    else storage?.setItem(keyFor(scopeKey), JSON.stringify({
      version: 1, scopeKey, savedAt: Date.now(), attempts: attempts.slice(0, 40), receipts: receipts.slice(0, 40),
    }));
  } catch { /* 游戏事实仍保留在内存中，存储空间不足不能中断当前互助。 */ }
}
