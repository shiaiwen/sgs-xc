/**
 * 自动挂机对局出牌：按参考 xiaochao 1.7.07 的 deal 顺序逐拍执行。
 *
 * 先处理颜色选项、虚拟牌、单牌确认和速苦取消，再看官方 CurStepHelpData；
 * 官方推荐可用时只执行一个步骤，1 秒无推进才转本地兜底，本地 3 秒仍未推进由看门狗请求托管。
 */
import type { LayaObjectLocator, LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import { locateGameScene } from '../seat-display/game-scene-locator.ts';
import {
  AUTO_BOT_HUANGGAI_BURN_INTERVAL_MS,
  AUTO_BOT_HUANGGAI_PASS_BUTTON_ORDER,
  AUTO_BOT_HUANGGAI_SLOW_WAIT_SECONDS,
  AUTO_BOT_KUROU_SKILL_ID,
  AUTO_BOT_LOCAL_BEFORE_TRUSTEE_MS,
  AUTO_BOT_LOCAL_FALLBACK_INTERVAL_MS,
  AUTO_BOT_MODE_FLAG_HUANG_GAI,
  AUTO_BOT_MODE_FLAG_NORMAL,
  AUTO_BOT_OFFICIAL_ACTION_WAIT_MS,
  AUTO_BOT_OFFICIAL_FIRST_WAIT_MS,
  AUTO_BOT_OFFICIAL_STEP_SETTLE_MS,
  AUTO_BOT_WUXIE_TRIGGER_MAX_AGE_MS
} from '../../const/auto-bot.ts';
import { cancelWuxiePrompt, isWuxiePrompt } from '../play-assist/cancel-wuxie-controller.ts';
import {
  isSelfOperationWindow,
  officialAiAllowed,
  readHelpRequest,
  refreshDecisionState,
  type AutoBotDecisionState,
  type AutoBotHelpRequest,
  type AutoBotMode
} from './auto-bot-actions.ts';
import { readRecordedJudgeCardIds } from '../mingpai/spell-move-judge.ts';
import { readSelfSeatId } from './auto-bot-leave.ts';
import { relationFromContext, type AutoBotRelation } from './auto-bot-strategy.ts';
import {
  buildSeatOrder,
  clickReferenceButton,
  clickReferenceButtonByIndex,
  findReferenceButton,
  clickSkillItem,
  hasActionableUi,
  isActivated,
  isRecordVisible,
  isSelected,
  readButtonBar,
  readButtons,
  readCardContainer,
  readPlayCardUis,
  readSeatUis,
  readSelectContext,
  readSelectedCardIds,
  readSkillItems,
  readSpellSelector,
  skillIdOf,
  uiId
} from './auto-bot-ui.ts';
import {
  buildDecisionKey,
  executeColorSelector,
  executeDiscardPlan,
  executeLocalFallback,
  executeOfficialStep,
  executeSingleSelect,
  executeTwoHumanCancel,
  executeVirtualShow,
  isWuxieNeeded,
  officialStepSignature,
  readDiscardPlan
} from './auto-bot-interaction.ts';

type UnknownRecord = Record<string, unknown>;

/** GsCTriggerSpellNew 的触发上下文，用于判断无懈是否真的需要。 */
export interface SpellTriggerContext {
  sourceSpellId: number;
  sourceSeatId: number;
  targets: number[];
  nullificationCount: number;
  singleTarget: boolean;
  /** 收到触发事件的时间；超过有效期后不再用于无懈判断。 */
  receivedAt?: number;
  /** 收到触发事件时的回合号；跨回合后不再用于无懈判断。 */
  turnCount?: number;
}

export interface AutoBotPlayContext {
  decision: AutoBotDecisionState | null;
  mode: AutoBotMode;
  turnCount: number;
  phase: number;
  /** 兼容 controller 的回合重置；参考 deal 不使用。 */
  proactiveSkillTurn: number;
  /** 最近一次锦囊触发，供无懈门控。 */
  lastSpellTrigger: SpellTriggerContext | null;
  /** 参考 autoBotSwitch：普通模式为 1，速苦模式为 9。 */
  modeFlag: number;
  wuxieStartedAt?: number;
  /** 盖主速苦是否慢刷；慢刷要等对局满 55 秒再快速苦肉。 */
  huangGaiSlow: boolean;
  /** 慢刷 55 秒前最近一次烧条出牌的时间；读不到倒计时条时用它限频。 */
  huangGaiBurnAt: number;
  /** 正在慢刷烧条等待；故意不出牌，不能让看门狗按卡住请求托管。 */
  huangGaiBurn: boolean;
  /** 参考 bindSeatUIs 的座位顺序：同一局内固定，不随每拍界面变化重排。 */
  seatOrder: number[];
  /** 座位顺序对应的场景/本人界面身份。 */
  seatUiKey: string;
  /** 上一次本地兜底的询问内容键和点击时间，用于事件高频评估时节流。 */
  localFallbackKey: string;
  localFallbackAt: number;
}

export interface AutoBotDealOptions {
  /** 颜色选项用；从牌表读取红色/黑色，读不到返回 null。 */
  isRedCard?: (cardId: number) => boolean | null;
}

export function createAutoBotPlayContext(): AutoBotPlayContext {
  return {
    decision: null,
    mode: 'off',
    turnCount: 0,
    phase: 0,
    proactiveSkillTurn: -1,
    lastSpellTrigger: null,
    modeFlag: AUTO_BOT_MODE_FLAG_NORMAL,
    huangGaiSlow: false,
    huangGaiBurnAt: 0,
    huangGaiBurn: false,
    seatOrder: [],
    seatUiKey: '',
    localFallbackKey: '',
    localFallbackAt: 0
  };
}

interface BattleUi {
  self: UnknownRecord;
  scene: UnknownRecord;
  seat: UnknownRecord | null;
  bar: UnknownRecord | null;
  buttons: unknown[];
  skills: unknown[];
  seats: unknown[];
  container: UnknownRecord | null;
  selectContext: UnknownRecord | null;
  selector: UnknownRecord | null;
  help: AutoBotHelpRequest;
  seatOrder: number[];
  relationOf: (ui: unknown) => AutoBotRelation;
}

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
    ? value as UnknownRecord
    : null;
}

