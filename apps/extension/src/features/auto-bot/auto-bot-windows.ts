/**
 * 自动托管窗口处理：点将窗选将、结算/MVP 等干扰窗关闭、局内额外弹窗点击。
 * 五谷/选牌/多选/晋岚会优先读取窗口自己的 onAiHelp 与 CurStepHelpData，
 * 官方推荐优先，窗口没有官方选择时才本地兜底；观星直接点原生确定。
 */

import type { LayaObjectLocator, LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import { clickLayaNode } from '../auto-hg/auto-hg-runtime.ts';
import { locateGameScene } from '../seat-display/game-scene-locator.ts';
import {
  AUTO_BOT_GENERAL_CONFIRM_MS,
  AUTO_BOT_GENERAL_RETRY_MS,
  AUTO_BOT_WINDOW_OFFICIAL_WAIT_MS
} from '../../const/auto-bot.ts';
import { firstSelectableGeneral, readHelpRequest } from './auto-bot-actions.ts';
import { relationFromContext } from './auto-bot-strategy.ts';
import { canRequestOfficialAi, requestOfficialHelp } from './auto-bot-play.ts';
import {
  cardIdOf,
  isEnabled,
  isRecordVisible,
  uiId
} from './auto-bot-ui.ts';

type UnknownRecord = Record<string, unknown>;

/** 窗口实例上的官方 help 缓存键（按窗口类型区分）。 */
const WUGU_HELP_KEY = '__xcAutoBotWuGuHelpData';
const SELECT_CARD_HELP_KEY = '__xcAutoBotSelectCardHelpData';
/** 窗口回调触发一次出牌评估，controller 会传入 scheduleDeal。 */
type WindowEvaluate = () => void;

const GENERAL_WINDOW_NAMES = [
  'SelectGeneralWindow',
  'SelectCountryWarGeneralWindow',
  'SelectGeneralHappyWindow',
  'SelectGeneralHappyNewWindow'
];

const CLOSE_WINDOW_NAMES = [
  'GameMvpWindow',
  'GameZhanJiWindow',
  'GeneralOpenResultWindow',
  'SkinOpenResultWindowNew',
  'SelectSkinWindow',
  'RogueLike1v1ZhanJiWindow',
  'ShouQiKaAskWindow'
];

interface WindowState {
  firstSeenAt: number;
  helpRequestedAt: number;
}

interface WindowHook {
  key: string;
  wrapper: (...args: unknown[]) => unknown;
  originalOwn: PropertyDescriptor | undefined;
}

const windowStates = new WeakMap<object, WindowState>();
const windowHooks = new Map<object, WindowHook>();
const wuGuSelection = new WeakMap<object, { card: object; removedCount: number }>();
/** 多选项窗去重：按当前选项数据和已选列表。 */
const confirmedMultipleChoices = new WeakMap<object, { data: object; selected: object }>();
/** 选牌窗同一张牌在服务端回包前不重复提交。 */
const selectCardSubmissions = new WeakMap<object, { key: string; at: number }>();

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' ? value as UnknownRecord : null;
}

function stateOf(win: object, now: number): WindowState {
  let state = windowStates.get(win);
  if (!state) {
    state = { firstSeenAt: now, helpRequestedAt: 0 };
    windowStates.set(win, state);
  }
  return state;
}

function gameSceneOf(
  locator: LayaObjectLocator,
  globalObject?: LayaRuntimeWindow
): UnknownRecord | null {
  const direct = typeof locator.gameScene === 'function' ? locator.gameScene() : null;
  const located = globalObject ? locateGameScene(globalObject) : null;
  return asRecord(direct)
    ?? asRecord(located)
    ?? asRecord(asRecord(globalObject)?.gamescene);
}

function selfSeatUiOf(locator: LayaObjectLocator, globalObject?: LayaRuntimeWindow): UnknownRecord | null {
  const scene = gameSceneOf(locator, globalObject);
  return asRecord(scene?.SelfSeatUi) ?? asRecord(scene?.selfSeatUi);
}

/** 在窗口实例上包一层 onAiHelp：只挂实例，不碰原型。 */
function ensureHelpHook(win: object, key: string, onEvaluate?: WindowEvaluate): void {
  if (windowHooks.has(win)) return;
  const record = asRecord(win);
  if (!record || typeof record.onAiHelp !== 'function') return;
  const originalOwn = Object.getOwnPropertyDescriptor(record, 'onAiHelp');
  const original = record.onAiHelp as (...args: unknown[]) => unknown;
  const wrapper = function (this: unknown, ...args: unknown[]): unknown {
    const host = asRecord(this);
    if (host) host[key] = args[0];
    const result = original.apply(this, args);
    onEvaluate?.();
    return result;
  };
  try {
    Object.defineProperty(record, 'onAiHelp', {
      configurable: true,
      writable: true,
      enumerable: originalOwn?.enumerable ?? false,
      value: wrapper
    });
  } catch {
    return;
  }
  windowHooks.set(win, { key, wrapper, originalOwn });
}

