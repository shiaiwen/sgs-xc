/** 王明山弹雀：自己座位状态 3433 是对照点数，手牌标与牌面点数的差。 */
export const TANQUE_STATE_ID = 0xd69;

export function tanqueDiffLabel(cardNumber: number, point: number): string | null {
  if (!(point > 0) || !Number.isFinite(cardNumber) || !cardNumber) return null;
  return `[弹雀] 差${Math.abs(cardNumber - point)}`;
}

/** 只读座位已有的弹雀状态，避免 GetSeatState 创建空状态。 */
export function readTanquePoint(seat: unknown): number | null {
  const record = seat !== null && typeof seat === 'object' ? (seat as Record<string, unknown>) : null;
  const states = record?.SeatStateDic ?? record?.seatStateDic;
  const getState = states !== null && typeof states === 'object' ? (states as Record<string, unknown>).getNumberKey : null;
  if (typeof getState !== 'function') return null;
  const state = getState.call(states, TANQUE_STATE_ID) as { Opened?: unknown; Value?: unknown } | null;
  if (!state || typeof state !== 'object' || state.Opened === false) return null;
  const point = Number(state.Value);
  return point > 0 ? point : null;
}

/** 牌面点数优先取原生卡对象，缺失时退回配置表或卡号编码（卡号百位段为点数）。 */
export function cardPointOf(card: Record<string, unknown> | null, configured: Record<string, unknown> | null, cardId: number): number {
  for (const source of [card, configured]) {
    if (!source) continue;
    const value = Number(source.CardNumber ?? source.cardNumber ?? source.Number ?? source.number ?? source.Point);
    if (value >= 1 && value <= 13) return value;
  }
  const encoded = Math.floor(cardId / 100) % 100;
  return encoded >= 1 && encoded <= 13 ? encoded : 0;
}
