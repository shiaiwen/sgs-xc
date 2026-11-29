/**
 * 身份演武中的自选身份 / 自选反贼 / 自选主忠：按房间座位顺序显示身份。
 */

import { createLayaObjectLocator } from '../../adapters/laya-object-locator.ts';
import {
  installProtocolEventHooks,
  type ProtocolEventHookHandlers
} from '../../adapters/server-proxy-protocol-hook.ts';
import { locateGameEventDispatcher, locateGameScene, type GameRuntimeWindow } from '../seat-display/game-scene-locator.ts';
import type { GameEventBus } from '../../runtime/game-event-bus.ts';
import {
  CHOOSE_FIGURE_APPLY_BURST_MS,
  CHOOSE_FIGURE_APPLY_FRESH_BURST_MS,
  CHOOSE_FIGURE_READY_PROTOCOL_NAMES,
  CHOOSE_FIGURE_SKILL_CHANGE_EVENT
} from '../../const/choose-figure-apply.ts';
import {
  CHOOSE_FIGURE_LOCK_KEY_BASE,
  CHOOSE_FIGURE_LOCK_VERSION
} from '../../const/choose-figure-lock.ts';
import { CHOOSE_FIGURE_SPECTATOR_CONFLICT_MIN } from '../../const/choose-figure-spectator.ts';
import { loggedInAccountStorageKey } from '../skin-background/skin-runtime.ts';
import {
  CHOOSE_IDENTITY_PLAYER_COUNT,
  type ChooseFigureRoster,
  figureConflicts,
  figureForChooseIdentityOrder,
  figureForRosterClient,
  isChooseFigureSetting,
  isExplicitChooseFigure,
  isIdentityFigure,
  readDoubleNeiJianSetting,
  resolveSeatFigure,
  rosterMatchesGameClients,
  shouldRevealIdentityFigures,
  type SeatFigureDecision,
} from './choose-figure.ts';

type UnknownRecord = Record<string, unknown>;
const DEBUG_KEY = '__XIAOCHAO_CHOOSE_FIGURE_DEBUG__';
const FIGURE_SKILL_HOOK_KEY = '__xcChooseFigureSkillHook';
/** 无账号后缀的旧 session 键，读后迁移。 */
const LEGACY_FIGURE_LOCK_SESSION_KEY = CHOOSE_FIGURE_LOCK_KEY_BASE;

function sessionStore(globalObject: GameRuntimeWindow): Storage {
  return (globalObject as unknown as { sessionStorage: Storage }).sessionStorage;
}

function pageLocalStorage(globalObject: GameRuntimeWindow): Storage | null {
  try {
    return (globalObject as unknown as { localStorage: Storage }).localStorage;
  } catch {
    return null;
  }
}

function figureLockSessionKey(globalObject: GameRuntimeWindow): string | null {
  return loggedInAccountStorageKey(
    CHOOSE_FIGURE_LOCK_KEY_BASE,
    pageLocalStorage(globalObject)
  );
}

interface ChooseFigureDebugState {
  enabled: true;
  history: Array<Record<string, unknown>>;
  last: Record<string, unknown> | null;
  clear(): void;
}