/** 窗口销毁/新局/停止挂机时恢复实例上被包装的 onAiHelp。 */
export function resetAutoBotWindowHooks(): void {
  for (const [win, hook] of windowHooks) {
    const record = asRecord(win);
    if (!record) continue;
    if (record.onAiHelp !== hook.wrapper) continue;
    try {
      if (hook.originalOwn) Object.defineProperty(record, 'onAiHelp', hook.originalOwn);
      else delete record.onAiHelp;
      delete record[hook.key];
    } catch {
      // 窗口已销毁时忽略。
    }
  }
  windowHooks.clear();
}

/* -------------------------------------------------------------------------- */
/* 官方 choices 合并                                                           */
/* -------------------------------------------------------------------------- */

function helpCandidateList(help: unknown): unknown[] {
  const record = asRecord(help);
  if (!record) return [];
  const out: unknown[] = [];
  if (record.target) out.push(record.target);
  if (Array.isArray(record.cardUis)) {
    for (const item of record.cardUis) if (item) out.push(item);
  }
  const protocol = asRecord(record.protocol);
  for (const list of [record.cardIds, record.CardIDs, protocol?.CardIDs, protocol?.CardID]) {
    if (Array.isArray(list)) {
      for (const item of list) out.push(item);
    } else if (list !== undefined && list !== null && list !== '') {
      out.push(list);
    }
  }
  return out;
}

function matchChoice(localChoices: unknown[], candidate: unknown): unknown | null {
  if (candidate === null || candidate === undefined) return null;
  if (typeof candidate === 'object') {
    if (localChoices.includes(candidate)) return candidate;
    const id = cardIdOf(candidate);
    if (id === undefined) return null;
    return localChoices.find((item) => cardIdOf(item) === id) ?? null;
  }
  const id = Number(candidate);
  if (!Number.isFinite(id) || id <= 0) return null;
  return localChoices.find((item) => cardIdOf(item) === id) ?? null;
}

/**
 * 把多份官方 help（窗口 onAiHelp、SelfSeatUi.CurStepHelpData）映射到当前窗口可选牌。
 * 返回第一个命中的对象；没有官方偏好时 hasOfficialPreference=false。
 */
export function mergeOfficialChoices(
  localChoices: unknown[],
  ...helps: unknown[]
): { choices: unknown[]; hasOfficialPreference: boolean } {
  const choices: unknown[] = [];
  for (const help of helps) {
    for (const candidate of helpCandidateList(help)) {
      const matched = matchChoice(localChoices, candidate);
      if (matched && !choices.includes(matched)) choices.push(matched);
    }
  }
  return { choices, hasOfficialPreference: choices.length > 0 };
}

/** 窗口自己的 aiHelpEffect/aiEffectCards 优先，其次 AiHelpEffect 匹配项。 */
export function preferWindowEffectChoices(win: unknown, localChoices: unknown[]): unknown[] {
  const record = asRecord(win);
  if (!record) return [];
  const effectCards = Array.isArray(record.aiEffectCards)
    ? (record.aiEffectCards as unknown[]).filter(Boolean)
    : [];
  const merged = mergeOfficialChoices(localChoices, { cardUis: effectCards }).choices;
  const effect = record.aiHelpEffect;
  for (const item of localChoices) {
    const uiEffect = asRecord(item)?.AiHelpEffect;
    if (uiEffect && (!effect || uiEffect === effect) && !merged.includes(item)) merged.push(item);
  }
  return merged;
}

/* -------------------------------------------------------------------------- */
/* 通用窗口                                                                    */
/* -------------------------------------------------------------------------- */

function clickGeneralUi(
  windowInstance: UnknownRecord,
  picked: unknown,
  schedule?: (callback: () => void, delay: number) => void,
  canAct?: () => boolean
): 'picked' | 'skipped' | 'missing' {
  if (windowInstance.destroyed || windowInstance.visible === false) return 'skipped';
  if (!picked) return 'missing';
  if (windowInstance.__xcAutoBotSelectedGeneralUi === picked
    && Date.now() - Number(windowInstance.__xcAutoBotSelectedAt || 0) < AUTO_BOT_GENERAL_RETRY_MS) {
    return 'skipped';
  }
  const card = asRecord(picked);
  if (!card || card.destroyed || card.IsOtherSeat || card.CloseGeneral || card.Card === null || card.CanSelect === false || card.visible === false) return 'missing';
  const nativeId = Number(asRecord(card.Card)?.CardId);
  const identityWindow = nativeId > 0 && typeof windowInstance.onCheckSkin === 'function';
  const cardClick = card?.onClickGeneralCard;
  const click = identityWindow && typeof windowInstance.onClickGeneralCard === 'function'
    ? () => (windowInstance.onClickGeneralCard as (event: unknown) => void)({ target: picked, currentTarget: windowInstance })
    : typeof cardClick === 'function'
    ? () => (cardClick as (this: unknown) => void).call(card)
    : typeof windowInstance.onClickGeneralCard === 'function'
      ? () => (windowInstance.onClickGeneralCard as (ui: unknown) => void)(picked)
      : null;
  if (!click) return 'missing';
  windowInstance.__xcAutoBotSelectedGeneralUi = picked;
  windowInstance.__xcAutoBotSelectedAt = Date.now();
  try {
    click();
    if (identityWindow && !windowInstance.destroyed && windowInstance.visible !== false
      && Number(windowInstance.selectGeneralID) !== nativeId) {
      delete windowInstance.__xcAutoBotSelectedGeneralUi;
      return 'missing';
    }
    schedule?.(() => {
      if (canAct && !canAct()) return;
      if (windowInstance.destroyed || windowInstance.visible === false) return;
      if (card.destroyed || card.visible === false || card.CanSelect === false || card.CloseGeneral || card.IsOtherSeat) return;
      if (nativeId > 0 && Number(asRecord(card.Card)?.CardId) !== nativeId) return;
      if (identityWindow && Number(windowInstance.selectGeneralID) !== nativeId) return;
      if (windowInstance.__xcAutoBotSelectedGeneralUi === picked && Array.isArray(windowInstance.generalUis)
        && windowInstance.generalUis.includes(picked)) {
        try {
          windowInstance.__xcAutoBotSelectedAt = Date.now();
          click();
        } catch {
          delete windowInstance.__xcAutoBotSelectedGeneralUi;
        }
      }
    }, AUTO_BOT_GENERAL_CONFIRM_MS);
    return 'picked';
  } catch {
    delete windowInstance.__xcAutoBotSelectedGeneralUi;
    return 'missing';
  }
}