/** 当前是否在牌局场景；兼容 locator 和全局场景缓存两套定位方式。 */
function gameSceneRecord(
  locator: LayaObjectLocator,
  globalObject?: LayaRuntimeWindow
): UnknownRecord | null {
  const direct = typeof locator.gameScene === 'function' ? locator.gameScene() : null;
  const located = globalObject ? locateGameScene(globalObject) : null;
  return asRecord(direct)
    ?? asRecord(located)
    ?? asRecord(asRecord(globalObject)?.gamescene);
}

/** 当前玩法标记：身份局按已亮身份判阵营，国战只按已亮国家判阵营。 */
function readModeFlags(
  locator: LayaObjectLocator,
  scene: UnknownRecord
): { identityMode: boolean; countryWarMode: boolean } {
  const context = typeof locator.gameContext === 'function' ? locator.gameContext() : null;
  let modeType = 0;
  try {
    const mode = typeof context?.GetModeVO === 'function' ? asRecord((context.GetModeVO as () => unknown)()) : null;
    modeType = Number(mode?.Model ?? mode?.ModeType ?? (context?.GetModeType as (() => unknown) | undefined)?.call(context)) || 0;
  } catch {
    // 用大厅文案兜底。
  }
  const label = String(asRecord(asRecord(scene.topMenu)?.areaServerLabel)?.text ?? '');
  return {
    identityMode: modeType === 74 || (/身份|军争/.test(label) && !/国战/.test(label)),
    countryWarMode: /国战/.test(label)
  };
}