/** 按游戏事件与房间协议触发身份写入，开局时分批重试几次直到座位表就绪。 */
export function installChooseFigureController(
  globalObject: GameRuntimeWindow = window,
  gameEvents?: GameEventBus
): () => void {
  let stableClientIds: string[] = [];
  /** 与 clientIds 平行的等待房 SeatID，0–7；无则按 datum 下标。 */
  let stableWaitingSeatIds: Array<number | null> = [];
  let stableRosterHasWaitingSeatIds = false;
  let stableRoomKey = '';
  /** 本局锁定的「账号 → 身份」。座位顺序再怎么变，同一个人的身份不变。 */
  const lockedFigures = new Map<string, number>();
  /** 本局锁定的「座位 → 身份」。重连后读不到账号时用它兜底，保证身份不变。 */
  const lockedBySeat = new Map<number, number>();
  /** 按昵称记住身份。重连后座位号会变，昵称还在。 */
  const lockedByName = new Map<string, number>();
  /** 上一次写进会话缓存的座位锁定条数，避免每轮都写。 */
  let persistedSeatCount = -1;
  /** 断线重连后不再重画身份：座位对象是新建的，对应关系一变就会把人画错。 */
  let frozenAfterReconnect = false;
  /** 缓存属于哪个房间。换房间时旧缓存必须作废，否则会拿上一局的身份顶替。 */
  let cachedRoomKey = '';
  /** 刚和游戏给的身份对不上、被作废的那份房间顺序，不再重复认。 */
  let rejectedOrderKey = '';
  // 断线重连会重载页面，内存里的记录会丢，所以从会话存储恢复上一次锁定的身份。
  const lockKey = figureLockSessionKey(globalObject);
  if (lockKey) {
    try {
      const session = sessionStore(globalObject);
      let raw = session.getItem(lockKey);
      if (!raw) {
        raw = session.getItem(LEGACY_FIGURE_LOCK_SESSION_KEY);
        if (raw) {
          session.setItem(lockKey, raw);
          session.removeItem(LEGACY_FIGURE_LOCK_SESSION_KEY);
        }
      }
      const saved = raw ? JSON.parse(raw) as { version?: unknown; clientIds?: unknown; figures?: unknown; roomKey?: unknown } : null;
      if (saved?.version !== CHOOSE_FIGURE_LOCK_VERSION) throw new Error('stale');
      if (typeof saved?.roomKey === 'string') cachedRoomKey = saved.roomKey;
      if (Array.isArray(saved?.clientIds)) stableClientIds = saved.clientIds.map((value) => String(value));
      if (Array.isArray(saved?.waitingSeatIds)) {
        stableWaitingSeatIds = saved.waitingSeatIds.map((value) => (
          value === null || value === undefined ? null : Number(value)
        ));
        stableRosterHasWaitingSeatIds = saved.hasWaitingSeatIds === true;
      }
      if (saved?.figures && typeof saved.figures === 'object') {
        for (const [clientId, figure] of Object.entries(saved.figures as Record<string, unknown>)) {
          const value = Number(figure);
          if (Number.isInteger(value) && value > 0) lockedFigures.set(clientId, value);
        }
      }
      if (saved?.figuresBySeat && typeof saved.figuresBySeat === 'object') {
        for (const [seatId, figure] of Object.entries(saved.figuresBySeat as Record<string, unknown>)) {
          const key = Number(seatId);
          const value = Number(figure);
          if (Number.isInteger(key) && Number.isInteger(value) && value > 0) lockedBySeat.set(key, value);
        }
      }
      if (saved?.figuresByName && typeof saved.figuresByName === 'object') {
        for (const [name, figure] of Object.entries(saved.figuresByName as Record<string, unknown>)) {
          const value = Number(figure);
          if (name && Number.isInteger(value) && value > 0) lockedByName.set(name, value);
        }
      }
    } catch {
      // 会话存储不可用时按没锁定处理。
    }
  }
  let lastDebugSignature = '';
  let lastDebugAt = 0;
  const debug = createDebugState(globalObject);
  let applyBurstGeneration = 0;
  const applyTimers: Array<ReturnType<typeof setTimeout>> = [];

  function cancelApplyBurst(): void {
    applyBurstGeneration += 1;
    while (applyTimers.length) clearTimeout(applyTimers.pop());
  }

  function requestApplyFigures(reason: string): void {
    recordDebug(debug, { event: 'apply-once', reason });
    applyChooseFigures();
  }

  function scheduleApplyBurst(reason: string, delays: readonly number[]): void {
    cancelApplyBurst();
    const generation = applyBurstGeneration;
    recordDebug(debug, { event: 'schedule-burst', reason, delays: [...delays] });
    applyChooseFigures();
    for (const delayMs of delays) {
      if (delayMs <= 0) continue;
      applyTimers.push(setTimeout(() => {
        if (generation !== applyBurstGeneration) return;
        applyChooseFigures();
      }, delayMs));
    }
  }

  function bindSkillChangeFigureHook(): void {
    const scene = asRecord(locateGameScene(globalObject));
    const selfUi = asRecord(scene?.SelfSeatUi);
    const seat = asRecord(selfUi?.seat);
    if (!seat || seat[FIGURE_SKILL_HOOK_KEY]) return;
    const handler = () => requestApplyFigures('skill-change');
    if (typeof seat.on !== 'function') return;
    callMethodOnRecord(seat, 'on', CHOOSE_FIGURE_SKILL_CHANGE_EVENT, seat, handler);
    seat[FIGURE_SKILL_HOOK_KEY] = handler;
  }

  const protocolHooks: ProtocolEventHookHandlers = {
    onBeforeForward(className) {
      if (!CHOOSE_FIGURE_READY_PROTOCOL_NAMES.includes(className as typeof CHOOSE_FIGURE_READY_PROTOCOL_NAMES[number])) return;
      scheduleApplyBurst(`protocol:${className}`, CHOOSE_FIGURE_APPLY_BURST_MS);
    }
  };
  const protocolHookHandle = installProtocolEventHooks(globalObject as unknown as Window, protocolHooks);

  const unsubscribe = gameEvents?.subscribe((event) => {
    if (event.type === 'game-started') {
      // 新一局开局协议表示上一局锁定应作废；未结算离桌时 session 里旧锁也会在这里清掉。
      // 断线重连后 frozenAfterReconnect 为 true 时不清，仍靠锁定补画。
      if (event.freshGame === true || !frozenAfterReconnect) {
        clearFigureLock();
      }
      scheduleApplyBurst(
        event.freshGame === true ? 'game-started-fresh' : 'game-started',
        event.freshGame === true ? CHOOSE_FIGURE_APPLY_FRESH_BURST_MS : CHOOSE_FIGURE_APPLY_BURST_MS
      );
      return;
    }
    if (event.type === 'game-reconnected') {
      // 手里真有锁定才需要冻结。没有锁定可保的时候也冻结，会把之后每一局都锁死，
      // 只能退回按画面座位号猜，反而猜出第二个主公。
      if (lockedFigures.size || lockedByName.size || lockedBySeat.size) frozenAfterReconnect = true;
      recordDebug(debug, { event: 'game-reconnected', stableRoomKey, stableClientTokens: stableClientIds.map(clientToken) });
      scheduleApplyBurst('game-reconnected', CHOOSE_FIGURE_APPLY_FRESH_BURST_MS);
      return;
    }
    if (event.type === 'card-list-ready') {
      scheduleApplyBurst('card-list-ready', CHOOSE_FIGURE_APPLY_FRESH_BURST_MS);
      return;
    }
    if (event.type === 'turn-started' || event.type === 'phase-changed') {
      requestApplyFigures(event.type);
      return;
    }
    if (event.type === 'game-ended' && event.settled) {
      // 断线、离桌、场景重建也会报一局结束，那些不能清。只有结算后下一局才重算。
      recordDebug(debug, { event: 'game-ended', stableRoomKey, stableClientTokens: stableClientIds.map(clientToken) });
      clearFigureLock();
      scheduleApplyBurst('game-ended-settled', CHOOSE_FIGURE_APPLY_BURST_MS);
    }
  });
  scheduleApplyBurst(gameEvents ? 'install' : 'install-no-events', CHOOSE_FIGURE_APPLY_BURST_MS);
  return () => {
    cancelApplyBurst();
    protocolHookHandle.restore();
    unsubscribe?.();
  };

  function persistFigureLock(): void {
    const lockKey = figureLockSessionKey(globalObject);
    if (!lockKey) return;
    try {
      sessionStore(globalObject).setItem(lockKey, JSON.stringify({
        version: CHOOSE_FIGURE_LOCK_VERSION,
        roomKey: cachedRoomKey,
        clientIds: stableClientIds,
        waitingSeatIds: stableWaitingSeatIds,
        hasWaitingSeatIds: stableRosterHasWaitingSeatIds,
        figures: Object.fromEntries(lockedFigures),
        figuresByName: Object.fromEntries(lockedByName),
        figuresBySeat: Object.fromEntries(lockedBySeat)
      }));
    } catch {
      // 会话存储不可用时只保留内存里的锁定。
    }
  }

  function clearFigureLock(): void {
    stableClientIds = [];
    stableWaitingSeatIds = [];
    stableRosterHasWaitingSeatIds = false;
    stableRoomKey = '';
    lockedFigures.clear();
    lockedBySeat.clear();
    lockedByName.clear();
    persistedSeatCount = -1;
    cachedRoomKey = '';
    frozenAfterReconnect = false;
    rejectedOrderKey = '';
    try {
      const lockKey = figureLockSessionKey(globalObject);
      if (!lockKey) return;
      const session = sessionStore(globalObject);
      session.removeItem(lockKey);
      session.removeItem(LEGACY_FIGURE_LOCK_SESSION_KEY);
    } catch {
      // 会话存储不可用时忽略。
    }
  }

  function applyChooseFigures(): void {
    try {
      bindSkillChangeFigureHook();
      const locator = createLayaObjectLocator(globalObject);
      const room = roomController(globalObject);
      const setting = asRecord(room?.TableSetting) ?? asRecord(room?.tableSetting);
      const mode = readMode(globalObject, room, setting);
      const settingSnapshot = readIdentitySettingSnapshot(setting);
      if (!shouldRevealIdentityFigures({
        modeText: mode.modeText,
        modeType: mode.modeType,
        chooseFigure: mode.chooseFigure,
        chooseFigureExplicit: mode.chooseFigureExplicit
      })) {
        const debugSnapshot = {
          event: 'poll', roomKey: readRoomKey(room), setting: settingSnapshot,
          modeText: mode.modeText, modeType: mode.modeType, chooseMode: mode.chooseFigure, modeEnabled: false
        };
        const signature = JSON.stringify(debugSnapshot);
        const now = Date.now();
        if (signature !== lastDebugSignature || now - lastDebugAt >= 2000) {
          recordDebug(debug, debugSnapshot);
          lastDebugSignature = signature;
          lastDebugAt = now;
        }
        return;
      }
      const seatInfos = asRecord(room?.TabbleSeatInfos)
        ?? asRecord(room?.tabbleSeatInfos)
        ?? asRecord(room?.TableSeatInfos)
        ?? asRecord(room?.tableSeatInfos);
      const roomRoster = readChooseFigureRoster(seatInfos);
      const currentClientIds = roomRoster?.clientIds ?? [];
      if (currentClientIds.length !== 8) {
        recordDebug(debug, {
          event: 'poll', diagnostic: 'room-seat-list-not-ready',
          roomKey: readRoomKey(room), modeText: mode.modeText, modeType: mode.modeType,
          chooseMode: mode.chooseFigure, modeEnabled: true,
          seatListLength: readSeatListLength(room)
        });
      }
      const roomKey = readRoomKey(room);
      const scene = seatScene(globalObject, locator);
      const seatUis = readSeatUis(scene);
      /** 牌局场景存在就是在局内。 */
      const inMatch = readSeatUis(asRecord(locateGameScene(globalObject))).length > 0;
      const spectating = isSpectatingChooseFigureMatch(scene, seatUis);
      const doubleNeiJian = readDoubleNeiJianSetting(setting);
      const stableRoster = buildStableRosterSnapshot(
        stableClientIds,
        stableWaitingSeatIds,
        stableRosterHasWaitingSeatIds
      );
      const seatReads = seatUis.map((seatUi) => {
        const seat = asRecord(seatUi.seat);
        const manager = asRecord(seatUi.figureManager) ?? asRecord(seatUi.FigureManager);
        const isSelf = spectating ? false : seatUi === scene?.SelfSeatUi;
        return {
          seatUi,
          manager,
          clientId: readSeatClientId(seat),
          seatName: readSeatName(seat),
          seatId: readSeatId(seat),
          isSelf,
          /** 这一轮还没写过任何东西时，这里读到的就是游戏给的身份。 */
          gameFigure: Number(manager?.Figure)
        };
      });
      const selfRead = seatReads.find((read) => read.isSelf) ?? null;
      const selfGameFigure = isIdentityFigure(selfRead?.gameFigure) ? Number(selfRead?.gameFigure) : 0;
      const gameClientIds = seatReads.map((read) => read.clientId).filter(Boolean);
      const rosterAligned = Boolean(
        stableRoster
        && inMatch
        && rosterMatchesGameClients(stableRoster, gameClientIds)
      );
      const hasLock = lockedFigures.size > 0 || lockedByName.size > 0 || lockedBySeat.size > 0;
      const capturePending = inMatch && !hasLock && stableClientIds.length !== CHOOSE_IDENTITY_PLAYER_COUNT;
      // 房间座位表才是身份顺序，画面座位号不是。认身份的两个时机：
      // 一是在房间里，二是手里已经没有锁定的时候，重连丢过一次锁就靠这一步捡回来。
      // 手里有锁又已经进局就绝不重认：重连后房间对象会重建、顺序会变，重认等于把主公认丢。
      const accountsReadable = currentClientIds.filter((clientId) => clientId).length >= 2;
      const orderKey = currentClientIds.join(',');
      const canCapture = currentClientIds.length === 8 && accountsReadable && (!inMatch || !hasLock)
        // 刚被作废过的那份顺序不再重复认，否则每轮都会重认一次再作废一次。
        && orderKey !== rejectedOrderKey;
      let mappingRebuilt = false;
      if (canCapture && roomRoster && (orderKey !== stableClientIds.join(',') || roomKey !== cachedRoomKey)) {
        stableClientIds = [...roomRoster.clientIds];
        stableWaitingSeatIds = [...roomRoster.waitingSeatIds];
        stableRosterHasWaitingSeatIds = roomRoster.hasWaitingSeatIds;
        stableRoomKey = roomKey;
        cachedRoomKey = roomKey;
        lockedFigures.clear();
        lockedByName.clear();
        lockedBySeat.clear();
        frozenAfterReconnect = false;
        for (const clientId of stableClientIds) {
          const figure = figureForRosterClient(roomRoster, clientId, doubleNeiJian);
          if (clientId && figure > 0) lockedFigures.set(clientId, figure);
        }
        persistFigureLock();
        mappingRebuilt = true;
        recordDebug(debug, {
          event: 'capture', roomKey, inMatch, spectating,
          hasWaitingSeatIds: roomRoster.hasWaitingSeatIds,
          stableClientTokens: stableClientIds.map(clientToken)
        });
      }
      const activeRoster = buildStableRosterSnapshot(
        stableClientIds.length === 8 ? stableClientIds : currentClientIds,
        stableWaitingSeatIds,
        stableRosterHasWaitingSeatIds
      );
      const rosterForMapping = activeRoster ?? roomRoster;
      const seatMappings: Array<Record<string, unknown>> = [];
      /** 旁观进局且房单与桌面账号对不齐时，禁止按画面座位号猜身份。 */
      const allowSeatIndexFallback = !spectating && (!inMatch || capturePending) && !lockedFigures.size;
      // 按这份锁定算出每个座位该显示什么身份。
      const planned = seatReads.map((read) => {
        const seatOrder = seatOrderIndex(read.seatId);
        const byRoomOrder = rosterForMapping
          ? figureForRosterClient(rosterForMapping, read.clientId, doubleNeiJian)
          : 0;
        const decision = resolveSeatFigure({
          isSelf: read.isSelf,
          byAccount: read.clientId ? lockedFigures.get(read.clientId) : undefined,
          byName: read.seatName ? lockedByName.get(read.seatName) : undefined,
          bySeat: read.seatId !== null ? lockedBySeat.get(read.seatId) : undefined,
          byRoomOrder,
          // 仅入局玩家在房单未齐时用画面座位号垫；旁观与局内桌位旋转无关。
          bySeatIndex: allowSeatIndexFallback && seatOrder !== null
            ? figureForChooseIdentityOrder(seatOrder)
            : 0
        });
        return { read, decision };
      });
      const knownConflicts = collectChooseFigureMappingConflicts(
        planned,
        spectating,
        shouldTrustGameFigure
      );
      if (knownConflicts.length > 0) {
        recordDebug(debug, {
          event: 'mapping-rejected', roomKey, inMatch, rebuilt: mappingRebuilt,
          conflicts: knownConflicts.map(({ read, decision }) => ({
            seatToken: clientToken(read.clientId),
            gameFigure: read.gameFigure,
            mappedFigure: decision.figure
          }))
        });
        // 同一份顺序只作废一次：作废后不再重认，免得每轮重认一遍再作废一遍。
        clearFigureLock();
        rejectedOrderKey = orderKey;
      }
      const blockSpectatorWrite = spectating && inMatch && !rosterAligned;
      for (const { read, decision } of planned) {
        const { figure, source } = decision;
        const trustSource = source === '序' || source === '账' || source === '名' || source === '座';
        const writable = decision.writable
          && knownConflicts.length === 0
          && !blockSpectatorWrite
          && !(spectating && source === '位')
          && !(spectating && inMatch && !trustSource);
        // 只把「账号锁定 / 房间顺序」这两个可信来源记下来：画面座位号只是进房前的
        // 垫底猜测，一旦当成锁定，后面房间顺序算对了也翻不回来。
        const trusted = source === '账' || source === '序';
        if (!frozenAfterReconnect && trusted && figure > 0 && knownConflicts.length === 0) {
          if (read.seatName && !lockedByName.has(read.seatName)) lockedByName.set(read.seatName, figure);
          if (read.seatId !== null && lockedBySeat.get(read.seatId) !== figure) lockedBySeat.set(read.seatId, figure);
        }
        if (writable && figure > 0) revealFigure(read.manager, figure);
        seatMappings.push({
          seatId: read.seatId,
          clientToken: clientToken(read.clientId),
          isSelf: read.isSelf,
          currentFigure: read.gameFigure,
          expectedFigure: figure,
          writable
        });
      }
      // 两份锁定都写进会话缓存：按账号的一份用于重连后仍读得到账号，
      // 按座位的一份用于重连后账号读不出来时兜底，保证身份不变。
      const rememberedCount = lockedByName.size + lockedFigures.size;
      if (rememberedCount && rememberedCount !== persistedSeatCount) {
        persistedSeatCount = rememberedCount;
        persistFigureLock();
      }
      const debugSnapshot = {
        event: 'poll',
        roomKey,
        setting: settingSnapshot,
        modeText: mode.modeText,
        modeType: mode.modeType,
        chooseMode: mode.chooseFigure,
        modeEnabled: true,
        selfFigure: figureName(selfGameFigure),
        inMatch,
        spectating,
        rosterAligned,
        frozenAfterReconnect,
        currentClientTokens: currentClientIds.map(clientToken),
        stableRoomKey,
        stableClientTokens: stableClientIds.map(clientToken),
        seats: seatMappings
      };
      const signature = JSON.stringify(debugSnapshot);
      const now = Date.now();
      if (signature !== lastDebugSignature || now - lastDebugAt >= 2000) {
        recordDebug(debug, debugSnapshot);
        lastDebugSignature = signature;
        lastDebugAt = now;
      }
    } catch (error) {
      recordDebug(debug, {
        event: 'error',
        error: error instanceof Error ? `${error.name}: ${error.message}` : String(error)
      });
    }
  }
}

