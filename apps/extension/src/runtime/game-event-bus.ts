/**
 * 游戏业务事件总线与事件类型定义。
 *
 * 协议适配层把原始消息翻译成这里的命名事件；功能模块只订阅本总线，
 * 不直接解析混淆的协议类名。publish 前会做字段规范化与冻结。
 */
import { GAME_EVENT_LABEL_PREFIX } from '../const/perf-monitor.ts';
import { measureXiaochao } from './perf-monitor.ts';

export type GameEvent =
  | {
    type: 'game-started';
    /** 明确的开局协议必须清空旧局；场景重建仍允许恢复本局缓存。 */
    freshGame?: boolean;
  }
  | {
    type: 'game-ended';
    /** 本局已经结算。断线、离桌和场景重建不算结算，身份锁定要留着。 */
    settled?: boolean;
  }
  | { type: 'game-reconnected' }
  | { type: 'deck-shuffled' }
  /** MsgHeartAliveRep。自动领取用它判断是否跨天。 */
  | { type: 'heart-alive' }
  /** 服务端小杀推荐回包；只作为立即重读 CurStepHelpData 的触发，不解析推荐内容。 */
  | { type: 'ai-help-received' }
  /** 座位在线/托管标记变化；用于即时确认脚本请求的原生托管。 */
  | { type: 'player-flag-changed'; seatId: number; flag: number }
  | { type: 'spell-damage-resolved'; seatId: number; spellId: number; damage: number }
  | {
    /** GsCUpdateHpNtf：当前体力或仅体力上限变化。 */
    type: 'hp-updated';
    seatId: number;
    hp: number | null;
    maxHp: number | null;
    maxHpOnly: boolean;
  }
  | {
    type: 'turn-started';
    seatId: number;
    /** false when MsgGameTurnNtf omits SeatID and the adapter uses a placeholder seatId. */
    seatIdKnown?: boolean;
    /** 协议 TurnCnt；牌局记录用它按回合过滤「本回合弃牌」。 */
    turnCount: number;
    round: number;
  }
  | {
    /** GsCGamephaseNtf：Round 为阶段下标（0 回合开始时 … 4 出牌 … 8 回合结束后）。 */
    type: 'phase-changed';
    seatId: number;
    phase: number;
  }
  | {
    /** 角色数据里的心幽牌。空列表表示这一座位的标记已经取消。 */
    type: 'xinyou-cards-updated';
    seatId: number;
    cardIds: number[];
  }
  | {
    /** GsCUpdateRoleDataExNtf DataID=1：Datas=[?, 本回合已出杀, 出杀上限]。 */
    type: 'sha-count-updated';
    seatId: number;
    used: number;
    limit: number;
  }
  | {
    type: 'cards-used';
    seatId: number;
    cardIds: number[];
    /** PubGsCUseCard vs PubGsCUseSpell；技能花色序列只认用牌。 */
    source: 'use-card' | 'use-spell';
    /** 协议 UseType。使用牌为 1。 */
    useType: number | null;
    /** 协议 SpellID。杀为 1。缺省为 null。 */
    spellId?: number | null;
    isSend: boolean;
    /** 协议 fromZone；1 为从牌堆直接使用。缺省为 null。 */
    fromZone?: number | null;
  }
  | {
    /** MsgGamePlayCardNtf：本局全部牌的卡号。 */
    type: 'card-list-ready';
    cardIds: number[];
  }
  | {
    /** GsCTriggerSpellNew：TriggerSeatId 发动 TriggerSpellData 中的技能。 */
    type: 'spell-triggered';
    seatId: number;
    spellIds: number[];
    /** 锦囊触发上下文，供自动挂机判断无懈可击是否真的需要。 */
    triggerContext?: {
      sourceSpellId: number;
      sourceSeatId: number;
      targets: number[];
      nullificationCount: number;
      singleTarget: boolean;
    };
  }
  | {
    type: 'hand-cards-revealed';
    seatId: number;
    cardIds: number[];
  }
  | {
    /** 2v2 快捷聊天回传的队友手牌标记。 */
    type: 'friend-hand-tags-updated';
    seatId: number;
    cardIds: number[];
  }
  | {
    type: 'temporary-cards-reordered';
    seatId: number;
    spellId: number;
    zoneParam?: number | null;
    trace: number[];
  }
  | {
    type: 'seat-state-changed';
    seatId: number;
    stateId: number;
    value: number;
  }
  | {
    type: 'player-died';
    seatId: number;
    killerSeatId: number | null;
  }
  | {
    type: 'spell-targeted';
    seatId: number;
    spellId: number;
    targetSeatIds: number[];
    cardIds: number[];
    /** PubGsCUseSpell EffectIndex；缺省为 null。 */
    effectIndex?: number | null;
  }
  | {
    /** GsCUpdateRoleDataExNtf IsSpell=true：技能私有数据（DataID 即技能 ID）。 */
    type: 'spell-data-updated';
    seatId: number;
    dataId: number;
    datas: number[];
  }
  | {
    /** GsCRoleOptTargetNtf 原样字段；看牌规则在 mingpai/rules 里解释。 */
    type: 'opt-target';
    /** 操作者座位（SeatID）。 */
    seatId: number;
    srcSeatId: number | null;
    /** 被看座位；255 表示牌堆。 */
    targetSeatId: number | null;
    spellId: number;
    param: number;
    /** 原始 Params，保留 0 与前缀计数。 */
    params: number[];
    /** 协议 CardIDs；部分技能（严教）Params 为空时卡号在这里。 */
    cardIds?: number[];
    /** 协议 Type；易城 28 为可交换。缺省为 null。 */
    optType?: number | null;
  }
  | {
    /** CGsRoleSpellOptRep 原样字段。 */
    type: 'spell-opt-rep';
    seatId: number;
    spellId: number;
    optType: number;
    datas: number[];
  }
  | {
    type: 'cards-moved';
    cardCount: number;
    cardIds: number[];
    fromId: number;
    fromZone: number;
    fromPosition: number;
    fromZoneParam: number;
    toId: number;
    toZone: number;
    toPosition: number;
    toZoneParam: number;
    moveType: number;
    spellId: number;
    /** 协议 SrcSeatID（发起移动的座位）；缺省为 null。 */
    srcSeatId?: number | null;
    /** 游戏技能在这次进手牌时会公开展示牌面。 */
    showsCardFaces?: true;
  };