/** 本地救援牌选择目标时使用的阵营判断；未知关系保持 unknown。 */
function buildRelationResolver(
  locator: LayaObjectLocator,
  scene: UnknownRecord,
  self: UnknownRecord,
  seat: UnknownRecord | null
): (ui: unknown) => AutoBotRelation {
  const modeFlags = readModeFlags(locator, scene);
  const gameContext = (typeof locator.gameContext === 'function' ? locator.gameContext() : null);
  const selfSeat = asRecord(seat) ?? asRecord(gameContext?.SelfSeat);
  return (ui: unknown) => {
    const targetSeat = asRecord(asRecord(ui)?.seat) ?? asRecord(asRecord(ui)?.Seat);
    if (ui === self || (targetSeat && targetSeat === selfSeat)) return 'ally';
    return relationFromContext({
      context: gameContext,
      selfSeat,
      targetSeat,
      identityMode: modeFlags.identityMode,
      countryWarMode: modeFlags.countryWarMode
    });
  };
}

/** 读取牌桌操作面；找不到 SelfSeatUi 时返回 null。 */
function readBattleUi(locator: LayaObjectLocator, globalObject: LayaRuntimeWindow): BattleUi | null {
  const scene = gameSceneRecord(locator, globalObject);
  const self = asRecord(scene?.SelfSeatUi) ?? asRecord(scene?.selfSeatUi);
  if (!scene || !self) return null;
  const selector = readSpellSelector(self);
  const seats = readSeatUis(scene);
  const seat = asRecord(self.seat) ?? asRecord(locator.gameContext()?.SelfSeat);
  return {
    self,
    scene,
    seat,
    bar: readButtonBar(self),
    buttons: readButtons(self),
    skills: readSkillItems(self),
    seats,
    container: readCardContainer(self),
    selectContext: readSelectContext(self),
    selector,
    help: readHelpRequest(self, !!selector?.visible),
    seatOrder: [],
    relationOf: buildRelationResolver(locator, scene, self, seat)
  };
}

/** 读取官方小杀可用性：身份演武返回 true，TrusteeAiManual 有值按它，CanOpenAiHelp 其次。 */
function readOfficialAvailability(
  locator: LayaObjectLocator,
  globalObject?: LayaRuntimeWindow
): boolean | undefined {
  const context = (typeof locator.gameContext === 'function' ? locator.gameContext() : null)
    ?? asRecord(asRecord(globalObject)?.GameContext);
  let modeType = 0;
  let trusteeAiManual: boolean | null = null;
  let canOpenAiHelp: boolean | null = null;
  try {
    const vo = typeof context?.GetModeVO === 'function' ? asRecord((context.GetModeVO as () => unknown)()) : null;
    modeType = Number(vo?.Model ?? vo?.ModeType ?? vo?.ModeID ?? vo?.ModeId
      ?? (context?.GetModeType as (() => unknown) | undefined)?.call(context) ?? 0) || 0;
    const manual = vo?.TrusteeAiManual;
    if (manual !== undefined && manual !== null && manual !== '') {
      trusteeAiManual = manual === true || manual === 1 || manual === '1' || manual === 'true';
    }
  } catch {
    // 忽略异常，按 undefined 处理。
  }
  try {
    // 客户端版本既有 getter，也有方法；两种入口都必须读取真实返回值。
    const entry = context?.CanOpenAiHelp;
    const value = typeof entry === 'function' ? entry.call(context) : entry;
    if (value !== undefined && value !== null) canOpenAiHelp = value === true;
  } catch {
    canOpenAiHelp = null;
  }
  const scene = asRecord(globalObject ? locateGameScene(globalObject) : null) ?? asRecord(locator.gameScene());
  const label = String(asRecord(asRecord(scene?.topMenu)?.areaServerLabel)?.text ?? '');
  return officialAiAllowed({
    enabled: true,
    modeType,
    modeLabel: label,
    trusteeAiManual,
    canOpenAiHelp
  });
}

/** 游戏是否明确允许操作；返回 undefined 表示接口不可用。 */
function readCanOperationInGame(locator: LayaObjectLocator): boolean | undefined {
  const context = typeof locator.gameContext === 'function' ? locator.gameContext() : null;
  const fn = context?.CanOperationInGame;
  if (typeof fn !== 'function') return undefined;
  try {
    return Boolean((fn as () => unknown).call(context));
  } catch {
    return undefined;
  }
}