function readSeatListLength(room: UnknownRecord | null): number {
  const seats = asRecord(room?.TabbleSeatInfos)
    ?? asRecord(room?.tabbleSeatInfos)
    ?? asRecord(room?.TableSeatInfos)
    ?? asRecord(room?.tableSeatInfos);
  if (!seats) return 0;
  const raw = seats.datum ?? seats.Datum ?? seats.list ?? seats.objs ?? seats;
  return Array.isArray(raw) || (raw && typeof raw === 'object' && typeof (raw as { length?: unknown }).length === 'number')
    ? Number((raw as { length: number }).length)
    : 0;
}

/** 模式名可能只存在于游戏上下文或房间设置文字中。 */
function readMode(
  globalObject: GameRuntimeWindow,
  room: UnknownRecord | null,
  setting: UnknownRecord | null
): { modeText: string; modeType: number; chooseFigure: boolean; chooseFigureExplicit: boolean } {
  const scene = asRecord(locateGameScene(globalObject));
  const topMenu = asRecord(scene?.topMenu);
  const area = asRecord(topMenu?.areaServerLabel);
  const parts: unknown[] = [area?.text, scene?.modeName, scene?.ModeName];
  const context = createLayaObjectLocator(globalObject).gameContext()
    ?? asRecord((globalObject as unknown as UnknownRecord).GameContext);
  let modeType = 0;
  try {
    const getModeVo = context?.GetModeVO;
    const vo = typeof getModeVo === 'function' ? asRecord(getModeVo.call(context)) : null;
    const getModeType = context?.GetModeType;
    const rawModeType = vo?.ModeType ?? vo?.modeType
      ?? (typeof getModeType === 'function' ? getModeType.call(context) : 0);
    modeType = Number(rawModeType) || 0;
    parts.push(
      vo?.ModeName, vo?.modeName, vo?.Name, vo?.name,
      vo?.SectionName, vo?.sectionName, vo?.ModelName, vo?.modelName,
      vo?.SectionDesc, vo?.Desc, vo?.desc
    );
  } catch {
    // 模式名读失败时继续看房间设置里的文字。
  }
  collectChinese(setting, parts);
  collectChinese(room, parts);
  const chooseFigureExplicit = isExplicitChooseFigure(setting) || isExplicitChooseFigure(room);
  return {
    modeText: parts.filter((part): part is string => typeof part === 'string').join(' '),
    modeType,
    chooseFigure: isChooseFigureSetting(setting) || isChooseFigureSetting(room),
    chooseFigureExplicit
  };
}

