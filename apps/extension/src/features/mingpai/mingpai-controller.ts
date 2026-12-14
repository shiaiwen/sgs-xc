/**
 * 明牌控制器：订阅游戏事件，驱动明牌引擎更新手牌/牌堆/临时区等分区，
 * 并把看牌、移牌规则解析后的揭示结果写入统一鉴定汇点。
 */

import type { GameEvent, GameEventBus } from '../../runtime/game-event-bus.ts';
import { isPublicInPlaceHandReveal } from '../cards/public-card-origins.ts';
import type { SeatStateStore } from '../seat-display/seat-state-store.ts';
import { isNationWarMode, type GameSeatSnapshot } from '../seat-display/seat-state.ts';
import {
  createMingpaiEngine,
  formatZoneId,
  DISCARD_ZONE,
  DRAW_PILE_ZONE,
  EQUIP_ZONE,
  GLOBAL_OWNER,
  HAND_ZONE,
  TEMPORARY_CARD_ZONES,
  type MingpaiEngine
} from './mingpai-engine.ts';
import { MINGPAI_ZONE } from './mingpai-zones.ts';
import { applyCardReveals } from './reveal-sink.ts';
import {
  correctMoveCard,
  getSpell3483PileCount,
  isInPlaceCardShow,
  judgeOptTarget,
  judgeSpellOpt,
  noteCurrentTurnSeat,
  noteSeatCardColor,
  noteSpellShownCards,
  recordJudgeColorGain,
  resetSpellMoveState,
  takeHiddenZoneCards,
  takeQiDiscardCards
} from './spell-move-judge.ts';
import { isXinyouCardGain, XINYOU_TAG, xinyouTagExpires } from './xinyou-tag.ts';
import {
  advanceSeatGridTrace,
  advanceUniqueSeatGridTrace,
  clearTempZoneGrids
} from './graph/temporary-zone-grid.ts';
import { locateGameScene } from '../seat-display/game-scene-locator.ts';
import { readJiaoyuSeatColor } from './jiaoyu-color.ts';
import { resolveSkillIds } from '../skill-assist/skill-visibility.ts';
import { isMingpaiTraceEnabled, traceMingpai } from '../../runtime/mingpai-trace.ts';
import { buildIncomingHandSourceLabel, isBachaoSpell, readIncomingCardOwner } from './rules/hand-source-label.ts';
import {
  cancelMingpaiPostGameCleanup,
  registerMingpaiPostGameCleanup,
  scheduleMingpaiPostGameCleanup
} from './game-end-cleanup.ts';
import { DRAW_PILE_OWNER } from './rules/reveal-types.ts';

type MoveCardEvent = Extract<GameEvent, { type: 'cards-moved' }>;
const BACHAO_GIVE_PROMPT = 28;
const BACHAO_MOVE_WINDOW = 24;

export interface MingpaiControllerOptions {
  /** 兼容旧调用：未传入时内部自建引擎。 */
  engine?: MingpaiEngine;
  /** 红色 true、黑色 false、未知 null；按颜色还原的技能（3543 / 3571）需要。 */
  isRedCard?: (cardId: number) => boolean | null;
  /** 原生牌类型；读不到时返回 0。四张类型 8 的特殊摸牌不计入牌堆顺序。 */
  cardType?: (cardId: number) => number;
  onCardLabelMovement?: (event: MoveCardEvent, ids: readonly number[], selfSeatId: number | null, source: string | null) => void;
}

/**
 * 明牌控制器：吸收原 known-hand-card-controller 全部协议路径，
 * 并维护分区投影（unknown / 手牌区 / 技能条）。
 */
