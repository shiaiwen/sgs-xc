/** 独立于选牌指纹的卡住检测；只有本人真实推进、操作结束或新询问才重新计时。 */
import type { LayaObjectLocator } from '../../adapters/laya-object-locator.ts'
import {
  AUTO_BOT_AI_CONTROL_STATES,
  AUTO_BOT_DEGRADED_TRUSTEE_STATE,
  AUTO_BOT_MAX_TRUSTEE_ATTEMPTS,
  AUTO_BOT_SERVER_TRUSTEE_STATES,
  AUTO_BOT_STALL_TIMEOUT_MS,
  AUTO_BOT_TRUSTEE_CONFIRM_TIMEOUT_MS,
  AUTO_BOT_TRUSTEE_COOLDOWN_MS,
  AUTO_BOT_TRUSTEE_STALL_MS,
} from '../../const/auto-bot.ts'
import { isSelfOperationWindow } from './auto-bot-actions.ts'

type RecordValue = Record<string, unknown>
const record = (value: unknown): RecordValue | null =>
  value && typeof value === 'object' ? (value as RecordValue) : null

/** 原生 IsAiControl 覆盖普通托管2、离开3、智能托管7、服务器托管9。 */
export function isAutoBotAiControl(seat: RecordValue | null): boolean {
  if (typeof seat?.IsAiControl === 'boolean') return seat.IsAiControl
  return (AUTO_BOT_AI_CONTROL_STATES as readonly number[]).includes(
    Number(seat?.OnlineState),
  )
}

/** 只有这些状态才代表服务端可以可靠接管；缺少数值状态时才回退读原生布尔值。 */
export function isConfirmedServerTrustee(seat: RecordValue | null): boolean {
  const state = Number(seat?.OnlineState)
  if ((AUTO_BOT_SERVER_TRUSTEE_STATES as readonly number[]).includes(state))
    return true
  return !Number.isFinite(state) && seat?.IsAiControl === true
}

/** 状态3是离开。非智能托管玩法可能只发出这个状态，不能假定服务端会处理全部操作。 */
export function isAutoBotDegradedTrustee(seat: RecordValue | null): boolean {
  return Number(seat?.OnlineState) === AUTO_BOT_DEGRADED_TRUSTEE_STATE
}

/** 客户端报“离开”或非可靠托管时，服务端是否接管不能保证；本人操作窗出现时要先交还。 */
export function needsTrusteeRelease(seat: RecordValue | null): boolean {
  return (
    isAutoBotDegradedTrustee(seat) ||
    (isAutoBotAiControl(seat) && !isConfirmedServerTrustee(seat))
  )
}

function ownWindowPending(
  locator: LayaObjectLocator,
  selfSeat: RecordValue | null,
): boolean {
  if (!selfSeat) return false
  const selfId = Number(selfSeat.Index ?? selfSeat.SeatID ?? NaN)
  for (const name of [
    'QiXingWindow',
    'HuaShenCardWindow',
    'HuaShenChangeWindow',
    'SelectCardWindow',
    'WuGuFengDengWindow',
    'MultipleChoiceWindow',
  ]) {
    const win = locator.window(name) ?? locator.findWindows(name)[0]
    if (!win || win.destroyed || win.visible === false || win.isOnlyShow)
      continue
    if (name === 'QiXingWindow' && record(win.seat)?.IsSelf === true)
      return true
    if (
      (name === 'WuGuFengDengWindow' || name === 'MultipleChoiceWindow') &&
      record(win.seat)?.IsSelf === true
    )
      return true
    if (
      name.startsWith('HuaShen') &&
      Number.isFinite(selfId) &&
      Number(win.seatID) === selfId
    )
      return true
    if (name === 'SelectCardWindow') {
      const owner = record(record(win.Skill)?.Seat)
      if (
        owner &&
        Number.isFinite(selfId) &&
        Number(owner.Index ?? owner.SeatID) === selfId
      )
        return true
    }
  }
  return false
}

export type AutoBotWatchdogStatus =
  | 'idle'
  | 'waiting'
  | 'requested'
  | 'confirmed'
  | 'degraded'
  | 'released'

