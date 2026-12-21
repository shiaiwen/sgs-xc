/**
 * 出牌执行器：按参考 xiaochao 1.7.07 的 R0/R1 顺序逐项执行。
 *
 * R0 官方步骤只按 CurStepHelpData 里的 target、技能、牌、目标、按钮、选项、确认顺序点击；
 * R1 本地兜底按已选牌、牌名、座位顺序和按钮栏下标执行，不额外判断敌我或收益。
 */
import type { AutoBotHelpRequest } from './auto-bot-actions.ts'
import type { AutoBotRelation } from './auto-bot-strategy.ts'
import {
  AUTO_BOT_CARD_NAMES_FALL_WELL,
  AUTO_BOT_CARD_NAMES_IRON_CHAIN,
  AUTO_BOT_CARD_NAMES_RESCUE,
  AUTO_BOT_COLOR_OPTION_BLACK,
  AUTO_BOT_DEFAULT_BUTTON_ORDER,
  AUTO_BOT_COLOR_OPTION_RED,
  AUTO_BOT_COLOR_SELECTOR_SKILL_ID,
  AUTO_BOT_DELAYED_TRICK_SPELL_IDS,
  AUTO_BOT_DISCARD_KEEP_SPELL_IDS,
  AUTO_BOT_DISCARD_MAX_ATTEMPTS,
  AUTO_BOT_FAST_MODE_BUTTON_ORDER,
  AUTO_BOT_MODE_FLAG_HUANG_GAI,
  AUTO_BOT_RESCUE_BUTTON_ORDER,
  AUTO_BOT_SELECT_PURPOSE_DEAL,
  AUTO_BOT_SELECT_PURPOSE_GIVE,
  AUTO_BOT_SINGLE_SELECT_SKILL_ID,
  AUTO_BOT_VIRTUAL_CARD_FIRST_SKILL_ID,
  AUTO_BOT_VIRTUAL_SHOW_SKILL_ID,
  AUTO_BOT_WOOD_OX_SKILL_ID,
  SKIP_SELECT_SKILL_ID,
} from '../../const/auto-bot.ts'
import { WUXIE_SPELL_ID } from '../../const/wuxie-cancel.ts'
import {
  cardIdOf,
  cardNameOf,
  clickCardUiNative,
  clickReferenceButton,
  clickReferenceSelectorOption,
  clickSeatViaEvent,
  clickSkillItem,
  findReferenceButton,
  isActivated,
  isCancelSelectorOption,
  isPassOperationButton,
  isRecordVisible,
  isReferenceButtonEnabled,
  isSelected,
  isTargetlessTrick,
  readCardUis,
  readPlayCardUis,
  readSelectedCardIds,
  seatAiOf,
  seatIdOf,
  seatRecord,
  selectFirstActivatedCard,
  skillIdOf,
  selectedSeatIds,
  selectedSkillIds,
  spellIdOf,
} from './auto-bot-ui.ts'

type NativeRecord = Record<string, unknown>

export interface AutoBotInteraction {
  self: NativeRecord
  bar?: NativeRecord | null
  buttons: unknown[]
  skills: unknown[]
  seats: unknown[]
  container: NativeRecord | null
  selectContext: NativeRecord | null
  selector: NativeRecord | null
  /** 最近一次发动的技能（GameContext.LastActivateSpell），用于多步技能第二步识别归属。 */
  lastSpell?: NativeRecord | null
  help: AutoBotHelpRequest
  /** 参考 bindSeatUIs 的座位顺序，本地兜底和按钮下标共用这份顺序。 */
  seatOrder?: number[]
  /** 本地兜底判断救援目标时用的阵营关系；未知关系不能当成敌人。 */
  relationOf?: (seat: unknown) => AutoBotRelation
}

/** 参考 R0 的三种结果；null 表示该步骤没有可执行内容，继续看下一步。 */
export type OfficialStepStatus =
  | 'acted'
  | 'waiting'
  | 'invalid'
  | 'absent'
  | null

/** 同一份 CurStepHelpData 里同一个 target 只点一次；推荐对象重建后允许重新尝试。 */
const targetAttempts = new WeakMap<object, WeakSet<object>>()
/** 同一弃牌上下文最多点击 10 次，防止界面不推进时无限重复。 */
const discardAttempts = new WeakMap<object, number>()
/** 虚拟牌展示和单牌确认只提交一次，选择上下文复用时不重复点确认。 */
const virtualShowSubmitted = new WeakSet<object>()
const singleSelectSubmitted = new WeakSet<object>()

function record(value: unknown): NativeRecord | null {
  return value && (typeof value === 'object' || typeof value === 'function')
    ? (value as NativeRecord)
    : null
}

function sameId(left: unknown, right: unknown): boolean {
  return String(left) === String(right)
}

function cardOf(ui: unknown): NativeRecord | null {
  return record(record(ui)?.Card) ?? record(ui)
}

function seatHp(ui: unknown): number {
  const seat = seatRecord(ui)
  return Number(seat?.currentHp ?? seat?.CurrentHp ?? NaN)
}

function seatDead(ui: unknown): boolean {
  return seatRecord(ui)?.isDead === true || seatRecord(ui)?.IsDead === true
}

/** 参考 bindSeatUIs 的 figure：是否与第一个座位同阵营。 */
function sameFigureAsFirst(ui: unknown, seats: unknown[]): boolean {
  const first = seatRecord(seats[0])
  const seat = seatRecord(ui)
  if (!first || !seat) return false
  return sameId(
    first.figure ?? first.Figure ?? 0,
    seat.figure ?? seat.Figure ?? 0,
  )
}

/** 座位阵营值；包体大小写字段都认。 */
function seatFigure(ui: unknown): number {
  const seat = seatRecord(ui)
  return Number(seat?.figure ?? seat?.Figure ?? 0) || 0
}

/** 参考 aZ：优先读 general.CardName，其次武将字典；这里只覆盖界面能读到的来源。 */
function generalNameOf(ui: unknown): string {
  const seat = seatRecord(ui)
  const direct = record(seat?.general)?.CardName
  if (direct !== undefined && direct !== null && String(direct).trim())
    return String(direct).trim()
  return String(record(ui)?.generalName ?? '').trim()
}

/** 参考 xu.seatUIs：本地兜底和阵营判断只看未隐藏座位。 */
function visibleSeats(ui: AutoBotInteraction): unknown[] {
  return ui.seats.filter((seatUi) => {
    const seat = seatRecord(seatUi)
    return seat?.isHide !== true && seat?.IsHide !== true
  })
}

/** 按参考 Z8：字符串相等就视为同一张牌或同一个座位。 */
function findCardUi(ui: AutoBotInteraction, cardId: number): unknown {
  return readPlayCardUis(ui.container).find((card) =>
    sameId(cardIdOf(card), cardId),
  )
}

/** 参考 dE：用已选牌号反查牌名；界面没有牌对象时返回空串。 */
function cardNameById(
  ui: AutoBotInteraction,
  cardId: number | undefined,
): string {
  if (cardId === undefined) return ''
  const found = findCardUi(ui, cardId)
  return found ? cardNameOf(found) : ''
}

