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

function seatIndex(seat: UnknownRecord): number {
  return Number(seat.Index ?? seat.SeatID ?? seat.seatID ?? seat.SeatId ?? seat.seatId ?? NaN);
}

/**
 * 解析选目标时的三态关系。
 * 身份局先按已亮身份保守判断，避免游戏原生把反贼与内奸合并后误送关键技能；
 * 其它模式只把游戏明确判为友方的座位当队友，其余仍保持未知。
 */
export function relationFromContext(input: {
  context?: UnknownRecord | null;
  selfSeat?: UnknownRecord | null;
  targetSeat?: UnknownRecord | null;
  identityMode?: boolean;
  countryWarMode?: boolean;
}): AutoBotRelation {
  const selfSeat = input.selfSeat;
  const targetSeat = input.targetSeat;
  if (!selfSeat || !targetSeat) return 'unknown';
  if (selfSeat === targetSeat) return 'ally';
  const mine = seatIndex(selfSeat);
  const other = seatIndex(targetSeat);
  if (Number.isFinite(mine) && mine === other) return 'ally';
  if (input.identityMode) {
    return identityRelation(
      selfSeat.Figure ?? selfSeat.figure,
      targetSeat.Figure ?? targetSeat.figure
    );
  }
  if (input.countryWarMode) {
    const myCountry = Number(selfSeat.Country ?? selfSeat.country ?? 0);
    const otherCountry = Number(targetSeat.Country ?? targetSeat.country ?? 0);
    if (myCountry > 0 && otherCountry > 0) return myCountry === otherCountry ? 'ally' : 'enemy';
    return 'unknown';
  }
  const context = input.context;
  if (context && Number.isInteger(other) && other >= 0) {
    for (const method of ['IsFriend', 'IsFriendInFigure']) {
      const resolver = context[method];
      if (typeof resolver !== 'function') continue;
      try {
        if (resolver.call(context, other) === true) return 'ally';
      } catch {
        // 不同玩法的友方接口参数不一致时，保留未知，不猜阵营。
      }
    }
  }
  return 'unknown';
}

