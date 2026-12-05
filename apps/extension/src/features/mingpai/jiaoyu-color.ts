type RuntimeRecord = Record<string, unknown>;
const record = (value: unknown): RuntimeRecord | null =>
  value !== null && typeof value === 'object' ? value as RuntimeRecord : null;

/** 读取游戏已有的椒遇状态；不调用会创建空状态的 GetSeatState。 */
export function readJiaoyuSeatColor(scene: unknown, seatId: number): number | null {
  const seats = record(record(scene)?.seatContainer)?.seatUIs;
  if (!Array.isArray(seats)) return null;
  for (const ui of seats) {
    const seat = record(record(ui)?.seat);
    if (!seat || Number(seat.index ?? seat.Index ?? seat.seatId ?? seat.seatID) !== seatId) continue;
    const states = record(seat.SeatStateDic ?? seat.seatStateDic);
    if (typeof states?.getNumberKey !== 'function') return null;
    const state = record(states.getNumberKey.call(states, 0xdf3));
    if (!state || state.Opened === false) return null;
    const color = Math.trunc(Number(state.Value) / 100);
    return color === 1 || color === 2 ? color : null;
  }
  return null;
}