function collectChinese(record: UnknownRecord | null, parts: unknown[]): void {
  if (!record) return;
  for (const value of Object.values(record)) {
    if (typeof value === 'string' && /[\u4e00-\u9fff]/.test(value)) parts.push(value);
  }
}

function createDebugState(globalObject: GameRuntimeWindow): ChooseFigureDebugState {
  const host = globalObject as unknown as UnknownRecord;
  const existing = asRecord(host[DEBUG_KEY]);
  if (existing && Array.isArray(existing.history)) return existing as unknown as ChooseFigureDebugState;
  const state: ChooseFigureDebugState = {
    enabled: true,
    history: [],
    last: null,
    clear() { state.history.length = 0; state.last = null; }
  };
  host[DEBUG_KEY] = state;
  return state;
}

function recordDebug(state: ChooseFigureDebugState, entry: Record<string, unknown>): void {
  const record = { at: new Date().toISOString(), ...entry };
  state.last = record;
  state.history.push(record);
  if (state.history.length > 100) state.history.splice(0, state.history.length - 100);
}

/** 读取房间标识，防止同一页面切到另一房间时沿用旧账号顺序。 */
function readRoomKey(room: UnknownRecord | null): string {
  if (!room) return '';
  for (const key of ['RoomID', 'RoomId', 'roomID', 'roomId', 'TableID', 'TableId', 'tableId', 'RoomNo']) {
    const value = room[key];
    if (value === null || value === undefined || value === '') continue;
    return String(value);
  }
  return '';
}

