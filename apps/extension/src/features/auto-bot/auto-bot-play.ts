/**
 * 自动挂机对局出牌：按参考 xiaochao 1.7.07 的 deal 顺序逐拍执行。
 *
 * 先处理颜色选项、虚拟牌、单牌确认和速苦取消，再看官方 CurStepHelpData；
 * 官方推荐可用时只执行一个步骤，1 秒无推进才转本地兜底，本地 3 秒仍未推进由看门狗请求托管。
 */
import type {
  LayaObjectLocator,
  LayaRuntimeWindow,
} from '../../adapters/laya-object-locator.ts'
import { locateGameScene } from '../seat-display/game-scene-locator.ts'
import {
  AUTO_BOT_HUANGGAI_BURN_INTERVAL_MS,
  AUTO_BOT_DISCARD_BUTTON_NAME,
  AUTO_BOT_HUANGGAI_PASS_BUTTON_ORDER,
  AUTO_BOT_KUROU_SKILL_ID,
  AUTO_BOT_LOCAL_BEFORE_TRUSTEE_MS,
  AUTO_BOT_LOCAL_FALLBACK_INTERVAL_MS,
  AUTO_BOT_MODE_FLAG_HUANG_GAI,
  AUTO_BOT_MODE_FLAG_NORMAL,
  AUTO_BOT_OFFICIAL_ACTION_WAIT_MS,
  AUTO_BOT_OFFICIAL_FIRST_WAIT_MS,
  AUTO_BOT_OFFICIAL_REQUEST_RETRY_MS,
  AUTO_BOT_OFFICIAL_STEP_SETTLE_MS,
  AUTO_BOT_PLAY_SKILL_FALLBACK_MAX_ATTEMPTS,
  AUTO_BOT_SELECT_PURPOSE_DEAL,
  AUTO_BOT_SKILL_ACTION_WAIT_MS,
  AUTO_BOT_SKILL_FIRST_WAIT_MS,
  AUTO_BOT_WUXIE_TRIGGER_MAX_AGE_MS,
} from '../../const/auto-bot.ts'
import {
  cancelWuxiePrompt,
  isWuxiePrompt,
} from '../play-assist/cancel-wuxie-controller.ts'
import {
  isSelfOperationWindow,
  officialAiAllowed,
  readHelpRequest,
  refreshDecisionState,
  type AutoBotDecisionState,
  type AutoBotHelpRequest,
  type AutoBotMode,
} from './auto-bot-actions.ts'
import { readRecordedJudgeCardIds } from '../mingpai/spell-move-judge.ts'
import { readSelfSeatId } from './auto-bot-leave.ts'
import {
  relationFromContext,
  type AutoBotRelation,
} from './auto-bot-strategy.ts'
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
  isTargetlessTrick,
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
  uiId,
} from './auto-bot-ui.ts'
import {
  buildDecisionKey,
  declineEnemyRescue,
  declineRebelLordAid,
  executeColorSelector,
  executeDiscardPlan,
  executeLocalFallback,
  executeOfficialStep,
  executeSingleSelect,
  executeTwoHumanCancel,
  executeVirtualShow,
  executeWuxieFallback,
  isWuxieNeeded,
  officialStepSignature,
  readDiscardPlan,
} from './auto-bot-interaction.ts'

type UnknownRecord = Record<string, unknown>

/** GsCTriggerSpellNew 的触发上下文，用于判断无懈是否真的需要。 */
export interface SpellTriggerContext {
  sourceSpellId: number
  sourceSeatId: number
  targets: number[]
  nullificationCount: number
  singleTarget: boolean
  /** 收到触发事件的时间；超过有效期后不再用于无懈判断。 */
  receivedAt?: number
  /** 收到触发事件时的回合号；跨回合后不再用于无懈判断。 */
  turnCount?: number
}