export function installMingpaiController(
  seatStateStore: SeatStateStore,
  gameEvents: GameEventBus,
  {
    engine: injected,
    isRedCard = () => null,
    cardType = () => 0,
    onCardLabelMovement
  }: MingpaiControllerOptions = {}
): { dispose: () => void; engine: MingpaiEngine } {
  const engine = injected ?? createMingpaiEngine();
  const activeQiSeats = new Set<number>();
  const eligibleQiKillersByVictim = new Map<number, Set<number>>();
  let pendingQiDeath: { victimSeatId: number; killerSeatId: number | null } | null = null;
  let pendingQiTransfer: {
    originalOwnerSeatId: number;
    recipientSeatId: number;
    expiresAfterMovement: number;
  } | null = null;
  let movementSequence = 0;
  const pendingBachaoGivers = new Map<number, number>();
  let xinyouCaster: { seatId: number; expiresAfterMovement: number } | null = null;
  /** 每个座位最近一次角色数据里的心幽牌，用来在名单变短时只清掉离开的牌。 */
  const xinyouCardsBySeat = new Map<number, number[]>();
  /** 本回合心幽已经结束。下一次再发动之前，旧名单不能把标记写回去。 */
  let xinyouClosed = false;
  let lastPhase: number | null = null;
  let qiStateObserved = false;
  let synchronizingPersistentTags = false;
  /** 重连包没有牌序快照，等座位场景公开手牌后再登记一次。 */
  let reconnectNeedsHands = false;
  /** 本局的整副牌，断线重建时用。 */
  let lastCardList: number[] = [];
  /** 椒遇最近一次技能私有数据，重复上报不再当成新拿到一张。 */
  let lastJiaoyuDatas = '';

  const unsubscribeSeatState = seatStateStore.subscribe((snapshot) => {
    if (synchronizingPersistentTags) return;
    synchronizingPersistentTags = true;
    try {
      snapshot.seats.forEach((seat) => {
        // 浏览器端可能先把场景手牌列表清空，再送达或省略移牌卡号。
        // 手牌数明确为 0 时，清除引擎仍挂在该座位手牌区的旧明牌，避免牌条残留。
        const handCount = seat.knownCards.length + seat.unknownCardCount;
        const hasEquipment = (seat.equipmentCards ?? []).some((card) => card.cardId > 0);
        if (!seat.isAlive || (handCount === 0 && !hasEquipment)) {
          engine.clearKnownHandCards(seat.seatId);
          return;
        }
        const equipmentIds = new Set(
          (seat.equipmentCards ?? []).map((card) => card.cardId).filter((cardId) => cardId > 0)
        );
        engine.reconcileVisibleEquipment([{
          seatId: seat.seatId,
          cardIds: [...equipmentIds]
        }]);
        seat.knownCards.forEach((card) => {
          if (equipmentIds.has(card.cardId)) return;
          if (!shouldSyncSceneHandCard(card.cardId, seat.seatId)) return;
          engine.observeKnownHandCard(card.cardId, seat.seatId, tagsFromScene(card.tags));
          const persistentTags = engine.getPersistentTags(card.cardId);
          if (persistentTags.length) {
            seatStateStore.setPersistentKnownCardTags(card.cardId, persistentTags);
          }
        });
      });
    } finally {
      synchronizingPersistentTags = false;
    }
    if (reconnectNeedsHands) reconcileHandsFromScene();
  });

  function runPostGameEngineCleanup(): void {
    resetSpellMoveState();
    lastJiaoyuDatas = '';
    xinyouCardsBySeat.clear();
    xinyouClosed = false;
    lastPhase = null;
    clearTempZoneGrids();
    engine.clear();
    engine.noteGameSettled();
    resetQiTransferState();
    seatStateStore.resetKnownHands();
  }

  const unregisterPostGameCleanup = registerMingpaiPostGameCleanup(runPostGameEngineCleanup);

  const unsubscribe = gameEvents.subscribe((rawEvent) => {
    if (rawEvent.type === 'cards-moved') {
      handleCardsMoved(rawEvent);
      return;
    }
    const event = rawEvent;
    if (event.type === 'deck-shuffled') {
      // 真洗牌由移牌管线的「2 区 → 9 区」分支处理，它会把牌堆整堆打回未知。
      // 这里按类名匹配的洗牌事件范围太宽（换一张牌到牌堆顶也会命中），
      // 再清一次会把刚记住的顶牌抹掉，所以不再动牌堆顺序。
      return;
    }
    if (event.type === 'game-reconnected') {
      // 断线后一切都要重建：牌堆顺序、判定纠偏、炁的转移状态、牌面标签全部丢掉，
      // 再按本局总牌表把整副牌当作牌堆里的未知牌，最后用场上仍公开的手牌归位。
      dropUntrustedOrder();
      resetSpellMoveState();
      lastJiaoyuDatas = '';
      xinyouCardsBySeat.clear();
      xinyouClosed = false;
      lastPhase = null;
      resetQiTransferState();
      seatStateStore.resetKnownHands();
      if (lastCardList.length) engine.resetAllCardsToDrawPile(lastCardList);
      reconnectNeedsHands = true;
      reconcileHandsFromScene();
      return;
    }
    if (event.type === 'game-ended') {
      pendingBachaoGivers.clear();
      scheduleMingpaiPostGameCleanup();
      return;
    }
    if (event.type === 'game-started') {
      cancelMingpaiPostGameCleanup();
      // 开局一律丢掉上一局缓存；断线重连仍沿用 game-reconnected 分支恢复。
      resetSpellMoveState();
      lastJiaoyuDatas = '';
      xinyouCardsBySeat.clear();
      xinyouClosed = false;
      lastPhase = null;
      clearTempZoneGrids();
      resetQiTransferState();
      lastCardList = [];
      engine.clear();
      seatStateStore.resetKnownHands();
      return;
    }
    if (event.type === 'card-list-ready') {
      // + 开局总牌表：整副牌各占一个未知槽位，之后的移牌把它们逐步归位。
      lastCardList = [...event.cardIds];
      engine.resetAllCardsUnknown(lastCardList);
      traceMingpai('card-list', { count: event.cardIds.length, maxId: Math.max(...event.cardIds) });
      return;
    }
    if (event.type === 'hand-cards-revealed') {
      traceMingpai('reveal', {
        source: 'hand-cards-revealed', zone: 'hand', ownerId: event.seatId, cardIds: [...event.cardIds]
      });
      event.cardIds.forEach((cardId) => {
        engine.observeKnownHandCard(cardId, event.seatId, []);
      });
      seatStateStore.revealKnownHand(event.seatId, event.cardIds);
      return;
    }
    if (event.type === 'temporary-cards-reordered') {
      // 技能临时区的层内顺序靠操作回报三元组推进；座位下只有一个未返完的追踪时直接接管。
      const advanced = advanceSeatGridTrace(event.seatId, event.spellId, event.trace);
      if (!advanced) advanceUniqueSeatGridTrace(event.seatId, event.trace);
      return;
    }
    if (event.type === 'opt-target') {
      const srcSeatId = event.srcSeatId ?? event.seatId;
      const snapshot = seatStateStore.getSnapshot();
      if (event.optType === BACHAO_GIVE_PROMPT && srcSeatId === snapshot.selfSeatId && isBachaoSpell(event.spellId)) {
        expectBachaoGift(event.seatId, srcSeatId);
      }
      const reveals = judgeOptTarget({
        spellId: event.spellId,
        param: event.param,
        params: event.params,
        cardIds: event.cardIds ?? [],
        srcSeatId,
        targetSeatId: event.targetSeatId,
        optType: event.optType ?? null,
        myId: snapshot.selfSeatId,
        mySeats: snapshot.controlledSeatIds,
        isHandLookSpell
      });
      traceMingpai('opt-target', {
        spellId: event.spellId, param: event.param, params: [...event.params], optType: event.optType ?? null,
        srcSeatId, targetSeatId: event.targetSeatId, matchedReveals: reveals.length
      });
      applyCardReveals(reveals, engine, seatStateStore, `opt-target:${event.spellId}`);
      return;
    }
    if (event.type === 'spell-opt-rep') {
      const reveals = judgeSpellOpt(event.spellId, event.optType, event.seatId, event.datas);
      traceMingpai('spell-opt-rep', {
        spellId: event.spellId, optType: event.optType, seatId: event.seatId,
        datas: [...event.datas], matchedReveals: reveals.length
      });
      applyCardReveals(reveals, engine, seatStateStore, `spell-opt-rep:${event.spellId}`);
      return;
    }
    if (event.type === 'seat-state-changed' && event.stateId === 0xdf3) {
      noteSeatCardColor(event.seatId, Math.trunc(event.value / 100), true);
    }
    if (event.type === 'seat-state-changed' && event.stateId === QI_STATE_ID) {
      updateQiSeatState(event.seatId, event.value);
      return;
    }
    if (event.type === 'spell-data-updated'
      && (event.dataId === JUDGE_RECOVERY_SPELL_ID || isJiaoyuSpell(event.dataId))) {
      // 颜色声明不是获得牌；等公开判定牌实际回手后再登记明牌和椒遇标签。
      const signature = `${event.seatId}:${event.datas.join(',')}`;
      if (signature !== lastJiaoyuDatas) {
        lastJiaoyuDatas = signature;
        recordJudgeColorGain(event.seatId, event.datas);
      }
      return;
    }
    if (event.type === 'player-died') {
      recordQiPlayerDeath(event.seatId, event.killerSeatId);
      return;
    }
    if (event.type === 'cards-used') {
      event.cardIds.filter((cardId) => cardId > 0).forEach((cardId) => {
        clearXinyouTag(cardId);
        clearPersistentTag(cardId, JIAOYU_TAG);
      });
    }
    if (event.type === 'turn-started' || event.type === 'phase-changed') {
      pendingBachaoGivers.clear();
      if (event.type === 'phase-changed') {
        noteCurrentTurnSeat(event.seatId);
        lastPhase = event.phase;
      }
      const phase = event.type === 'phase-changed' ? event.phase : event.round;
      if (xinyouTagExpires(phase)) {
        xinyouClosed = true;
        clearAllXinyouTags();
      }
    }
    if (event.type === 'xinyou-cards-updated') {
      applyXinyouRoleCards(event.seatId, event.cardIds);
    }
    if (event.type === 'spell-targeted' && QI_TRANSFER_SPELL_IDS.has(event.spellId)) {
      recordQiTransferSpell(event.seatId, event.targetSeatIds);
    }
    if (event.type === 'spell-targeted') {
      const selfSeatId = seatStateStore.getSnapshot().selfSeatId;
      if (event.seatId === selfSeatId && isBachaoSpell(event.spellId)) {
        event.targetSeatIds.forEach((seatId) => expectBachaoGift(seatId, event.seatId));
      }
      noteSpellShownCards(
        event.spellId,
        event.seatId,
        event.cardIds,
        selfSeatId,
        event.targetSeatIds,
        event.effectIndex ?? null
      );
      if (isXinyouSpell(event.spellId)) {
        xinyouClosed = false;
        xinyouCaster = { seatId: event.seatId, expiresAfterMovement: movementSequence + 8 };
      }
    }
  });

  /** 这张牌被使用或打出后去掉心幽，不计入手牌上限的效果到此结束。 */
  function clearXinyouTag(cardId: number): void {
    if (!engine.getPersistentTags(cardId).includes(XINYOU_TAG)) return;
    engine.forgetPersistentCardTag(cardId, XINYOU_TAG);
    seatStateStore.setPersistentKnownCardTags(cardId, engine.getPersistentTags(cardId));
  }

  /** 这张牌被使用或打出后去掉指定的跟随标签。 */
  function clearPersistentTag(cardId: number, tag: string): void {
    if (!engine.getPersistentTags(cardId).includes(tag)) return;
    engine.forgetPersistentCardTag(cardId, tag);
    seatStateStore.setPersistentKnownCardTags(cardId, engine.getPersistentTags(cardId));
  }

  /** 椒遇收到的判定牌：打上标签并同步到座位明牌，牌条上直接显示。 */
  function markJiaoyuCard(cardId: number): void {
    if (!(cardId > 0)) return;
    engine.rememberPersistentCardTag(cardId, JIAOYU_TAG);
    seatStateStore.setPersistentKnownCardTags(cardId, engine.getPersistentTags(cardId));
  }

  /** 牌面上已经写过的心幽、椒遇不能再当新标签记回来，否则清掉后又会被刷上。 */
  function tagsFromScene(tags: readonly string[]): string[] {
    return tags.filter((tag) => tag !== XINYOU_TAG && tag !== JIAOYU_TAG);
  }

  /** 按这一座位最新的心幽名单增删标记。空名单表示这些牌不再不计上限。 */
  function applyXinyouRoleCards(seatId: number, cardIds: readonly number[]): void {
    const next = [...new Set(cardIds.filter((cardId) => cardId > 0))];
    if (xinyouClosed && next.length) return;
    if (next.length) xinyouCardsBySeat.set(seatId, next);
    else xinyouCardsBySeat.delete(seatId);
    const kept = new Set([...xinyouCardsBySeat.values()].flat());
    engine.getSnapshot().records.forEach((record) => {
      if (record.persistentTags.includes(XINYOU_TAG) && !kept.has(record.cardId)) clearXinyouTag(record.cardId);
    });
    next.forEach((cardId) => {
      engine.rememberPersistentCardTag(cardId, XINYOU_TAG);
      seatStateStore.setPersistentKnownCardTags(cardId, engine.getPersistentTags(cardId));
    });
  }

  /** 回合结束后，本回合所有心幽牌都恢复计入手牌上限。 */
  function clearAllXinyouTags(): void {
    xinyouCardsBySeat.clear();
    xinyouCaster = null;
    const cardIds = new Set<number>([
      ...engine.listCardIdsWithPersistentTag(XINYOU_TAG),
      ...engine.getSnapshot().records
        .filter((record) => record.persistentTags.includes(XINYOU_TAG))
        .map((record) => record.cardId)
    ]);
    cardIds.forEach((cardId) => clearXinyouTag(cardId));
  }

  /** 断线或局面不可信时丢掉牌堆顺序和临时区，避免用旧顺序猜牌。 */
  function dropUntrustedOrder(): void {
    clearTempZoneGrids();
    xinyouCaster = null;
    engine.clearKnownDrawPileOrder();
  }

  /** 用场景里看得见的手牌和装备，把明牌引擎里已经不在手里的牌清掉。 */
  function reconcileHandsFromScene(): void {
    const snapshot = seatStateStore.getSnapshot();
    if (!snapshot.inGame) return;
    engine.reconcileVisibleHands(snapshot.seats.map((seat) => {
      const equipmentIds = new Set(
        (seat.equipmentCards ?? []).map((card) => card.cardId).filter((cardId) => cardId > 0)
      );
      return {
        seatId: seat.seatId,
        cardIds: seat.knownCards
          .map((card) => card.cardId)
          .filter((cardId) => cardId > 0 && !equipmentIds.has(cardId))
      };
    }));
    reconnectNeedsHands = false;
  }

  /** 座位展示名：优先武将名（国战双将用「丨」连），读不到回落「N号位」。 */
  function readSeatLabel(seatId: number): string {
    const generalName = readSeatGeneralName(seatId);
    if (generalName) return generalName;
    const seat = seatStateStore.getSnapshot().seats.find((entry) => entry.seatId === seatId);
    if (!seat) return '';
    const order = seat.displayOrder;
    const numeral = '一二三四五六七八'[Math.max(0, order - 1)];
    return `${numeral ?? order}号位`;
  }

  /** 从场景座位对象读武将名；主将副将都读不到就返回空串。 */
  function readSeatGeneralName(seatId: number): string {
    const scene = locateGameScene(window) as Record<string, unknown> | null;
    if (!scene) return '';
    const seatContainer = scene.seatContainer as { seatUIs?: unknown[] } | undefined;
    const seatUis = [scene.SelfSeatUi, ...(seatContainer?.seatUIs ?? [])]
      .filter((ui): ui is Record<string, unknown> => Boolean(ui) && typeof ui === 'object');
    const seatUi = seatUis.find((ui) => {
      const seat = ui.seat as Record<string, unknown> | undefined;
      return Number(ui.seatID ?? seat?.Index ?? seat?.index) === seatId;
    });
    const seat = seatUi?.seat as Record<string, unknown> | undefined;
    if (!seat) return '';
    const names: string[] = [];
    for (const value of [seat.general ?? seat.General, seat.general2 ?? seat.General2]) {
      const general = value as Record<string, unknown> | undefined;
      if (!general || typeof general !== 'object') continue;
      for (const nameKey of ['CardName', 'cardName', 'specifyName', 'Name', 'name']) {
        const value = general[nameKey];
        if (typeof value === 'string' && value) {
          names.push(value);
          break;
        }
      }
    }
    return names.join('丨');
  }

  function isControlledSeat(seatId: number | null): boolean {
    if (seatId === null) return false;
    const snapshot = seatStateStore.getSnapshot();
    return seatId === snapshot.selfSeatId || snapshot.controlledSeatIds.includes(seatId);
  }

  /** 同区同主人：手牌 / 牌堆按展示鉴定处理；其它区返回 false 走正常移动。 */
  function applySameZoneShow(event: MoveCardEvent): boolean {
    const cardIds = event.cardIds.filter((cardId) => cardId > 0);
    if (event.fromZone === HAND_ZONE) {
      // MoveType 24：整手展示，未展示的已知牌不再在该手牌里。
      const wholeHand = event.moveType === WHOLE_HAND_SHOW_MOVE_TYPE && cardIds.length === event.cardCount;
      applyCardReveals([{
        zone: 'hand', ownerId: event.fromId, cardIds, position: 'unspecified', partial: !wholeHand
      }], engine, seatStateStore, `same-zone-show:${event.spellId}`);
      return true;
    }
    if (event.fromZone === DRAW_PILE_ZONE && event.fromId === DRAW_PILE_OWNER) {
      traceMingpai('reveal', {
        source: `same-zone-show:${event.spellId}`, zone: 'deck', ownerId: event.fromId,
        cardIds, position: event.toPosition
      });
      engine.observeKnownDrawPileCards(cardIds, event.toPosition);
      return true;
    }
    return false;
  }

  function expectBachaoGift(giverSeatId: number, recipientSeatId: number): void {
    if (Number.isInteger(giverSeatId) && giverSeatId >= 0 && giverSeatId < GLOBAL_OWNER && giverSeatId !== recipientSeatId) {
      pendingBachaoGivers.set(giverSeatId, movementSequence + BACHAO_MOVE_WINDOW);
    }
  }

  function recordCardLabelMovement(event: MoveCardEvent, cardIds: readonly number[]): void {
    if (!onCardLabelMovement) return;
    const selfSeatId = seatStateStore.getSnapshot().selfSeatId;
    const owner = readIncomingCardOwner({ ...event, selfSeatId });
    let spellName: string | undefined;
    if (owner !== null && event.cardCount === 1 && (event.fromZone === HAND_ZONE || event.fromZone === EQUIP_ZONE)) {
      const expires = pendingBachaoGivers.get(owner);
      // 霸朝让已指定的角色交一张牌，移牌可能不带技能号。
      if (expires !== undefined && (event.spellId === 0 || isBachaoSpell(event.spellId))) {
        pendingBachaoGivers.delete(owner);
        if (event.spellId === 0 && movementSequence <= expires) spellName = '霸朝';
      }
    }
    const source = buildIncomingHandSourceLabel({ ...event, spellName, selfSeatId, seatLabel: readSeatLabel });
    onCardLabelMovement(event, cardIds, selfSeatId, source);
  }

  function shouldSyncSceneHandCard(cardId: number, seatId: number): boolean {
    if (!(cardId > 0)) return false;
    const record = engine.getSnapshot().records.find((entry) => entry.cardId === cardId);
    const location = record?.location;
    if (!location) return true;
    return location.seatId === seatId && location.zone === HAND_ZONE;
  }

  function resolveMoveFromZoneKnown(
    fromSeatId: number,
    fromZone: number,
    seat: GameSeatSnapshot | undefined
  ): number[] {
    if (fromZone === HAND_ZONE) {
      return seat?.knownCards.map((card) => card.cardId) ?? [];
    }
    if (fromZone === EQUIP_ZONE) {
      const fromEngine = engine.getZoneCardIds(formatZoneId(fromSeatId, EQUIP_ZONE));
      const fromScene = seat?.equipmentCards?.map((card) => card.cardId).filter((cardId) => cardId > 0) ?? [];
      return [...new Set([...fromEngine, ...fromScene])];
    }
    return [...engine.getZoneCardIds(formatZoneId(fromSeatId, fromZone))];
  }

  function resolveMoveFromZoneLength(
    fromZone: number,
    zoneKnown: readonly number[],
    seat: GameSeatSnapshot | undefined
  ): number {
    const positive = zoneKnown.filter((cardId) => cardId > 0).length;
    if (fromZone === HAND_ZONE) {
      return positive + (seat?.unknownCardCount ?? 0);
    }
    if (fromZone === EQUIP_ZONE) {
      return Math.max(1, positive);
    }
    return positive;
  }

  /**
   * 一次移牌。先丢掉半透明占位号，再按国战规则改牌堆顶底。
   * 同区展示不换主人；其余移动先把能确定的牌尽量补上，落位交给明牌引擎。
   */
  const SNATCH_SPELL_ID = 2;

  function normalizeSnatchEquipSource(event: MoveCardEvent): MoveCardEvent {
    if (event.spellId !== SNATCH_SPELL_ID || event.cardCount !== 1 || event.toZone !== HAND_ZONE) return event;
    if (event.fromZone === EQUIP_ZONE) return event;
    const victim = seatStateStore.getSnapshot().seats.find((entry) => entry.seatId === event.fromId);
    const equipIds = [...new Set([
      ...(victim?.equipmentCards ?? []).map((card) => card.cardId).filter((cardId) => cardId > 0),
      ...engine.getZoneCardIds(formatZoneId(event.fromId, EQUIP_ZONE)).filter((cardId) => cardId > 0)
    ])];
    if (equipIds.length !== 1) return event;
    const onlyEquip = equipIds[0];
    const revealed = event.cardIds.filter((cardId) => cardId > 0);
    if (revealed.length === 1 && revealed[0] !== onlyEquip) return event;
    return { ...event, fromZone: EQUIP_ZONE };
  }

  /** correctMoveCard 的查询/标记回调只建一次，避免每张牌移动都重新分配闭包。 */
  const correctMoveCardHandlers = {
    cardType,
    isRedCard,
    isJudgeRecoverySpell: (spellId: number) => spellId === JUDGE_RECOVERY_SPELL_ID || isJiaoyuSpell(spellId),
    onJudgeCardRecovered: (seatId: number, cardIds: readonly number[]) => {
      if (!Number.isInteger(seatId) || seatId < 0) return;
      cardIds.filter((cardId) => cardId > 0).forEach(markJiaoyuCard);
    },
    zoneCardIds: (seatId: number, zone: number) => engine.getZoneCardIds(formatZoneId(seatId, zone)),
    handCardIds: (seatId: number) => {
      const seat = seatStateStore.getSnapshot().seats.find((entry) => entry.seatId === seatId);
      const sceneIds = seat?.knownCards.map((card) => card.cardId).filter((cardId) => cardId > 0) ?? [];
      const engineIds = engine.getHandCardIds(seatId).filter((cardId) => cardId > 0);
      return [...new Set([...engineIds, ...sceneIds])];
    },
    equipmentCardIds: (seatId: number) => {
      const seat = seatStateStore.getSnapshot().seats.find((entry) => entry.seatId === seatId);
      const sceneIds = (seat?.equipmentCards ?? []).map((card) => card.cardId).filter((cardId) => cardId > 0);
      const engineIds = engine.getZoneCardIds(formatZoneId(seatId, EQUIP_ZONE));
      return [...new Set([...engineIds, ...sceneIds])];
    }
  };

  /**
   * 非受控角色之间的手牌转移，协议没有标记公开展示时，牌面只对当事人可见。
   * 这种移动即使协议里带了具体牌号也不能算确定牌，按暗牌处理，让双方已知牌降为可能牌。
   */
  function shouldHideHandTransferFaces(event: MoveCardEvent): boolean {
    if (event.fromZone !== HAND_ZONE || event.toZone !== HAND_ZONE || event.fromId === event.toId) return false;
    if (event.showsCardFaces === true) return false;
    if (isPublicInPlaceHandReveal(event)) return false;
    const snapshot = seatStateStore.getSnapshot();
    const ownSeats = new Set(snapshot.controlledSeatIds);
    if (snapshot.selfSeatId !== null) ownSeats.add(snapshot.selfSeatId);
    return !ownSeats.has(event.fromId) && !ownSeats.has(event.toId);
  }

  function handleCardsMoved(labelEvent: MoveCardEvent): void {
    // 重连或中途启用时可能错过颜色事件，移牌前补读游戏正在显示的公开状态。
    if (labelEvent.toZone === HAND_ZONE
      && (labelEvent.spellId === JUDGE_RECOVERY_SPELL_ID || isJiaoyuSpell(labelEvent.spellId))) {
      const color = readJiaoyuSeatColor(locateGameScene(window), labelEvent.toId);
      if (color !== null) noteSeatCardColor(labelEvent.toId, color);
    }
    const rawEvent = normalizeSnatchEquipSource(labelEvent);
    if (rawEvent.fromZone === HAND_ZONE && rawEvent.toZone === HAND_ZONE && isMingpaiTraceEnabled()) {
      const handMoveTrace = {
        spellId: rawEvent.spellId,
        moveType: rawEvent.moveType,
        fromId: rawEvent.fromId,
        toId: rawEvent.toId,
        cardCount: rawEvent.cardCount,
        cardIds: [...rawEvent.cardIds]
      };
      traceMingpai('hand-move-raw', handMoveTrace);
    }
    const moveEvent = shouldHideHandTransferFaces(rawEvent)
      && rawEvent.cardIds.some((cardId) => cardId > 0)
      ? { ...rawEvent, cardIds: rawEvent.cardIds.map(() => 0) }
      : rawEvent;
    // 明牌专用纠偏：半透明卡号清空 + 牌堆顶/底纠偏。只影响明牌，不改总线原事件。
    // 开局从区外铺进牌堆的移牌交给管线处理：它只往牌堆里补未知占位槽位，不会记成明牌。
    const corrected = correctMoveCard(
      { ...moveEvent, srcSeatId: moveEvent.srcSeatId ?? null },
      {
        myId: seatStateStore.getSnapshot().selfSeatId,
        nationWar: isNationWarMode(seatStateStore.getSnapshot().mode),
        ...correctMoveCardHandlers
      }
    );
    if (corrected.ignore) {
      // MoveType 0 不进牌区引擎，但已识别的原地亮牌仍要写入小抄标签。
      if (labelEvent.moveType === 0 && isPublicInPlaceHandReveal(labelEvent)) {
        recordCardLabelMovement(labelEvent, labelEvent.cardIds);
      }
      return;
    }
    const event: MoveCardEvent = {
      ...moveEvent,
      cardIds: corrected.cardIds,
      fromPosition: corrected.fromPosition,
      toPosition: corrected.toPosition
    };
    if (isInPlaceCardShow({ ...event, srcSeatId: event.srcSeatId ?? null }) && applySameZoneShow(event)) {
      recordCardLabelMovement(labelEvent, event.cardIds);
      return;
    }

    movementSequence += 1;
    if (pendingQiTransfer && movementSequence > pendingQiTransfer.expiresAfterMovement) {
      pendingQiTransfer = null;
    }
    const preferredQiOwner = resolvePreferredQiOwner(event);
    // 暗牌只在牌堆顶/底按已记录的顺序补号。不用同技能线索或来源区里的其它明牌去猜。
    const pileCardIds = engine.resolveHiddenMovement(event, preferredQiOwner);
    const qiCardIds = takeQiDiscardCards(
      event,
      engine.getZoneCardIds(formatZoneId(DRAW_PILE_OWNER, DISCARD_ZONE)),
      (cardId) => engine.getOriginalOwnerSeatId(cardId),
      preferredQiOwner
    );
    const resolvedCardIds = qiCardIds
      ?? (pileCardIds.some((cardId) => cardId > 0) ? pileCardIds : [...event.cardIds]);
    const seat = seatStateStore.getSnapshot().seats.find((entry) => entry.seatId === event.fromId);
    const zoneKnown = resolveMoveFromZoneKnown(event.fromId, event.fromZone, seat);
    const zoneLength = resolveMoveFromZoneLength(event.fromZone, zoneKnown, seat);
    const filledCardIds = takeHiddenZoneCards(
      { ...event, cardIds: resolvedCardIds },
      zoneKnown,
      zoneLength
    );
    const topIds = event.fromZone === DRAW_PILE_ZONE && event.fromPosition === 0
      ? engine.getSnapshot().drawPile.top
      : [];
    const recoveredCardIds = filledCardIds.map((cardId) => topIds.includes(cardId) ? 0 : cardId);
    const wholeHandDeparture = event.fromZone === HAND_ZONE
      && (event.cardCount === zoneLength || isAllianceWholeHandMove(event));
    const hiddenHandDeparture = event.fromZone === HAND_ZONE
      && !recoveredCardIds.some((cardId) => cardId > 0);
    if (isMingpaiTraceEnabled()) {
      traceMingpai('move', {
        spellId: event.spellId,
        moveType: event.moveType,
        from: [event.fromZone, event.fromId, moveEvent.fromPosition],
        to: [event.toZone, event.toId, event.toPosition],
        count: event.cardCount,
        rawIds: [...rawEvent.cardIds],
        resolvedIds: [...recoveredCardIds],
        remappedFromPosition: event.fromPosition !== rawEvent.fromPosition ? event.fromPosition : undefined
      });
    }
    // 引擎落位。牌离开手牌时协议没公开身份就不能泄露，展示与标签仍按控制器解析结果；
    // 从技能临时区、处理区出来时这些牌本来就在明面上，直接用引擎的落位结果。
    const leaveTopCard = recoveredCardIds.some((cardId, index) => cardId !== filledCardIds[index]);
    const engineMovedCardIds = engine.applyMovement(
      event.spellId === SPELL_3483
        ? { ...event, pilePackCount: getSpell3483PileCount(), ...(leaveTopCard ? { cardIds: recoveredCardIds } : {}) }
        : (leaveTopCard ? { ...event, cardIds: recoveredCardIds } : event),
      recoveredCardIds
    );
    const appliedCardIds = event.fromZone !== HAND_ZONE && engineMovedCardIds.some((cardId) => cardId > 0)
      ? [...engineMovedCardIds]
      : recoveredCardIds;
    if (!xinyouClosed && isXinyouCardGain({
      spellMatched: isXinyouSpell(event.spellId),
      toZone: event.toZone,
      toId: event.toId,
      srcSeatId: event.srcSeatId ?? null,
      casterSeatId: xinyouCaster && movementSequence <= xinyouCaster.expiresAfterMovement
        ? xinyouCaster.seatId
        : null
    })) {
      appliedCardIds.filter((cardId) => cardId > 0).forEach((cardId) => {
        engine.rememberPersistentCardTag(cardId, XINYOU_TAG);
      });
    }
    // 椒遇：判定牌从展示区收进自己手里，这批牌就是椒遇拿到的牌。
    const jiaoyuGain = Number(event.fromZone) === JUDGE_SHOW_ZONE && Number(event.toZone) === HAND_ZONE
      && (event.spellId === JUDGE_RECOVERY_SPELL_ID || isJiaoyuSpell(event.spellId));
    if (jiaoyuGain) {
      appliedCardIds.filter((cardId) => cardId > 0).forEach(markJiaoyuCard);
    }
    if (preferredQiOwner !== null && appliedCardIds.some((cardId) => cardId > 0)) {
      appliedCardIds.filter((cardId) => cardId > 0).forEach((cardId) => {
        engine.rememberPersistentCardTag(cardId, '炁', preferredQiOwner);
      });
      pendingQiTransfer = null;
      pendingQiDeath = null;
    }

    // 临时区进出时刷新 unknown 投影
    const known = appliedCardIds.filter((id) => id > 0);
    if (TEMPORARY_CARD_ZONES.has(event.toZone) && known.length) {
      engine.addZoneCardIds(MINGPAI_ZONE.UNKNOWN, known);
    }
    if (TEMPORARY_CARD_ZONES.has(event.fromZone) && known.length) {
      engine.removeZoneCardIds(MINGPAI_ZONE.UNKNOWN, known);
    }

    recordCardLabelMovement(labelEvent, appliedCardIds);
    appliedCardIds.forEach((cardId) => {
      const persistentTags = engine.getPersistentTags(cardId);
      if (persistentTags.length) seatStateStore.setPersistentKnownCardTags(cardId, persistentTags);
    });
    seatStateStore.applyKnownHandMovement({
      cardCount: event.cardCount,
      cardIds: appliedCardIds,
      fromSeatId: event.fromId,
      fromZone: event.fromZone,
      toSeatId: event.toId,
      toZone: event.toZone
    });
    if (event.toZone === HAND_ZONE) {
      appliedCardIds
        .filter((cardId) => cardId > 0)
        .forEach((cardId) => engine.observeKnownHandCard(cardId, event.toId));
    }
    if (event.toZone === EQUIP_ZONE) {
      appliedCardIds
        .filter((cardId) => cardId > 0)
        .forEach((cardId) => engine.observeKnownZoneCard(cardId, event.toId, EQUIP_ZONE));
    }
    if (hiddenHandDeparture || wholeHandDeparture) {
      seatStateStore.applyHiddenHandMovement({
        fromSeatId: event.fromId,
        toSeatId: event.toZone === HAND_ZONE ? event.toId : null,
        wholeHand: wholeHandDeparture
      });
    }
  }

  function resetQiTransferState(): void {
    activeQiSeats.clear();
    eligibleQiKillersByVictim.clear();
    pendingQiDeath = null;
    pendingQiTransfer = null;
    xinyouCaster = null;
    pendingBachaoGivers.clear();
    movementSequence = 0;
    qiStateObserved = false;
  }

  function updateQiSeatState(seatId: number, value: number): void {
    qiStateObserved = true;
    if (value > 0) {
      activeQiSeats.add(seatId);
      return;
    }
    if (!activeQiSeats.has(seatId)) return;
    eligibleQiKillersByVictim.set(
      seatId,
      new Set([...activeQiSeats].filter((activeSeatId) => activeSeatId !== seatId))
    );
    activeQiSeats.delete(seatId);
  }

  function recordQiPlayerDeath(victimSeatId: number, killerSeatId: number | null): void {
    const eligible = !qiStateObserved
      || (activeQiSeats.has(victimSeatId)
        ? killerSeatId !== null && activeQiSeats.has(killerSeatId)
        : killerSeatId !== null
          && eligibleQiKillersByVictim.get(victimSeatId)?.has(killerSeatId) === true);
    if (!eligible) {
      pendingQiDeath = null;
      eligibleQiKillersByVictim.delete(victimSeatId);
      return;
    }
    pendingQiDeath = { victimSeatId, killerSeatId };
    eligibleQiKillersByVictim.delete(victimSeatId);
  }

  function recordQiTransferSpell(casterSeatId: number, targetSeatIds: readonly number[]): void {
    const uniqueTargets = [...new Set(targetSeatIds)].filter((seatId) => seatId !== casterSeatId);
    if (uniqueTargets.length !== 1) return;
    pendingQiTransfer = {
      originalOwnerSeatId: uniqueTargets[0],
      recipientSeatId: casterSeatId,
      expiresAfterMovement: movementSequence + 2
    };
  }

  function resolvePreferredQiOwner(event: TemporaryZoneMovement): number | null {
    const isHiddenDiscardToHand = event.fromZone === DISCARD_ZONE
      && event.toZone === HAND_ZONE
      && !event.cardIds.some((cardId) => cardId > 0);
    if (!isHiddenDiscardToHand) return null;
    if (pendingQiTransfer?.recipientSeatId === event.toId) {
      return pendingQiTransfer.originalOwnerSeatId;
    }
    if (pendingQiDeath
      && (pendingQiDeath.killerSeatId === null || pendingQiDeath.killerSeatId === event.toId)) {
      return pendingQiDeath.victimSeatId;
    }
    return null;
  }

  return {
    engine,
    dispose() {
      cancelMingpaiPostGameCleanup();
      unregisterPostGameCleanup();
      unsubscribe();
      unsubscribeSeatState();
      clearTempZoneGrids();
      resetQiTransferState();
    }
  };
}