/** 参考 R0 的 target 分支：target 是选项、按钮、牌或座位时，按原生入口点一次。 */
export function executeOfficialTarget(
  ui: AutoBotInteraction,
): OfficialStepStatus {
  const target = record(ui.help.target)
  const data = record(ui.help.data)
  if (!target || !data) return null
  const attempts = targetAttempts.get(data)
  if (attempts?.has(target)) return null
  const markAttempted = (): void => {
    if (attempts) {
      attempts.add(target)
      return
    }
    const created = new WeakSet<object>()
    created.add(target)
    targetAttempts.set(data, created)
  }
  // 选项按钮必须由 selector.btnClick 提交，直接派发 mousedown 不会进入游戏回包。
  if (
    ui.selector?.visible &&
    Array.isArray(ui.selector.btnList) &&
    ui.selector.btnList.includes(target)
  ) {
    if (
      !isReferenceButtonEnabled(target) ||
      typeof ui.selector.btnClick !== 'function'
    )
      return 'waiting'
    try {
      ;(ui.selector.btnClick as (item: unknown) => void)(target)
      markAttempted()
      return 'acted'
    } catch {
      return 'waiting'
    }
  }
  if (ui.buttons.includes(target)) {
    if (
      !isReferenceButtonEnabled(target) ||
      typeof target.onClick !== 'function'
    )
      return 'waiting'
    try {
      ;(target.onClick as () => void).call(target)
      markAttempted()
      return 'acted'
    } catch {
      return 'waiting'
    }
  }
  // target 只是推荐里的牌或座位数据时，交给后面的 cardIds/seatIds 映射，不重复点击。
  const targetCardId = cardIdOf(target)
  const targetCardMatched =
    (targetCardId !== undefined &&
      ui.help.cardIds.some((id) => sameId(id, targetCardId))) ||
    ui.help.cardUis.includes(target)
  if (targetCardMatched) return null
  const targetSeatId = seatIdOf(target)
  if (
    targetSeatId !== undefined &&
    ui.help.seatIds.some((id) => sameId(id, targetSeatId))
  )
    return null
  if (isActivated(target) === false) return 'waiting'
  if (
    isTaoRescuePrompt(ui, ui.lastSpell) &&
    record(record(target)?.seat ?? record(target)?.Seat) &&
    !canRescue(ui, target)
  )
    return 'waiting'
  if (
    isBeneficialTargetPrompt(ui) &&
    record(record(target)?.seat ?? record(target)?.Seat) &&
    (ui.relationOf?.(target) ?? 'unknown') === 'enemy'
  )
    return 'waiting'
  if (!clickCardUiNative(target)) return null
  markAttempted()
  return 'acted'
}

/** 参考 R0 的技能步骤：推荐技能存在且未选中时点击，未激活则等待。 */
function executeOfficialSkill(ui: AutoBotInteraction): OfficialStepStatus {
  if (!ui.help.skillId) return null
  const skill = ui.skills.find((item) =>
    sameId(skillIdOf(item), ui.help.skillId),
  )
  if (!skill || isSelected(skill)) return null
  if (isActivated(skill) !== true) return 'waiting'
  clickSkillItem(skill)
  return 'acted'
}

/** 参考 R0 的选牌步骤：按推荐牌号映射到 UI，逐张点击；没有剩余步骤时顺手点确认。 */
function executeOfficialCards(ui: AutoBotInteraction): OfficialStepStatus {
  const help = ui.help
  if (!help.cardIds.length && !help.cardUis.length) return null
  const container = ui.container
  const pool = readPlayCardUis(container)
  const cards = help.cardIds.length
    ? help.cardIds.map((id, index) => {
        const official = help.cardUis.find((card) => sameId(cardIdOf(card), id))
        if (official) return official
        if (help.skillId && help.cardUis[index]) return help.cardUis[index]
        const fromPool = pool.find((card) => sameId(cardIdOf(card), id))
        if (fromPool) return fromPool
        const getCardUiBy = record(container)?.getCardUiBy
        if (typeof getCardUiBy !== 'function') return undefined
        try {
          return (getCardUiBy as (...args: unknown[]) => unknown).call(
            container,
            id,
            false,
            pool,
          )
        } catch {
          return undefined
        }
      })
    : help.cardUis.slice()
  if (cards.some((card) => !card)) return 'waiting'
  const next = cards.find(
    (card) =>
      !isSelected(card) && typeof record(card)?.CardUI_Click === 'function',
  )
  if (next) {
    if (isActivated(next) === false) return 'waiting'
    try {
      ;(record(next)!.CardUI_Click as (value: unknown) => void)(null)
    } catch {
      return 'waiting'
    }
    // 只选一张且没有目标/选项时，参考会直接点确定，避免多等一拍。
    if (
      !help.seatIds.length &&
      !help.buttonName &&
      help.optionIndex === undefined &&
      !ui.selector?.visible
    ) {
      const ok = findReferenceButton(ui.buttons, 'btnOK')
      if (ok) clickReferenceButton(ok)
    }
    return 'acted'
  }
  const selectedIds = readSelectedCardIds(ui.self)
  const allSelected =
    cards.every(isSelected) ||
    (help.cardIds.length > 0 &&
      help.cardIds.every((id) =>
        selectedIds.some((selected) => sameId(selected, id)),
      ))
  return allSelected ? null : 'waiting'
}

/** 参考 R0 的目标座位步骤：逐个点未选中的座位，单选时设置 AutoSelectProtect。 */
function executeOfficialSeats(ui: AutoBotInteraction): OfficialStepStatus {
  const help = ui.help
  if (!help.seatIds.length) return null
  const mapped = help.seatIds.map((id) =>
    ui.seats.find((seat) => sameId(seatIdOf(seat), id)),
  )
  if (mapped.some((seat) => !seat)) return 'waiting'
  // 增益/给牌/求桃救援不能把目标给敌人；敌意目标不能打小杀误荐的已知队友（铁索连环除外）。
  const selectedName =
    readSelectedCardIds(ui.self)
      .map((id) => cardNameById(ui, id))
      .find(Boolean) ?? ''
  const rescuePrompt =
    isTaoRescuePrompt(ui, ui.lastSpell) || isRescueCardExact(selectedName)
  const isChain = (
    AUTO_BOT_CARD_NAMES_IRON_CHAIN as readonly string[]
  ).includes(selectedName)
  const selfSeatId = seatIdOf(ui.self)
  const seats = rescuePrompt
    ? mapped.filter((seat) => canRescue(ui, seat))
    : isBeneficialTargetPrompt(ui)
      ? mapped.filter(
          (seat) => (ui.relationOf?.(seat) ?? 'unknown') !== 'enemy',
        )
      : isChain
        ? mapped
        : mapped.filter(
            (seat) =>
              (ui.relationOf?.(seat) ?? 'unknown') !== 'ally' ||
              (selfSeatId !== undefined && sameId(seatIdOf(seat), selfSeatId)),
          )
  if (!seats.length) return 'waiting'
  const next = seats.find((seat) => !isSelected(seat))
  if (next && isActivated(next) !== false) {
    const handler = record(next)?.seatClickHandler
    try {
      if (typeof handler === 'function') (handler as () => void).call(next)
      else if (!clickSeatViaEvent(next)) return 'waiting'
    } catch {
      return 'waiting'
    }
    if (seats.length === 1)
      (record(next) as NativeRecord).AutoSelectProtect = true
    return 'acted'
  }
  if (help.seatIdsRequireSelection && seats.some((seat) => !isSelected(seat)))
    return 'waiting'
  return null
}