export interface AutoBotPlayContext {
  decision: AutoBotDecisionState | null
  mode: AutoBotMode
  turnCount: number
  phase: number
  /** 兼容 controller 的回合重置；参考 deal 不使用。 */
  proactiveSkillTurn: number
  /** 最近一次锦囊触发，供无懈门控。 */
  lastSpellTrigger: SpellTriggerContext | null
  /** 参考 autoBotSwitch：普通模式为 1，速苦模式为 9。 */
  modeFlag: number
  wuxieStartedAt?: number
  /** 快速苦肉的对局时间阈值，快刷为 0 秒。 */
  huangGaiWaitSeconds: number
  /** 慢刷等待期间最近一次烧条出牌的时间；读不到倒计时条时用它限频。 */
  huangGaiBurnAt: number
  /** 正在慢刷烧条等待；故意不出牌，不能让看门狗按卡住请求托管。 */
  huangGaiBurn: boolean
  /** 参考 bindSeatUIs 的座位顺序：同一局内固定，不随每拍界面变化重排。 */
  seatOrder: number[]
  /** 座位顺序对应的场景/本人界面身份。 */
  seatUiKey: string
  /** 上一次本地兜底的询问内容键和点击时间，用于事件高频评估时节流。 */
  localFallbackKey: string
  localFallbackAt: number
  /** 主动技能兜底计数所属的回合号，跨回合重新计数。 */
  playSkillTurn: number
  /** 无牌可选时同一回合已尝试主动技能兜底次数；达到上限后改为结束出牌，避免反复点技能烧条。 */
  playSkillAttempts: number
}

export interface AutoBotDealOptions {
  /** 颜色选项用；从牌表读取红色/黑色，读不到返回 null。 */
  isRedCard?: (cardId: number) => boolean | null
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
    huangGaiWaitSeconds: 0,
    huangGaiBurnAt: 0,
    huangGaiBurn: false,
    seatOrder: [],
    seatUiKey: '',
    localFallbackKey: '',
    localFallbackAt: 0,
    playSkillTurn: -1,
    playSkillAttempts: 0,
  }
}

interface BattleUi {
  self: UnknownRecord
  scene: UnknownRecord
  seat: UnknownRecord | null
  bar: UnknownRecord | null
  buttons: unknown[]
  skills: unknown[]
  seats: unknown[]
  container: UnknownRecord | null
  selectContext: UnknownRecord | null
  selector: UnknownRecord | null
  help: AutoBotHelpRequest
  seatOrder: number[]
  relationOf: (ui: unknown) => AutoBotRelation
}

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null &&
    (typeof value === 'object' || typeof value === 'function')
    ? (value as UnknownRecord)
    : null
}

/** 当前是否在牌局场景；兼容 locator 和全局场景缓存两套定位方式。 */
function gameSceneRecord(
  locator: LayaObjectLocator,
  globalObject?: LayaRuntimeWindow,
): UnknownRecord | null {
  const direct =
    typeof locator.gameScene === 'function' ? locator.gameScene() : null
  const located = globalObject ? locateGameScene(globalObject) : null
  return (
    asRecord(direct) ??
    asRecord(located) ??
    asRecord(asRecord(globalObject)?.gamescene)
  )
}

/** 按身份演武的已亮身份解析座位敌我关系；未知关系保持 unknown。 */
function buildRelationResolver(
  locator: LayaObjectLocator,
  self: UnknownRecord,
  seat: UnknownRecord | null,
): (ui: unknown) => AutoBotRelation {
  const gameContext =
    typeof locator.gameContext === 'function' ? locator.gameContext() : null
  const selfSeat = asRecord(seat) ?? asRecord(gameContext?.SelfSeat)
  const selfUi =
    self.seat || self.Seat || !selfSeat
      ? self
      : {
          figureManager: self.figureManager ?? self.FigureManager,
          seat: selfSeat,
        }
  return (ui: unknown) => {
    const wrapper = asRecord(ui)
    const targetSeat =
      asRecord(wrapper?.seat) ?? asRecord(wrapper?.Seat) ?? wrapper
    if (ui === self || (targetSeat && targetSeat === selfSeat)) return 'ally'
    return relationFromContext({
      selfSeat: selfUi,
      targetSeat: wrapper,
    })
  }
}

