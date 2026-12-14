/**
 * 对局中所有无懈可击询问自动点取消，自己和其他角色打出的锦囊都算。
 * 不限定山河图，普通对局同样生效。
 */

import type { XiaochaoConfigStore } from '../../config/config-store.ts';
import { WUXIE_SPELL_ID } from '../../const/wuxie-cancel.ts';
import {
  createLayaObjectLocator,
  type LayaObjectLocator,
  type LayaRuntimeWindow
} from '../../adapters/laya-object-locator.ts';
import { locateGameScene } from '../seat-display/game-scene-locator.ts';
import { createMethodPatcher } from '../../runtime/method-patch.ts';
import { everyInterval } from '../../runtime/shared-ticker.ts';
import type { GameEventBus } from '../../runtime/game-event-bus.ts';
import { PLAY_ASSIST_CANCEL_WUXIE_KEY } from './play-assist-settings.ts';
import { isTrusteeOnlyMode } from '../auto-bot/auto-bot-mode.ts';
import { readButtonBar, readCardContainer, readSelectContext, readSpellSelector } from '../auto-bot/auto-bot-ui.ts';

type UnknownRecord = Record<string, unknown>;

/** 选择弹窗里取消按钮的 sendData 是 255；没有回包回调的 0 也算取消。 */
const CANCEL_BUTTON_SEND_DATA = 255;
const EMPTY_BUTTON_SEND_DATA = 0;
/** 操作栏取消按钮名。 */
const CANCEL_BUTTON_NAME = 'btnCancel';
/** 操作栏可能晚于开局协议挂到座位上，按这些间隔补绑，单位毫秒。 */
const BIND_RETRY_DELAYS_MS = [100, 300, 600, 1200, 2500] as const;
/** 没有游戏事件总线时的兜底检查间隔，单位毫秒。 */
const FALLBACK_CHECK_INTERVAL_MS = 250;
/** 同一次询问只提交一次；-1 表示没有提交过。 */
const UNSET_REVISION = -1;

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' ? value as UnknownRecord : null;
}

function skillId(value: unknown): number {
  const record = asRecord(value);
  return Number(record?.ID ?? record?.SkillId ?? record?.skillId ?? 0);
}

function canClick(button: UnknownRecord | null): button is UnknownRecord {
  const enabled = button?.enabled ?? button?._enabled;
  return !!button && !button.destroyed && button.visible !== false && !button.disabled
    && (enabled === true || enabled === 1);
}

function ignoreButton(bar: UnknownRecord | null): UnknownRecord | null {
  if (!bar || bar.destroyed || bar.visible === false) return null;
  const buttons = Array.isArray(bar.btns) ? bar.btns : [];
  return [bar.btnIgnoreWuxie, ...buttons].map(asRecord).find(button =>
    canClick(button) && button.visible === true && (button === bar.btnIgnoreWuxie || button.name === 'btnIgnoreWuxie')) ?? null;
}

/** 当前是否在询问无懈可击；任何模式都认。 */
export function isWuxiePrompt(scene: unknown): boolean {
  const game = asRecord(scene);
  if (!game) return false;
  const self = asRecord(game.SelfSeatUi) ?? asRecord(game.selfSeatUi);
  const context = readSelectContext(self);
  const selector = readSpellSelector(self);
  return Number(context?.SpecifySkillId) === WUXIE_SPELL_ID
    || skillId(context?.Skill) === WUXIE_SPELL_ID
    || (!!selector?.visible && skillId(selector.spell) === WUXIE_SPELL_ID)
    || !!ignoreButton(readButtonBar(self));
}