export function clickFirstGeneral(
  windowInstance: UnknownRecord,
  schedule?: (callback: () => void, delay: number) => void,
  canAct?: () => boolean
): 'picked' | 'skipped' | 'missing' {
  if (windowInstance.destroyed || windowInstance.visible === false) return 'skipped';
  return clickGeneralUi(windowInstance, firstSelectableGeneral(windowInstance.generalUis), schedule, canAct);
}

/** 只从本局展示且未满百胜的武将里随机选；点选路径不会使用点将卡。 */
export function clickRandomIncompleteGeneral(
  windowInstance: UnknownRecord,
  completedIds: ReadonlySet<number> | null,
  schedule?: (callback: () => void, delay: number) => void,
  canAct?: () => boolean
): 'picked' | 'skipped' | 'missing' {
  if (!completedIds) return clickFirstGeneral(windowInstance, schedule, canAct);
  const list = Array.isArray(windowInstance.generalUis) ? windowInstance.generalUis : [];
  const candidates = list.filter((item) => {
    const card = asRecord(item);
    if (!card || card.CanSelect === false || card.visible === false || card.destroyed || card.IsOtherSeat || card.CloseGeneral || card.Card === null) return false;
    const info = asRecord(card.generalInfo) ?? asRecord(card.GeneralInfo) ?? asRecord(card.vo);
    const id = Number(asRecord(card.Card)?.CardId ?? info?.itemId ?? info?.ItemID ?? info?.generalId ?? info?.GeneralID
      ?? card.CardID ?? card.generalId ?? card.GeneralID);
    return Number.isSafeInteger(id) && id > 0 && !completedIds.has(id);
  });
  const cached = windowInstance.__xcAutoBotRandomGeneralUi;
  const picked = candidates.includes(cached) ? cached
    : candidates[Math.floor(Math.random() * candidates.length)] ?? firstSelectableGeneral(list);
  windowInstance.__xcAutoBotRandomGeneralUi = picked;
  return clickGeneralUi(windowInstance, picked, schedule, canAct);
}

/** 盖主速苦优先点指定武将；选将列表里找不到时退回第一张可选武将。 */
export function clickPreferredGeneral(
  windowInstance: UnknownRecord,
  generalId: number,
  schedule?: (callback: () => void, delay: number) => void,
  canAct?: () => boolean,
  requireTarget = false
): 'picked' | 'skipped' | 'missing' {
  if (windowInstance.destroyed || windowInstance.visible === false) return 'skipped';
  const list = Array.isArray(windowInstance.generalUis) ? windowInstance.generalUis : [];
  const picked = list.find((item) => {
    const record = asRecord(item);
    if (!record || record.CanSelect === false || record.visible === false || record.destroyed || record.IsOtherSeat || record.CloseGeneral || record.Card === null) return false;
    const info = asRecord(record.generalInfo) ?? asRecord(record.GeneralInfo) ?? asRecord(record.vo);
    const value = Number(asRecord(record.Card)?.CardId ?? info?.itemId ?? info?.ItemID ?? info?.generalId ?? info?.GeneralID
      ?? record.CardID ?? record.generalId ?? record.GeneralID);
    const name = String(info?.itemName ?? info?.ItemName ?? record.name ?? '').trim();
    return (Number.isFinite(value) && value === generalId) || (!requireTarget && name === '黄盖');
  });
  return clickGeneralUi(windowInstance, picked ?? (requireTarget ? null : firstSelectableGeneral(windowInstance.generalUis)), schedule, canAct);
}

function closeWindow(win: UnknownRecord): boolean {
  for (const method of ['laterClose', 'CloseWin', 'Close', 'close', 'onClose']) {
    const fn = win[method];
    if (typeof fn === 'function') {
      try { (fn as () => void).call(win); return true; } catch { /* ignore */ }
    }
  }
  return false;
}

