/**
 * 自动挂机对局出牌：普通模式以小杀（CurStepHelpData）推荐为准。
 * 只执行小杀步骤，不本地猜牌、猜技能、挑目标，也不点取消打断小杀选择。
 * 小杀不可用或长时间未推进时保持观察，交原生托管或游戏倒计时处理。
 * 黄盖苦肉（速苦）保留独立的苦肉分支，不走小杀出牌状态机。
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
  AUTO_BOT_MODE_FLAG_HUANG_GAI,
  AUTO_BOT_MODE_FLAG_NORMAL,
  AUTO_BOT_OFFICIAL_ACTION_WAIT_MS,
  AUTO_BOT_OFFICIAL_REQUEST_RETRY_MS,
  AUTO_BOT_SELECT_PURPOSE_DEAL,
  AUTO_BOT_SKILL_ACTION_WAIT_MS,
} from '../../const/auto-bot.ts'
import {
  isSelfOperationWindow,
  officialAiAllowed,
  readHelpRequest,
  refreshDecisionState,
  type AutoBotDecisionState,
  type AutoBotMode,
} from './auto-bot-actions.ts'
import {
  clickCardUiNative,
  clickReferenceButton,
  clickReferenceButtonByIndex,
  clickSkillItem,
  findReferenceButton,
  hasActionableUi,
  isActivated,
  isRecordVisible,
  isSelected,
  isTargetlessTrick,
  readButtons,
  readCardContainer,
  readPlayCardUis,
  readSeatUis,
  readSelectContext,
  readSelectedCardIds,
  readSkillItems,
  readSpellSelector,
  skillIdOf,
} from './auto-bot-ui.ts'
import {
  executeOfficialStep,
  officialStepSignature,
} from './auto-bot-interaction.ts'

type UnknownRecord = Record<string, unknown>

export interface AutoBotPlayContext {
  decision: AutoBotDecisionState | null
  mode: AutoBotMode
  turnCount: number
  phase: number
  /** 参考 autoBotSwitch：普通模式为 1，速苦模式为 9。 */
  modeFlag: number
  /** 快速苦肉的对局时间阈值，快刷为 0 秒。 */
  huangGaiWaitSeconds: number
  /** 慢刷等待期间最近一次烧条出牌的时间；读不到倒计时条时用它限频。 */
  huangGaiBurnAt: number
  /** 正在慢刷烧条等待；故意不出牌，不能让看门狗按卡住请求托管。 */
  huangGaiBurn: boolean
}

export interface AutoBotDealOptions {
  isRedCard?: (cardId: number) => boolean | null
}

export function createAutoBotPlayContext(): AutoBotPlayContext {
  return {
    decision: null,
    mode: 'off',
    turnCount: 0,
    phase: 0,
    modeFlag: AUTO_BOT_MODE_FLAG_NORMAL,
    huangGaiWaitSeconds: 0,
    huangGaiBurnAt: 0,
    huangGaiBurn: false,
  }
}

interface BattleUi {
  self: UnknownRecord
  scene: UnknownRecord
  seat: UnknownRecord | null
  buttons: unknown[]
  skills: unknown[]
  seats: unknown[]
  container: UnknownRecord | null
  selectContext: UnknownRecord | null
  selector: UnknownRecord | null
  help: ReturnType<typeof readHelpRequest>
}

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object'
    ? (value as UnknownRecord)
    : null
}

function gameSceneRecord(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
): UnknownRecord | null {
  return (
    asRecord(locator.gameScene()) ??
    asRecord(locateGameScene(globalObject)) ??
    asRecord(globalObject?.gamescene)
  )
}

function readBattleUi(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
): BattleUi | null {
  const scene = gameSceneRecord(locator, globalObject)
  const self = asRecord(scene?.SelfSeatUi) ?? asRecord(scene?.selfSeatUi)
  if (!scene || !self) return null
  const selector = readSpellSelector(self)
  return {
    self,
    scene,
    seat:
      asRecord(self.seat) ??
      asRecord(self.Seat) ??
      asRecord(locator.gameContext()?.SelfSeat),
    buttons: readButtons(self),
    skills: readSkillItems(self),
    seats: readSeatUis(scene),
    container: readCardContainer(self),
    selectContext: readSelectContext(self),
    selector,
    help: readHelpRequest(self, !!selector?.visible),
  }
}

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
        ? asRecord(context.GetModeVO())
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