/** 参考 R0 的按钮步骤：优先按选项 sendData/名字匹配，其次点按钮栏。 */
function executeOfficialButton(ui: AutoBotInteraction): OfficialStepStatus {
  const name = ui.help.buttonName
  if (!name) return null
  if (ui.selector?.visible && Array.isArray(ui.selector.btnList)) {
    const option = (ui.selector.btnList as unknown[]).find((item) => {
      const optionRecord = record(item)
      if (!optionRecord) return false
      const sendData = record(optionRecord.data)?.sendData
      return sameId(optionRecord.name, name) || sameId(sendData, name)
    })
    if (option) {
      if (
        !isReferenceButtonEnabled(option) ||
        typeof ui.selector.btnClick !== 'function'
      )
        return 'waiting'
      try {
        ;(ui.selector.btnClick as (item: unknown) => void)(option)
        return 'acted'
      } catch {
        return 'waiting'
      }
    }
  }
  const button = findReferenceButton(ui.buttons, name)
  if (!button) return 'waiting'
  return clickReferenceButton(button) ? 'acted' : 'waiting'
}

/** 参考 R0 的选项步骤：optionIndex 指向的按钮必须启用且 selector 支持 btnClick。 */
function executeOfficialOption(ui: AutoBotInteraction): OfficialStepStatus {
  const index = ui.help.optionIndex
  if (!ui.selector?.visible || index === undefined) return null
  return clickReferenceSelectorOption(ui.selector, index) ? 'acted' : 'waiting'
}

/**
 * 参考 R0：官方推荐按 target、技能、牌、目标、按钮、选项、确认的顺序执行。
 * 每个分支返回 acted/waiting 后会立即结束本拍，避免同一步重复执行。
 */
export function executeOfficialStep(
  ui: AutoBotInteraction,
): OfficialStepStatus {
  if (!ui.help.actionable) return 'absent'
  const target = executeOfficialTarget(ui)
  if (target) return target
  const skill = executeOfficialSkill(ui)
  if (skill) return skill
  const cards = executeOfficialCards(ui)
  if (cards) return cards
  const seats = executeOfficialSeats(ui)
  if (seats) return seats
  const button = executeOfficialButton(ui)
  if (button) return button
  const option = executeOfficialOption(ui)
  if (option) return option
  return clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK'))
    ? 'acted'
    : 'waiting'
}

/** 选择弹窗兜底：优先点非取消项，所有可用项都标成取消时再点第一个可用项。 */
function clickFallbackSelectorOption(
  selector: AutoBotInteraction['selector'],
): boolean {
  if (
    !selector?.visible ||
    !Array.isArray(selector.btnList) ||
    typeof selector.btnClick !== 'function'
  )
    return false
  const enabled = (selector.btnList as unknown[]).filter(
    isReferenceButtonEnabled,
  )
  const choice =
    enabled.find((option) => !isCancelSelectorOption(option)) ?? enabled[0]
  if (!choice) return false
  try {
    ;(selector.btnClick as (item: unknown) => void)(choice)
    return true
  } catch {
    return false
  }
}

/** 按顺序取按钮栏里可见且启用的按钮。 */
function enabledFallbackButtons(
  ui: AutoBotInteraction,
  order: readonly number[],
): NativeRecord[] {
  return order
    .map((index) => record(ui.buttons[index]))
    .filter(
      (button): button is NativeRecord =>
        !!button &&
        button.visible !== false &&
        isReferenceButtonEnabled(button),
    )
}

/**
 * 操作栏兜底只先点普通操作按钮，不点取消、不出和结束出牌按钮；
 * 出牌阶段选牌后确定按钮可能还没启用，要留给后面选目标步骤，不能提前取消或结束回合。
 */
function clickFallbackActionButtonInOrder(
  ui: AutoBotInteraction,
  order: readonly number[],
): boolean {
  const choice =
    enabledFallbackButtons(ui, order).find(
      (button) => !isPassOperationButton(button),
    ) ?? null
  return choice ? clickReferenceButton(choice) : false
}

/**
 * 没有普通操作可做时才点取消、不出或结束出牌按钮；
 * 没有任何可用按钮时返回 false，避免无牌可出的响应询问一直等到读条结束。
 */
function clickFallbackPassButtonInOrder(
  ui: AutoBotInteraction,
  order: readonly number[],
): boolean {
  const enabled = enabledFallbackButtons(ui, order)
  const choice =
    enabled.find((button) => isPassOperationButton(button)) ??
    enabled[0] ??
    null
  return choice ? clickReferenceButton(choice) : false
}

/**
 * 本地兜底的目标座位顺序：先按敌我关系，敌方优先、友方最后；
 * 身份明确时反贼优先主忠，主忠优先反贼，其次按体力从低到高，最后保持原座位顺序。
 */
function fallbackSeatOrder(
  ui: AutoBotInteraction,
  order: readonly number[],
  options: { excludeAllies?: boolean } = {},
): number[] {
  const relationOf = ui.relationOf ?? (() => 'unknown')
  const selfFigure = seatFigure(seatRecord(ui.self))
  const selfSeatId = seatIdOf(ui.self)
  const relationRank = (relation: AutoBotRelation): number => {
    if (relation === 'enemy') return 0
    if (relation === 'unknown') return 1
    return 2
  }
  const targetRank = (figure: number): number => {
    if (selfFigure === 3)
      return figure === 1 ? 0 : figure === 2 ? 1 : figure === 4 ? 2 : 3
    if (selfFigure === 1 || selfFigure === 2)
      return figure === 3 ? 0 : figure === 4 ? 1 : 2
    return 0
  }
  const rows = order
    .map((seatId, index) => {
      const seat = ui.seats.find((item) => sameId(seatIdOf(item), seatId))
      if (!seat) return null
      const relation = relationOf(seat)
      // 敌意选牌不能把已确认的队友当候选；没有敌人可打时宁可取消，也不误伤队友。
      if (
        options.excludeAllies &&
        relation === 'ally' &&
        !(selfSeatId !== undefined && sameId(seatId, selfSeatId))
      )
        return null
      const hp = Number(
        seatRecord(seat)?.currentHp ?? seatRecord(seat)?.CurrentHp ?? NaN,
      )
      return {
        seatId,
        index,
        relation,
        figure: seatFigure(seat),
        hp: Number.isFinite(hp) ? hp : Number.POSITIVE_INFINITY,
      }
    })
    .filter(
      (
        row,
      ): row is {
        seatId: number
        index: number
        relation: AutoBotRelation
        figure: number
        hp: number
      } => !!row,
    )
  rows.sort(
    (left, right) =>
      relationRank(left.relation) - relationRank(right.relation) ||
      targetRank(left.figure) - targetRank(right.figure) ||
      left.hp - right.hp ||
      left.index - right.index,
  )
  return rows.map((row) => row.seatId)
}