export function createAutoBotWatchdog(
  locator: LayaObjectLocator,
  count: (field: 'requests' | 'timeouts' | 'stalls') => void = () => undefined,
) {
  let stalledAt: number | null = null
  let requestedAt: number | null = null
  let lastRequestAt: number | null = null
  let attempts = 0
  let lost: number[] = []
  let status: AutoBotWatchdogStatus = 'idle'
  let ownedTrustee = false
  /** 服务端托管状态下本人操作窗出现的时刻；超时仍无推进就交还本人。 */
  let confirmedPromptSince: number | null = null

  function reset(): void {
    stalledAt = requestedAt = lastRequestAt = null
    confirmedPromptSince = null
    attempts = 0
    lost = []
    status = 'idle'
  }

  function currentSeat(scene = locator.gameScene()): {
    self: RecordValue | null
    seat: RecordValue | null
  } {
    const self = record(scene?.SelfSeatUi) ?? record(scene?.selfSeatUi)
    const seat = record(self?.seat) ?? record(locator.gameContext()?.SelfSeat)
    return { self, seat }
  }

  return {
    reset,
    forgetOwnership(): void {
      ownedTrustee = false
      reset()
    },
    hasOwnedTrustee(): boolean {
      return ownedTrustee
    },
    /**
     * 交还“离开/非可靠托管”。热更新或刷新后新实例不认识上一轮实例点的托管，
     * 状态3会一直按降级托管处理而不出牌；本人操作窗出现时由总控调用一次。
     */
    releaseUnreliableTrustee(includeConfirmed = false): boolean {
      const { self, seat } = currentSeat()
      if (!self || typeof self.onTrusteeshipClick !== 'function') return false
      if (
        !needsTrusteeRelease(seat) &&
        !(includeConfirmed && isConfirmedServerTrustee(seat))
      )
        return false
      try {
        self.onTrusteeshipClick()
        ownedTrustee = false
        reset()
        return true
      } catch {
        return false
      }
    },
    /** 仅撤销本脚本开启的托管；点击前重读状态，避免把已经恢复的座位再次点成托管。 */
    releaseOnSelfTurn(): boolean {
      if (!ownedTrustee) return false
      ownedTrustee = false
      reset()
      const { self, seat } = currentSeat()
      if (
        !self ||
        !isAutoBotAiControl(seat) ||
        typeof self.onTrusteeshipClick !== 'function'
      )
        return false
      try {
        self.onTrusteeshipClick()
        return true
      } catch {
        return false
      }
    },
    status: () => status,
    ensureTrustee(now: number, scene: RecordValue): string | undefined {
      const { seat } = currentSeat(scene)
      if (!seat || seat.isDead || seat.IsDead) return
      if (
        !Number(seat.GeneralId ?? seat.GeneralID ?? seat.generalId) &&
        !seat.InOwnRound &&
        !locator.gameContext()?.LastProtocolAskTargetIsMe
      )
        return
      const state = Number(seat?.OnlineState)
      const context = locator.gameContext()
      const mode =
        typeof context?.GetModeVO === 'function'
          ? record(context.GetModeVO())
          : null
      if (state === 7 || state === 9) {
        const { self } = currentSeat(scene)
        const pending =
          Boolean(
            context?.LastProtocolAskTargetIsMe &&
            Number(self?.RemainValue ?? self?.remainValue) > 0,
          ) || ownWindowPending(locator, seat)
        if (!pending) confirmedPromptSince = null
        else confirmedPromptSince ??= now
        if (confirmedPromptSince !== null && now - confirmedPromptSince > 12000)
          return '智能托管未处理本人询问'
        status = 'confirmed'
        lastRequestAt = stalledAt = null
        return
      }
      confirmedPromptSince = null
      if (mode?.CanAiAuto === false && !context?.IsChallengeMatch)
        return '当前玩法不支持智能托管'
      if (status === 'confirmed') {
        lost = lost.filter((time) => now - time < 30000)
        lost.push(now)
        if (lost.length >= 4) return '智能托管反复中断'
      }
      stalledAt ??= now
      if (now - stalledAt >= 8000)
        return '未收到智能托管确认，请检查玩法支持情况'
      status = 'waiting'
      if (!seat || !Number.isFinite(state)) return
      if (isAutoBotAiControl(seat) || state === 3 || state === 2) {
        status = 'degraded'
        return
      }
      const toolbar = record(scene.gameToolbar)
      const button = record(toolbar?.trusteeshipBtn)
      if (
        !toolbar ||
        toolbar.destroyed ||
        button?.disabled ||
        typeof toolbar.onTrusteeshipClick !== 'function'
      )
        return
      if (
        lastRequestAt !== null &&
        now - lastRequestAt < AUTO_BOT_TRUSTEE_CONFIRM_TIMEOUT_MS
      )
        return
      lastRequestAt = now
      status = 'requested'
      try {
        toolbar.onTrusteeshipClick()
      } catch {
        status = 'waiting'
      }
    },
    tick(now: number): AutoBotWatchdogStatus {
      const scene = locator.gameScene()
      const { self, seat } = currentSeat()
      if (!scene || !self || seat?.isDead === true || seat?.IsDead === true) {
        reset()
        return status
      }
      const context = locator.gameContext()
      const selfWindow = isSelfOperationWindow({
        remainValue: self.RemainValue ?? self.remainValue,
        inOwnRound: seat?.InOwnRound ?? seat?.inOwnRound,
        lastProtocolAskTargetIsMe:
          context?.LastProtocolAskTargetIsMe ??
          context?.lastProtocolAskTargetIsMe,
      })
      const active = selfWindow || ownWindowPending(locator, seat)
      if (isConfirmedServerTrustee(seat)) {
        requestedAt = null
        // 服务端托管并不保证处理所有技能询问（如诗怨这类触发技“是否发动”）。
        // 本人操作窗持续存在却一直没有推进时，撤销托管交还本人操作。
        if (selfWindow) {
          if (confirmedPromptSince === null) confirmedPromptSince = now
          if (
            now - confirmedPromptSince >= AUTO_BOT_STALL_TIMEOUT_MS &&
            typeof self.onTrusteeshipClick === 'function'
          ) {
            try {
              self.onTrusteeshipClick()
              ownedTrustee = false
              // 保留并累加 attempts：托管接管不了技能询问时，避免清零后下一拍又重新开托管，无限循环烧条。
              attempts += 1
              stalledAt = requestedAt = lastRequestAt = null
              confirmedPromptSince = null
              lost = []
              status = 'idle'
              return 'released'
            } catch {
              // 取消失败时保持托管等待，下一拍再试。
            }
          }
        } else {
          confirmedPromptSince = null
        }
        status = 'confirmed'
        return status
      }
      if (isAutoBotDegradedTrustee(seat) || isAutoBotAiControl(seat)) {
        // 降级托管仍允许本地处理弹窗，但不再次点击托管按钮。
        status = 'degraded'
        return status
      }
      if (!active) {
        reset()
        return status
      }
      if (stalledAt === null) stalledAt = now
      if (now - stalledAt < AUTO_BOT_TRUSTEE_STALL_MS) {
        status = 'waiting'
        return status
      }
      if (
        requestedAt !== null &&
        now - requestedAt < AUTO_BOT_TRUSTEE_CONFIRM_TIMEOUT_MS
      ) {
        status = 'requested'
        return status
      }
      if (requestedAt !== null) {
        requestedAt = null
        count('timeouts')
      }
      if (attempts >= AUTO_BOT_MAX_TRUSTEE_ATTEMPTS) {
        status = 'waiting'
        return status
      }
      if (
        lastRequestAt !== null &&
        now - lastRequestAt < AUTO_BOT_TRUSTEE_COOLDOWN_MS
      ) {
        status = 'waiting'
        return status
      }
      if (typeof self.onTrusteeshipClick === 'function') {
        try {
          self.onTrusteeshipClick()
          ownedTrustee = true
          if (attempts === 0) count('stalls')
          count('requests')
          attempts += 1
          requestedAt = lastRequestAt = now
          status = isConfirmedServerTrustee(seat) ? 'confirmed' : 'requested'
          return status
        } catch {
          // 调用失败时保持等待，后续看门狗再按冷却重试。
        }
      }
      status = 'waiting'
      return status
    },
  }
}