function readCanOperationInGame(
  locator: LayaObjectLocator,
): boolean | undefined {
  const context =
    typeof locator.gameContext === 'function' ? locator.gameContext() : null
  const fn = context?.CanOperationInGame
  if (typeof fn !== 'function') return undefined
  try {
    return Boolean(fn.call(context))
  } catch {
    return undefined
  }
}

/** 复用牌桌原生推荐入口；窗口逻辑共用。 */
export function canRequestOfficialAi(
  locator: LayaObjectLocator,
  globalObject?: LayaRuntimeWindow,
): boolean {
  return readOfficialAvailability(locator, globalObject) !== false
}

export function requestOfficialHelp(scene: unknown): void {
  const record = asRecord(scene)
  if (!record) return
  for (const name of ['requestAiHelp', 'RequestAiHelp']) {
    const method = record[name]
    if (typeof method !== 'function') continue
    try {
      method.call(record)
    } catch {
      // 官方入口不可用时等待后再试。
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

function clickHuangGaiPassButtons(ui: BattleUi): boolean {
  for (const index of AUTO_BOT_HUANGGAI_PASS_BUTTON_ORDER) {
    if (clickReferenceButtonByIndex(ui.buttons, index)) return true
  }
  return false
}

function runHuangGaiDeal(
  ui: BattleUi,
  locator: LayaObjectLocator,
  previous: AutoBotPlayContext,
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

/** 慢刷提前出牌阶段只用来烧条的选牌提交，只选普通非目标锦囊外的一张牌。 */
function playSlowBurnCard(ui: BattleUi): boolean {
  if (readSelectedCardIds(ui.self).length) {
    const ok = findReferenceButton(ui.buttons, 'btnOK')
    if (ok && clickReferenceButton(ok)) return true
  }
  const card = readPlayCardUis(ui.container).find(
    (item) => isActivated(item) === true && !isTargetlessTrick(item, ui.seats),
  )
  return card ? clickCardUiNative(card) : false
}

/** 主动技能或选目标询问多给小杀一点响应时间，普通杀闪响应快。 */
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

function buildDecisionKey(
  ui: BattleUi,
  previous: AutoBotPlayContext,
  locator: LayaObjectLocator,
): string {
  const context = locator.gameContext()
  const buttons = ui.buttons
    .filter(
      (button) =>
        isRecordVisible(button) && isReferenceButtonEnabledSafe(button),
    )
    .map((button) =>
      String(asRecord(button)?.name ?? asRecord(button)?.label ?? ''),
    )
    .join(',')
  return JSON.stringify([
    previous.turnCount,
    previous.phase,
    context?.currentID ?? context?.CurrentID ?? '',
    ui.selectContext?.Purpose ?? ui.selectContext?.purpose ?? '',
    ui.selectContext?.SpecifySkillId ?? 0,
    officialStepSignature(ui),
    Boolean(ui.selector?.visible),
    buttons,
  ])
}

function isReferenceButtonEnabledSafe(button: unknown): boolean {
  const record = asRecord(button)
  if (!record) return false
  return record._enabled !== false && record.enabled !== false
}

export function runAutoBotDeal(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
  previous: AutoBotPlayContext,
  _options: AutoBotDealOptions = {},
): AutoBotPlayContext {
  const ui = readBattleUi(locator, globalObject)
  if (!ui) return { ...previous, decision: null, mode: 'off' }
  const now = Date.now()
  const huangGai = previous.modeFlag === AUTO_BOT_MODE_FLAG_HUANG_GAI
  const huangGaiSlowBurn =
    huangGai &&
    previous.huangGaiWaitSeconds > 0 &&
    readGameTime(ui.scene) < previous.huangGaiWaitSeconds

  if (huangGai && !huangGaiSlowBurn) {
    return runHuangGaiDeal(ui, locator, { ...previous, huangGaiBurn: false })
  }
  if (huangGaiSlowBurn) {
    const ownRound =
      ui.seat?.InOwnRound === true || ui.seat?.inOwnRound === true
    if (ownRound) {
      previous = { ...previous, huangGaiBurn: true, decision: null }
      const seconds = slowTurnSeconds(ui.self)
      const urgent = seconds <= 5
      if (
        !urgent &&
        (!isTurnTimerLow(ui.self) ||
          now - previous.huangGaiBurnAt < AUTO_BOT_HUANGGAI_BURN_INTERVAL_MS)
      ) {
        return { ...previous, mode: 'huangGai' }
      }
      previous = { ...previous, huangGaiBurnAt: now }
      const kurou = ui.skills.find(
        (item) =>
          skillIdOf(item) === AUTO_BOT_KUROU_SKILL_ID &&
          isRecordVisible(item) &&
          isActivated(item) === true,
      )
      let acted = false
      if (seconds > 2) {
        if (kurou && isSelected(kurou)) {
          confirmKurou(ui)
          acted = true
        } else {
          acted = playSlowBurnCard(ui)
          if (!acted && kurou && !isSelected(kurou)) {
            const hp = Number(ui.seat?.currentHp ?? ui.seat?.CurrentHp ?? NaN)
            if (hp > 1) acted = clickSkillItem(kurou)
          }
        }
      }
      if (!acted && urgent) {
        for (const name of [AUTO_BOT_DISCARD_BUTTON_NAME, 'btnCancel']) {
          const button = findReferenceButton(ui.buttons, name)
          if (isRecordVisible(button) && clickReferenceButton(button)) break
        }
      }
      return { ...previous, mode: 'huangGai' }
    }
  }

  const actionableUi = hasActionableUi({
    self: ui.self,
    helpActionable: ui.help.actionable,
    buttons: ui.buttons,
    selector: ui.selector,
    skills: ui.skills,
    seats: ui.seats,
  })
  if (
    !actionableUi ||
    (readCanOperationInGame(locator) === false && !ui.help.actionable)
  ) {
    return { ...previous, decision: null, mode: 'ai' }
  }

  const availability = readOfficialAvailability(locator, globalObject)
  const key = buildDecisionKey(ui, previous, locator)
  let decision = refreshDecisionState(previous.decision, key, now)
  if (decision !== previous.decision)
    decision = { ...decision, lastProgressAt: now }

  // 小杀明确不可用时保持观察，不点取消/结束打断局面，交给看门狗托管或系统超时。
  if (availability === false) {
    return {
      ...previous,
      decision: { ...decision, status: 'waiting-official' },
      mode: 'ai',
    }
  }

  const complexPrompt = isComplexSkillPrompt(ui)
  const actionWait = complexPrompt
    ? AUTO_BOT_SKILL_ACTION_WAIT_MS
    : AUTO_BOT_OFFICIAL_ACTION_WAIT_MS

  if (ui.help.actionable) {
    const signature = officialStepSignature(ui)
    const stepChanged = signature !== decision.lastOfficialSignature
    if (stepChanged) {
      decision = {
        ...decision,
        status: 'executing-official',
        lastOfficialSignature: signature,
        officialStepSeenAt: now,
        lastOfficialActionAt: 0,
        lastProgressAt: now,
      }
    }
    const timedOut =
      now - decision.officialStepSeenAt >= AUTO_BOT_LOCAL_BEFORE_TRUSTEE_MS
    if (
      !decision.lastOfficialActionAt ||
      (now - decision.lastOfficialActionAt >= actionWait && !timedOut)
    ) {
      executeOfficialStep(ui)
      decision = { ...decision, lastOfficialActionAt: now }
      return { ...previous, decision, mode: 'ai' }
    }
    return {
      ...previous,
      decision: timedOut
        ? { ...decision, status: 'waiting-official' }
        : decision,
      mode: 'ai',
    }
  }

  decision = { ...decision, status: 'waiting-official' }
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
  return { ...previous, decision, mode: 'ai' }
}