const XINYOU_SKILL = { id: 'xinyou', title: '心幽', skillIds: [] as number[], spellNames: ['心幽'] };

/** 椒遇收来的判定牌标签，跟着牌走，牌打出去后去掉。 */
export const JIAOYU_TAG = '椒遇';
/** 判定展示区。 */
const JUDGE_SHOW_ZONE = 8;

/** 3571：判定牌按座位颜色回手。 */
const JUDGE_RECOVERY_SPELL_ID = 0xdf3;
/** 椒遇：同样按座位颜色把判定牌回手，颜色来自技能私有数据。 */
const JIAOYU_SKILL = { id: 'jiaoyu', title: '椒遇', skillIds: [] as number[], spellNames: ['椒遇'] };

function isJiaoyuSpell(spellId: number): boolean {
  if (!Number.isInteger(spellId) || spellId <= 0) return false;
  return resolveSkillIds(JIAOYU_SKILL, locateGameScene(window)).includes(spellId);
}

/** 谋周瑜醉锋：看别人的手牌，参数与固定名单里的看手牌技能同形。 */
const ZUIFENG_SKILL = { id: 'zuifeng', title: '醉锋', skillIds: [] as number[], spellNames: ['醉锋'] };

function isHandLookSpell(spellId: number): boolean {
  if (!Number.isInteger(spellId) || spellId <= 0) return false;
  return resolveSkillIds(ZUIFENG_SKILL, locateGameScene(window)).includes(spellId);
}