function selectSeatContextOf(ui: AutoBotInteraction): NativeRecord | null {
  return record(ui.self.SelectSeatContext) ?? record(ui.self.selectSeatContext)
}

/** 当前选目标所属的技能：选牌上下文、选座上下文和选项弹窗都可能是它的来源。 */
function currentSelectSkillOf(ui: AutoBotInteraction): NativeRecord | null {
  const seatContext = selectSeatContextOf(ui)
  const selectorSpell = ui.selector?.visible ? record(ui.selector.spell) : null
  return (
    selectorSpell ??
    record(ui.selectContext?.Skill) ??
    record(seatContext?.Skill) ??
    record(seatContext?.skill)
  )
}

function skillFlagOf(skill: NativeRecord | null, key: string): boolean {
  if (!skill) return false
  try {
    return skill[key] === true
  } catch {
    return false
  }
}

const SUPPORT_SKILL_PATTERN =
  /木牛|辎重|束辎|束韬|仁德|明鉴|明策|资援|援资|良助|应援|荐才|让贤|周济|支援|结姻|青囊|安恤|仁心/

/**
 * 当前选目标是否是增益/配合类目标：木牛流马、给牌/友方用途，或束辎、仁德等支援技能。
 * 这类目标只从友方和未知关系里选，不能按攻击目标的敌方优先顺序传给敌人；
 * 若当前步骤已明确标记为攻击用途（如束辎后续令队友出杀），仍按攻击目标处理。
 */
function isBeneficialTargetPrompt(ui: AutoBotInteraction): boolean {
  const seatContext = selectSeatContextOf(ui)
  const skill = currentSelectSkillOf(ui)
  const skillId = Number(
    skillIdOf(skill) ??
      skill?.ID ??
      skill?.Id ??
      ui.selectContext?.SpecifySkillId ??
      0,
  )
  if (skillId === AUTO_BOT_WOOD_OX_SKILL_ID) return true
  const purpose = String(
    ui.selectContext?.Purpose ??
      ui.selectContext?.purpose ??
      seatContext?.Purpose ??
      seatContext?.purpose ??
      skill?.Purpose ??
      skill?.SelectPurpose ??
      '',
  )
  if (purpose === AUTO_BOT_SELECT_PURPOSE_DEAL) return false
  if (
    purpose === AUTO_BOT_SELECT_PURPOSE_GIVE ||
    /give|help|buff|ally|friend|heal|recover|marry/i.test(purpose)
  )
    return true
  if (
    skillFlagOf(skill, 'UsefulEffect') ||
    skillFlagOf(skill, 'UsefulChooseEffect') ||
    skillFlagOf(skill, 'FriendSkill') ||
    skillFlagOf(skill, 'IsFriendSkill') ||
    skillFlagOf(skill, 'Beneficial')
  )
    return true
  const name = String(skill?.Name ?? skill?.SkillName ?? '')
  if (SUPPORT_SKILL_PATTERN.test(name)) return true
  // 结姻等多步技能在第二步选目标时，selectContext.Skill 可能为空；从最近发动的技能或询问文案继续识别。
  const activeSpell = ui.lastSpell
  const activeSkill =
    record(activeSpell?.Skill) ?? record(activeSpell?.Spell) ?? activeSpell
  const activeName = String(
    activeSkill?.Name ?? activeSkill?.SkillName ?? activeSkill?.SpellName ?? '',
  )
  if (SUPPORT_SKILL_PATTERN.test(activeName)) return true
  return /结姻|束辎|援资|仁德/.test(String(ui.selectContext?.message ?? ''))
}

/** 参考 this.seat(...order)：全部能按座位号匹配时转成下标，否则直接把参数当下标。 */
function clickSeatInOrder(
  ui: AutoBotInteraction,
  order: readonly number[],
  options: { skipSelected?: boolean } = {},
): boolean {
  const mapped = order.map((id) =>
    ui.seats.findIndex((seat) => sameId(seatIdOf(seat), id)),
  )
  const indices = mapped.every((index) => index >= 0) ? mapped : order
  for (const index of indices) {
    const uiAt = ui.seats[index as number]
    if (!uiAt || !isActivated(uiAt)) continue
    if (options.skipSelected && isSelected(uiAt)) continue
    clickSeatViaEvent(uiAt)
    return true
  }
  return false
}

/** 当前选目标技能要求的最少人数（如缔盟为 2）；没有选座需求时返回 0。 */
function requiredSeatCountOf(ui: AutoBotInteraction): number {
  const skill = currentSelectSkillOf(ui)
  const seatContext = selectSeatContextOf(ui)
  const configured = Number(
    skill?.TargetCountMin ??
      skill?.targetCountMin ??
      seatContext?.TargetCountMin ??
      seatContext?.MinSeatCount ??
      0,
  )
  if (configured > 0) return configured
  const hasActivatedSeat = ui.seats.some((seat) => isActivated(seat) === true)
  return hasActivatedSeat ? 1 : 0
}

function chosenSeatCountOf(ui: AutoBotInteraction): number {
  const fromSeats = selectedSeatIds(ui.seats).length
  if (fromSeats > 0) return fromSeats
  const skill = currentSelectSkillOf(ui)
  const selector =
    record(skill?.TargetSelector) ?? record(skill?.targetSelector)
  return (
    Number(selector?.SelectedSeatCount ?? selector?.selectedSeatCount ?? 0) || 0
  )
}

const BAONUE_SKILLS = [112, 950]
const TAO_SKILL = 3

export function declineRebelLordAid(
  ui: AutoBotInteraction,
  selfSeat: unknown,
  lastSpell: unknown,
): boolean {
  if (seatFigure(selfSeat) !== 3) return false
  const selector = ui.selector
  const context = ui.selectContext
  const skill = selector?.visible ? selector.spell : context?.Skill
  const skillId =
    skillIdOf(skill) ??
    (selector?.visible ? 0 : Number(context?.SpecifySkillId))
  const baonue = BAONUE_SKILLS.includes(skillId)
  if (selector?.visible && !baonue) return false
  const lord = visibleSeats(ui).find(
    (seat) => seatFigure(seat) === 1 && !seatDead(seat),
  )
  if (!lord) return false
  if (selector?.visible) {
    const options = Array.isArray(selector.btnList) ? selector.btnList : []
    const decline = options.findIndex((option) => {
      const button = record(option)
      const data = record(button?.data) ?? record(button?.Data)
      return (
        isReferenceButtonEnabled(option) &&
        (button?.name === 'btnCancel' ||
          data?.sendData === 0 ||
          data?.sendData === '0' ||
          data?.label === '不发动')
      )
    })
    if (decline >= 0) clickReferenceSelectorOption(selector, decline)
    return true
  }
  if (ui.bar?.visible === false) return false
  if (!baonue) {
    const tao =
      skillId === TAO_SKILL || Number(context?.SpecifySkillId) === TAO_SKILL
    if (/弃置/.test(String(context?.message ?? '')) || (!tao && skillId > 0))
      return false
    const spell = skillIdOf(lastSpell) === TAO_SKILL ? record(lastSpell) : null
    if (
      !tao &&
      !spell &&
      !readPlayCardUis(ui.container).some(
        (card) =>
          (isActivated(card) || isSelected(card)) &&
          spellIdOf(card) === TAO_SKILL,
      )
    )
      return false
    const targets =
      record(skill)?.LastUseTargetFromServer ?? spell?.LastUseTargetFromServer
    const target = Array.isArray(targets) ? targets[0] : undefined
    if (target != null && !sameId(target, seatIdOf(lord))) return false
    if (
      !(
        seatHp(lord) <= 0 ||
        Number(seatRecord(lord)?.NeedTaoCount) > 0 ||
        seatRecord(lord)?.isDying === true
      )
    )
      return false
    if (
      target == null &&
      (seatHp(selfSeat) <= 0 ||
        visibleSeats(ui).some(
          (seat) => seat !== lord && !seatDead(seat) && seatHp(seat) <= 0,
        ))
    )
      return false
  }
  clickReferenceButton(findReferenceButton(ui.buttons, 'btnCancel'))
  return true
}

