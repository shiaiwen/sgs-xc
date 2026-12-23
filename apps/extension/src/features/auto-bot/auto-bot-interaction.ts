/**
 * 小杀步骤执行器：只按 CurStepHelpData 推荐点技能、牌、座位和按钮。
 * 不改写小杀选的目标，不在本地猜牌、猜技能、挑目标或点取消打断选择。
 */
import type { AutoBotHelpRequest } from './auto-bot-actions.ts'
import {
  cardIdOf,
  clickCardUiNative,
  clickReferenceButton,
  clickReferenceSelectorOption,
  clickSeatViaEvent,
  clickSkillItem,
  findReferenceButton,
  isActivated,
  isReferenceButtonEnabled,
  isSelected,
  readPlayCardUis,
  seatIdOf,
  skillIdOf,
} from './auto-bot-ui.ts'

type NativeRecord = Record<string, unknown>

export interface AutoBotInteraction {
  self: NativeRecord
  buttons: unknown[]
  skills: unknown[]
  seats: unknown[]
  container: NativeRecord | null
  selector: NativeRecord | null
  help: AutoBotHelpRequest
}

export type OfficialStepStatus = 'acted' | 'waiting' | 'absent' | null

function record(value: unknown): NativeRecord | null {
  return value !== null &&
    (typeof value === 'object' || typeof value === 'function')
    ? (value as NativeRecord)
    : null
}

function sameId(left: unknown, right: unknown): boolean {
  return String(left) === String(right)
}

/** 步骤签名带上原生步序号和步骤内容，用于判断原生是否已推进到下一步。 */
export function officialStepSignature(ui: AutoBotInteraction): string {
  const help = ui.help
  const datas = record(ui.self.aiHelpOptDatas)
  const index = datas?.CurStepHelpIndex ?? datas?.curStepHelpIndex ?? ''
  const targetId = cardIdOf(help.target) ?? seatIdOf(help.target) ?? ''
  return JSON.stringify([
    index,
    help.skillId ?? '',
    help.cardIds,
    help.seatIds,
    help.buttonName ?? '',
    help.optionIndex ?? '',
    String(targetId),
  ])
}

function executeOfficialTarget(ui: AutoBotInteraction): OfficialStepStatus {
  const target = record(ui.help.target)
  if (!target) return null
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
      return 'acted'
    } catch {
      return 'waiting'
    }
  }
  if (isActivated(target) === false) return 'waiting'
  return clickCardUiNative(target) ? 'acted' : null
}

function executeOfficialSkill(ui: AutoBotInteraction): OfficialStepStatus {
  if (!ui.help.skillId) return null
  const skill = ui.skills.find((item) =>
    sameId(skillIdOf(item), ui.help.skillId),
  )
  if (!skill || isSelected(skill)) return null
  if (isActivated(skill) !== true) return 'waiting'
  return clickSkillItem(skill) ? 'acted' : 'waiting'
}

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
    return 'acted'
  }
  return cards.every(isSelected) ? null : 'waiting'
}

/** 完全按小杀推荐的 seatIds 点目标，不再筛盟友或改顺序。 */
function executeOfficialSeats(ui: AutoBotInteraction): OfficialStepStatus {
  const help = ui.help
  if (!help.seatIds.length) return null
  const mapped = help.seatIds.map((id) =>
    ui.seats.find((seat) => sameId(seatIdOf(seat), id)),
  )
  if (mapped.some((seat) => !seat)) return 'waiting'
  const next = mapped.find((seat) => !isSelected(seat))
  if (next && isActivated(next) !== false) {
    const handler = record(next)?.seatClickHandler
    try {
      if (typeof handler === 'function') (handler as () => void).call(next)
      else if (!clickSeatViaEvent(next)) return 'waiting'
    } catch {
      return 'waiting'
    }
    if (mapped.length === 1)
      (record(next) as NativeRecord).AutoSelectProtect = true
    return 'acted'
  }
  if (help.seatIdsRequireSelection && mapped.some((seat) => !isSelected(seat)))
    return 'waiting'
  return null
}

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

/** 小杀步骤顺序：推荐对象、技能、牌、目标座位、指定按钮、选项、确定。 */
export function executeOfficialStep(
  ui: AutoBotInteraction,
): OfficialStepStatus {
  if (!ui.help.actionable) return 'absent'
  for (const branch of [
    executeOfficialTarget,
    executeOfficialSkill,
    executeOfficialCards,
    executeOfficialSeats,
    executeOfficialButton,
    (current: AutoBotInteraction): OfficialStepStatus => {
      if (current.help.optionIndex === undefined || !current.selector?.visible)
        return null
      return clickReferenceSelectorOption(
        current.selector,
        current.help.optionIndex,
      )
        ? 'acted'
        : 'waiting'
    },
  ]) {
    const result = branch(ui)
    if (result) return result
  }
  return clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK'))
    ? 'acted'
    : 'waiting'
}