function collectNamedOptions(root: unknown, prefix: string, bucket: unknown[]): void {
  const record = asRecord(root);
  if (!record) return;
  if (String(record.name || '').startsWith(prefix) && record.visible !== false && record.mouseEnabled !== false) {
    bucket.push(record);
  }
  const count = Number(record.numChildren || 0);
  for (let index = 0; index < count; index += 1) {
    if (typeof record.getChildAt === 'function') {
      const child = (record.getChildAt as (index: number) => unknown)(index);
      collectNamedOptions(child, prefix, bucket);
    }
  }
}

/** 通博共用七星换牌窗：原生取消会提交放弃操作；不能只关闭窗口。 */
export function handleTongBoWindow(locator: LayaObjectLocator): boolean {
  const win = locator.window('QiXingWindow') ?? locator.findWindows('QiXingWindow')[0];
  if (!win || win.destroyed || win.visible === false) return false;
  const skill = asRecord(win.skill);
  if (skill?.Name !== '通博') return false;
  // 他人操作时也会展示同一个窗口，必须明确属于本人才能提交。
  if (asRecord(win.seat)?.IsSelf !== true) return true;
  const cancel = asRecord(win.cancelBtn);
  if (!cancel || cancel.visible === false || cancel.destroyed
    || cancel.enabled === false || cancel._enabled === false || cancel.mouseEnabled === false) return true;
  if (typeof win.onBtnClick === 'function') {
    try {
      (win.onBtnClick as (event: unknown) => void)({ type: 'click', target: cancel, currentTarget: cancel });
    } catch {
      // 下一拍重试，保持窗口占用，不操作底层牌桌。
    }
  }
  return true;
}

