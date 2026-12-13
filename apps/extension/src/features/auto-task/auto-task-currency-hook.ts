import { CLAIM_THROTTLE_MS } from './auto-task-claims.ts';

type CurrencyData = Record<string, unknown>;

/** CURRENCY_CHANGE 也会在银两变化、余额查询时发出，只在各类元宝余额实际变化后补领。 */
export function createAutoTaskCurrencyHook(deps: {
  readSelf(): CurrencyData | null;
  enabled(): boolean;
  later(callback: () => void, delay: number): void;
  claim(): void;
}) {
  let self: CurrencyData | null = null;
  let balances: unknown[] = [];
  let queued = false;
  let generation = 0;
  let disposed = false;
  const caller = {};
  const snapshot = (data: CurrencyData) => [data.yuanBao, data.bindYuanBao, data.FreeLimitYuanBaoNum];

  function changed(): void {
    if (!self || disposed) return;
    const next = snapshot(self);
    const differs = next.some((value, index) => value !== balances[index]);
    balances = next;
    if (!differs || !deps.enabled() || queued) return;
    queued = true;
    const version = generation;
    // 先等任务进度回包；再跨过既有请求节流窗口补一次，接住延迟更新。
    [1200, CLAIM_THROTTLE_MS + 3000].forEach((delay, index) => {
      deps.later(() => {
        if (disposed || generation !== version) return;
        if (index === 1) queued = false;
        if (deps.enabled() && deps.readSelf() === self) deps.claim();
      }, delay);
    });
  }

  function detach(): void {
    if (self && typeof self.off === 'function') self.off('CURRENCY_CHANGE', caller, changed);
    self = null;
    queued = false;
    generation++;
  }

  return {
    refresh() {
      if (disposed) return;
      const next = deps.readSelf();
      if (next === self) return;
      detach();
      if (!next || typeof next.on !== 'function' || typeof next.off !== 'function') return;
      self = next;
      balances = snapshot(next);
      next.on('CURRENCY_CHANGE', caller, changed);
    },
    dispose() {
      disposed = true;
      detach();
    }
  };
}