/** 优先点选项弹窗的取消；没有弹窗时点操作栏的取消。 */
export function cancelWuxiePrompt(scene: unknown): boolean {
  if (!isWuxiePrompt(scene)) return false;
  const game = asRecord(scene)!;
  const self = asRecord(game.SelfSeatUi) ?? asRecord(game.selfSeatUi);
  const selector = readSpellSelector(self);
  if (selector?.visible) {
    if (skillId(selector.spell) && skillId(selector.spell) !== WUXIE_SPELL_ID) return false;
    const buttons = Array.isArray(selector.btnList) ? selector.btnList : [];
    const cancel = buttons.map(asRecord).find((button) => {
      if (!canClick(button)) return false;
      const data = asRecord(button.data) ?? asRecord(button.Data);
      const sendData = Number(data?.sendData);
      return button.name === CANCEL_BUTTON_NAME || sendData === CANCEL_BUTTON_SEND_DATA
        || (sendData === EMPTY_BUTTON_SEND_DATA && !data?.callBack);
    });
    if (cancel && typeof selector.btnClick === 'function') {
      selector.btnClick(cancel);
      return true;
    }
  }
  const bar = readButtonBar(self);
  if (!bar || bar.destroyed || bar.visible === false) return false;
  const buttons = Array.isArray(bar.btns) ? bar.btns : [];
  const cancel = buttons.map(asRecord).find(
    (button) => button?.name === CANCEL_BUTTON_NAME && canClick(button)
  ) ?? ignoreButton(bar);
  if (!cancel) return false;
  if (typeof bar.Button_Click === 'function') bar.Button_Click(cancel);
  else if (typeof cancel.onClick === 'function') cancel.onClick();
  else return false;
  return true;
}