function readIdentitySettingSnapshot(setting: UnknownRecord | null): Record<string, unknown> {
  if (!setting) return {};
  return Object.fromEntries(Object.entries(setting)
    .filter(([key, value]) => /choose|select|figure|identity|rebel|lord|loyal|zhong|fan|zhu|role/i.test(key)
      && ['string', 'number', 'boolean'].includes(typeof value)));
}

/** 房间单例没有固定入口，按管理器列表、类名和事件监听者依次找。 */
function roomController(globalObject: GameRuntimeWindow): UnknownRecord | null {
  const globals = globalObject as UnknownRecord;
  const locator = createLayaObjectLocator(globalObject);
  const windowManager = locator.manager('WindowManager');
  const managerList = asRecord(windowManager?.constructor)?.managerList;
  const named = [
    // 旧版就是按类名 RoomControler 从注册表取房间单例的，优先走这条。
    asRecord(locator.manager('RoomControler')),
    asRecord(locator.manager('RoomController')),
    roomFromReady(locator),
    roomFromServerProxyEvents(locator),
    firstRoom(Array.isArray(managerList) ? managerList : []),
    lookupNamed(globals, 'RoomControler'),
    asRecord(asRecord(globals.GameContext)?.RoomControler),
    asRecord(asRecord(globals.GameContext)?.roomControler),
    nestedRoom(locator.gameContext())
  ];
  for (const room of named) {
    if (room) return room;
  }
  const dispatcher = locateGameEventDispatcher(globalObject);
  const events = asRecord(dispatcher?._events);
  if (!events) return null;
  for (const listeners of Object.values(events)) {
    const list = Array.isArray(listeners) ? listeners : [listeners];
    for (const listener of list) {
      const caller = asRecord(asRecord(listener)?.caller);
      if (hasTableSetting(caller)) return caller;
    }
  }
  return null;
}