export type GameEventListener = (event: Readonly<GameEvent>) => void;

export interface GameEventBus {
  publish(event: GameEvent): void;
  subscribe(listener: GameEventListener): () => void;
  clear(): void;
}

/**
 * 游戏协议解析层与各项功能之间的单向事件边界。
 * 功能模块只接收已经命名的业务事件，不直接判断混淆协议类名。
 */
export function createGameEventBus(): GameEventBus {
  const listeners = new Set<GameEventListener>();
  return {
    publish(event) {
      const normalizedEvent = normalizeGameEvent(event);
      if (!normalizedEvent) return;
      measureXiaochao(eventLabel(normalizedEvent.type), () => {
        // 单个监听器抛错不能中断其他监听器，也不能冒回游戏协议分发栈，
        // 否则游戏会因此弹「未知错误」。
        listeners.forEach((listener) => {
          try {
            listener(normalizedEvent);
          } catch (error) {
            console.warn('[小抄] 游戏事件监听抛错', normalizedEvent.type, error);
          }
        });
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clear() {
      listeners.clear();
    }
  };
}

const eventLabels = new Map<string, string>();

function eventLabel(type: string): string {
  let label = eventLabels.get(type);
  if (!label) {
    label = `${GAME_EVENT_LABEL_PREFIX}${type}`;
    eventLabels.set(type, label);
  }
  return label;
}

function normalizeGameEvent(event: GameEvent): Readonly<GameEvent> | null {
  if (!event || typeof event.type !== 'string') return null;
  if (event.type === 'heart-alive' || event.type === 'ai-help-received') {
    return Object.freeze({ type: event.type });
  }
  if (event.type === 'game-started' || event.type === 'game-ended'
    || event.type === 'game-reconnected' || event.type === 'deck-shuffled') {
    return Object.freeze({
      type: event.type,
      ...(event.type === 'game-started' && event.freshGame ? { freshGame: true } : {}),
      ...(event.type === 'game-ended' && event.settled ? { settled: true } : {})
    });
  }
  if (event.type === 'spell-damage-resolved') {
    const seatId = normalizeSeatId(event.seatId);
    const spellId = normalizeNonNegativeInteger(event.spellId);
    const damage = Number(event.damage);
    if (seatId === null || spellId === null || !Number.isFinite(damage)) return null;
    return Object.freeze({ type: event.type, seatId, spellId, damage });
  }
  if (event.type === 'hp-updated') {
    const seatId = normalizeSeatId(event.seatId);
    if (seatId === null) return null;
    const maxHpOnly = event.maxHpOnly === true;
    const maxHp = event.maxHp === null || event.maxHp === undefined
      ? null
      : normalizeNonNegativeInteger(event.maxHp);
    if (maxHpOnly) {
      if (maxHp === null) return null;
      return Object.freeze({ type: event.type, seatId, hp: null, maxHp, maxHpOnly: true });
    }
    const hp = event.hp === null || event.hp === undefined
      ? null
      : normalizeNonNegativeInteger(event.hp);
    if (hp === null) return null;
    return Object.freeze({
      type: event.type,
      seatId,
      hp,
      maxHp,
      maxHpOnly: false
    });
  }
  if (event.type === 'card-list-ready') {
    const seen = new Set<number>();
    const cardIds: number[] = [];
    for (const value of event.cardIds) {
      const id = normalizePositiveInteger(value);
      if (id !== null && !seen.has(id)) {
        seen.add(id);
        cardIds.push(id);
      }
    }
    if (!cardIds.length) return null;
    return Object.freeze({ type: event.type, cardIds: Object.freeze(cardIds) }) as Readonly<GameEvent>;
  }
  if (event.type === 'cards-moved') {
    const cardCount = normalizeNonNegativeInteger(event.cardCount);
    if (cardCount === null || cardCount === 0) return null;
    return Object.freeze({
      type: event.type,
      cardCount,
      // translateCardMovement 已经归一化过 cardIds（非负整数或 0 占位），这里直接冻结即可。
      cardIds: Object.freeze(event.cardIds),
      fromId: normalizeNonNegativeInteger(event.fromId) ?? 0,
      fromZone: normalizeNonNegativeInteger(event.fromZone) ?? 0,
      fromPosition: normalizeNonNegativeInteger(event.fromPosition) ?? 0,
      fromZoneParam: normalizeNonNegativeInteger(event.fromZoneParam) ?? 0,
      toId: normalizeNonNegativeInteger(event.toId) ?? 0,
      toZone: normalizeNonNegativeInteger(event.toZone) ?? 0,
      toPosition: normalizeNonNegativeInteger(event.toPosition) ?? 0,
      toZoneParam: normalizeNonNegativeInteger(event.toZoneParam) ?? 0,
      moveType: normalizeNonNegativeInteger(event.moveType) ?? 0,
      spellId: normalizeNonNegativeInteger(event.spellId) ?? 0,
      ...(event.showsCardFaces === true ? { showsCardFaces: true } : {}),
      srcSeatId: event.srcSeatId === null || event.srcSeatId === undefined ? null : normalizeSeatId(event.srcSeatId)
    }) as Readonly<GameEvent>;
  }
  if (event.type === 'temporary-cards-reordered') {
    const seatId = normalizeSeatId(event.seatId);
    const spellId = normalizeNonNegativeInteger(event.spellId);
    const trace = event.trace.map(normalizeNonNegativeInteger).filter(isNumber);
    if (seatId === null || spellId === null || (trace.length !== 1 && trace.length !== 3)) return null;
    return Object.freeze({
      type: event.type,
      seatId,
      spellId,
      zoneParam: event.zoneParam === null || event.zoneParam === undefined
        ? null
        : normalizeNonNegativeInteger(event.zoneParam),
      trace: Object.freeze(trace)
    }) as Readonly<GameEvent>;
  }
  if (event.type === 'seat-state-changed') {
    const seatId = normalizeSeatId(event.seatId);
    const stateId = normalizeNonNegativeInteger(event.stateId);
    const value = Number(event.value);
    if (seatId === null || stateId === null || !Number.isFinite(value)) return null;
    return Object.freeze({ type: event.type, seatId, stateId, value });
  }
  if (event.type === 'player-died') {
    const seatId = normalizeSeatId(event.seatId);
    const killerSeatId = event.killerSeatId === null ? null : normalizeSeatId(event.killerSeatId);
    if (seatId === null) return null;
    return Object.freeze({ type: event.type, seatId, killerSeatId });
  }
  if (event.type === 'spell-targeted') {
    const seatId = normalizeSeatId(event.seatId);
    const spellId = normalizeNonNegativeInteger(event.spellId);
    const targetSeatIds = [...new Set(event.targetSeatIds.map(normalizeSeatId).filter(isNumber))];
    const cardIds = [...new Set(event.cardIds.map(normalizePositiveInteger).filter(isNumber))];
    if (seatId === null || spellId === null || (!targetSeatIds.length && !cardIds.length)) return null;
    return Object.freeze({
      type: event.type,
      seatId,
      spellId,
      targetSeatIds: Object.freeze(targetSeatIds),
      cardIds: Object.freeze(cardIds),
      effectIndex: event.effectIndex === null || event.effectIndex === undefined
        ? null
        : normalizeNonNegativeInteger(event.effectIndex)
    }) as Readonly<GameEvent>;
  }
  if (event.type === 'spell-data-updated') {
    const seatId = normalizeSeatId(event.seatId);
    const dataId = normalizeNonNegativeInteger(event.dataId);
    if (seatId === null || dataId === null) return null;
    return Object.freeze({
      type: event.type,
      seatId,
      dataId,
      // translateSpellData 已做过 datas.map(Number)，这里只需过滤掉非有限数。
      datas: Object.freeze(event.datas.filter(Number.isFinite))
    }) as Readonly<GameEvent>;
  }
  if (event.type === 'opt-target') {
    const seatId = normalizeSeatId(event.seatId);
    const spellId = normalizeNonNegativeInteger(event.spellId);
    if (seatId === null || spellId === null) return null;
    return Object.freeze({
      type: event.type,
      seatId,
      srcSeatId: event.srcSeatId === null ? null : normalizeSeatId(event.srcSeatId),
      // 255 = 牌堆，是合法目标，不能用 normalizeSeatId 过滤。
      targetSeatId: event.targetSeatId === null
        ? null
        : normalizeNonNegativeInteger(event.targetSeatId),
      spellId,
      param: normalizeNonNegativeInteger(event.param) ?? 0,
      params: Object.freeze(event.params.map(normalizeNonNegativeInteger).filter(isNumber)),
      cardIds: Object.freeze((event.cardIds ?? []).map(normalizeNonNegativeInteger)
        .filter((cardId): cardId is number => cardId !== null && cardId > 0)),
      optType: event.optType === null || event.optType === undefined
        ? null
        : normalizeNonNegativeInteger(event.optType)
    }) as Readonly<GameEvent>;
  }
  if (event.type === 'spell-opt-rep') {
    const seatId = normalizeSeatId(event.seatId);
    const spellId = normalizeNonNegativeInteger(event.spellId);
    if (seatId === null || spellId === null) return null;
    return Object.freeze({
      type: event.type,
      seatId,
      spellId,
      optType: normalizeNonNegativeInteger(event.optType) ?? 0,
      datas: Object.freeze(event.datas.map(normalizeNonNegativeInteger).filter(isNumber))
    }) as Readonly<GameEvent>;
  }
  const seatId = normalizeSeatId(event.seatId);
  if (seatId === null) return null;
  if (event.type === 'player-flag-changed') {
    const flag = normalizeNonNegativeInteger(event.flag);
    if (flag === null) return null;
    return Object.freeze({ type: event.type, seatId, flag });
  }
  if (event.type === 'turn-started') {
    return Object.freeze({
      type: event.type,
      seatId,
      seatIdKnown: event.seatIdKnown !== false,
      turnCount: normalizeNonNegativeInteger(event.turnCount) ?? 0,
      round: normalizeNonNegativeInteger(event.round) ?? 0
    });
  }
  if (event.type === 'phase-changed') {
    const phase = normalizeNonNegativeInteger(event.phase);
    if (phase === null) return null;
    return Object.freeze({ type: event.type, seatId, phase });
  }
  if (event.type === 'xinyou-cards-updated') {
    const cardIds = [...new Set(event.cardIds.map(normalizePositiveInteger).filter(isNumber))];
    return Object.freeze({ type: event.type, seatId, cardIds: Object.freeze(cardIds) });
  }
  if (event.type === 'sha-count-updated') {
    const used = Number(event.used);
    const limit = Number(event.limit);
    if (!Number.isFinite(used) || !Number.isFinite(limit)) return null;
    return Object.freeze({ type: event.type, seatId, used, limit });
  }
  if (event.type === 'hand-cards-revealed') {
    // translateSingleMessage 已用 readCardIds 去重+取正数，这里直接冻结。
    if (!event.cardIds.length) return null;
    return Object.freeze({ type: event.type, seatId, cardIds: Object.freeze(event.cardIds) }) as Readonly<GameEvent>;
  }
  if (event.type === 'friend-hand-tags-updated') {
    const cardIds = [...new Set(event.cardIds.map(normalizePositiveInteger).filter(isNumber))];
    if (normalizeSeatId(event.seatId) === null) return null;
    return Object.freeze({ type: event.type, seatId: event.seatId, cardIds: Object.freeze(cardIds) });
  }
  if (event.type === 'cards-used') {
    // translateSingleMessage 已用 readCardIds 去重+取正数，这里直接冻结。
    if (!event.cardIds.length) return null;
    const source = event.source === 'use-spell' ? 'use-spell' : 'use-card';
    const useType = event.useType === null || event.useType === undefined
      ? null
      : normalizeNonNegativeInteger(event.useType);
    return Object.freeze({
      type: event.type,
      seatId,
      cardIds: Object.freeze(event.cardIds),
      source,
      useType,
      spellId: event.spellId === null || event.spellId === undefined
        ? null
        : normalizeNonNegativeInteger(event.spellId),
      isSend: event.isSend === true,
      fromZone: event.fromZone === null || event.fromZone === undefined
        ? null
        : normalizeNonNegativeInteger(event.fromZone)
    }) as Readonly<GameEvent>;
  }
  if (event.type === 'spell-triggered') {
    const spellIds = [...new Set(event.spellIds.map(normalizePositiveInteger).filter(isNumber))];
    if (!spellIds.length) return null;
    const triggerContext = event.triggerContext
      ? Object.freeze({
        sourceSpellId: normalizeNonNegativeInteger(event.triggerContext.sourceSpellId) ?? 0,
        sourceSeatId: normalizeSeatId(event.triggerContext.sourceSeatId) ?? seatId,
        targets: Object.freeze(event.triggerContext.targets
          .map(normalizeSeatId).filter(isNumber)),
        nullificationCount: normalizeNonNegativeInteger(event.triggerContext.nullificationCount) ?? 0,
        singleTarget: event.triggerContext.singleTarget === true
      })
      : undefined;
    return Object.freeze({
      type: event.type,
      seatId,
      spellIds: Object.freeze(spellIds),
      ...(triggerContext ? { triggerContext } : {})
    }) as Readonly<GameEvent>;
  }
  return null;
}

function normalizeNonNegativeInteger(value: unknown): number | null {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : null;
}

function normalizePositiveInteger(value: unknown): number | null {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function normalizeSeatId(value: unknown): number | null {
  const seatId = Number(value);
  return Number.isInteger(seatId) && seatId >= 0 && seatId < 0xff ? seatId : null;
}

function isNumber(value: number | null): value is number {
  return value !== null;
}