/** 参考 xm.currentID：当前行动座位。 */
function readCurrentSeatId(locator: LayaObjectLocator): unknown {
  const context = typeof locator.gameContext === 'function' ? locator.gameContext() : null;
  return context?.currentID ?? context?.CurrentID ?? context?.currentId ?? context?.CurrentId;
}

/** 窗口处理复用参考 e2：只要玩法没有明确禁止，就允许主动请求小杀。 */
export function canRequestOfficialAi(locator: LayaObjectLocator, globalObject?: LayaRuntimeWindow): boolean {
  return readOfficialAvailability(locator, globalObject) !== false;
}

/** 复用牌桌原生推荐入口；参考只用 requestAiHelp，保留旧名兼容。 */
export function requestOfficialHelp(scene: unknown): void {
  const record = asRecord(scene);
  if (!record) return;
  for (const name of ['requestAiHelp', 'RequestAiHelp']) {
    const method = record[name];
    if (typeof method !== 'function') continue;
    try { method.call(record); } catch { /* 官方入口不可用时等待后再降级。 */ }
    return;
  }
}

/** 参考 gamescene.GameTime：慢刷要等对局满 55 秒再快速苦肉。 */
function readGameTime(scene: UnknownRecord): number {
  const value = Number(scene.GameTime ?? scene.gameTime ?? 0);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** 回合倒计时是否已进入最后 1/3（或保留时间）；慢刷用它决定何时烧条出牌/苦肉。 */
function isTurnTimerLow(self: UnknownRecord): boolean {
  const timer = asRecord(self.countdownTimer) ?? asRecord(self.CountdownTimer) ?? asRecord(self.countDownTimer);
  // 读不到倒计时条时不干等，按出牌间隔兜底推进。
  if (!timer) return true;
  if (timer.onReserveTime === true || timer.OnReserveTime === true) return true;
  const bar = asRecord(timer.bar) ?? asRecord(timer.Bar);
  const barWidth = Number(timer.barWidth ?? timer.BarWidth ?? 0);
  const width = Number(bar?.width ?? bar?.Width ?? NaN);
  if (timer.visible === false || barWidth <= 0 || !Number.isFinite(width)) return true;
  return width * 3 <= barWidth;
}

function confirmKurou(ui: BattleUi): void {
  const confirm = findReferenceButton(ui.buttons, 'btnOK');
  if (isRecordVisible(confirm)) clickReferenceButton(confirm);
}

/** 苦肉之间点操作栏的兜底按钮，顺序和参考 ac 的 btn(3,1,0) 一致。 */
function clickHuangGaiPassButtons(ui: BattleUi): boolean {
  for (const index of AUTO_BOT_HUANGGAI_PASS_BUTTON_ORDER) {
    if (clickReferenceButtonByIndex(ui.buttons, index)) return true;
  }
  return false;
}

/**
 * 盖主速苦的局内处理：只在本人操作窗内发动苦肉，慢刷满 55 秒后快速发动。
 * 不进入普通出牌状态机，避免小号正常出牌赢下对局。
 */
function runHuangGaiDeal(
  ui: BattleUi,
  locator: LayaObjectLocator,
  previous: AutoBotPlayContext,
  now: number
): AutoBotPlayContext {
  const inSelfWindow = isSelfOperationWindow({
    remainValue: ui.self.RemainValue ?? ui.self.remainValue,
    inOwnRound: ui.seat?.InOwnRound ?? ui.seat?.inOwnRound,
    lastProtocolAskTargetIsMe: locator.gameContext()?.LastProtocolAskTargetIsMe
      ?? locator.gameContext()?.lastProtocolAskTargetIsMe
  });
  if (!inSelfWindow) return { ...previous, decision: null, mode: 'huangGai' };
  const kurou = ui.skills.find((item) => skillIdOf(item) === AUTO_BOT_KUROU_SKILL_ID
    && isRecordVisible(item) && isActivated(item) === true);
  if (kurou) {
    // 已选中苦肉时点操作栏确认；否则点击技能，下一次评估再确认。
    if (isSelected(kurou)) confirmKurou(ui);
    else clickSkillItem(kurou);
    return { ...previous, decision: null, mode: 'huangGai' };
  }
  if (previous.huangGaiSlow) {
    const cancel = findReferenceButton(ui.buttons, 'btnCancel');
    if (isRecordVisible(cancel)) clickReferenceButton(cancel);
  } else {
    clickHuangGaiPassButtons(ui);
  }
  return { ...previous, decision: null, mode: 'huangGai' };
}

/** 返回一次特殊选择处理的结束状态；这些分支会直接清空官方决策代次。 */
function finishSpecial(previous: AutoBotPlayContext, mode: AutoBotMode): AutoBotPlayContext {
  return { ...previous, decision: null, mode };
}

/**
 * 同一询问内容的本地兜底点击至少间隔一个周期。
 * 事件、看门狗和窗口扫描会叠加评估，官方步骤不经过这里，仍按原节奏执行。
 */
function shouldRunLocalFallback(previous: AutoBotPlayContext, key: string, now: number): boolean {
  if (previous.localFallbackKey === key
    && now - previous.localFallbackAt < AUTO_BOT_LOCAL_FALLBACK_INTERVAL_MS) return false;
  previous.localFallbackKey = key;
  previous.localFallbackAt = now;
  return true;
}

/**
 * 无懈触发上下文只在同一回合和有效时间内可信。
 * 旧上下文缺失时间或回合时仍按可用处理，避免老事件源直接失效；新事件都会带上这两个值。
 */
function validWuxieTrigger(
  trigger: SpellTriggerContext | null,
  turnCount: number,
  now: number
): SpellTriggerContext | null {
  if (!trigger) return null;
  if (trigger.turnCount !== undefined && trigger.turnCount !== turnCount) return null;
  if (trigger.receivedAt !== undefined && now - trigger.receivedAt > AUTO_BOT_WUXIE_TRIGGER_MAX_AGE_MS) return null;
  return trigger;
}

/**
 * 参考 deal 的主入口。
 * 特殊选择、弃牌、无懈和官方步骤的顺序都按 1.7.07；本地兜底只在官方不可用或等待超时后执行。
 */
export function runAutoBotDeal(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
  previous: AutoBotPlayContext,
  options: AutoBotDealOptions = {}
): AutoBotPlayContext {
  let ui = readBattleUi(locator, globalObject);
  if (!ui) return { ...previous, decision: null, mode: 'off' };
  // 参考只在绑定新的 SelfSeatUi 时重排座位，同一局内保持 this.order 不变。
  const seatUiKey = `${uiId(ui.scene)}:${uiId(ui.self)}:${ui.seats.length}`;
  if (seatUiKey !== previous.seatUiKey) {
    previous.seatOrder = buildSeatOrder(ui.seats);
    previous.seatUiKey = seatUiKey;
  }
  ui.seatOrder = previous.seatOrder;
  const now = Date.now();
  const huangGai = previous.modeFlag === AUTO_BOT_MODE_FLAG_HUANG_GAI;
  // 慢刷 55 秒前不直接走速苦；先烧条出牌，把对局拖到 55 秒。
  const huangGaiSlowBurn = huangGai && previous.huangGaiSlow
    && readGameTime(ui.scene) < AUTO_BOT_HUANGGAI_SLOW_WAIT_SECONDS;
  if (huangGai && !huangGaiSlowBurn) {
    return runHuangGaiDeal(ui, locator, { ...previous, huangGaiBurn: false }, now);
  }
  const selfId = readSelfSeatId(locator, globalObject);
  const wuxie = isWuxiePrompt(ui.scene);
  if (!wuxie && previous.wuxieStartedAt !== undefined) previous = { ...previous, wuxieStartedAt: undefined };
  if (wuxie) {
    const trigger = validWuxieTrigger(previous.lastSpellTrigger, previous.turnCount, now);
    const startedAt = previous.wuxieStartedAt ?? now;
    previous = { ...previous, wuxieStartedAt: startedAt };
    const needed = isWuxieNeeded(trigger, selfId);
    const timeout = ui.help.actionable || previous.decision?.lastOfficialActionAt
      ? AUTO_BOT_OFFICIAL_ACTION_WAIT_MS : AUTO_BOT_OFFICIAL_FIRST_WAIT_MS;
    if (!trigger || (!needed && !ui.help.actionable) || now - startedAt >= timeout) {
      try {
        if (cancelWuxiePrompt(ui.scene)) {
          return finishSpecial({ ...previous, lastSpellTrigger: null, wuxieStartedAt: undefined }, 'local');
        }
      } catch {
        return finishSpecial(previous, 'local');
      }
      return finishSpecial(previous, 'local');
    }
  }
  // 颜色选项、虚拟牌、单牌确认和速苦取消优先于官方推荐，和参考 deal 开头一致。
  if (executeColorSelector(ui, selfId, readRecordedJudgeCardIds, options.isRedCard ?? (() => null))) {
    return finishSpecial(previous, 'local');
  }
  if (executeVirtualShow(ui)) return finishSpecial(previous, 'local');
  if (executeSingleSelect(ui)) return finishSpecial(previous, 'local');
  if (executeTwoHumanCancel(ui, selfId)) return finishSpecial(previous, 'local');

  const actionableUi = hasActionableUi({
    self: ui.self,
    helpActionable: ui.help.actionable,
    buttons: ui.buttons,
    selector: ui.selector,
    skills: ui.skills,
    seats: ui.seats
  });
  // 弃牌消息只接管明确的“需要弃置 N 张卡牌”上下文，普通出牌阶段不猜牌。
  const discard = readDiscardPlan(ui);
  if (discard && actionableUi) {
    executeDiscardPlan(ui, discard);
    return finishSpecial(previous, 'local');
  }

  if (huangGaiSlowBurn) {
    // 慢刷 55 秒前：本人回合先烧条，只出牌或用苦肉补牌，绝不点结束出牌。
    previous = { ...previous, huangGaiBurn: true };
    const ownRound = ui.seat?.InOwnRound === true || ui.seat?.inOwnRound === true;
    if (!ownRound) {
      // 别家回合的响应不烧条，正常出闪/桃；只屏蔽苦肉，避免提前掉血。
      ui = { ...ui, skills: ui.skills.filter((item) => skillIdOf(item) !== AUTO_BOT_KUROU_SKILL_ID) };
    } else {
      if (!isTurnTimerLow(ui.self)
        || now - previous.huangGaiBurnAt < AUTO_BOT_HUANGGAI_BURN_INTERVAL_MS) {
        return { ...previous, decision: null, mode: 'huangGai' };
      }
      previous = { ...previous, huangGaiBurnAt: now };
      const kurou = ui.skills.find((item) => skillIdOf(item) === AUTO_BOT_KUROU_SKILL_ID
        && isRecordVisible(item) && isActivated(item) === true);
      const hp = Number(ui.seat?.currentHp ?? ui.seat?.CurrentHp ?? NaN);
      if (kurou && isSelected(kurou)) {
        // 苦肉已选中：体力大于 1 才确认，保证 55 秒前不会把自己苦死。
        if (hp > 1) confirmKurou(ui);
      } else if (readSelectedCardIds(ui.self).length
        || readPlayCardUis(ui.container).some((item) => isActivated(item) === true)) {
        // 有能出的牌就烧条出一张；禁止点结束/放弃按钮，避免黄盖提前结束回合。
        executeLocalFallback(ui, previous.modeFlag, { allowPassButtons: false });
      } else if (kurou && hp > 1) {
        // 手里没牌可出时用苦肉补两张，55 秒前保留至少 1 点体力。
        clickSkillItem(kurou);
      }
      return { ...previous, decision: null, mode: 'huangGai' };
    }
  }

  // 决策 key 保留对象身份，和参考一致；本地兜底另用内容键节流，界面对象重建时仍能限频。
  const keyInput = {
    context: ui.selectContext,
    turnCount: previous.turnCount,
    phase: previous.phase,
    currentId: readCurrentSeatId(locator),
    selector: ui.selector,
    buttons: ui.buttons,
    extra: JSON.stringify([readSelectedCardIds(ui.self), ui.help.protocolName])
  };
  const key = buildDecisionKey(keyInput);
  const localFallbackKey = buildDecisionKey(keyInput, false);

  const availability = readOfficialAvailability(locator, globalObject);
  // 参考 e2：官方小杀明确不可用时直接走本地兜底，不创建官方决策代次。
  if (availability === false) {
    if (wuxie) return finishSpecial(previous, 'local');
    if (shouldRunLocalFallback(previous, localFallbackKey, now)) {
      executeLocalFallback(ui, previous.modeFlag);
    }
    return finishSpecial(previous, 'local');
  }
  if (!actionableUi) return { ...previous, decision: null, mode: 'ai' };
  if (readCanOperationInGame(locator) === false && !ui.help.actionable) {
    return { ...previous, decision: null, mode: 'ai' };
  }

  let decision = refreshDecisionState(previous.decision, key, now);
  if (decision !== previous.decision) {
    // 新代次只重置官方步骤证据，本地/托管计时从这一拍重新开始。
    decision = { ...decision, lastProgressAt: now };
  }

  if (decision.fallbackLevel === 0) {
    if (!ui.help.actionable && !decision.officialRequestAttempted && availability === true) {
      decision = { ...decision, officialRequestAttempted: true, officialRequestedAt: now };
      requestOfficialHelp(ui.scene);
    }
    if (ui.help.actionable) {
      const signature = officialStepSignature(ui);
      const stepChanged = signature !== decision.lastOfficialSignature;
      if (stepChanged) {
        decision = {
          ...decision,
          lastOfficialSignature: signature,
          officialStepSeenAt: now,
          lastProgressAt: now,
          status: 'executing-official'
        };
      }
      // 同一推荐提交后等待原生回包；选中状态或推荐签名变化后可立即执行下一步。
      const step = !stepChanged && decision.lastOfficialActionAt
        ? 'waiting' : executeOfficialStep(ui);
      if (step === 'acted') {
        return {
          ...previous,
          decision: {
            ...decision,
            lastOfficialActionAt: now,
            lastProgressAt: now,
            status: 'executing-official'
          },
          mode: 'ai'
        };
      }
      if (step === 'invalid') decision = { ...decision, officialFailures: decision.officialFailures + 1 };
      const waitedLongEnough = now - decision.officialStepSeenAt >= AUTO_BOT_OFFICIAL_STEP_SETTLE_MS
        && (!decision.lastOfficialActionAt
          || now - decision.lastOfficialActionAt >= AUTO_BOT_OFFICIAL_ACTION_WAIT_MS);
      if (!waitedLongEnough) return { ...previous, decision, mode: 'ai' };
    } else {
      decision = { ...decision, status: 'waiting-official' };
      if (decision.lastOfficialActionAt
        && now - decision.lastOfficialActionAt < AUTO_BOT_OFFICIAL_ACTION_WAIT_MS) {
        return { ...previous, decision, mode: 'ai' };
      }
      if (now - decision.firstSeenAt < AUTO_BOT_OFFICIAL_FIRST_WAIT_MS) {
        return { ...previous, decision, mode: 'ai' };
      }
    }
    decision = {
      ...decision,
      fallbackLevel: 1,
      localStartedAt: now,
      status: 'local-fallback'
    };
  }

  if (wuxie) return { ...previous, decision, mode: 'ai' };
  // 参考 R1：本地兜底不判断敌我，按已选牌、牌名和座位顺序执行；同一内容每秒最多点一次。
  if (shouldRunLocalFallback(previous, localFallbackKey, now)) {
    executeLocalFallback(ui, previous.modeFlag);
  }
  if (now - decision.localStartedAt >= AUTO_BOT_LOCAL_BEFORE_TRUSTEE_MS) {
    // 参考在这里调用 R7 请求原生托管；本项目由独立看门狗负责请求和确认，这里只标记降级。
    decision = { ...decision, fallbackLevel: 2, lastProgressAt: decision.lastProgressAt ?? now };
  }
  return {
    ...previous,
    decision,
    mode: 'local'
  };
}