/** 进房应答的监听者就是房间对象。 */
function roomFromReady(locator: ReturnType<typeof createLayaObjectLocator>): UnknownRecord | null {
  const events = asRecord(locator.manager('ServerProxy')?._events);
  const listeners = events?.GsCReadyResp;
  const list = Array.isArray(listeners) ? listeners : [listeners];
  for (const listener of list) {
    const caller = asRecord(asRecord(listener)?.caller);
    if (hasTableSetting(caller)) return caller;
  }
  return null;
}

/** 旁观进局时 ClassUtils 未必取得到房间单例，从常见协议监听者回捞。 */
function roomFromServerProxyEvents(locator: ReturnType<typeof createLayaObjectLocator>): UnknownRecord | null {
  const events = asRecord(locator.manager('ServerProxy')?._events);
  if (!events) return null;
  for (const eventName of ['ClientTableinfoRep', 'ClientTableInfoRep', 'GsCModifyUserseatNtf', 'ClientEnterTableRep']) {
    const listeners = events[eventName];
    const list = Array.isArray(listeners) ? listeners : [listeners];
    for (const listener of list) {
      const caller = asRecord(asRecord(listener)?.caller);
      if (hasTableSetting(caller)) return caller;
    }
  }
  return null;
}

type ChooseFigureSeatRead = {
  isSelf: boolean;
  manager: UnknownRecord | null;
  gameFigure: number;
};

/** 入局玩家只校验自己；旁观没有本座时用多座冲突作废错误房单。 */
function collectChooseFigureMappingConflicts(
  planned: Array<{ read: ChooseFigureSeatRead; decision: SeatFigureDecision }>,
  spectating: boolean,
  trustGameFigure: (read: ChooseFigureSeatRead) => boolean
): Array<{ read: ChooseFigureSeatRead; decision: SeatFigureDecision }> {
  if (!spectating) {
    return planned.filter(({ read, decision }) => (
      read.isSelf && trustGameFigure(read) && figureConflicts(decision.figure, read.gameFigure)
    ));
  }
  const trustedSources = new Set(['序', '账']);
  const conflicts = planned.filter(({ read, decision }) => (
    trustedSources.has(decision.source)
    && trustGameFigure(read)
    && figureConflicts(decision.figure, read.gameFigure)
  ));
  return conflicts.length >= CHOOSE_FIGURE_SPECTATOR_CONFLICT_MIN ? conflicts : [];
}

/**
 * 无本座 UI 或八座都读不到账号时视作旁观。
 * 旁观不能把任意一座当 isSelf，否则那一格会信游戏局内揭示态。
 */
function isSpectatingChooseFigureMatch(scene: UnknownRecord | null, seatUis: UnknownRecord[]): boolean {
  if (!scene || seatUis.length === 0) return false;
  const selfUi = scene.SelfSeatUi ?? scene.selfSeatUi;
  if (!selfUi) return true;
  return !seatUis.some((seatUi) => seatUi === selfUi);
}

function buildStableRosterSnapshot(
  clientIds: string[],
  waitingSeatIds: Array<number | null>,
  hasWaitingSeatIds: boolean
): ChooseFigureRoster | null {
  if (clientIds.length !== CHOOSE_IDENTITY_PLAYER_COUNT) return null;
  return {
    clientIds,
    waitingSeatIds: waitingSeatIds.length === CHOOSE_IDENTITY_PLAYER_COUNT
      ? waitingSeatIds
      : clientIds.map((_, index) => index),
    hasWaitingSeatIds,
  };
}

/**
 * 读房间 datum 原文顺序，不按画面座位重排。
 * 有 SeatID 时身份按等待房座号模板，进局桌面旋转不影响映射。
 */