/** 读取牌桌操作面；找不到 SelfSeatUi 时返回 null。 */
function readBattleUi(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
): BattleUi | null {
  const scene = gameSceneRecord(locator, globalObject)
  const self = asRecord(scene?.SelfSeatUi) ?? asRecord(scene?.selfSeatUi)
  if (!scene || !self) return null
  const selector = readSpellSelector(self)
  const seats = readSeatUis(scene)
  const seat =
    asRecord(self.seat) ??
    asRecord(self.Seat) ??
    asRecord(locator.gameContext()?.SelfSeat)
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
    lastSpell: asRecord(locator.gameContext()?.LastActivateSpell),
    help: readHelpRequest(self, !!selector?.visible),
    seatOrder: [],
    relationOf: buildRelationResolver(locator, self, seat),
  }
}

/** 读取官方小杀可用性：身份演武返回 true，TrusteeAiManual 有值按它，CanOpenAiHelp 其次。 */
function readOfficialAvailability(
  locator: LayaObjectLocator,
  globalObject?: LayaRuntimeWindow,
): boolean | undefined {
  const context =
    (typeof locator.gameContext === 'function'
      ? locator.gameContext()
      : null) ?? asRecord(asRecord(globalObject)?.GameContext)
  let modeType = 0
  let trusteeAiManual: boolean | null = null
  let canOpenAiHelp: boolean | null = null
  try {
    const vo =
      typeof context?.GetModeVO === 'function'
        ? asRecord((context.GetModeVO as () => unknown)())
        : null
    modeType =
      Number(
        vo?.Model ??
          vo?.ModeType ??
          vo?.ModeID ??
          vo?.ModeId ??
          (context?.GetModeType as (() => unknown) | undefined)?.call(
            context,
          ) ??
          0,
      ) || 0
    const manual = vo?.TrusteeAiManual
    if (manual !== undefined && manual !== null && manual !== '') {
      trusteeAiManual =
        manual === true || manual === 1 || manual === '1' || manual === 'true'
    }
  } catch {
    // 忽略异常，按 undefined 处理。
  }
  try {
    // 客户端版本既有 getter，也有方法；两种入口都必须读取真实返回值。
    const entry = context?.CanOpenAiHelp
    const value = typeof entry === 'function' ? entry.call(context) : entry
    if (value !== undefined && value !== null) canOpenAiHelp = value === true
  } catch {
    canOpenAiHelp = null
  }
  const scene =
    asRecord(globalObject ? locateGameScene(globalObject) : null) ??
    asRecord(locator.gameScene())
  const label = String(
    asRecord(asRecord(scene?.topMenu)?.areaServerLabel)?.text ?? '',
  )
  return officialAiAllowed({
    enabled: true,
    modeType,
    modeLabel: label,
    trusteeAiManual,
    canOpenAiHelp,
  })
}

/** 游戏是否明确允许操作；返回 undefined 表示接口不可用。 */
function readCanOperationInGame(
  locator: LayaObjectLocator,
): boolean | undefined {
  const context =
    typeof locator.gameContext === 'function' ? locator.gameContext() : null
  const fn = context?.CanOperationInGame
  if (typeof fn !== 'function') return undefined
  try {
    return Boolean((fn as () => unknown).call(context))
  } catch {
    return undefined
  }
}

/** 参考 xm.currentID：当前行动座位。 */
function readCurrentSeatId(locator: LayaObjectLocator): unknown {
  const context =
    typeof locator.gameContext === 'function' ? locator.gameContext() : null
  return (
    context?.currentID ??
    context?.CurrentID ??
    context?.currentId ??
    context?.CurrentId
  )
}

/** 窗口处理复用参考 e2：只要玩法没有明确禁止，就允许主动请求小杀。 */
export function canRequestOfficialAi(
  locator: LayaObjectLocator,
  globalObject?: LayaRuntimeWindow,
): boolean {
  return readOfficialAvailability(locator, globalObject) !== false
}

/** 复用牌桌原生推荐入口；参考只用 requestAiHelp，保留旧名兼容。 */
export function requestOfficialHelp(scene: unknown): void {
  const record = asRecord(scene)
  if (!record) return
  for (const name of ['requestAiHelp', 'RequestAiHelp']) {
    const method = record[name]
    if (typeof method !== 'function') continue
    try {
      method.call(record)
    } catch {
      /* 官方入口不可用时等待后再降级。 */
    }
    return
  }
}

