/**
 * 禁言房间提示。
 *
 * 进到禁止聊天的房间时，用游戏自己的文字提示条告诉玩家。
 * 同一间房只提示一次；离开房间或房间不再禁聊后，下次再进会再提示。
 * 房间设置有时比进房画面晚到，所以进房后每隔一会儿再看一次。
 */

import { createLayaObjectLocator, type LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import { MUTE_ROOM_TIP_SCAN_MS } from '../../const/poll-intervals.ts';
import { locateGameEventDispatcher, locateSceneManager, refreshGameEventDispatcher } from '../seat-display/game-scene-locator.ts';
import { everyInterval } from '../../runtime/shared-ticker.ts';

type UnknownRecord = Record<string, unknown>;

/** 游戏提示条支持这段字体标记，颜色沿用原先的红字。 */
const MUTE_ROOM_PROMPT = "<font color='#FF4D4F'>当前为禁言房间</font>";

const CHAT_BAN_TEXT = /禁聊|禁止聊天/;

export function installMuteRoomTipController(
  globalObject: LayaRuntimeWindow = window as LayaRuntimeWindow
): () => void {
  const locator = createLayaObjectLocator(globalObject);
  /** 已经提示过的房间。空字符串表示当前这段停留还没提示。 */
  let notifiedRoomKey = '';
  /** 房间单例不在类表里，找到后留着，避免每秒把事件监听再扫一遍。 */
  let cachedRoom: UnknownRecord | null = null;

  const scan = () => {
    const sceneManager = locateSceneManager(globalObject);
    if (!sceneManager?.IsTableScene) {
      notifiedRoomKey = '';
      return;
    }
    const scene = asRecord(sceneManager.CurrentScene);
    const room = readRoom(globalObject, locator, () => cachedRoom, (room) => { cachedRoom = room; });
    const setting = asRecord(room?.TableSetting) ?? asRecord(room?.tableSetting);
    const banned = isChatDisabled(setting) || CHAT_BAN_TEXT.test(readRoomSettingHtml(scene));
    if (!banned) {
      notifiedRoomKey = '';
      return;
    }
    const roomKey = readRoomKey(setting, room) || 'current-table';
    if (roomKey === notifiedRoomKey) return;
    if (!showGameTextPrompt(globalObject, locator)) return;
    notifiedRoomKey = roomKey;
  };

  scan();
  return everyInterval('禁言房间提示', MUTE_ROOM_TIP_SCAN_MS, scan, { visualOnly: true }, globalObject);
}

/** 房间禁聊标记在房间类的静态设置上，也在房间单例上。两边都看。 */
function readRoom(
  globalObject: LayaRuntimeWindow,
  locator: ReturnType<typeof createLayaObjectLocator>,
  readCached: () => UnknownRecord | null,
  writeCached: (room: UnknownRecord) => void
): UnknownRecord | null {
  const cached = readCached();
  if (cached && (cached.TableSetting || cached.tableSetting || cached.TableId || cached.TableID)) return cached;
  const fromClass = readRoomClass(globalObject);
  if (fromClass) {
    writeCached(fromClass);
    return fromClass;
  }
  const found = locator.findManagerByPredicate((manager) => !!(manager.TableSetting || manager.tableSetting));
  if (found) writeCached(found);
  return found;
}

function readRoomClass(globalObject: LayaRuntimeWindow): UnknownRecord | null {
  const classUtils = globalObject.Laya?.ClassUtils;
  const getClass = classUtils?.getClass;
  if (typeof getClass !== 'function') return null;
  let ctor: UnknownRecord | undefined;
  try {
    ctor = getClass.call(classUtils, 'RoomControler') as UnknownRecord | undefined;
  } catch {
    return null;
  }
  if (!ctor) return null;
  if (ctor.TableSetting || ctor.tableSetting || ctor.TableId || ctor.TableID) return ctor;
  if (typeof ctor.I === 'function') {
    try {
      const instance = asRecord(ctor.I());
      if (instance) return instance;
    } catch {
      // 单例还没建好时下一轮再读。
    }
  }
  return asRecord(ctor.instance);
}

/** 房间说明文字。游戏把这段说明写在进房界面的设置节点上。 */
function readRoomSettingHtml(scene: UnknownRecord | null): string {
  const tableSetting = asRecord(asRecord(scene?.startUI)?.tableSetting);
  const html = tableSetting?._innerHTML ?? tableSetting?.innerHTML;
  return typeof html === 'string' ? html : '';
}

function isChatDisabled(setting: UnknownRecord | null): boolean {
  if (!setting) return false;
  const flag = setting.DisableChat ?? setting.disableChat;
  return flag === true || flag === 1 || flag === '1';
}

function readRoomKey(setting: UnknownRecord | null, room: UnknownRecord | null): string {
  for (const source of [setting, room]) {
    if (!source) continue;
    for (const key of ['TableID', 'TableId', 'tableId', 'RoomID', 'RoomId', 'roomId']) {
      const value = source[key];
      if (value === null || value === undefined || value === '') continue;
      return String(value);
    }
  }
  return '';
}

/**
 * 走游戏事件分发器上的文字提示。提示条还没挂上时返回 false，下一轮再试，避免漏提示。
 */
function showGameTextPrompt(
  globalObject: LayaRuntimeWindow,
  locator: ReturnType<typeof createLayaObjectLocator>
): boolean {
  const dispatcher = locateGameEventDispatcher(globalObject) ?? refreshGameEventDispatcher(globalObject);
  const context = asRecord(locator.gameContext()) ?? asRecord(globalObject.GameContext);
  const target = typeof dispatcher?.ShowTextPrompt === 'function'
    ? dispatcher
    : typeof context?.ShowTextPrompt === 'function'
      ? context
      : null;
  if (!target) return false;
  try {
    (target.ShowTextPrompt as (message: string) => unknown).call(target, MUTE_ROOM_PROMPT);
    return true;
  } catch {
    return false;
  }
}

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' ? value as UnknownRecord : null;
}
