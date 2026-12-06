import type { LayaObjectLocator } from '../../adapters/laya-object-locator.ts';
import type { MethodPatcher } from '../../runtime/method-patch.ts';

type RecordLike = Record<string, any>;

/** 同步安装，必须在进房回包分发、场景切换之前调用，不能等 Promise 的下一轮。 */
export function createEntranceEffectBlock(
  locator: LayaObjectLocator,
  patcher: MethodPatcher,
  enabled: () => boolean
) {
  let userInfo: RecordLike | null = null;

  function installUserInfo(): boolean {
    userInfo = locator.manager('UserInfoManger') ?? locator.manager('UserInfoManager')
      ?? userInfo ?? locator.managerFromList((manager) => (
        typeof manager.CheckUserAvatarAnimate === 'function'
        && Array.isArray(manager.playedList)
        && Array.isArray(manager.fullAvatarShowUserList)
      ));
    patcher.wrap(userInfo, 'CheckUserAvatarAnimate', (original) => function (this: RecordLike, ...args) {
      const info = args[0];
      if (!enabled() || !info || !this.IsInSeat?.(info.ClientId) || !Array.isArray(this.playedList)) {
        return original.apply(this, args);
      }
      if (!this.playedList.includes(info.ClientId)) this.playedList.push(info.ClientId);
      return undefined;
    });
    return patcher.isWrapped(userInfo, 'CheckUserAvatarAnimate');
  }

  function playNext(): void {
    const event = (userInfo?.constructor as RecordLike | undefined)?.PLAY_NEXT_LEGEND_SHOW
      ?? userInfo?.PLAY_NEXT_LEGEND_SHOW;
    if (event !== undefined) userInfo?.event?.(event);
  }

  function install(): boolean {
    const userReady = installUserInfo();
    const legend = locator.managerFromList((manager) => (
      typeof manager.PlayLegendShow === 'function' && typeof manager.EndFullLegendShow === 'function'
    ));
    patcher.wrap(legend, 'PlayLegendShow', (original) => function (this: unknown, ...args) {
      if (!enabled()) return original.apply(this, args);
      playNext();
      return undefined;
    });

    const seats = (locator.scene()?.seatListView as RecordLike | undefined)?.seatList;
    let seatsReady = false;
    // 不只取第一个座位；不同模式可能使用不同的座位类，空位也可能尚未创建。
    for (const seat of Array.isArray(seats) ? seats : []) {
      const prototype = seat && Object.getPrototypeOf(seat);
      patcher.wrap(prototype, 'PlaySeatShowAnimate', (original) => function (this: RecordLike, ...args) {
        if (!enabled()) return original.apply(this, args);
        this.clearAvatarAnimate?.();
        playNext();
        return undefined;
      });
      seatsReady ||= patcher.isWrapped(prototype, 'PlaySeatShowAnimate');
    }
    return userReady && patcher.isWrapped(legend, 'PlayLegendShow') && seatsReady;
  }

  return { install, installUserInfo };
}
