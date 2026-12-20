/** 普通挂机胜利时长：只接收本人的胜利结算，使用服务器下发的对局秒数。 */
import {
  AUTO_BOT_CHINA_OFFSET_MS,
  AUTO_BOT_DATE_LENGTH,
  AUTO_BOT_WIN_RESULT,
} from '../../const/auto-bot.ts'

type UnknownRecord = Record<string, unknown>

/** 用北京时间的自然日分桶，浏览器与微端不依赖电脑时区。 */
export function autoBotDay(now: number): string {
  return new Date(now + AUTO_BOT_CHINA_OFFSET_MS)
    .toISOString()
    .slice(0, AUTO_BOT_DATE_LENGTH)
}

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' ? (value as UnknownRecord) : null
}

/**
 * 结算字段可能在顶层，也可能在 ProtoObj / data.protoObj（微端）。
 * 只在已知的嵌套层里找，不做全树遍历。
 */
function resultBodies(payload: UnknownRecord): UnknownRecord[] {
  const message = asRecord(payload.msg) ?? asRecord(payload.Msg)
  const data =
    asRecord(payload.Data) ??
    asRecord(payload.data) ??
    asRecord(message?.Data) ??
    asRecord(message?.data)
  const candidates = [
    payload,
    asRecord(payload.Protocol),
    asRecord(payload.protocol),
    asRecord(payload.ProtoObj),
    asRecord(payload.protoObj),
    asRecord(data?.Protocol),
    asRecord(data?.protocol),
    asRecord(data?.ProtoObj),
    asRecord(data?.protoObj),
    data,
    message,
    asRecord(message?.Protocol),
    asRecord(message?.protocol),
    asRecord(message?.ProtoObj),
    asRecord(message?.protoObj),
  ]
  const bodies: UnknownRecord[] = []
  for (const candidate of candidates) {
    if (candidate && candidate !== payload && !bodies.includes(candidate))
      bodies.push(candidate)
  }
  bodies.unshift(payload)
  return bodies
}

function playerRecords(body: UnknownRecord): UnknownRecord[] {
  const players = Array.isArray(body.Players)
    ? body.Players
    : Array.isArray(body.game_results)
      ? body.game_results
      : Array.isArray(body.gameResults)
        ? body.gameResults
        : Array.isArray(body.GameResults)
          ? body.GameResults
          : []
  return players.map(asRecord).filter((item): item is UnknownRecord => !!item)
}

function secondsOf(...bodies: Array<UnknownRecord | null>): number {
  for (const body of bodies) {
    if (!body) continue
    const seconds = Number(
      body.time ?? body.game_total_time ?? body.gameTotalTime ?? body.Time,
    )
    if (Number.isFinite(seconds) && seconds > 0) return Math.floor(seconds)
  }
  return 0
}

function recordUserId(item: UnknownRecord): number {
  return (
    Number(
      item.userId ??
        item.uid ??
        item.user_id ??
        item.userid ??
        item.UserID ??
        item.Uid ??
        item.UserId ??
        0,
    ) || 0
  )
}

function recordSeatId(item: UnknownRecord): number {
  const value = Number(
    item.SeatID ??
      item.seat_id ??
      item.seatid ??
      item.SeatId ??
      item.seatId ??
      NaN,
  )
  return Number.isFinite(value) ? value : -1
}

/**
 * 从旧协议 Players 或新版 game_results 找本人；旁观和身份缺失时不猜结果。
 * 顶层 Result 是整局结果，不能代替本人 Result。优先调用游戏已有的 isWin 判断。
 */
export function readAutoBotWinSeconds(
  payload: UnknownRecord,
  userId: number,
  seatId: number,
  onResult?: (won: boolean) => void,
): number {
  const entries = resultBodies(payload)
    .map((body) => ({ body, records: playerRecords(body) }))
    .filter((entry) => entry.records.length > 0)
  if (!entries.length) return 0

  let own: UnknownRecord | null = null
  let ownBody: UnknownRecord = payload
  if (userId > 0) {
    for (const entry of entries) {
      const found = entry.records.find((item) => recordUserId(item) === userId)
      if (found) {
        own = found
        ownBody = entry.body
        break
      }
    }
    // 有明确参赛账号却找不到本人，说明是旁观；不能再按残留的座位号冒认玩家。
    if (
      !own &&
      entries.some((entry) =>
        entry.records.some((item) => recordUserId(item) > 0),
      )
    ) {
      return 0
    }
  }
  if (!own && seatId >= 0) {
    for (const entry of entries) {
      const found = entry.records.find((item) => recordSeatId(item) === seatId)
      if (found) {
        own = found
        ownBody = entry.body
        break
      }
    }
  }
  if (!own) return 0

  let won =
    Number(own.Result ?? own.result) === AUTO_BOT_WIN_RESULT ||
    own.IsWin === true
  if (typeof own.isWin === 'function') {
    try {
      won = own.isWin() === true
    } catch {
      return 0
    }
  }
  if (
    won ||
    typeof own.isWin === 'function' ||
    typeof own.IsWin === 'boolean' ||
    (own.Result ?? own.result) != null
  )
    onResult?.(won)
  if (!won) return 0
  return secondsOf(ownBody, payload)
}