function readChooseFigureRoster(seatInfos: UnknownRecord | null): ChooseFigureRoster | null {
  if (!seatInfos) return null;
  const raw = seatInfos.datum ?? seatInfos.Datum ?? seatInfos.list ?? seatInfos.objs ?? seatInfos;
  const list = asList(raw);
  if (list.length !== CHOOSE_IDENTITY_PLAYER_COUNT) return null;
  const clientIds: string[] = [];
  const rawSeatIds: Array<number | null> = [];
  for (const entry of list) {
    clientIds.push(readDatumClientId(entry));
    rawSeatIds.push(readDatumSeatIndex(entry));
  }
  if (clientIds.filter(Boolean).length < 2) return null;
  const hasWaitingSeatIds = rawSeatIds.some((value) => value !== null);
  const waitingSeatIds = hasWaitingSeatIds
    ? normalizeChooseFigureWaitingSeatIds(rawSeatIds)
    : clientIds.map((_, index) => index);
  if (hasWaitingSeatIds && waitingSeatIds.some((value) => value === null)) return null;
  if (hasWaitingSeatIds) {
    const known = waitingSeatIds.filter((value): value is number => value !== null);
    if (known.length !== CHOOSE_IDENTITY_PLAYER_COUNT || new Set(known).size !== CHOOSE_IDENTITY_PLAYER_COUNT) {
      return null;
    }
  }
  return {
    clientIds,
    waitingSeatIds,
    hasWaitingSeatIds,
  };
}

/** 等待房 SeatID 可能是 1–8，统一成模板用的 0–7。 */
function normalizeChooseFigureWaitingSeatIds(rawSeatIds: readonly (number | null)[]): Array<number | null> {
  const oneBased = rawSeatIds.some((value) => value !== null && value >= CHOOSE_IDENTITY_PLAYER_COUNT);
  return rawSeatIds.map((value) => {
    if (value === null) return null;
    const seatId = oneBased && value >= 1 && value <= CHOOSE_IDENTITY_PLAYER_COUNT
      ? value - 1
      : value === CHOOSE_IDENTITY_PLAYER_COUNT ? CHOOSE_IDENTITY_PLAYER_COUNT - 1 : value;
    if (seatId >= 0 && seatId < CHOOSE_IDENTITY_PLAYER_COUNT) return seatId;
    return null;
  });
}

/** 牌局优先；人还在等待房间时用当前场景上的座位。 */
function seatScene(
  globalObject: GameRuntimeWindow,
  locator: ReturnType<typeof createLayaObjectLocator>
): UnknownRecord | null {
  const game = asRecord(locateGameScene(globalObject));
  if (readSeatUis(game).length > 0) return game;
  const current = asRecord(locator.scene());
  if (readSeatUis(current).length > 0) return current;
  return null;
}

function firstRoom(list: unknown[]): UnknownRecord | null {
  for (const item of list) {
    const record = asRecord(item);
    if (hasTableSetting(record)) return record;
  }
  return null;
}

function nestedRoom(context: UnknownRecord | null): UnknownRecord | null {
  if (!context) return null;
  for (const value of Object.values(context)) {
    const record = asRecord(value);
    if (hasTableSetting(record)) return record;
  }
  return null;
}

function lookupNamed(globals: UnknownRecord, name: string): UnknownRecord | null {
  for (const runtime of [asRecord(globals.zy), asRecord(globals.laya), asRecord(globals.Laya)]) {
    const lookup = runtime?.class;
    if (typeof lookup !== 'function') continue;
    try {
      const found = lookup.call(runtime, name);
      const record = asRecord(found);
      if (hasTableSetting(record)) return record;
      if (typeof found === 'function') {
        const ctor = found as { instance?: unknown; I?: unknown; prototype?: object };
        const instance = asRecord(ctor.instance) ?? asRecord(ctor.I);
        if (hasTableSetting(instance)) return instance;
      }
    } catch {
      // 换下一个入口。
    }
  }
  try {
    const classUtils = asRecord(asRecord(globals.Laya)?.ClassUtils);
    const getClass = classUtils?.getClass;
    if (typeof getClass !== 'function') return null;
    const ctor = getClass.call(classUtils, name) as { instance?: unknown; I?: unknown } | undefined;
    return asRecord(ctor?.instance) ?? asRecord(ctor?.I);
  } catch {
    return null;
  }
}

function hasTableSetting(value: UnknownRecord | null): boolean {
  return !!(value && (value.TableSetting || value.tableSetting || value.TabbleSeatInfos || value.tabbleSeatInfos || value.TableSeatInfos));
}

/** 只接受正好 8 个座位的账号表，空位保留位置，不能滤掉后错位。 */
function readClientIds(seats: UnknownRecord | null): string[] {
  if (!seats) return [];
  const raw = seats.datum ?? seats.Datum ?? seats.list ?? seats.objs ?? seats;
  const list = asList(raw);
  // 名单顺序必须等于座位顺序，否则身份会整体错位。带座位号时按座位号排一遍。
  const ordered = orderSeatEntries(list.map((value, index) => ({
    value,
    index,
    seatIndex: readDatumSeatIndex(value)
  }))).map((entry) => entry.value);
  const ids = ordered.map(readDatumClientId);
  return ids.length === 8 ? ids : [];
}

/** 画面上的座位号。8 号位改成序号 7，0 到 7 保持原样。 */
function seatOrderIndex(seatId: number | null): number | null {
  if (seatId === null) return null;
  if (seatId === 8) return 7;
  if (seatId >= 0 && seatId < 8) return seatId;
  return null;
}

/**
 * 按座位号排队。没有座位号的人不能占到 0 号，否则主公会整桌错一位。
 * 座位号如果是 1 到 8，先改成从 0 开始再排。
 */