/** 座位是否正在等待桃救：游戏在求桃目标上设置 IsAskingTao，血量归零时 NeedTaoCount 为正。 */
function isDyingRescueSeat(ui: unknown): boolean {
  const seat = seatRecord(ui)
  if (!seat || seatDead(ui)) return false
  if (seat.IsAskingTao === true || seat.isAskingTao === true) return true
  const needTao = Number(seat.NeedTaoCount ?? seat.needTaoCount)
  if (Number.isFinite(needTao) && needTao > 0) return true
  return seatHp(ui) <= 0 || seat.isDying === true || seat.IsDying === true
}

/** 当前询问是否在让本人对濒死角色使用桃，用于拦住救敌人的操作。 */
function isTaoRescuePrompt(
  ui: AutoBotInteraction,
  activeSpell?: NativeRecord | null,
): boolean {
  if (
    skillIdOf(activeSpell) === TAO_SKILL &&
    visibleSeats(ui).some(isDyingRescueSeat)
  )
    return true
  const context = ui.selectContext
  const selector = ui.selector
  const skill = selector?.visible ? selector.spell : context?.Skill
  const skillId = Number(skillIdOf(skill) ?? context?.SpecifySkillId ?? 0)
  if (skillId === TAO_SKILL) return true
  if (
    readPlayCardUis(ui.container).some(
      (card) =>
        (isActivated(card) || isSelected(card)) &&
        spellIdOf(card) === TAO_SKILL,
    )
  )
    return true
  return /濒死|求桃|使用.{0,2}桃|一张桃/.test(String(context?.message ?? ''))
}

function canRescue(ui: AutoBotInteraction, seat: unknown): boolean {
  const selfId = seatIdOf(ui.self)
  return (
    seat === ui.self ||
    (selfId !== undefined && sameId(selfId, seatIdOf(seat))) ||
    ui.relationOf?.(seat) === 'ally'
  )
}

/**
 * 只救自己或明确友方。以当前求桃标记为准，不沿用上次技能目标。
 * 普通回合有可用桃不等于求桃；拒救时没有取消按钮就等下一次轮询。
 */
export function declineEnemyRescue(
  ui: AutoBotInteraction,
  gameContext: unknown,
): boolean {
  const context = record(gameContext)
  const activeSpell = record(
    context?.LastActivateSpell ?? context?.lastActivateSpell,
  )
  const dying = visibleSeats(ui).filter(isDyingRescueSeat)
  const asking = dying.filter((seat) => {
    const value = seatRecord(seat)
    return value?.IsAskingTao === true || value?.isAskingTao === true
  })
  const message = String(ui.selectContext?.message ?? '')
  if (!dying.length && !/濒死|求桃|救援|救助|使用.{0,2}桃.*救/.test(message))
    return false
  if (!isTaoRescuePrompt(ui, activeSpell) && !asking.length) return false
  const candidates = asking.length ? asking : dying
  if (candidates.length === 1 && canRescue(ui, candidates[0])) return false
  const selector = ui.selector
  if (selector?.visible) {
    const options: unknown[] = Array.isArray(selector.btnList)
      ? selector.btnList
      : []
    const decline = options.findIndex((option) => {
      if (!isReferenceButtonEnabled(option)) return false
      if (isCancelSelectorOption(option)) return true
      const button = record(option)
      const data = record(button?.data) ?? record(button?.Data)
      return /不出|不救/.test(
        String(data?.label ?? button?.label ?? button?.text ?? ''),
      )
    })
    if (decline >= 0) clickReferenceSelectorOption(selector, decline)
    return true
  }
  if (ui.bar?.visible === false) return true
  const cancel = ui.buttons
    .map(record)
    .find(
      (button) =>
        button &&
        button.visible !== false &&
        isReferenceButtonEnabled(button) &&
        (button.name === 'btnCancel' ||
          /^(取消|不出|放弃|不救)$/.test(
            String(button.label ?? button.text ?? '').trim(),
          )),
    )
  if (cancel) clickReferenceButton(cancel)
  return true
}

/** 桃/粽/生死是救援牌，本地选择目标时只允许给自己或已知友方。 */
function isRescueCardExact(name: string): boolean {
  return (AUTO_BOT_CARD_NAMES_RESCUE as readonly string[]).includes(name)
}

/** 桃/粽/生死在非敌人濒死时切换救人按钮顺序；落井仍按参考的 AI/同阵营条件。 */
function isRescueCardName(ui: AutoBotInteraction, name: string): boolean {
  const seats = visibleSeats(ui)
  const rescue =
    isRescueCardExact(name) &&
    seats.some((seat) => canRescue(ui, seat) && isDyingRescueSeat(seat))
  const fallWell =
    (AUTO_BOT_CARD_NAMES_FALL_WELL as readonly string[]).includes(name) &&
    seats.some((seat) => {
      const ai = seatAiOf(seat)
      return (
        (ai <= 1 || sameFigureAsFirst(seat, seats)) &&
        !seatDead(seat) &&
        seatHp(seat) <= 0
      )
    })
  return rescue || fallWell
}

/**
 * 救援只选自己和已知友方；其他增益仍允许未知关系排在友方之后。
 * 这样即使参考脚本的默认座位顺序是敌方优先，也不会把桃或生死交给敌人。
 */
function rescueSeatOrder(
  ui: AutoBotInteraction,
  order: readonly number[],
  rescue = false,
): number[] {
  const relationOf = ui.relationOf ?? (() => 'unknown')
  const allies: number[] = []
  const unknowns: number[] = []
  for (const id of order) {
    const seat = ui.seats.find((item) => sameId(seatIdOf(item), id))
    if (!seat) continue
    const relation = relationOf(seat)
    if (rescue ? !canRescue(ui, seat) : relation === 'enemy') continue
    const seatId = seatIdOf(seat)
    if (seatId === undefined) continue
    if (relation === 'ally') allies.push(seatId)
    else unknowns.push(seatId)
  }
  return [...allies, ...unknowns]
}

/** 取消已选中的无目标锦囊，避免选牌卡在手里拖到回合结束。 */
function clearTargetlessTrickSelection(ui: AutoBotInteraction): void {
  if (!ui.container) return
  const selectedIds = readSelectedCardIds(ui.self)
  for (const card of readPlayCardUis(ui.container)) {
    const selected =
      isSelected(card) ||
      (selectedIds.length > 0 &&
        selectedIds.some((id) => sameId(id, cardIdOf(card))))
    if (selected && isTargetlessTrick(card, ui.seats)) setSelected(card, false)
  }
}

