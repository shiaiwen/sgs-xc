/** 自动挂机的阵营分类；无法确认的关系一律返回 unknown，不把未知当敌人。 */
export type AutoBotRelation = 'ally' | 'enemy' | 'unknown';

type UnknownRecord = Record<string, unknown>;

export function identityRelation(selfFigure: unknown, targetFigure: unknown): AutoBotRelation {
  const mine = Number(selfFigure);
  const other = Number(targetFigure);
  if (![1, 2, 3, 4].includes(mine) || ![1, 2, 3, 4].includes(other)) return 'unknown';
  // 内奸单独获胜，不能当成主忠或反贼的队友；本地不替内奸决定站队。
  if (mine === 4 || other === 4) return 'unknown';
  const myCamp = mine === 3 ? 'rebel' : 'lord';
  const theirCamp = other === 3 ? 'rebel' : 'lord';
  return myCamp === theirCamp ? 'ally' : 'enemy';
}

function innerSeat(seat: UnknownRecord): UnknownRecord {
  return (seat.seat ?? seat.Seat) as UnknownRecord ?? seat;
}

function seatIndex(seat: UnknownRecord): number {
  const inner = innerSeat(seat);
  return Number(
    inner.Index ?? inner.SeatID ?? inner.seatID ?? inner.SeatId ?? inner.seatId
      ?? seat.Index ?? seat.SeatID ?? seat.seatID ?? seat.SeatId ?? seat.seatId ?? NaN,
  );
}

function firstValidFigure(...values: unknown[]): number {
  for (const value of values) {
    const num = Number(value);
    if (Number.isInteger(num) && num >= 1 && num <= 4) return num;
  }
  return NaN;
}

/** 牌局身份优先读 seatUi.figureManager.Figure；0 是未同步占位，继续查座位本体与 WaitInfo。 */
function seatFigureValue(seat: UnknownRecord): number {
  const inner = innerSeat(seat);
  const figureManager = (seat.figureManager ?? seat.FigureManager
    ?? inner.figureManager ?? inner.FigureManager) as UnknownRecord | undefined;
  const info = (seat.WaitInfo ?? seat.waitInfo ?? inner.WaitInfo ?? inner.waitInfo) as UnknownRecord | undefined;
  const proto = (seat.ProtoObj ?? inner.ProtoObj) as UnknownRecord | undefined;
  return firstValidFigure(
    figureManager?.Figure ?? figureManager?.figure,
    inner.Figure ?? inner.figure,
    seat.Figure ?? seat.figure,
    info?.Figure ?? info?.figure,
    proto?.Figure ?? proto?.figure,
  );
}

/** 读取座位 UI 或底层座位上的已亮身份值（1 主公、2 忠臣、3 反贼、4 内奸）。 */
export function seatIdentityFigure(seatUi: unknown): number {
  const value = seatFigureValue((seatUi as UnknownRecord | null) ?? {});
  return Number.isFinite(value) ? value : 0;
}

/**
 * 自动挂机只跑身份演武（自选身份、全员明牌），直接按已亮身份判断敌我；
 * 身份字段尚未同步到时保留 unknown，不猜阵营。
 */
export function relationFromContext(input: {
  selfSeat?: UnknownRecord | null;
  targetSeat?: UnknownRecord | null;
}): AutoBotRelation {
  const selfSeat = input.selfSeat;
  const targetSeat = input.targetSeat;
  if (!selfSeat || !targetSeat) return 'unknown';
  if (selfSeat === targetSeat) return 'ally';
  const mine = seatIndex(selfSeat);
  const other = seatIndex(targetSeat);
  if (Number.isFinite(mine) && mine === other) return 'ally';
  return identityRelation(seatFigureValue(selfSeat), seatFigureValue(targetSeat));
}