function readGameTime(scene: UnknownRecord): number {
  const value = Number(scene.GameTime ?? scene.gameTime ?? 0)
  return Number.isFinite(value) && value > 0 ? value : 0
}

function slowTurnSeconds(self: UnknownRecord): number {
  const timer =
    asRecord(self.countdownTimer) ??
    asRecord(self.CountdownTimer) ??
    asRecord(self.countDownTimer)
  if (timer?.onReserveTime === true || timer?.OnReserveTime === true) return 1
  const seconds = Number(
    timer?.RemainValue ??
      timer?.remainValue ??
      self.RemainValue ??
      self.remainValue,
  )
  return seconds > 0 ? seconds : Infinity
}

function isTurnTimerLow(self: UnknownRecord): boolean {
  const timer =
    asRecord(self.countdownTimer) ??
    asRecord(self.CountdownTimer) ??
    asRecord(self.countDownTimer)
  // 读不到倒计时条时不干等，按出牌间隔兜底推进。
  if (!timer) return true
  if (timer.onReserveTime === true || timer.OnReserveTime === true) return true
  const bar = asRecord(timer.bar) ?? asRecord(timer.Bar)
  const barWidth = Number(timer.barWidth ?? timer.BarWidth ?? 0)
  const width = Number(bar?.width ?? bar?.Width ?? NaN)
  if (timer.visible === false || barWidth <= 0 || !Number.isFinite(width))
    return true
  return width * 3 <= barWidth
}

function confirmKurou(ui: BattleUi): void {
  const confirm = findReferenceButton(ui.buttons, 'btnOK')
  if (isRecordVisible(confirm)) clickReferenceButton(confirm)
}

/** 苦肉之间点操作栏的兜底按钮，顺序和参考 ac 的 btn(3,1,0) 一致。 */
function clickHuangGaiPassButtons(ui: BattleUi): boolean {
  for (const index of AUTO_BOT_HUANGGAI_PASS_BUTTON_ORDER) {
    if (clickReferenceButtonByIndex(ui.buttons, index)) return true
  }
  return false
}

/**
 * 盖主速苦的局内处理：只在本人操作窗内发动苦肉，慢刷在目标结束时间前 5 秒转为快速苦肉。
 * 不进入普通出牌状态机，避免小号正常出牌赢下对局。
 */
function runHuangGaiDeal(
  ui: BattleUi,
  locator: LayaObjectLocator,
  previous: AutoBotPlayContext,
  now: number,
): AutoBotPlayContext {
  const inSelfWindow = isSelfOperationWindow({
    remainValue: ui.self.RemainValue ?? ui.self.remainValue,
    inOwnRound: ui.seat?.InOwnRound ?? ui.seat?.inOwnRound,
    lastProtocolAskTargetIsMe:
      locator.gameContext()?.LastProtocolAskTargetIsMe ??
      locator.gameContext()?.lastProtocolAskTargetIsMe,
  })
  if (!inSelfWindow) return { ...previous, decision: null, mode: 'huangGai' }
  const kurou = ui.skills.find(
    (item) =>
      skillIdOf(item) === AUTO_BOT_KUROU_SKILL_ID &&
      isRecordVisible(item) &&
      isActivated(item) === true,
  )
  if (kurou) {
    // 已选中苦肉时点操作栏确认；否则点击技能，下一次评估再确认。
    if (isSelected(kurou)) confirmKurou(ui)
    else clickSkillItem(kurou)
    return { ...previous, decision: null, mode: 'huangGai' }
  }
  if (previous.huangGaiWaitSeconds > 0) {
    const cancel = findReferenceButton(ui.buttons, 'btnCancel')
    if (isRecordVisible(cancel)) clickReferenceButton(cancel)
  } else {
    clickHuangGaiPassButtons(ui)
  }
  return { ...previous, decision: null, mode: 'huangGai' }
}

