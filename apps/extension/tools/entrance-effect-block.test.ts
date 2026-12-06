import assert from 'node:assert/strict';
import test from 'node:test';
import { createLayaObjectLocator, type LayaObjectLocator, type LayaRuntimeWindow } from '../src/adapters/laya-object-locator.ts';
import type { XiaochaoConfigStore } from '../src/config/config-store.ts';
import type { PlatformAdapter } from '../src/adapters/platform.ts';
import { createPlatformConfigStorage } from '../src/config/config-storage.ts';
import { CONFIG_DOCUMENT_VERSION } from '../src/config/config-schema.ts';
import { installBlockEffectsController } from '../src/features/block-effects/block-effects-controller.ts';
import { createMethodPatcher } from '../src/runtime/method-patch.ts';
import { createEntranceEffectBlock } from '../src/features/block-effects/entrance-effect-block.ts';

function fixture() {
  let enabled = true;
  let available = false;
  let played = 0;
  let next = 0;
  let cleared = 0;
  class UserInfo {
    static PLAY_NEXT_LEGEND_SHOW = 'next';
    playedList: number[] = [];
    fullAvatarShowUserList: number[] = [];
    IsInSeat(id: number) { return id === 7; }
    CheckUserAvatarAnimate(info: { ClientId: number }) {
      if (this.IsInSeat(info.ClientId) && !this.playedList.includes(info.ClientId)) {
        this.playedList.push(info.ClientId);
        this.fullAvatarShowUserList.push(info.ClientId);
        played++;
      }
    }
    event(name: string) { assert.equal(name, 'next'); next++; }
  }
  class Seat {
    PlaySeatShowAnimate() { played++; }
    clearAvatarAnimate() { cleared++; }
  }
  class OtherSeat extends Seat {}
  const userInfo = new UserInfo();
  const seats = [new Seat(), new OtherSeat()];
  const legend = { PlayLegendShow() { played++; }, EndFullLegendShow() {} };
  let legendAvailable = false;
  const locator = {
    manager: () => available ? userInfo : null,
    managerFromList: (predicate: (target: object) => boolean) => (
      legendAvailable && predicate(legend) ? legend : null
    ),
    scene: () => ({ seatListView: { seatList: seats } })
  } as unknown as LayaObjectLocator;
  const patcher = createMethodPatcher();
  const block = createEntranceEffectBlock(locator, patcher, () => enabled);
  return {
    userInfo, seats, legend, block, patcher,
    enter() { available = true; },
    showLegend() { legendAvailable = true; },
    disable() { enabled = false; },
    counts: () => ({ played, next, cleared })
  };
}

test('管理器在进房回包前才出现时，首个同步播放检查已被拦截', () => {
  const f = fixture();
  assert.equal(f.block.installUserInfo(), false);
  f.enter();
  assert.equal(f.block.installUserInfo(), true);
  // 模拟回包立即调用，期间不让出到 Promise / 定时器。
  f.userInfo.CheckUserAvatarAnimate({ ClientId: 7 });
  assert.deepEqual(f.userInfo.playedList, [7]);
  assert.deepEqual(f.userInfo.fullAvatarShowUserList, []);
  assert.equal(f.counts().played, 0);
  f.patcher.restoreAll();
});

for (const avatarShow of [false, true]) for (const entranceEffect of [false, true]) {
test(`总控首次播放只受三国秀开关控制：三国秀=${avatarShow}，登场=${entranceEffect}`, () => {
  const f = fixture();
  const host = { setTimeout, clearTimeout } as unknown as LayaRuntimeWindow;
  const locator = createLayaObjectLocator(host);
  let userReady = false;
  locator.manager = (name) => userReady && name === 'UserInfoManger' ? f.userInfo : null;
  const config = {
    get: (key: string) => key === 'block.avatarShow' ? avatarShow
      : key === 'block.entranceEffect' ? entranceEffect : false,
    subscribe: () => () => {}
  } as unknown as XiaochaoConfigStore;
  const controller = installBlockEffectsController(config, { globalObject: host, locator });
  try {
    userReady = true;
    controller.filterMessage({}, 'ClientUserBaseInfo');
    f.userInfo.CheckUserAvatarAnimate({ ClientId: 7 });
    assert.deepEqual(f.userInfo.playedList, [7]);
    assert.equal(f.counts().played, avatarShow ? 0 : 1);
  } finally {
    controller.dispose();
  }
});
}

test('全屏管理器缺席不阻塞座位动画安装，晚出现后可同步补装', () => {
  const f = fixture();
  f.enter();
  assert.equal(f.block.install(), false);
  for (const seat of f.seats) seat.PlaySeatShowAnimate();
  assert.deepEqual(f.counts(), { played: 0, next: 2, cleared: 2 });
  f.showLegend();
  assert.equal(f.block.install(), true);
  f.block.install();
  f.legend.PlayLegendShow();
  assert.deepEqual(f.counts(), { played: 0, next: 3, cleared: 2 });
  f.patcher.restoreAll();
});

test('关闭开关恢复播放，撤销补丁后仍执行原方法', () => {
  const f = fixture();
  f.enter();
  f.showLegend();
  f.block.install();
  f.disable();
  f.userInfo.CheckUserAvatarAnimate({ ClientId: 7 });
  f.seats[0].PlaySeatShowAnimate();
  f.legend.PlayLegendShow();
  assert.equal(f.counts().played, 3);
  assert.equal(f.counts().next, 0);
  f.patcher.restoreAll();
  f.seats[1].PlaySeatShowAnimate();
  assert.equal(f.counts().played, 4);
});

test('换房清空已播放记录后，仍拦截新房首播且不重复记录玩家', () => {
  const f = fixture();
  f.enter();
  f.block.installUserInfo();
  for (let room = 0; room < 2; room++) {
    f.userInfo.playedList.length = 0;
    f.userInfo.CheckUserAvatarAnimate({ ClientId: 7 });
    f.userInfo.CheckUserAvatarAnimate({ ClientId: 7 });
    assert.deepEqual(f.userInfo.playedList, [7]);
  }
  assert.equal(f.counts().played, 0);
  f.patcher.restoreAll();
});

test('旧配置首次继承登场开关，保存后两个开关互不覆盖，新用户默认关闭', () => {
  const runtime = globalThis as unknown as Record<string, unknown>;
  const previous = Object.getOwnPropertyDescriptor(runtime, 'Laya');
  runtime.Laya = { ClassUtils: { getClass: (name: string) => name === 'UserData' ? { Self: { ClientId: 123 } } : null } };
  try {
    for (const oldValue of [false, true]) {
      let raw = JSON.stringify({ version: CONFIG_DOCUMENT_VERSION, values: { 'block.entranceEffect': oldValue } });
      const storage = createPlatformConfigStorage({
        getSetting: () => raw,
        setSetting: (_key: string, value: string) => { raw = value; }
      } as unknown as PlatformAdapter);
      const config = storage.read();
      assert.equal(config['block.avatarShow'], oldValue);
      config['block.avatarShow'] = !oldValue;
      storage.write(config);
      const reread = storage.read();
      assert.equal(reread['block.avatarShow'], !oldValue);
      assert.equal(reread['block.entranceEffect'], oldValue);
    }
    const storage = createPlatformConfigStorage({ getSetting: () => null } as unknown as PlatformAdapter);
    assert.equal(storage.read()['block.avatarShow'], false);
    assert.equal(storage.read()['block.entranceEffect'], false);
  } finally {
    if (previous) Object.defineProperty(runtime, 'Laya', previous);
    else delete runtime.Laya;
  }
});