/** 本人出牌阶段点一个可用主动技能；选牌、选目标和确认由后续兜底继续处理。 */
function clickFallbackPlaySkill(ui: AutoBotInteraction): boolean {
  const purpose = String(
    record(ui.selectContext)?.Purpose ??
      record(ui.selectContext)?.purpose ??
      '',
  )
  if (purpose !== AUTO_BOT_SELECT_PURPOSE_DEAL) return false
  const skill = ui.skills.find(
    (item) =>
      isRecordVisible(item) && isActivated(item) === true && !isSelected(item),
  )
  return skill ? clickSkillItem(skill) : false
}

/**
 * 参考 R1：本地兜底按已选牌、牌名、座位顺序和按钮下标执行。
 * 选项先避开取消项；普通目标按敌我和身份挑敌方目标，桃、粽、生死只选自己和已知友方。
 * 选择器、跳过选牌、已选牌确认和普通出牌都按参考顺序尝试。
 */
export function executeLocalFallback(
  ui: AutoBotInteraction,
  modeFlag: number,
  options: {
    allowPassButtons?: boolean
    skipTargetlessTricks?: boolean
    allowPlaySkill?: boolean
  } = {},
): boolean {
  const allowPassButtons = options.allowPassButtons !== false
  if (ui.selector?.visible) {
    clickFallbackSelectorOption(ui.selector)
    return true
  }
  const context = ui.selectContext
  const minimum = Number(context?.SelectCountMin) || 0
  const maximum = Number(context?.SelectCountMax) || 0
  const beneficialTarget = isBeneficialTargetPrompt(ui)
  if (
    Number(context?.SpecifySkillId) === SKIP_SELECT_SKILL_ID &&
    minimum === 0 &&
    maximum === 0
  ) {
    if (beneficialTarget) {
      if (selectedSeatIds(ui.seats).length > 0) {
        clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK'))
        return true
      }
      const friendlyOrder = rescueSeatOrder(ui, ui.seatOrder ?? [])
      if (friendlyOrder.length && clickSeatInOrder(ui, friendlyOrder))
        return true
    }
    const cancel = findReferenceButton(ui.buttons, 'btnCancel')
    if (cancel) clickReferenceButton(cancel)
    return true
  }
  if (options.skipTargetlessTricks) clearTargetlessTrickSelection(ui)
  // 参考先记录已选牌，再调用 card()；card() 可能顺手选中第一张激活牌。
  const selectedBefore = readSelectedCardIds(ui.self)
  const picked = selectFirstActivatedCard(
    ui.container,
    options.skipTargetlessTricks
      ? (card) => !isTargetlessTrick(card, ui.seats)
      : undefined,
  )
  const pickedSomething = picked !== null
  if (selectedBefore.length) {
    const selectedName = cardNameById(ui, selectedBefore[0])
    const selectedIsRescue = isRescueCardExact(selectedName)
    let selectedSeatOrder = fallbackSeatOrder(ui, ui.seatOrder ?? [], {
      excludeAllies: !beneficialTarget && !selectedIsRescue,
    })
    if (selectedIsRescue || beneficialTarget) {
      selectedSeatOrder = rescueSeatOrder(
        ui,
        ui.seatOrder ?? [],
        selectedIsRescue,
      )
      // 桃/生死和木牛流马等增益目标先点友方，不能直接点确定交给默认的敌方目标。
      const seatContext = selectSeatContextOf(ui)
      if (
        seatContext &&
        selectedSeatIds(ui.seats).length === 0 &&
        clickSeatInOrder(ui, selectedSeatOrder)
      )
        return true
    }
    if (clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK')))
      return true
    clickSeatInOrder(ui, selectedSeatOrder)
    if (clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK')))
      return true
    clickReferenceButton(findReferenceButton(ui.buttons, 'btnCancel'))
    return true
  }
  const firstName = cardNameById(ui, picked?.[0])
  // 参考 R1 的座位顺序和按钮下标是两套：铁索只影响座位，救人类牌只影响按钮顺序。
  const rescuePrompt =
    isRescueCardName(ui, firstName) || isTaoRescuePrompt(ui, ui.lastSpell)
  let seatOrder = fallbackSeatOrder(ui, ui.seatOrder ?? [], {
    excludeAllies: !beneficialTarget && !rescuePrompt,
  })
  if (beneficialTarget) seatOrder = rescueSeatOrder(ui, ui.seatOrder ?? [])
  if ((AUTO_BOT_CARD_NAMES_IRON_CHAIN as readonly string[]).includes(firstName))
    seatOrder = []
  if (isRescueCardExact(firstName) || isTaoRescuePrompt(ui, ui.lastSpell))
    seatOrder = rescueSeatOrder(ui, ui.seatOrder ?? [], true)
  if (beneficialTarget && selectedSeatIds(ui.seats).length > 0) {
    clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK'))
    return true
  }
  let buttonOrder: readonly number[] = AUTO_BOT_DEFAULT_BUTTON_ORDER
  if (isRescueCardName(ui, firstName))
    buttonOrder = AUTO_BOT_RESCUE_BUTTON_ORDER
  if (modeFlag === AUTO_BOT_MODE_FLAG_HUANG_GAI)
    buttonOrder = AUTO_BOT_FAST_MODE_BUTTON_ORDER
  // 缔盟等多目标技能在选够人数前“确定”也可能可点；先补齐未选中的目标，避免反复点确定被拦下或把同一座位选上又取消。
  if (
    !beneficialTarget &&
    chosenSeatCountOf(ui) < requiredSeatCountOf(ui) &&
    clickSeatInOrder(ui, seatOrder, { skipSelected: true })
  )
    return true
  if (
    !beneficialTarget &&
    allowPassButtons &&
    clickFallbackActionButtonInOrder(ui, buttonOrder)
  )
    return true
  const seatClicked = clickSeatInOrder(ui, seatOrder, { skipSelected: true })
  if (beneficialTarget && seatClicked) {
    clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK'))
    return true
  }
  const hasSelection =
    pickedSomething || readSelectedCardIds(ui.self).length > 0
  // 烧条出牌时没选中东西不能点确定，避免把按钮栏里的结束出牌当成确认。
  if (
    !beneficialTarget &&
    (allowPassButtons || hasSelection) &&
    clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK'))
  )
    return true
  if (readSelectedCardIds(ui.self).length) return true
  if (
    !hasSelection &&
    options.allowPlaySkill !== false &&
    clickFallbackPlaySkill(ui)
  )
    return true
  const buttonClicked = allowPassButtons
    ? clickFallbackPassButtonInOrder(ui, buttonOrder)
    : false
  return pickedSomething || seatClicked || buttonClicked
}

/** 无懈询问的本地兜底：只选中无懈可击并确认，不走全选手牌，避免误选其他手牌。 */
export function executeWuxieFallback(ui: AutoBotInteraction): boolean {
  if (ui.selector?.visible) return clickFallbackSelectorOption(ui.selector)
  if (readSelectedCardIds(ui.self).length > 0) {
    clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK'))
    return true
  }
  const activated = Array.isArray(ui.container?.activatedCardtems)
    ? ui.container.activatedCardtems
    : []
  const pool = activated.length ? activated : readCardUis(ui.container)
  const candidates = pool.filter((card) => isActivated(card) === true)
  const chosen =
    candidates.find((card) => spellIdOf(card) === WUXIE_SPELL_ID) ??
    candidates[0]
  const chosenRecord = record(chosen)
  if (!chosenRecord || typeof chosenRecord.setSelected !== 'function') {
    return false
  }
  try {
    ;(chosenRecord.setSelected as (value: boolean) => void)(true)
  } catch {
    return false
  }
  if (isSelected(chosen)) {
    clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK'))
  }
  return true
}

/** 参考 R5：只有选择上下文明确写“需要弃置 N 张卡牌”时才接管弃牌。 */
export interface DiscardPlan {
  selectContext: NativeRecord
  discardTargets: unknown[]
}

export function readDiscardPlan(ui: AutoBotInteraction): DiscardPlan | null {
  const context = ui.selectContext
  if (!context) return null
  const matched = String(context.message ?? '').match(
    /需要弃置\s*(\d+)\s*张卡牌/,
  )
  if (!matched) return null
  const maximum = Number(context.SelectCountMax)
  const count = maximum > 0 ? maximum : Number(matched[1])
  const activated = ui.container?.activatedCardtems
  const cards = (
    Array.isArray(activated) && activated.length
      ? activated
      : readCardUis(ui.container)
  ).filter((card) => cardIdOf(card) !== undefined)
  if (!cards.length || !(count > 0)) return null
  // 参考按保留优先级从低到高排：未知牌和杀/酒先弃，桃/闪/无懈后弃。
  const keepIndex = (card: unknown): number => {
    const index = AUTO_BOT_DISCARD_KEEP_SPELL_IDS.indexOf(
      spellIdOf(card) as never,
    )
    return index < 0 ? AUTO_BOT_DISCARD_KEEP_SPELL_IDS.length : index
  }
  const sorted = cards
    .slice()
    .sort((left, right) => keepIndex(right) - keepIndex(left))
  const selectedIds = readSelectedCardIds(ui.self)
  const selected = (card: unknown): boolean =>
    isSelected(card) || selectedIds.some((id) => sameId(id, cardIdOf(card)))
  const already = cards.filter(selected)
  const needed = Math.max(0, Math.min(count, cards.length) - already.length)
  return {
    selectContext: context,
    discardTargets: [
      ...already,
      ...sorted.filter((card) => !selected(card)).slice(0, needed),
    ],
  }
}

/** 参考 R6：逐张点未选中牌，全部选中后点确定；同一上下文最多尝试 10 次。 */
export function executeDiscardPlan(
  ui: AutoBotInteraction,
  plan: DiscardPlan,
): boolean {
  const attempts = discardAttempts.get(plan.selectContext) ?? 0
  if (attempts >= AUTO_BOT_DISCARD_MAX_ATTEMPTS) return false
  discardAttempts.set(plan.selectContext, attempts + 1)
  const selectedIds = readSelectedCardIds(ui.self)
  const targetSelected = (card: unknown): boolean =>
    isSelected(card) || selectedIds.some((id) => sameId(id, cardIdOf(card)))
  const clickable = plan.discardTargets.filter(
    (card) =>
      !targetSelected(card) && typeof record(card)?.CardUI_Click === 'function',
  )
  if (clickable.length) {
    const enabled = clickable.filter((card) => isActivated(card) !== false)
    if (!enabled.length) return true
    for (const card of enabled) {
      try {
        ;(record(card)!.CardUI_Click as (value: unknown) => void)(null)
      } catch {
        /* 下一拍重试。 */
      }
    }
  }
  if (plan.discardTargets.every(targetSelected)) {
    const ok = findReferenceButton(ui.buttons, 'btnOK')
    if (ok) clickReferenceButton(ok)
  }
  return true
}

/** 参考 aM：无懈只在延时锦囊落自己、他人单目标指向自己、或自己单目标锦囊被无懈时才需要。 */
export function isWuxieNeeded(
  context: {
    sourceSpellId: number
    sourceSeatId: number
    targets: number[]
    nullificationCount: number
    singleTarget: boolean
  } | null,
  selfId: number,
): boolean {
  if (!context) return false
  if (
    !Number.isInteger(selfId) ||
    !Number.isInteger(context.sourceSeatId) ||
    !Number.isInteger(context.nullificationCount) ||
    context.nullificationCount < 0 ||
    context.targets.length !== 1
  )
    return false
  const target = context.targets[0]
  const even = context.nullificationCount % 2 === 0
  const delayedOnSelf =
    even &&
    target === selfId &&
    AUTO_BOT_DELAYED_TRICK_SPELL_IDS.some((id) => id === context.sourceSpellId)
  const otherTargetsSelf =
    even &&
    context.singleTarget &&
    context.sourceSeatId !== selfId &&
    target === selfId
  const restoreOwn =
    !even && context.singleTarget && context.sourceSeatId === selfId
  return delayedOnSelf || otherTargetsSelf || restoreOwn
}

/** 参考 Zl：技能 3824 展示虚拟牌时，只选 FirstSkillId=7 的虚拟牌并点确定。 */
export function executeVirtualShow(ui: AutoBotInteraction): boolean {
  const context = ui.selectContext
  const container = ui.container
  if (
    Number(record(record(context)?.Skill)?.SkillId) !==
      AUTO_BOT_VIRTUAL_SHOW_SKILL_ID ||
    !container?.IsShowedVirtual ||
    ui.bar?.visible === false
  )
    return false
  if (!context) return true
  if (virtualShowSubmitted.has(context)) return true
  const virtualCards = Array.isArray(container.virtualCardUis)
    ? container.virtualCardUis
    : []
  const chosen = virtualCards.find((card) => {
    const cardData = cardOf(card)
    return (
      cardData?.IsVirtualCard === true &&
      Number(cardData.FirstSkillId) === AUTO_BOT_VIRTUAL_CARD_FIRST_SKILL_ID &&
      record(card)?.destroyed !== true &&
      record(card)?.visible !== false
    )
  })
  if (!chosen) return true
  if (!isSelected(chosen)) {
    if (isActivated(chosen) !== true) return true
    virtualCards
      .filter((card) => card !== chosen && isSelected(card))
      .forEach((card) => setSelected(card, false))
    setSelected(chosen, true)
  }
  const ok = findReferenceButton(ui.buttons, 'btnOK')
  if (ui.selectContext === context && isSelected(chosen) && ok) {
    virtualShowSubmitted.add(context)
    clickReferenceButton(ok)
  }
  return true
}

/** 参考 ZN：技能 3572 只能选一张牌时，从装备和手牌列表里选一张并点确定。 */
export function executeSingleSelect(ui: AutoBotInteraction): boolean {
  const context = ui.selectContext
  const container = ui.container
  if (
    Number(record(record(context)?.Skill)?.SkillId) !==
      AUTO_BOT_SINGLE_SELECT_SKILL_ID ||
    Number(context?.SelectCountMin) !== 1 ||
    Number(context?.SelectCountMax) !== 1 ||
    ui.bar?.visible === false
  )
    return false
  if (!context) return true
  if (singleSelectSubmitted.has(context)) return true
  const cards = [
    ...(Array.isArray(container?.equipCardUis)
      ? (container!.equipCardUis as unknown[])
      : []),
    ...readCardUis(container),
  ]
  const selectedIds = Array.isArray(context.SelectedCardIds)
    ? context.SelectedCardIds
    : []
  const chosenSelected = (card: unknown): boolean =>
    isSelected(card) || selectedIds.some((id) => sameId(id, cardIdOf(card)))
  const chosen = cards.find(
    (card) =>
      record(card) &&
      record(card)?.destroyed !== true &&
      (chosenSelected(card) || isActivated(card) === true),
  )
  if (!chosen) return true
  cards
    .filter((card) => card !== chosen && chosenSelected(card))
    .forEach((card) => setSelected(card, false))
  if (!chosenSelected(chosen)) setSelected(chosen, true)
  const ok = findReferenceButton(ui.buttons, 'btnOK')
  if (ui.selectContext === context && chosenSelected(chosen) && ok) {
    singleSelectSubmitted.add(context)
    clickReferenceButton(ok)
  }
  return true
}

function setSelected(ui: unknown, value: boolean): void {
  const target = record(ui)
  if (!target || typeof target.setSelected !== 'function') return
  try {
    ;(target.setSelected as (selected: boolean) => void)(value)
  } catch {
    /* 下一拍重试。 */
  }
}

/**
 * 参考 dl：技能 3571 的颜色选项按自己的判定牌颜色自动选。
 * 黑色判定牌多于红色时选黑色，否则选红色；没有记录时选红色。
 */
export function executeColorSelector(
  ui: AutoBotInteraction,
  selfId: number,
  judgeCardIds: (seatId: number) => number[],
  isRedCard: (cardId: number) => boolean | null,
): boolean {
  const selector = ui.selector
  if (
    !selector?.visible ||
    Number(record(selector.spell)?.SkillId) !== AUTO_BOT_COLOR_SELECTOR_SKILL_ID
  )
    return false
  let red = 0
  let black = 0
  for (const cardId of judgeCardIds(selfId)) {
    const isRed = isRedCard(cardId)
    if (isRed === true) red += 1
    else if (isRed === false) black += 1
  }
  const choice =
    black > red ? AUTO_BOT_COLOR_OPTION_BLACK : AUTO_BOT_COLOR_OPTION_RED
  const options = Array.isArray(selector.btnList)
    ? (selector.btnList as unknown[])
    : []
  const option = options.find((item) => {
    const optionRecord = record(item)
    if (
      !optionRecord ||
      !isReferenceButtonEnabled(optionRecord) ||
      optionRecord.visible === false
    )
      return false
    const params = record(optionRecord.data)?.callBackParams
    return Array.isArray(params) && Number(params[0]) === choice
  })
  if (option && typeof selector.btnClick === 'function') {
    try {
      ;(selector.btnClick as (item: unknown) => void)(option)
    } catch {
      /* 下一拍重试。 */
    }
  }
  return true
}

/**
 * 参考 R8：桌面上只有两名真人、自己是主公且另一人是黄盖时，
 * 优先取消当前选择，避免速苦流程被卡住。普通挂机里通常不会命中。
 */
export function executeTwoHumanCancel(
  ui: AutoBotInteraction,
  selfId: number,
): boolean {
  const humans = visibleSeats(ui).filter((seat) => seatAiOf(seat) === 0)
  if (humans.length !== 2) return false
  const self = humans.find((seat) => sameId(seatIdOf(seat), selfId))
  const other = humans.find((seat) => seatFigure(seat) === 1)
  if (
    !self ||
    !other ||
    sameId(seatIdOf(self), seatIdOf(other)) ||
    seatFigure(self) !== 3 ||
    generalNameOf(other) !== '黄盖'
  )
    return false
  if (ui.selector?.visible && Array.isArray(ui.selector.btnList)) {
    const options = (ui.selector.btnList as unknown[]).filter(
      isReferenceButtonEnabled,
    )
    if (options.length && typeof ui.selector.btnClick === 'function') {
      const cancel = options.find((option) => {
        const optionRecord = record(option)
        return (
          String(optionRecord?.name ?? '') === 'btnCancel' ||
          Number(record(optionRecord?.data)?.sendData) === 0
        )
      })
      try {
        ;(ui.selector.btnClick as (item: unknown) => void)(cancel ?? options[0])
        return true
      } catch {
        return false
      }
    }
  }
  const cancel = findReferenceButton(ui.buttons, 'btnCancel')
  return cancel ? clickReferenceButton(cancel) : false
}

/**
 * 同一份询问内容、回合、阶段和当前座位沿用同一代次。
 * 键只由内容决定，包含询问文案、选牌数量、技能号和类名、选中牌、可用按钮名与选项组；
 * 游戏重建同内容的 SelectContext 时键保持不变，内容变化才建立新代次。
 */
export function buildDecisionKey(input: {
  context: NativeRecord | null
  turnCount: number
  phase: number
  currentId: unknown
  selector: NativeRecord | null
  buttons: unknown[]
  extra?: string
}): string {
  const context = input.context
  const skill = record(context?.Skill)
  const specifySkill =
    context?.SpecifySkillId ?? skill?.SkillId ?? skill?.ID ?? ''
  const selectedCards = Array.isArray(context?.SelectedCardIds)
    ? (context!.SelectedCardIds as unknown[]).join(',')
    : ''
  const selectorSkill = input.selector?.visible
    ? (record(input.selector.spell)?.SkillId ?? 'selector')
    : ''
  const enabledNames = input.buttons
    .filter(isReferenceButtonEnabled)
    .map((button) => String(record(button)?.name ?? ''))
    .join(',')
  return [
    input.turnCount,
    input.phase,
    input.currentId,
    specifySkill,
    context?.message || '',
    context?.SelectCountMin ?? '',
    context?.SelectCountMax ?? '',
    context?.purpose ?? context?.Purpose ?? '',
    context?.targetname ?? context?.TargetName ?? '',
    selectorSkill,
    enabledNames,
    selectedCards,
    String(skill?.ClassName ?? skill?._className_ ?? ''),
    input.extra ?? '',
  ].join('|')
}

/** 参考 dQ：官方步骤签名；重复推荐不能算推进，签名变化才立即执行下一步。 */
export function officialStepSignature(ui: AutoBotInteraction): string {
  const target = record(ui.help.target)
  return JSON.stringify([
    ui.help.skillId || 0,
    ui.help.cardIds,
    ui.help.seatIds,
    ui.help.buttonName || '',
    ui.help.optionIndex ?? '',
    cardIdOf(target),
    seatIdOf(target),
    target?.name || '',
    record(target?.data)?.sendData ?? '',
    ui.help.cardUis.map((card) => [
      cardIdOf(card),
      isSelected(card),
      isActivated(card),
    ]),
    readSelectedCardIds(ui.self),
    selectedSeatIds(ui.seats),
    selectedSkillIds(ui.skills),
  ])
}