/** 返回一次特殊选择处理的结束状态；这些分支会直接清空官方决策代次。 */
function finishSpecial(
  previous: AutoBotPlayContext,
  mode: AutoBotMode,
): AutoBotPlayContext {
  return { ...previous, decision: null, mode }
}

/**
 * 同一询问内容的本地兜底点击至少间隔一个周期。
 * 事件、看门狗和窗口扫描会叠加评估，官方步骤不经过这里，仍按原节奏执行。
 */
function shouldRunLocalFallback(
  previous: AutoBotPlayContext,
  key: string,
  now: number,
): boolean {
  if (
    previous.localFallbackKey === key &&
    now - previous.localFallbackAt < AUTO_BOT_LOCAL_FALLBACK_INTERVAL_MS
  )
    return false
  previous.localFallbackKey = key
  previous.localFallbackAt = now
  return true
}

/**
 * 无牌可选时给主动技能兜底设每回合尝试上限：谋诸葛亮知天等技能在托管和本地都无法推进时，
 * 超过次数后直接走结束出牌按钮，不再反复点技能把回合时间烧完。
 */
function executeFallbackWithSkillBudget(
  ui: BattleUi,
  previous: AutoBotPlayContext,
): AutoBotPlayContext {
  const noCardsSelected = readSelectedCardIds(ui.self).length === 0
  const hasPlayableSkill =
    String(ui.selectContext?.Purpose ?? ui.selectContext?.purpose ?? '') ===
      AUTO_BOT_SELECT_PURPOSE_DEAL &&
    ui.skills.some(
      (item) =>
        isRecordVisible(item) &&
        isActivated(item) === true &&
        !isSelected(item),
    )
  const attempts =
    previous.playSkillTurn === previous.turnCount
      ? previous.playSkillAttempts
      : 0
  const allowPlaySkill =
    !hasPlayableSkill || attempts < AUTO_BOT_PLAY_SKILL_FALLBACK_MAX_ATTEMPTS
  executeLocalFallback(ui, previous.modeFlag, { allowPlaySkill })
  if (!noCardsSelected || !hasPlayableSkill) return previous
  return {
    ...previous,
    playSkillTurn: previous.turnCount,
    playSkillAttempts: attempts + 1,
  }
}

/**
 * 无懈触发上下文只在同一回合和有效时间内可信。
 * 旧上下文缺失时间或回合时仍按可用处理，避免老事件源直接失效；新事件都会带上这两个值。
 */
function validWuxieTrigger(
  trigger: SpellTriggerContext | null,
  turnCount: number,
  now: number,
): SpellTriggerContext | null {
  if (!trigger) return null
  if (trigger.turnCount !== undefined && trigger.turnCount !== turnCount)
    return null
  if (
    trigger.receivedAt !== undefined &&
    now - trigger.receivedAt > AUTO_BOT_WUXIE_TRIGGER_MAX_AGE_MS
  )
    return null
  return trigger
}

/** 自己回合里的主动技能、技能选项或指定技能的多步选人询问，交给小杀优先处理，多等一会儿再本地兜底。 */
function isComplexSkillPrompt(ui: BattleUi): boolean {
  const purpose = String(
    ui.selectContext?.Purpose ?? ui.selectContext?.purpose ?? '',
  )
  if (purpose !== AUTO_BOT_SELECT_PURPOSE_DEAL) return false
  return Boolean(
    ui.selector?.visible ||
    ui.selectContext?.Skill ||
    Number(ui.selectContext?.SpecifySkillId) > 0 ||
    ui.skills.some(
      (item) =>
        isSelected(item) ||
        (isRecordVisible(item) && isActivated(item) === true),
    ),
  )
}

/**
 * 参考 deal 的主入口。
 * 特殊选择、弃牌、无懈和官方步骤的顺序都按 1.7.07；本地兜底只在官方不可用或等待超时后执行。
 */