export function installCancelWuxieController(
  configStore: XiaochaoConfigStore,
  options: { globalObject?: LayaRuntimeWindow; locator?: LayaObjectLocator; gameEvents?: GameEventBus } = {}
): () => void {
  const globalObject = options.globalObject ?? (window as LayaRuntimeWindow);
  const locator = options.locator ?? createLayaObjectLocator(globalObject);
  let patcher = createMethodPatcher();
  let currentSelf: UnknownRecord | null = null;
  let currentBar: UnknownRecord | null = null;
  let currentSelector: UnknownRecord | null = null;
  let currentContainer: UnknownRecord | null = null;
  let uiBound = false;
  let barRevision = 0;
  let selectorRevision = 0;
  let submittedBar = UNSET_REVISION;
  let submittedSelector = UNSET_REVISION;
  let pending: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  let stopPolling: (() => void) | null = null;
  const bindRetryTimers: number[] = [];
  function clearBindRetries(): void {
    bindRetryTimers.forEach((timer) => globalObject.clearTimeout(timer));
    bindRetryTimers.length = 0;
  }
  function scheduleBindRetries(): void {
    clearBindRetries();
    // 操作栏可能晚于开局/卡表事件才挂到座位上，补几次绑定。
    for (const delay of BIND_RETRY_DELAYS_MS) {
      bindRetryTimers.push(globalObject.setTimeout(() => {
        if (!disposed) bindUi();
      }, delay) as unknown as number);
    }
  }
  const unsubscribe = options.gameEvents?.subscribe((event) => {
    if (event.type === 'card-list-ready' || event.type === 'game-started' || event.type === 'game-reconnected') {
      bindUi();
      scheduleBindRetries();
      scheduleCheck();
    } else if (event.type === 'game-ended' && event.settled !== false) {
      clearBindRetries();
      patcher.restoreAll();
      uiBound = false;
    }
  });
  const unsubscribeConfig = configStore.subscribe(PLAY_ASSIST_CANCEL_WUXIE_KEY, () => {
    bindUi();
    scheduleCheck();
  });

  function currentGame(): UnknownRecord | null {
    const direct = asRecord(locator.gameScene());
    if (asRecord(direct?.SelfSeatUi) || asRecord(direct?.selfSeatUi)) return direct;
    return asRecord(locateGameScene(globalObject));
  }

  function check(): void {
    if (configStore.get(PLAY_ASSIST_CANCEL_WUXIE_KEY) !== true || isTrusteeOnlyMode(configStore)) {
      submittedBar = submittedSelector = UNSET_REVISION;
      return;
    }
    const scene = currentGame();
    if (!isWuxiePrompt(scene)) {
      // 询问已经关掉；操作栏在出牌阶段可能一直开着，下一次询问不会再走 Show，必须在这里放行。
      submittedBar = submittedSelector = UNSET_REVISION;
      return;
    }
    const self = asRecord(scene?.SelfSeatUi) ?? asRecord(scene?.selfSeatUi);
    const selector = readSpellSelector(self);
    if (selector?.visible && submittedSelector === selectorRevision) return;
    if (!selector?.visible && submittedBar === barRevision) return;
    try {
      const selectorVisible = !!selector?.visible;
      if (!cancelWuxiePrompt(scene)) return;
      if (selectorVisible) submittedSelector = selectorRevision;
      else submittedBar = barRevision;
    } catch (error) {
      console.warn('[出牌辅助] 自动取消无懈失败:', error);
    }
  }

  function scheduleCheck(): void {
    if (disposed || pending !== null) return;
    pending = setTimeout(() => {
      pending = null;
      if (!disposed) check();
    }, 0);
  }

  function bindUi(): void {
    const scene = currentGame();
    const self = asRecord(scene?.SelfSeatUi) ?? asRecord(scene?.selfSeatUi);
    const bar = readButtonBar(self);
    const selector = readSpellSelector(self);
    const container = readCardContainer(self);
    if (uiBound && self === currentSelf && bar === currentBar
      && selector === currentSelector && container === currentContainer) return;
    patcher.restoreAll();
    patcher = createMethodPatcher();
    currentSelf = self;
    currentBar = bar;
    currentSelector = selector;
    currentContainer = container;
    uiBound = !!self;
    barRevision = selectorRevision = 0;
    submittedBar = submittedSelector = UNSET_REVISION;
    if (!uiBound || !self) return;
    // 客户端在创建询问前调用此方法。沿用原生 Cancel 回包并返回已处理，
    // 避免先显示确认/取消和倒计时，再模拟点击。
    patcher.wrap(self, 'checkActivateSpellCanIgnore', (original) => function (this: UnknownRecord, ...args: unknown[]) {
      if (configStore.get(PLAY_ASSIST_CANCEL_WUXIE_KEY) === true
        && !isTrusteeOnlyMode(configStore)
        && skillId(args[0]) === WUXIE_SPELL_ID && this.seat
        && typeof this.Cancel === 'function') {
        if (typeof this.HideCountdownTimer === 'function') this.HideCountdownTimer();
        this.Cancel();
        return true;
      }
      return original.apply(this, args);
    });
    const wrap = (target: UnknownRecord | null, method: string, after: () => void) => {
      if (!target) return;
      patcher.wrap(target, method, (original) => function (this: unknown, ...args: unknown[]) {
        const result = original.apply(this, args);
        after();
        scheduleCheck();
        return result;
      });
    };
    wrap(bar, 'Show', () => { barRevision += 1; });
    wrap(bar, 'Update', () => undefined);
    wrap(selector, 'Show', () => { selectorRevision += 1; });
    wrap(selector, 'UpdateBtnState', () => undefined);
    wrap(self, 'StartSelectSkillItem', () => undefined);
    wrap(self, 'ApplyActivateSpell', () => { barRevision += 1; });
    wrap(self, 'EndSelector', () => {
      submittedBar = submittedSelector = UNSET_REVISION;
    });
    scheduleCheck();
  }

  // 取消无懈是事件驱动：进局挂 UI 补丁，后续由 Show/Update 补丁触发 check，不轮询。
  if (options.gameEvents) {
    if (locateGameScene(globalObject) || locator.gameScene()) bindUi();
  } else {
    stopPolling = everyInterval('出牌辅助取消无懈', FALLBACK_CHECK_INTERVAL_MS, () => {
      if (disposed) return;
      bindUi();
      check();
    }, {}, globalObject);
  }
  return () => {
    disposed = true;
    unsubscribe?.();
    unsubscribeConfig();
    stopPolling?.();
    clearBindRetries();
    if (pending !== null) clearTimeout(pending);
    patcher.restoreAll();
  };
}