function orderSeatEntries<T extends { index: number; seatIndex: number | null }>(entries: T[]): T[] {
  const known = entries.map((entry) => entry.seatIndex).filter((value): value is number => value !== null);
  const oneBased = known.some((value) => value >= 8);
  const normalized = entries.map((entry) => ({
    ...entry,
    seatIndex: entry.seatIndex === null ? null : entry.seatIndex - (oneBased ? 1 : 0)
  }));
  return normalized.sort((left, right) => {
    if (left.seatIndex === null && right.seatIndex === null) return left.index - right.index;
    if (left.seatIndex === null) return 1;
    if (right.seatIndex === null) return -1;
    return left.seatIndex - right.seatIndex;
  });
}

/** 名单每一项自带的座位号，没有就返回 null。 */
function readDatumSeatIndex(value: unknown): number | null {
  const record = asRecord(value);
  if (!record) return null;
  const sources = [
    record,
    asRecord(record.SeatPlayerInfo),
    asRecord(record.seatPlayerInfo),
    asRecord(record.playerInfo),
    asRecord(record.PlayerInfo),
    asRecord(record.data)
  ].filter((entry): entry is UnknownRecord => entry !== null);
  for (const source of sources) {
    for (const key of ['SeatID', 'SeatId', 'seatID', 'seatId', 'SeatIndex', 'seatIndex', 'Index', 'index']) {
      const parsed = Number(source[key]);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 8) return parsed;
    }
  }
  return null;
}

function asList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object' && typeof (value as { length?: unknown }).length === 'number') {
    return Array.from(value as ArrayLike<unknown>);
  }
  return [];
}

/** 扩展自己写过的座位：写过的值不能再当成游戏给的身份来校验。 */
const writtenManagers = new WeakSet<object>();

/** 游戏还没被我们改写过的座位，它上面的身份才是服务器给的，能用来校验。 */
function shouldTrustGameFigure(read: { manager: UnknownRecord | null; gameFigure: number }): boolean {
  return !!read.manager && !writtenManagers.has(read.manager) && isIdentityFigure(read.gameFigure);
}

function callMethodOnRecord(record: UnknownRecord | null, methodName: string, ...args: unknown[]): void {
  if (!record || typeof record[methodName] !== 'function') return;
  try {
    (record[methodName] as (...inner: unknown[]) => unknown).apply(record, args);
  } catch {
    // 单座位失败不影响其他人。
  }
}

/** 身份还没写成目标值时才调用 SetFigure；Figure 为 0 时也要写，第二局开局常见。 */
function revealFigure(manager: UnknownRecord | null, figure: number): void {
  if (!manager || figure <= 0) return;
  const current = Number(manager.Figure);
  if (current === figure) return;
  writtenManagers.add(manager);
  if (typeof manager.SetFigure === 'function') {
    callMethodOnRecord(manager, 'SetFigure', figure);
    callMethodOnRecord(manager, 'updateFigure');
    callMethodOnRecord(manager, 'UpdateFigure');
    return;
  }
  manager.Figure = figure;
}

function readDatumClientId(value: unknown): string {
  const record = asRecord(value);
  const seatPlayer = asRecord(record?.SeatPlayerInfo)
    ?? asRecord(record?.seatPlayerInfo)
    ?? asRecord(record?.playerInfo)
    ?? asRecord(record?.data)
    ?? asRecord(record?.Data)
    ?? asRecord(record?.value)
    ?? record;
  return normalizeId(seatPlayer?.ClientId ?? seatPlayer?.clientId ?? seatPlayer?.ClientID);
}

function readSeatName(seat: UnknownRecord | null): string {
  const sources = [seat, asRecord(seat?.playerInfo), asRecord(seat?.PlayerInfo)];
  for (const source of sources) {
    if (!source) continue;
    for (const key of ['playerName', 'nickName', 'NickName', 'name', 'Name', 'UserName', 'userName']) {
      const value = source[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return '';
}

function readSeatClientId(seat: UnknownRecord | null): string {
  const sources = [
    seat,
    asRecord(seat?.playerInfo),
    asRecord(seat?.PlayerInfo),
    asRecord(seat?.SeatPlayerInfo),
    asRecord(seat?.seatPlayerInfo),
    asRecord(seat?.data),
    asRecord(seat?.Data)
  ];
  for (const source of sources) {
    if (!source) continue;
    const id = normalizeId(source.ClientId ?? source.clientId ?? source.ClientID ?? source.clientID);
    if (id) return id;
  }
  return '';
}

function figureName(figure: number): string {
  if (figure === 1) return '主公';
  if (figure === 2) return '忠臣';
  if (figure === 3) return '反贼';
  if (figure === 4) return '内奸';
  return '无';
}

function readSeatId(seat: UnknownRecord | null): number | null {
  if (!seat) return null;
  for (const key of ['seatID', 'seatId', 'SeatID', 'SeatId', 'index', 'Index']) {
    const value = Number(seat[key]);
    if (Number.isInteger(value) && value >= 0 && value < 0xff) return value;
  }
  return null;
}

/** 调试记录只保留账号编号的稳定短指纹，不写出原始 ClientId。 */
function clientToken(value: string): string {
  if (!value) return '';
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function normalizeId(value: unknown): string {
  const id = Number(value);
  return Number.isFinite(id) && id > 0 ? String(id) : '';
}

function readSeatUis(scene: UnknownRecord | null): UnknownRecord[] {
  const container = asRecord(scene?.seatContainer);
  const list = container?.seatUIs ?? container?.seatUis;
  if (!Array.isArray(list)) return [];
  return list.map(asRecord).filter((seat): seat is UnknownRecord => seat !== null);
}

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' ? value as UnknownRecord : null;
}
