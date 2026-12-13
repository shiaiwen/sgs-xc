import type { AutoTaskClaims } from './auto-task-claims.ts';

type Data = Record<string, any>;

/** 与行牒界面一致：0 级进阶项是激活特权展示，不是可领取档位。 */
export function rogueBpClaimable(activity: Data, awards: readonly Data[], blocked: (rewards: unknown) => boolean) {
  const result: Array<{ id: number; paid: boolean }> = [];
  for (const award of awards) {
    const id = Number(award.Id);
    if (!Number.isSafeInteger(id) || id <= 0 || !(Number(activity.RogueBPScore) >= Number(award.Point))) continue;
    for (const paid of [false, true]) {
      if (paid && (!activity.HadBuyRogueBP || Number(award.PointLevel) === 0)) continue;
      const itemId = Number(paid ? award.FfItemId : award.ItemId);
      const list = paid ? activity.RogueBPHaveRewardList_bp : activity.RogueBPHaveRewardList;
      if (!(itemId > 0) || !Array.isArray(list) || list.includes(id) || blocked([{ itemId }])) continue;
      result.push({ id, paid });
    }
  }
  return result;
}

/** 先同步已领列表，再逐档领奖；积分变化由游戏拉取的新数据回包继续驱动。 */
export function createAutoTaskRogueBp(deps: {
  active(): boolean;
  account(): string | undefined;
  awards(): readonly Data[];
  blocked(rewards: unknown): boolean;
  claims: Pick<AutoTaskClaims, 'throttled'>;
  later(callback: () => void, delay: number): void;
}) {
  let activity: Data | null = null;
  let owner: string | undefined;
  let fresh = false;
  let pending: { id: number; paid: boolean; period: unknown } | null = null;
  let disposed = false;
  const caller = {};
  const unbind: Array<() => void> = [];
  const live = () => !disposed && deps.active() && owner === deps.account();

  function claim(): void {
    const target = activity;
    if (!target || !live() || !fresh || pending || !target.RogueBPQuerySucceeded
      || !target.RogueBPPeriodId || !target.IsRogueBPInPeriod()) return;
    for (const reward of rogueBpClaimable(target, deps.awards(), deps.blocked)) {
      const token = { ...reward, period: target.RogueBPPeriodId };
      const sent = deps.claims.throttled(`rogueBP:${target.RogueBPPeriodId}:${reward.id}:${reward.paid}`, () => {
        pending = token;
        try {
          return target.SendGetRogueBPRwdReq(reward.id, reward.paid, false);
        } catch (error) {
          pending = null;
          throw error;
        }
      });
      if (!sent) { if (pending === token) pending = null; continue; }
      deps.later(() => {
        // 未确认时停止本轮，下一轮先同步；不连续发送未经确认的奖励请求。
        if (pending === token) { pending = null; fresh = false; }
      }, 5000);
      return;
    }
  }

  function onData(): void {
    if (!live()) return;
    fresh = true;
    if (pending && activity) {
      const list = pending.paid ? activity.RogueBPHaveRewardList_bp : activity.RogueBPHaveRewardList;
      if (pending.period !== activity.RogueBPPeriodId || (Array.isArray(list) && list.includes(pending.id))) pending = null;
    }
    deps.later(() => {
      if (!live()) return;
      try { claim(); } catch (error) { console.warn('[自动领取] 山河行牒领取失败:', error); }
    }, 100);
  }

  function reset(): void {
    fresh = false;
    pending = null;
  }

  return {
    run(target: Data | null) {
      if (disposed || !deps.active() || !target || typeof target.ReqRogueBPInfo !== 'function'
        || typeof target.SendGetRogueBPRwdReq !== 'function' || typeof target.IsRogueBPInPeriod !== 'function'
        || typeof target.on !== 'function' || typeof target.off !== 'function') return;
      if (activity !== target) {
        unbind.splice(0).forEach((off) => off());
        activity = target;
        reset();
        for (const name of ['ROGUE_BP_INFO_SUC', 'ROGUE_BP_REWARD_REP', 'ROGUE_BP_ACTIVATE_SUC', 'ROGUE_BP_SEASON_END']) {
          const event = target.constructor?.[name] ?? name;
          const handler = name === 'ROGUE_BP_SEASON_END' ? reset : onData;
          target.on(event, caller, handler);
          unbind.push(() => target.off(event, caller, handler));
        }
      }
      if (owner !== deps.account()) { owner = deps.account(); reset(); }
      if (!owner || !target.IsRogueBPInPeriod() || pending) return;
      deps.claims.throttled('rogueBP:sync', () => { fresh = false; target.ReqRogueBPInfo(); });
      claim();
    },
    dispose() {
      disposed = true;
      unbind.splice(0).forEach((off) => off());
      reset();
    }
  };
}