/** 化身必须先选武将、再选技能；界左慈的重置窗口则跳过，保留已有化身。 */
export function handleHuaShenWindows(locator: LayaObjectLocator): boolean {
  for (const name of ['HuaShenCardWindow', 'HuaShenChangeWindow']) {
    const win = locator.window(name) ?? locator.findWindows(name)[0];
    if (!win || win.destroyed || win.visible === false || win.isOnlyShow) continue;
    const selfSeat = asRecord(typeof locator.gameContext === 'function'
      ? locator.gameContext()?.SelfSeat
      : null);
    if (!selfSeat || Number(win.seatID) !== Number(selfSeat.Index)) return true;
    try {
      if (name === 'HuaShenChangeWindow') {
        const cancel = asRecord(win.cancelBtn);
        if (cancel && cancel.visible !== false && cancel.enabled !== false && cancel._enabled !== false
          && typeof win.cancelHandler === 'function') (win.cancelHandler as () => void)();
        return true;
      }
      const buttons = Array.isArray(win.skillBtns) ? win.skillBtns : [];
      const button = buttons.map(asRecord).find((item) => item && !item.destroyed
        && item.visible !== false && item.enabled !== false && item._enabled !== false);
      if (button && typeof win.onSkillClick === 'function') {
        (win.onSkillClick as (event: unknown) => void)({ type: 'click', target: button, currentTarget: button });
        return true;
      }
      const generals = Array.isArray(win.generalList) ? win.generalList : [];
      const general = generals.map(asRecord).find((item) => {
        const skills = asRecord(item?.Card)?.Skills;
        return item && !item.destroyed && item.visible !== false && item.mouseEnabled !== false
          && Array.isArray(skills) && skills.some((skill) => skill && !skill.IsJueXingSkill
            && !skill.IsXianDingSkill && !skill.IsYINNISkill && skill.IsZhuGong === 0);
      });
      if (general && typeof win.onCardClick === 'function') {
        (win.onCardClick as (event: unknown) => void)({ type: 'click', target: general, currentTarget: general });
      }
    } catch { /* 等待窗口就绪后重试，不操作底层牌桌。 */ }
    return true;
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* 五谷                                                                        */
/* -------------------------------------------------------------------------- */

/** 五谷可点牌：优先 showCardUIs，过滤已移除和遮罩；兼容其它牌列表。 */
function wuGuCards(win: UnknownRecord): unknown[] {
  const lists = [
    win.showCardUIs, win.cardUis, win.normalCardUis, win._myShowCardUIs,
    win.itemUis, win.cardList, win.ItemList
  ];
  for (const list of lists) {
    if (!Array.isArray(list) || !list.length) continue;
    return list.filter((item) => {
      const record = asRecord(item);
      if (!record || !isRecordVisible(record)) return false;
      if (Number(record.maskAlpha ?? 0) > 0) return false;
      try {
        return typeof win.IsCardRemoved !== 'function'
          || !(win.IsCardRemoved as (card: unknown) => unknown)(record.Card);
      } catch {
        return true;
      }
    });
  }
  return [];
}

function visibleWuGuWindows(locator: LayaObjectLocator): UnknownRecord[] {
  const result: UnknownRecord[] = [];
  const named = locator.window('WuGuFengDengWindow') ?? locator.findWindows('WuGuFengDengWindow')[0];
  if (named && !named.destroyed && named.visible !== false) result.push(named);
  if (typeof locator.layer !== 'function') return result;
  const layer = locator.layer('WindowLayer');
  const count = Number(layer?.numChildren) || 0;
  for (let index = 0; index < count; index += 1) {
    const candidate = asRecord(typeof layer?.getChildAt === 'function'
      ? (layer.getChildAt as (index: number) => unknown)(index)
      : null);
    if (!candidate || candidate.destroyed || candidate.visible === false || result.includes(candidate)) continue;
    if (typeof candidate.OnSelectNormalCardUi !== 'function') continue;
    const hasCards = ['cardUis', 'normalCardUis', 'showCardUIs', '_myShowCardUIs']
      .some((key) => Array.isArray(candidate[key]));
    if (hasCards) result.push(candidate);
  }
  return result;
}

/** 只有确认轮到本人拿牌才允许提交；他人回合或归属不明时返回 false。 */
function isSelfWuGuTurn(locator: LayaObjectLocator, win: UnknownRecord): boolean {
  const selfSeat = asRecord(typeof locator.gameContext === 'function'
    ? locator.gameContext()?.SelfSeat
    : null);
  const selfId = Number(selfSeat?.Index ?? selfSeat?.SeatID ?? NaN);
  let mushroomAllowed = false;
  if (typeof win.canSelectMushroom === 'function') {
    try {
      mushroomAllowed = (win.canSelectMushroom as () => unknown)() === true;
      if (!mushroomAllowed) return false;
    } catch {
      return false;
    }
  }
  const currentSeat = asRecord(win.currentSeat) ?? asRecord(win._myCurrentSeat) ?? asRecord(win.CurrentSeat);
  if (currentSeat) {
    if (currentSeat.IsSelf === true) return true;
    const currentId = Number(currentSeat.Index ?? currentSeat.SeatID ?? currentSeat.seatID ?? NaN);
    return Number.isFinite(selfId) && currentId === selfId;
  }
  const seat = asRecord(win.seat);
  if (seat) {
    if (seat.IsSelf === true) return true;
    if (seat.IsSelf === false) return false;
    const seatId = Number(seat.Index ?? seat.SeatID ?? seat.seatID ?? NaN);
    if (Number.isFinite(selfId) && Number.isFinite(seatId)) return seatId === selfId;
  }
  return mushroomAllowed;
}

/** 五谷选中牌后由 OnSelectNormalCardUi 直接提交；明确是他人回合时不点击。 */
export function handleWuGuWindow(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
  onEvaluate?: WindowEvaluate
): boolean {
  const scene = gameSceneOf(locator, globalObject);
  const self = selfSeatUiOf(locator, globalObject);
  for (const win of visibleWuGuWindows(locator)) {
    ensureHelpHook(win, WUGU_HELP_KEY, onEvaluate);
    if (!isSelfWuGuTurn(locator, win)) return true;
    // 部分变体剩最后一张时由 startSelect 自动提交，脚本不重复点击。
    if (win.theLastCard || win.lastCard) return true;
    const cards = wuGuCards(win);
    if (!cards.length) return true;
    const now = Date.now();
    const state = stateOf(win, now);
    const effectChoices = preferWindowEffectChoices(win, cards);
    const official = mergeOfficialChoices(
      cards,
      win[WUGU_HELP_KEY],
      self?.CurStepHelpData ?? self?.curStepHelpData
    );
    let card = effectChoices[0] ?? official.choices[0];
    if (!card) {
      // 官方推荐还没到：请求一次并等到 2.5s；超时选第一张。
      if (now - state.firstSeenAt < AUTO_BOT_WINDOW_OFFICIAL_WAIT_MS
        && canRequestOfficialAi(locator, globalObject)) {
        if (!state.helpRequestedAt) {
          state.helpRequestedAt = now;
          requestOfficialHelp(scene);
        }
        return true;
      }
      card = cards[0];
    }
    if (!card || typeof win.OnSelectNormalCardUi !== 'function') return true;
    const removedCount = Number(win.removedCount ?? win.RemovedCount ?? win.removeCount ?? 0);
    const previous = wuGuSelection.get(win);
    if (previous?.card === card && previous.removedCount === removedCount) return true;
    try {
      (win.OnSelectNormalCardUi as (card: unknown) => void)(card);
      wuGuSelection.set(win, { card: card as object, removedCount });
    } catch {
      // 窗口尚未就绪，后续轮询或事件再尝试。
    }
    return true;
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* 选牌                                                                        */
/* -------------------------------------------------------------------------- */

function modeFlagsOf(
  locator: LayaObjectLocator,
  scene: UnknownRecord | null
): { identityMode: boolean; countryWarMode: boolean } {
  const context = typeof locator.gameContext === 'function' ? locator.gameContext() : null;
  let modeType = 0;
  try {
    const mode = typeof context?.GetModeVO === 'function'
      ? asRecord((context.GetModeVO as () => unknown)())
      : null;
    modeType = Number(mode?.ModeType ?? (context?.GetModeType as (() => unknown) | undefined)?.call(context)) || 0;
  } catch {
    // 用大厅文案兜底。
  }
  const label = String(asRecord(asRecord(scene?.topMenu)?.areaServerLabel)?.text ?? '');
  return {
    identityMode: modeType === 74 || (/身份|军争/.test(label) && !/国战/.test(label)),
    countryWarMode: /国战/.test(label)
  };
}

/** 已选牌数组在包体/测试里可能叫 selectCardUis 或 selectedCardUis，两者都认。 */
function selectedUiList(win: UnknownRecord): unknown[] {
  const lists = [win.selectCardUis, win.selectedCardUis];
  const result: unknown[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) if (item && !result.includes(item)) result.push(item);
  }
  return result;
}

function selectCardCandidates(win: UnknownRecord): unknown[] {
  const selected = selectedUiList(win);
  const lists = [win.equipCardUis, win.handCardUis, win.judgeCardUis, win.regionCardUis];
  const result: unknown[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const record = asRecord(item);
      if (!record || !isRecordVisible(record) || selected.includes(record)) continue;
      if (record.CanBeSelected !== true) continue;
      result.push(record);
    }
  }
  return result;
}

function submitSelectCard(win: UnknownRecord, card: unknown, needed: number, selectedCount: number): boolean {
  const key = `${cardIdOf(card) ?? uiId(card)}:${selectedCount}`;
  const previous = selectCardSubmissions.get(win);
  if (previous?.key === key && Date.now() - previous.at < 700) return true;
  if (typeof win.onTouchCard === 'function') {
    try {
      (win.onTouchCard as (event: unknown) => void)({ target: card });
    } catch {
      return false;
    }
  } else {
    const record = asRecord(card);
    if (record && typeof record.CardUI_Click === 'function') {
      try { (record.CardUI_Click as (value: unknown) => void)(null); } catch { return false; }
    } else {
      return false;
    }
  }
  selectCardSubmissions.set(win, { key, at: Date.now() });
  return true;
}

/** 他人牌选择窗口必须通过原生选牌事件提交；旋风没有额外的确定按钮。 */
export function handleSelectCardWindow(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
  onEvaluate?: WindowEvaluate
): boolean {
  const win = locator.window('SelectCardWindow') ?? locator.findWindows('SelectCardWindow')[0];
  if (!win || win.destroyed || win.visible === false) return false;
  const scene = gameSceneOf(locator, globalObject);
  const self = selfSeatUiOf(locator, globalObject);
  ensureHelpHook(win, SELECT_CARD_HELP_KEY, onEvaluate);
  const context = typeof locator.gameContext === 'function' ? locator.gameContext() : null;
  const selfSeat = asRecord(context?.SelfSeat);
  const skill = asRecord(win.Skill);
  const owner = asRecord(skill?.Seat);
  if (owner && selfSeat && Number(owner.Index) !== Number(selfSeat.Index)) return true;
  const targetSeat = asRecord(win.TargetSeat);
  const flags = modeFlagsOf(locator, scene);
  const relation = relationFromContext({
    context,
    selfSeat,
    targetSeat,
    identityMode: flags.identityMode,
    countryWarMode: flags.countryWarMode
  });
  const selected = selectedUiList(win);
  const needed = Number(skill?.SelectCardCountWhenResponse) || 1;
  if (selected.length >= needed) {
    // 选满后必须走原生确定：部分单张选牌技能不会在选第一张时自动提交，
    // 只等窗口自己关闭会让读条走完也不出结果。
    const confirm = asRecord(win.confirm_btn);
    if (confirm && confirm.visible !== false && confirm.enabled === true
      && typeof win.confirmClick === 'function') {
      try { (win.confirmClick as (event: unknown) => void)({ type: 'click', target: confirm, currentTarget: confirm }); } catch { /* 下一拍重试。 */ }
    }
    return true;
  }
  const candidates = selectCardCandidates(win);
  if (!candidates.length) {
    // 没有可点牌时请求一次官方推荐；窗口自己的 aiEffectCards 可能随后更新。
    const now = Date.now();
    const state = stateOf(win, now);
    if (now - state.firstSeenAt < AUTO_BOT_WINDOW_OFFICIAL_WAIT_MS && canRequestOfficialAi(locator, globalObject)) {
      if (!state.helpRequestedAt) {
        state.helpRequestedAt = now;
        requestOfficialHelp(scene);
      }
    }
    return true;
  }
  const now = Date.now();
  const state = stateOf(win, now);
  const effectChoices = preferWindowEffectChoices(win, candidates);
  const official = mergeOfficialChoices(
    candidates,
    win[SELECT_CARD_HELP_KEY],
    self?.CurStepHelpData ?? self?.curStepHelpData
  );
  const isWhirlwind = String(skill?.Name ?? '') === '旋风';
  let card = effectChoices[0] ?? official.choices[0];
  if (!card) {
    if (now - state.firstSeenAt < AUTO_BOT_WINDOW_OFFICIAL_WAIT_MS && canRequestOfficialAi(locator, globalObject)) {
      if (!state.helpRequestedAt) {
        state.helpRequestedAt = now;
        requestOfficialHelp(scene);
      }
      return true;
    }
    // 旋风只为明确的敌方选牌；其它技能超时后选第一张可点牌。
    if (isWhirlwind && relation !== 'enemy') return true;
    card = candidates[0];
  }
  if (!card) return true;
  return submitSelectCard(win, card, needed, selected.length);
}

/* -------------------------------------------------------------------------- */
/* 多选 / 晋岚                                                                 */
/* -------------------------------------------------------------------------- */

function currentHelp(locator: LayaObjectLocator, globalObject: LayaRuntimeWindow) {
  const self = selfSeatUiOf(locator, globalObject);
  return self ? readHelpRequest(self, false) : null;
}

/**
 * 虚待给技能等多选窗：替本人选够最小数量后点原生确认。
 *
 * 官方 optionIndex 只在对应选项尚未选中时点一次，点完立即按窗口真实选中列表继续
 * 补选或确认；不能把选中数量变化当成新推荐，否则同一个选项会被反复点开、关掉，
 * 窗口一直等到读条结束也不提交。
 */
export function handleMultipleChoiceWindow(
  locator: LayaObjectLocator,
  globalObject?: LayaRuntimeWindow
): boolean {
  const win = locator.window('MultipleChoiceWindow') ?? locator.findWindows('MultipleChoiceWindow')[0];
  if (!win || win.destroyed || win.visible === false) return false;
  if (asRecord(win.seat)?.IsSelf !== true) return false;
  const data = win.btnDatas;
  if (!Array.isArray(data) || typeof win.confirmBtmClick !== 'function') return true;

  const list = Array.isArray(win.btnList) ? win.btnList as unknown[] : [];
  let selected = Array.isArray(win.selectBtnList) ? win.selectBtnList : [];
  const submitted = confirmedMultipleChoices.get(win);
  if (submitted?.data === data && submitted.selected === selected) return true;
  const choices = list.map(asRecord)
    .filter((button): button is UnknownRecord => !!button && button.destroyed !== true
      && isRecordVisible(button) && isEnabled(button) && typeof button.onClick === 'function');
  if (!choices.length) return true;

  // 官方推荐选项优先。只在尚未选中时点一次，点完重新读取原生选中列表，
  // 本拍就继续补足数量或提交，避免下一拍把同一个选项再点回去。
  let clickedThisTick: unknown = null;
  const help = globalObject ? currentHelp(locator, globalObject) : null;
  if (help?.optionIndex !== undefined) {
    const option = asRecord(list[help.optionIndex]);
    if (option && !selected.includes(option) && isRecordVisible(option) && isEnabled(option)
      && typeof option.onClick === 'function') {
      try {
        (option.onClick as () => void).call(option);
        clickedThisTick = option;
      } catch { /* 下一拍重试。 */ }
      selected = Array.isArray(win.selectBtnList) ? win.selectBtnList : selected;
    }
  }

  const maxSelect = Math.floor(Number(win.maxSelectNum) || choices.length);
  const preselected = Math.floor(Number(win.selectPreNum) || 1);
  const count = Math.max(1, Math.min(choices.length, maxSelect, win.canSelectAll ? choices.length : preselected));
  if (selected.length < count) {
    const next = choices.find((button) => button !== clickedThisTick && !selected.includes(button));
    if (next) {
      try { (next.onClick as () => void).call(next); } catch { /* 下一拍重试。 */ }
    }
    return true;
  }
  const confirm = asRecord(win.confirm_btn);
  if (confirm && confirm.visible !== false && (confirm.enabled ?? confirm._enabled) === true) {
    try {
      (win.confirmBtmClick as () => void).call(win);
      confirmedMultipleChoices.set(win, { data, selected });
    } catch { /* 下一拍重试。 */ }
  }
  return true;
}

/**
 * 观星窗口：牌堆顺序已经由游戏排好，本人直接点原生确定即可。
 * 只在所有顶牌都有有效牌面时提交，和参考一致，避免在牌面还没铺开时瞎点。
 */
export function handleGuanXingWindow(locator: LayaObjectLocator): boolean {
  const win = locator.window('GuanXingWindow') ?? locator.findWindows('GuanXingWindow')[0];
  if (!win || win.destroyed || win.visible === false) return false;
  if (!win.parent || win.loading === true || win.isShowWait === true
    || win.closeing === true || win.curMoveCard) return true;
  if (win.isSelf !== true || asRecord(win.seat)?.IsSelf !== true) return true;
  const cards = Array.isArray(win.topCardUIs) ? win.topCardUIs : [];
  const ready = cards.length > 0 && cards.every(
    (card) => Number(asRecord(asRecord(card)?.Card)?.CardId) > 0
  );
  if (ready && typeof win.OnButtonOk === 'function') {
    try { (win.OnButtonOk as () => void).call(win); } catch { /* 下一拍重试。 */ }
  }
  return true;
}

/** 金兰窗口出现时优先官方 optionIndex，其次标题匹配，最后选第一项并确认。 */
export function handleJinLanWindow(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow
): boolean {
  const win = locator.window('JinLan2025Window') ?? locator.findWindows('JinLan2025Window')[0];
  if (!win || win.destroyed || win.visible === false || win.isPlayingSelectClose) return false;
  const options: unknown[] = [];
  collectNamedOptions(win.contentSprite ?? win, 'JinLan2025Option_', options);
  // 参考 Zf 在没有选项时返回 null，让 deal 继续处理其它步骤。
  if (!options.length) return false;
  const help = currentHelp(locator, globalObject);
  const helpData = asRecord(help?.data);
  const titles = [helpData?.optionTitle, helpData?.title, helpData?.optionName]
    .filter(Boolean)
    .map(String);
  let option = help?.optionIndex !== undefined ? options[help.optionIndex] : undefined;
  if (!option) {
    option = options.find((item) => titles.some((title) => String(asRecord(item)?.name || '').endsWith(`_${title}`)));
  }
  option ??= options[0];
  if (!option || win.__xcAutoBotJinLanChosenOption === option) return true;
  const record = asRecord(option);
  const handler = win.onOptionMouseDown;
  let clicked = false;
  if (typeof handler === 'function') {
    try {
      (handler as (event: unknown, option: unknown) => void).call(win, null, option);
      clicked = true;
    } catch {
      // 回退到节点的原生事件。
    }
  }
  if (!clicked && record && typeof record.event === 'function') {
    try {
      (record.event as (type: string, data: unknown) => void)('mousedown', option);
      clicked = true;
    } catch {
      // 回退到通用点击。
    }
  }
  if (!clicked) clicked = clickLayaNode(option, globalObject);
  // 参考 ZI：只有窗口开始关闭/隐藏时才记下已选，否则下一拍允许重试。
  if (clicked && (win.isPlayingSelectClose === true || win.destroyed || win.visible === false)) {
    win.__xcAutoBotJinLanChosenOption = option;
  }
  // 窗口存在时占用本拍；点击失败也只等下一拍重试，不能继续操作底层牌桌。
  return true;
}

/* -------------------------------------------------------------------------- */
/* 入口                                                                        */
/* -------------------------------------------------------------------------- */

/** 局内弹窗占用一拍，避免同时操作底层牌桌。 */
export function handlePlayWindows(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
  onEvaluate?: WindowEvaluate
): boolean {
  if (handleTongBoWindow(locator)) return true;
  if (handleHuaShenWindows(locator)) return true;
  if (handleGuanXingWindow(locator)) return true;
  // 金兰窗口在参考 deal 里每拍检查；放在对局窗口入口可以避免多等 1 秒。
  if (handleJinLanWindow(locator, globalObject)) return true;
  if (handleMultipleChoiceWindow(locator, globalObject)) return true;
  if (handleSelectCardWindow(locator, globalObject, onEvaluate)) return true;
  return handleWuGuWindow(locator, globalObject, onEvaluate);
}

/** 关掉结算一类会挡住托管的窗口。 */
export function handleResultWindows(locator: LayaObjectLocator): boolean {
  let acted = false;
  for (const name of CLOSE_WINDOW_NAMES) {
    const win = locator.window(name) ?? locator.findWindows(name)[0];
    if (!win || win.destroyed || win.visible === false) continue;
    if (closeWindow(win)) acted = true;
  }
  return acted;
}

/** 处理山河图 1v1 的对话和确认窗。 */
export function handleRogue1v1Windows(locator: LayaObjectLocator, globalObject: LayaRuntimeWindow): boolean {
  let acted = false;
  const say = locator.window('SayRogueLike1V1Window') ?? locator.findWindows('SayRogueLike1V1Window')[0];
  if (say && !say.destroyed && say.visible !== false) {
    const btn = asRecord(say.sureBtn) ?? asRecord(say.btnSure) ?? asRecord(say.btnOK);
    if (btn && clickLayaNode(btn, globalObject)) acted = true;
    else if (closeWindow(say)) acted = true;
  }
  const shop = locator.window('RogueLike1v1GameShopWindow') ?? locator.findWindows('RogueLike1v1GameShopWindow')[0];
  if (shop && !shop.destroyed && shop.visible !== false) {
    const items = shop.itemUis ?? shop.goodsList ?? shop.cardUis;
    if (clickFirstChild(items, globalObject)) acted = true;
    const buy = asRecord(shop.buyBtn) ?? asRecord(shop.sureBtn) ?? asRecord(shop.btnOK);
    if (buy && clickLayaNode(buy, globalObject)) acted = true;
  }
  return acted;
}

function clickFirstChild(items: unknown, globalObject: LayaRuntimeWindow): boolean {
  if (!Array.isArray(items)) return false;
  for (const item of items) {
    if (clickLayaNode(item, globalObject)) return true;
  }
  return false;
}

/** 托管过程中顺手处理结算和山河图窗口；金兰已在出牌窗口入口处理。 */
export function handleExtraBotWindows(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
  kind: number
): boolean {
  let acted = handleResultWindows(locator);
  if (kind === 11 && handleRogue1v1Windows(locator, globalObject)) acted = true;
  return acted;
}

/** 找出当前打开的选将窗口。 */
export function findGeneralWindows(locator: LayaObjectLocator): UnknownRecord[] {
  const found: UnknownRecord[] = [];
  const seen = new Set<UnknownRecord>();
  const add = (item: UnknownRecord | null) => {
    if (!item || seen.has(item)) return;
    seen.add(item);
    found.push(item);
  };
  for (const name of GENERAL_WINDOW_NAMES) {
    add(locator.window(name));
    locator.findWindows(name).forEach((item) => add(item));
  }
  return found;
}