function isXinyouSpell(spellId: number): boolean {
  if (!Number.isInteger(spellId) || spellId <= 0) return false;
  return resolveSkillIds(XINYOU_SKILL, locateGameScene(window)).includes(spellId);
}

const QI_STATE_ID = 0xe92;
const QI_TRANSFER_SPELL_IDS = new Set([0xe92, 0xe93]);
/** 3483：手牌暂存到技能区后按 key 换回。 */
const SPELL_3483 = 0xd9b;
const WHOLE_HAND_SHOW_MOVE_TYPE = 24;

interface TemporaryZoneMovement {
  moveType?: number;
  cardCount: number;
  cardIds: readonly number[];
  fromId: number;
  fromZone: number;
  fromPosition: number;
  fromZoneParam: number;
  toId: number;
  toZone: number;
  toPosition: number;
  toZoneParam: number;
  spellId: number;
}

/** 缔盟先把双方整手牌分别放入各自的技能临时区，再从临时区交给对方。 */
function isAllianceWholeHandMove(
  movement: Pick<TemporaryZoneMovement, 'spellId' | 'moveType' | 'fromZone' | 'toZone'>
): boolean {
  return movement.spellId === 121 && movement.moveType === 11
    && movement.fromZone === HAND_ZONE
    && movement.toZone === 10;
}