export function runAutoBotDeal(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
  previous: AutoBotPlayContext,
  options: AutoBotDealOptions = {},
): AutoBotPlayContext {
  let ui = readBattleUi(locator, globalObject)
  if (!ui) return { ...previous, decision: null, mode: 'off' }
  // 参考只在绑定新的 SelfSeatUi 时重排座位，同一局内保持 this.order 不变。
  const seatUiKey = `${uiId(ui.scene)}:${uiId(ui.self)}:${ui.seats.length}`
  if (seatUiKey !== previous.seatUiKey) {
    previous.seatOrder = buildSeatOrder(ui.seats)
    previous.seatUiKey = seatUiKey
  }
  ui.seatOrder = previous.seatOrder
  const now = Date.now()
  const huangGai = previous.modeFlag === AUTO_BOT_MODE_FLAG_HUANG_GAI
  const huangGaiSlowBurn =
    huangGai &&
    previous.huangGaiWaitSeconds > 0 &&
    readGameTime(ui.scene) < previous.huangGaiWaitSeconds
  const wuxie = isWuxiePrompt(ui.scene)
  if (!wuxie && declineEnemyRescue(ui, locator.gameContext())) {
    return finishSpecial(previous, 'local')
  }
  if (
    !wuxie &&
    declineRebelLordAid(ui, ui.seat, locator.gameContext()?.LastActivateSpell)
  ) {
    return finishSpecial(previous, 'local')
  }
  if (!wuxie && previous.wuxieStartedAt !== undefined)
    previous = { ...previous, wuxieStartedAt: undefined }
  if (!wuxie && huangGai && !huangGaiSlowBurn) {
    return runHuangGaiDeal(
      ui,
      locator,
      { ...previous, huangGaiBurn: false },
      now,
    )
  }
  const selfId = readSelfSeatId(locator, globalObject)
  const wuxieNeeded = wuxie
    ? isWuxieNeeded(
        validWuxieTrigger(previous.lastSpellTrigger, previous.turnCount, now),
        selfId,
      )
    : false
  if (wuxie) {
    previous = {
      ...previous,
      wuxieStartedAt: previous.wuxieStartedAt ?? now,
    }
    // 只有明确不需要且无官方推荐时才取消读条；需要出无懈时交给下方官方推荐或本地兜底打出。
    if (huangGai || (!wuxieNeeded && !ui.help.actionable)) {
      try {
        if (!cancelWuxiePrompt(ui.scene)) {
          clickReferenceButton(findReferenceButton(ui.buttons, 'btnCancel'))
        }
      } catch {
        clickReferenceButton(findReferenceButton(ui.buttons, 'btnCancel'))
      }
      return finishSpecial(previous, 'local')
    }
  }
  // 颜色选项、虚拟牌、单牌确认和速苦取消优先于官方推荐，和参考 deal 开头一致。
  if (
    executeColorSelector(
      ui,
      selfId,
      readRecordedJudgeCardIds,
      options.isRedCard ?? (() => null),
    )
  ) {
    return finishSpecial(previous, 'local')
  }
  if (executeVirtualShow(ui)) return finishSpecial(previous, 'local')
  if (executeSingleSelect(ui)) return finishSpecial(previous, 'local')
  if (executeTwoHumanCancel(ui, selfId)) return finishSpecial(previous, 'local')

  const actionableUi = hasActionableUi({
    self: ui.self,
    helpActionable: ui.help.actionable,
    buttons: ui.buttons,
    selector: ui.selector,
    skills: ui.skills,
    seats: ui.seats,
  })
  // 弃牌消息只接管明确的“需要弃置 N 张卡牌”上下文，普通出牌阶段不猜牌。
  const discard = readDiscardPlan(ui)
  if (discard && actionableUi) {
    executeDiscardPlan(ui, discard)
    return finishSpecial(previous, 'local')
  }

  if (huangGaiSlowBurn) {
    previous = { ...previous, huangGaiBurn: true }
    const ownRound =
      ui.seat?.InOwnRound === true || ui.seat?.inOwnRound === true
    if (!ownRound) {
      // 别家回合的响应不烧条，正常出闪/桃；只屏蔽苦肉，避免提前掉血。
      ui = {
        ...ui,
        skills: ui.skills.filter(
          (item) => skillIdOf(item) !== AUTO_BOT_KUROU_SKILL_ID,
        ),
      }
    } else {
      const seconds = slowTurnSeconds(ui.self)
      const urgent = seconds <= 5
      if (
        !urgent &&
        (!isTurnTimerLow(ui.self) ||
          now - previous.huangGaiBurnAt < AUTO_BOT_HUANGGAI_BURN_INTERVAL_MS)
      ) {
        return { ...previous, decision: null, mode: 'huangGai' }
      }
      previous = { ...previous, huangGaiBurnAt: now }
      const kurou = ui.skills.find(
        (item) =>
          skillIdOf(item) === AUTO_BOT_KUROU_SKILL_ID &&
          isRecordVisible(item) &&
          isActivated(item) === true,
      )
      const hp = Number(ui.seat?.currentHp ?? ui.seat?.CurrentHp ?? NaN)
      let acted = false
      if (seconds > 2) {
        if (kurou && isSelected(kurou)) {
          const confirm = findReferenceButton(ui.buttons, 'btnOK')
          if (hp > 1 && isRecordVisible(confirm))
            acted = clickReferenceButton(confirm)
        } else {
          const selected = readSelectedCardIds(ui.self).length > 0
          if (
            selected ||
            readPlayCardUis(ui.container).some(
              (item) =>
                isActivated(item) === true &&
                !isTargetlessTrick(item, ui.seats),
            )
          ) {
            acted = executeLocalFallback(ui, previous.modeFlag, {
              allowPassButtons: false,
              skipTargetlessTricks: true,
            })
          }
          if (!acted && !selected && kurou && hp > 1)
            acted = clickSkillItem(kurou)
        }
      }
      if (!acted && urgent) {
        for (const name of [AUTO_BOT_DISCARD_BUTTON_NAME, 'btnCancel']) {
          const button = findReferenceButton(ui.buttons, name)
          if (isRecordVisible(button) && clickReferenceButton(button)) break
        }
      }
      return { ...previous, decision: null, mode: 'huangGai' }
    }
  }

  const complexPrompt = isComplexSkillPrompt(ui)
  const officialFirstWait = complexPrompt
    ? AUTO_BOT_SKILL_FIRST_WAIT_MS
    : AUTO_BOT_OFFICIAL_FIRST_WAIT_MS
  const officialActionWait = complexPrompt
    ? AUTO_BOT_SKILL_ACTION_WAIT_MS
    : AUTO_BOT_OFFICIAL_ACTION_WAIT_MS

  // 询问键只由内容决定，界面对象重建时仍沿用同一代次；本地兜底共用同一内容键节流。
  const keyInput = {
    context: ui.selectContext,
    turnCount: previous.turnCount,
    phase: previous.phase,
    currentId: readCurrentSeatId(locator),
    selector: ui.selector,
    buttons: ui.buttons,
    extra: JSON.stringify(readSelectedCardIds(ui.self)),
  }
  const key = buildDecisionKey(keyInput)
  const localFallbackKey = key

  if (
    !actionableUi ||
    (readCanOperationInGame(locator) === false && !ui.help.actionable)
  )
    return { ...previous, decision: null, mode: 'ai' }
  const availability = readOfficialAvailability(locator, globalObject)
  // 官方小杀明确不可用时直接走本地兜底，不创建官方决策代次。
  if (availability === false) {
    if (wuxie) {
      if (wuxieNeeded) executeWuxieFallback(ui)
      return finishSpecial(previous, 'local')
    }
    if (shouldRunLocalFallback(previous, localFallbackKey, now)) {
      previous = executeFallbackWithSkillBudget(ui, previous)
    }
    return finishSpecial(previous, 'local')
  }

  let decision = refreshDecisionState(previous.decision, key, now)
  if (decision !== previous.decision) {
    // 新代次只重置官方步骤证据，本地/托管计时从这一拍重新开始。
    decision = { ...decision, lastProgressAt: now }
  }

  // 官方推荐晚到或内容变化时，把已经降级到本地的代次切回官方优先。
  // 这里保留 lastProgressAt，避免每次收到新推荐都把看门狗的卡住计时一起推迟。
  let resumedOfficial = false
  if (decision.fallbackLevel > 0 && ui.help.actionable) {
    const signature = officialStepSignature(ui)
    if (signature !== decision.lastOfficialSignature) {
      decision = {
        ...decision,
        fallbackLevel: 0,
        status: 'waiting-official',
        localStartedAt: 0,
        lastOfficialActionAt: 0,
        officialStepSeenAt: 0,
        officialRequestAttempted: false,
        officialRequestedAt: 0,
        officialFailures: 0,
      }
      resumedOfficial = true
    }
  }

  // 官方推荐没有到达或本轮丢失时，同一次询问内按固定间隔重新请求，避免只请求一次后一直等不到。
  if (availability === true && !ui.help.actionable) {
    if (
      !decision.officialRequestedAt ||
      now - decision.officialRequestedAt >= AUTO_BOT_OFFICIAL_REQUEST_RETRY_MS
    ) {
      decision = {
        ...decision,
        officialRequestAttempted: true,
        officialRequestedAt: now,
      }
      requestOfficialHelp(ui.scene)
    }
  }

  if (decision.fallbackLevel === 0) {
    if (ui.help.actionable) {
      const signature = officialStepSignature(ui)
      const stepChanged = signature !== decision.lastOfficialSignature
      if (stepChanged) {
        decision = {
          ...decision,
          lastOfficialSignature: signature,
          officialStepSeenAt: now,
          ...(resumedOfficial ? {} : { lastProgressAt: now }),
          status: 'executing-official',
        }
      }
      // 同一推荐提交后等待原生回包；选中状态或推荐签名变化后可立即执行下一步。
      const step =
        !stepChanged && decision.lastOfficialActionAt
          ? 'waiting'
          : executeOfficialStep(ui)
      if (step === 'acted') {
        return {
          ...previous,
          decision: {
            ...decision,
            lastOfficialActionAt: now,
            ...(resumedOfficial ? {} : { lastProgressAt: now }),
            status: 'executing-official',
          },
          mode: 'ai',
        }
      }
      if (step === 'invalid')
        decision = {
          ...decision,
          officialFailures: decision.officialFailures + 1,
        }
      const waitedLongEnough =
        now - decision.officialStepSeenAt >= AUTO_BOT_OFFICIAL_STEP_SETTLE_MS &&
        (!decision.lastOfficialActionAt ||
          now - decision.lastOfficialActionAt >= officialActionWait)
      if (!waitedLongEnough) return { ...previous, decision, mode: 'ai' }
    } else {
      decision = { ...decision, status: 'waiting-official' }
      if (
        decision.lastOfficialActionAt &&
        now - decision.lastOfficialActionAt < officialActionWait
      ) {
        return { ...previous, decision, mode: 'ai' }
      }
      if (now - decision.firstSeenAt < officialFirstWait) {
        return { ...previous, decision, mode: 'ai' }
      }
    }
    decision = {
      ...decision,
      fallbackLevel: 1,
      localStartedAt: now,
      status: 'local-fallback',
    }
  }

  if (wuxie) {
    if (wuxieNeeded || ui.help.actionable) executeWuxieFallback(ui)
    else {
      try {
        if (!cancelWuxiePrompt(ui.scene)) {
          clickReferenceButton(findReferenceButton(ui.buttons, 'btnCancel'))
        }
      } catch {
        clickReferenceButton(findReferenceButton(ui.buttons, 'btnCancel'))
      }
    }
    return { ...previous, decision, mode: 'ai' }
  }
  // 本地兜底按阵营、牌名和座位顺序执行；同一内容每秒最多点一次。
  if (shouldRunLocalFallback(previous, localFallbackKey, now)) {
    previous = executeFallbackWithSkillBudget(ui, previous)
  }
  if (now - decision.localStartedAt >= AUTO_BOT_LOCAL_BEFORE_TRUSTEE_MS) {
    // 本地持续未推进时只标记降级；原生托管由独立看门狗请求和确认。
    decision = {
      ...decision,
      fallbackLevel: 2,
      lastProgressAt: decision.lastProgressAt ?? now,
    }
  }
  return {
    ...previous,
    decision,
    mode: 'local',
  }
}
