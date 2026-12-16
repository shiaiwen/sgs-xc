/**
 * 技能辅助状态仓：宴戏、严教、资援等技能的面板数据与可见性。
 */

import type { MingpaiEngine } from '../mingpai/mingpai-engine.ts';
import { MINGPAI_ZONE } from '../mingpai/mingpai-zones.ts';
import { anchorYanxiCandidates, collectHandAndDeckFaces, partitionCandidatesByMingpai } from '../mingpai/mingpai-queries.ts';
import {
  SKILL_ASSIST_DEFINITIONS,
  type SkillAssistDefinition
} from './skill-definitions.ts';
import { appendSuitToken, cardIdToSuitToken } from './quanbian.ts';
import {
  isSkillAssistVisible,
  resolveSkillIds,
  seatHasSkill
} from './skill-visibility.ts';
import { formatYanxiResult, isYanxiSpellId } from './yanxi.ts';
import {
  formatRanks,
  solveChengxiang,
  solveYanjiao,
  solveYicheng,
  solveZiyuan,
  type YanjiaoSplit
} from './point-calculators.ts';
import type { YanjiaoAssignResult, YanjiaoSide } from './yanjiao-assign.ts';
import {
  CHENGXIANG_SKILL_ID,
  JIE_CHENGXIANG_SKILL_ID,
  JIZHAN_SKILL_ID,
  LUANJI_SKILL_ID,
  YANJIAO_PANEL_ID,
  YANJIAO_SKILL_ID,
  YICHENG_SKILL_ID,
  ZIYUAN_PANEL_ID
} from './skill-definitions.ts';
import {
  formatJizhan,
  formatCaojinyu,
  formatQuandao,
  formatShuangxiong,
  rankNumber
} from './panel-texts.ts';
import type { GameCardCatalog, GameCardMetadata } from '../cards/game-card-catalog.ts';
import type { GameEvent } from '../../runtime/game-event-bus.ts';
import type { GameSceneSeatSource } from '../seat-display/seat-game-adapter.ts';

export interface SkillAssistPanelSnapshot {
  id: string;
  title: string;
  visible: boolean;
  suitTokens: readonly string[];
  cardIds: readonly number[];
  resultText: string | null;
  /** 可点击复制的计算结果（严教分组、资援组合）。 */
  resultOptions: readonly string[];
  /** 与 resultOptions 同下标：需要高亮的方案（界称象和为 13）。 */
  highlightedOptions: readonly boolean[];
  showSuitSequence: boolean;
  showResult: boolean;
  shownCardZoneId: string | null;
  emptyCardLabel: string | null;
  /** 严教：每个方案的两组点数，与 resultOptions 同下标。 */
  splitOptions: readonly { left: string; right: string }[];
  /** 严教：这次由自己分牌，点某一组就能自动把牌摆好。 */
  assignable: boolean;
}

export interface SkillAssistSnapshot {
  inGame: boolean;
  currentSeatId: number | null;
  panels: readonly SkillAssistPanelSnapshot[];
}

/**
 * 技能只读的「已知面」快照来源（本家座位判断等）。
 * 牌位置真相一律走 MingpaiEngine.findKZ / 分区投影。
 */
export interface SkillAssistCardKnowledge {
  isSelfSeat(seatId: number): boolean;
  /** 本家与全部受控座位；资援按这些座位的手牌计算。 */
  getControlledSeatIds?(): readonly number[];
  getSeatLabel?(seatId: number): string;
  /** 国战：宴戏看整副牌堆，其它模式只看牌堆顶前两张。 */
  isNationWar?(): boolean;
}

/** 技能辅助对游戏的操作，由启动器注入，仓库本身不碰游戏对象。 */
export interface SkillAssistActions {
  assignYanjiao?(
    split: YanjiaoSplit,
    selfSide: YanjiaoSide,
    rankOfCardId: (cardId: number) => number
  ): YanjiaoAssignResult;
}

export type YanjiaoAssignOutcome = YanjiaoAssignResult | 'unavailable';

export interface SkillAssistStore {
  getSnapshot(): Readonly<SkillAssistSnapshot>;
  setInGame(inGame: boolean): void;
  setCurrentSeatId(seatId: number | null): void;
  setPanelVisible(id: string, visible: boolean): void;
  refreshVisibility(scene: GameSceneSeatSource | null): void;
  handleGameEvent(event: Readonly<GameEvent>, scene: GameSceneSeatSource | null): void;
  subscribe(listener: (snapshot: Readonly<SkillAssistSnapshot>) => void): () => void;
  /** 严教：把第 index 个方案里 selfSide 那组分给自己。 */
  assignYanjiao(index: number, selfSide: YanjiaoSide): YanjiaoAssignOutcome;
  clear(): void;
}

interface PanelRuntime {
  definition: SkillAssistDefinition;
  visible: boolean;
  suitTokens: string[];
  resultText: string | null;
  resultOptions: string[];
  highlightedOptions: boolean[];
  /** 技能事件算出过结果：本局保持显示，不受座位技能轮询影响。 */
  pinned: boolean;
  yanjiaoSplits: YanjiaoSplit[];
  assignable: boolean;
}

type CardsUsedEvent = Extract<GameEvent, { type: 'cards-used' }>;
type CardsMovedEvent = Extract<GameEvent, { type: 'cards-moved' }>;
type OptTargetEvent = Extract<GameEvent, { type: 'opt-target' }>;
type SpellOptRepEvent = Extract<GameEvent, { type: 'spell-opt-rep' }>;

const DRAW_PILE_ZONE = 1;
const EQUIP_ZONE = 6;
/** 宴戏只看牌堆顶前两张；国战看整副牌堆。 */
const YANXI_DECK_WINDOW = 2;
const JUDGE_SHOW_ZONE = 8;
const SKILL_ZONE = 4;
const CHENGXIANG_MOVE_TYPE = 6;
const YICHENG_EXCHANGE_TYPE = 28;
/** 吉占 SpellOptRep Type=31：Datas[1] 为亮出的卡号，Datas[3] 为其点数。 */
const JIZHAN_REVEAL_TYPE = 31;
const NO_CARD_LIST_HINT = '未收到本局牌表，无法统计牌堆';

const EMPTY_CARD_KNOWLEDGE: SkillAssistCardKnowledge = {
  isSelfSeat: () => false
};

const EMPTY_LABELS: Record<string, string> = {
  yanxi: '宴戏牌'
};

/**
 * 技能辅助：可见性 + 花色/文案等「展示态」。
 * 牌面真相只读 MingpaiEngine 分区；移动事件只用于读取技能亮出的牌，不推断归属。
 */
export function createSkillAssistStore(
  mingpaiEngine: MingpaiEngine,
  gameCardCatalog: GameCardCatalog,
  cardKnowledge: SkillAssistCardKnowledge = EMPTY_CARD_KNOWLEDGE,
  definitions: readonly SkillAssistDefinition[] = SKILL_ASSIST_DEFINITIONS,
  actions: SkillAssistActions = {}
): SkillAssistStore {
  /** 曹冲掉血后 GsCTriggerSpellNew 问过称象，亮牌才弹出。 */
  let chengxiangTriggered = false;
  const panels = new Map<string, PanelRuntime>(
    definitions.map((definition) => [definition.id, {
      definition,
      visible: false,
      suitTokens: [],
      resultText: null,
      resultOptions: [],
      highlightedOptions: [],
      pinned: false,
      yanjiaoSplits: [],
      assignable: false
    }])
  );
  let inGame = false;
  /** 没收到开局消息（中途装上、断线重连）时，按桌上有座位算在局里。 */
  let seatedInGame = false;
  /** 本局已结束。结算、回房间时座位还在，换了画面也不能因此又算回局里；开新局或离桌才解除。 */
  let gameEndedAtTable = false;
  let currentSeatId: number | null = null;
  /** 本局全部卡号（MsgGamePlayCardNtf）；吉占据此推算牌堆里可能的牌。 */
  let gameCardIds: readonly number[] = [];
  let lastScene: GameSceneSeatSource | null = null;
  /** 本回合乱击用过的花色。 */
  const turnState = { luanjiSuits: [] as string[] };
  let snapshot = buildSnapshot();
  const listeners = new Set<(snapshot: Readonly<SkillAssistSnapshot>) => void>();
  let mingpaiRebuildTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleSnapshotFromMingpai = () => {
    if (mingpaiRebuildTimer) clearTimeout(mingpaiRebuildTimer);
    mingpaiRebuildTimer = setTimeout(() => {
      mingpaiRebuildTimer = null;
      publish(buildSnapshot());
    }, 120);
  };
  const stopMingpai = mingpaiEngine.subscribe(() => scheduleSnapshotFromMingpai());

  function buildSnapshot(): Readonly<SkillAssistSnapshot> {
    return Object.freeze({
      inGame: inGame || seatedInGame,
      currentSeatId,
      panels: Object.freeze(definitions.map((definition) => {
        const runtime = panels.get(definition.id)!;
        const zoneId = definition.shownCardZoneId ?? null;
        if (definition.id === ZIYUAN_PANEL_ID && runtime.visible) refreshZiyuan(runtime);
        if (definition.id === 'quandao' && runtime.visible) refreshQuandao(runtime);
        if (definition.id === 'yuqi' && runtime.visible) refreshYuqi(runtime);
        if (definition.id === 'shuangxiong' && runtime.visible) refreshShuangxiong(runtime);
        return Object.freeze({
          id: definition.id,
          title: definition.title,
          visible: runtime.visible,
          suitTokens: Object.freeze([...runtime.suitTokens]),
          cardIds: Object.freeze([...(zoneId ? mingpaiEngine.getZoneCardIds(zoneId) : [])]),
          resultText: runtime.resultText,
          resultOptions: Object.freeze([...runtime.resultOptions]),
          highlightedOptions: Object.freeze([...runtime.highlightedOptions]),
          showSuitSequence: Boolean(definition.showSuitSequence),
          showResult: Boolean(definition.showResult),
          shownCardZoneId: zoneId,
          emptyCardLabel: EMPTY_LABELS[definition.id] ?? null,
          splitOptions: Object.freeze(runtime.yanjiaoSplits.map((split) => Object.freeze({
            left: formatRanks(split.left),
            right: formatRanks(split.right)
          }))),
          assignable: runtime.assignable
        });
      }))
    });
  }

  function publish(next: Readonly<SkillAssistSnapshot>): void {
    if (sameSnapshot(snapshot, next)) return;
    snapshot = next;
    listeners.forEach((listener) => listener(snapshot));
  }

  function clearRuntime(runtime: PanelRuntime): void {
    runtime.suitTokens = [];
    runtime.resultText = null;
    runtime.resultOptions = [];
    runtime.highlightedOptions = [];
    runtime.yanjiaoSplits = [];
    runtime.assignable = false;
  }

  function pin(runtime: PanelRuntime): void {
    runtime.visible = true;
    runtime.pinned = true;
  }

  function resetPanelContent(runtime: PanelRuntime): void {
    clearRuntime(runtime);
    const zoneId = runtime.definition.shownCardZoneId;
    if (zoneId && zoneId !== MINGPAI_ZONE.UNKNOWN) {
      mingpaiEngine.clearZone(zoneId);
    }
  }

  function resetTurnState(): void {
    turnState.luanjiSuits = [];
    const jianying = panels.get('jianying');
    if (jianying) jianying.suitTokens = [];
  }

  function resetAll(): void {
    resetTurnState();
    chengxiangTriggered = false;
    panels.forEach((runtime) => {
      runtime.visible = false;
      runtime.pinned = false;
      clearRuntime(runtime);
    });
  }

  function setVisible(id: string, visible: boolean): void {
    const runtime = panels.get(id);
    if (!runtime || runtime.visible === visible) return;
    runtime.visible = visible;
    if (!visible) resetPanelContent(runtime);
  }

  function setOptions(runtime: PanelRuntime, options: readonly string[], highlights: readonly boolean[] = []): void {
    runtime.resultOptions = [...options];
    runtime.highlightedOptions = options.map((_, index) => Boolean(highlights[index]));
  }

  return {
    getSnapshot: () => snapshot,
    setInGame(nextInGame) {
      if (inGame === nextInGame) return;
      inGame = nextInGame;
      if (!inGame) {
        currentSeatId = null;
        panels.forEach((runtime) => {
          runtime.visible = false;
          runtime.pinned = false;
          resetPanelContent(runtime);
        });
      }
      publish(buildSnapshot());
    },
    setCurrentSeatId(seatId) {
      if (currentSeatId === seatId) return;
      currentSeatId = seatId;
      resetTurnState();
      publish(buildSnapshot());
    },
    setPanelVisible(id, visible) {
      const runtime = panels.get(id);
      if (runtime && !visible) runtime.pinned = false;
      setVisible(id, visible);
      publish(buildSnapshot());
    },
    refreshVisibility(scene) {
      lastScene = scene;
      let changed = false;
      const seated = Array.isArray(scene?.seatContainer?.seatUIs) && scene.seatContainer.seatUIs.length > 0;
      if (!seated) gameEndedAtTable = false;
      const nextSeatedInGame = !inGame && seated && !gameEndedAtTable;
      if (seatedInGame !== nextSeatedInGame) {
        seatedInGame = nextSeatedInGame;
        changed = true;
      }
      const playing = inGame || seatedInGame;
      for (const definition of definitions) {
        const runtime = panels.get(definition.id)!;
        const visible = (playing && runtime.pinned)
          || isSkillAssistVisible(definition, scene, playing, cardKnowledge.isSelfSeat);
        if (runtime.visible === visible) continue;
        runtime.visible = visible;
        if (!visible) resetPanelContent(runtime);
        changed = true;
      }
      for (const id of ['quandao', 'yuqi', 'shuangxiong'] as const) {
        const runtime = panels.get(id);
        if (!runtime?.visible) continue;
        const previous = runtime.resultText;
        if (id === 'quandao') refreshQuandao(runtime);
        else if (id === 'yuqi') refreshYuqi(runtime);
        else refreshShuangxiong(runtime);
        if (runtime.resultText !== previous) changed = true;
      }
      if (changed) publish(buildSnapshot());
    },
    handleGameEvent(event, scene) {
      if (event.type === 'game-started') {
        inGame = true;
        seatedInGame = false;
        gameEndedAtTable = false;
        resetAll();
        publish(buildSnapshot());
        return;
      }
      if (event.type === 'game-ended') {
        inGame = false;
        seatedInGame = false;
        gameEndedAtTable = true;
        currentSeatId = null;
        gameCardIds = [];
        resetAll();
        publish(buildSnapshot());
        return;
      }
      if (event.type === 'card-list-ready') {
        gameCardIds = event.cardIds;
        return;
      }
      if (event.type === 'turn-started') {
        currentSeatId = event.seatId;
        resetTurnState();
        hideChengxiang();
        publish(buildSnapshot());
        return;
      }
      if (event.type === 'spell-triggered') {
        if (event.spellIds.some((spellId) => isChengxiangSpell(spellId, scene))) chengxiangTriggered = true;
        return;
      }
      if (event.type === 'spell-damage-resolved' && event.spellId === 3065) {
        const runtime = panels.get('zhouxuan');
        if (runtime?.pinned && runtime.resultText) {
          runtime.resultText = runtime.resultText
            .replace('命中状态：协议未提供结果', `命中状态：是（造成${event.damage}点伤害）`)
            .replace('命中状态：待游戏结算', `命中状态：是（造成${event.damage}点伤害）`)
            .replace('等待后续结算', '已造成伤害，后续结算完成');
          publish(buildSnapshot());
        }
        return;
      }
      if (event.type === 'cards-used') {
        handleJianyingCardsUsed(event, scene);
        publish(buildSnapshot());
        return;
      }
      if (event.type === 'spell-targeted') {
        handleYanxiSpell(event.seatId, event.spellId, event.cardIds);
        handleZhouxuanTarget(event.seatId, event.spellId, event.effectIndex ?? null, event.cardIds);
        // 乱击暂时停用。
        // if (event.spellId === LUANJI_SKILL_ID) handleLuanji(event.cardIds);
        publish(buildSnapshot());
        return;
      }
      if (event.type === 'cards-moved') {
        handleZhouxuanMove(event);
        if (handleCardsMoved(event, scene) || event.spellId === 3065) publish(buildSnapshot());
        return;
      }
      if (event.type === 'spell-opt-rep') {
        if (handleJizhanOptRep(event)) publish(buildSnapshot());
        return;
      }
      // 原版宴戏候选走 GsCRoleOptTargetNtf：Params = 候选卡号。
      if (event.type === 'opt-target') {
        handleYanjiaoReveal(event);
        handleYanxiSpell(
          event.srcSeatId ?? event.seatId,
          event.spellId,
          event.params.filter((cardId) => cardId > 0)
        );
        handleYicheng(event);
        publish(buildSnapshot());
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(snapshot);
      return () => listeners.delete(listener);
    },
    assignYanjiao(index, selfSide) {
      const runtime = panels.get(YANJIAO_PANEL_ID);
      const split = runtime?.assignable ? runtime.yanjiaoSplits[index] : undefined;
      if (!split || !actions.assignYanjiao) return 'unavailable';
      return actions.assignYanjiao(split, selfSide, (cardId) => cardRankNumber(cardId, gameCardCatalog));
    },
    clear() {
      if (mingpaiRebuildTimer) clearTimeout(mingpaiRebuildTimer);
      mingpaiRebuildTimer = null;
      stopMingpai();
      listeners.clear();
      inGame = false;
      seatedInGame = false;
      gameEndedAtTable = false;
      currentSeatId = null;
      gameCardIds = [];
      resetAll();
      snapshot = buildSnapshot();
    }
  };

  /** 渐营：当前回合角色依次使用的牌的花色点数。 */
  function handleJianyingCardsUsed(event: CardsUsedEvent, scene: GameSceneSeatSource | null): void {
    const runtime = panels.get('jianying');
    if (!runtime?.visible) return;
    if (event.source !== 'use-card') return;
    if (event.useType !== 1 || event.isSend) return;
    if (currentSeatId !== null && event.seatId !== currentSeatId) return;
    if (!seatHasSkill(scene, event.seatId, resolveSkillIds(runtime.definition, scene))) return;
    for (const cardId of event.cardIds) {
      runtime.suitTokens = appendSuitToken(
        runtime.suitTokens,
        cardIdToSuitToken(cardId, gameCardCatalog)
      );
    }
  }

  /** 乱击（2143）：本回合发动乱击已用过的花色。 */
  function handleLuanji(cardIds: readonly number[]): void {
    const runtime = panels.get('luanji');
    if (!runtime) return;
    for (const cardId of cardIds) {
      const glyph = gameCardCatalog.resolve(cardId).suitGlyph;
      if (glyph && !turnState.luanjiSuits.includes(glyph)) turnState.luanjiSuits.push(glyph);
    }
    runtime.suitTokens = [...turnState.luanjiSuits];
  }

  /** 双雄：本家手牌 + 装备的红黑张数，随明牌变化实时刷新。 */
  function refreshShuangxiong(runtime: PanelRuntime): void {
    const selfSeatId = findSelfSeatId();
    const hand = readSelfHandColors(selfSeatId);
    if (!hand) return;
    const equipment = selfSeatId === undefined ? [] : mingpaiEngine.getZoneCardIds(`${EQUIP_ZONE}-${selfSeatId}`);
    runtime.resultText = formatShuangxiong([...hand, ...resolveCards(equipment)]);
  }

  function isChengxiangSpell(spellId: number, scene: GameSceneSeatSource | null): boolean {
    const definition = panels.get('chengxiang')?.definition;
    const ids = definition
      ? resolveSkillIds(definition, scene)
      : [CHENGXIANG_SKILL_ID, JIE_CHENGXIANG_SKILL_ID];
    return ids.includes(spellId);
  }

  function hideChengxiang(): void {
    chengxiangTriggered = false;
    const runtime = panels.get('chengxiang');
    if (!runtime || (!runtime.visible && !runtime.pinned)) return;
    runtime.pinned = false;
    runtime.visible = false;
    resetPanelContent(runtime);
  }

  /** 称象 / 吉占都读技能亮出到展示区的牌；返回是否有面板更新。 */
  function handleCardsMoved(event: CardsMovedEvent, scene: GameSceneSeatSource | null): boolean {
    const shown = event.cardIds.filter((cardId) => cardId > 0);
    if (isChengxiangSpell(event.spellId, scene)) {
      const runtime = panels.get('chengxiang');
      if (!runtime) return false;
      if (event.fromZone === JUDGE_SHOW_ZONE && runtime.visible) {
        hideChengxiang();
        return true;
      }
      if (
        chengxiangTriggered
        && event.toZone === JUDGE_SHOW_ZONE
        && event.moveType === CHENGXIANG_MOVE_TYPE
        && shown.length
      ) {
        const combos = solveChengxiang(
          shown.map((cardId) => rankNumber(gameCardCatalog.resolve(cardId))),
          event.spellId === JIE_CHENGXIANG_SKILL_ID
        );
        pin(runtime);
        setOptions(runtime, combos.map((combo) => formatRanks(combo.ranks)), combos.map((combo) => combo.exact));
        return true;
      }
      return false;
    }
    if (
      event.spellId === JIZHAN_SKILL_ID
      && event.fromZone === DRAW_PILE_ZONE
      && event.toZone === JUDGE_SHOW_ZONE
      && shown.length === 1
    ) {
      return showJizhan(shown[0], rankNumber(gameCardCatalog.resolve(shown[0])));
    }
    return false;
  }

  /** 吉占亮牌有时不带 MoveCard 卡号，SpellOptRep 的 Datas 里一定有。 */
  function handleJizhanOptRep(event: SpellOptRepEvent): boolean {
    if (event.spellId !== JIZHAN_SKILL_ID || event.optType !== JIZHAN_REVEAL_TYPE) return false;
    const cardId = event.datas[1] ?? 0;
    const rank = rankNumber(gameCardCatalog.resolve(cardId)) || (event.datas[3] ?? 0);
    return showJizhan(cardId, rank);
  }

  function showJizhan(cardId: number, pivot: number): boolean {
    const runtime = panels.get('jizhan');
    if (!runtime || !(pivot >= 1 && pivot <= 13)) return false;
    pin(runtime);
    runtime.resultText = gameCardIds.length
      ? formatJizhan(pivot, resolveCards(possibleDrawPileCardIds(cardId > 0 ? [cardId] : [])))
      : `【吉占】跟${pivot}比\n${NO_CARD_LIST_HINT}`;
    return true;
  }

  /** GsCRoleOptTargetNtf 且 SpellID=严教、Param=0 时，Params（或 CardIDs）为亮出的牌。 */
  function handleYanjiaoReveal(event: OptTargetEvent): void {
    if (event.spellId !== YANJIAO_SKILL_ID || event.param !== 0) return;
    const runtime = panels.get(YANJIAO_PANEL_ID);
    if (!runtime) return;
    const fromParams = event.params.filter((cardId) => cardId > 0);
    const cardIds = fromParams.length ? fromParams : (event.cardIds ?? []).filter((cardId) => cardId > 0);
    if (!cardIds.length) return;
    const splits = solveYanjiao(cardIds.map((cardId) => cardRankNumber(cardId, gameCardCatalog)));
    pin(runtime);
    setOptions(runtime, splits.map((split) => `${formatRanks(split.left)}=${formatRanks(split.right)}`));
    runtime.yanjiaoSplits = splits;
    runtime.assignable = splits.length > 0 && isControlledSeat(event.seatId) && Boolean(actions.assignYanjiao);
    runtime.resultText = splits.length ? null : '【严教】无解！';
  }

  /** 易城：本家发动且 Type=28 时，Params 为亮出的牌，与该座位手牌比较可交换方案；其他 Type 清空。 */
  function handleYicheng(event: OptTargetEvent): void {
    if (event.spellId !== YICHENG_SKILL_ID || event.param !== 0) return;
    if (!isControlledSeat(event.seatId)) return;
    const shown = event.params.filter((cardId) => cardId > 0);
    if (!shown.length) return;
    const runtime = panels.get('yicheng');
    if (!runtime) return;
    pin(runtime);
    if (event.optType !== YICHENG_EXCHANGE_TYPE) {
      clearRuntime(runtime);
      return;
    }
    const handRanks = mingpaiEngine.getHandCardIds(event.seatId)
      .filter((cardId) => cardId > 0)
      .map((cardId) => cardRankNumber(cardId, gameCardCatalog));
    const options = solveYicheng(shown.map((cardId) => cardRankNumber(cardId, gameCardCatalog)), handRanks);
    setOptions(runtime, options);
    runtime.resultText = options.length ? null : '【易城】无法交换！';
  }

  function refreshZiyuan(runtime: PanelRuntime): void {
    const seatIds = cardKnowledge.getControlledSeatIds?.() ?? [];
    const withLabel = seatIds.length > 1;
    const options: string[] = [];
    for (const seatId of seatIds) {
      const ranks = mingpaiEngine.getHandCardIds(seatId)
        .filter((cardId) => cardId > 0)
        .map((cardId) => cardRankNumber(cardId, gameCardCatalog));
      const prefix = withLabel ? `${cardKnowledge.getSeatLabel?.(seatId) || `座位${seatId + 1}`}：` : '';
      solveZiyuan(ranks).forEach((combo) => options.push(`${prefix}${formatRanks(combo)}`));
    }
    setOptions(runtime, options);
    runtime.resultText = options.length ? null : '【资援】无解！';
  }

  function findSelfSeatId(): number | undefined {
    const seatIds = cardKnowledge.getControlledSeatIds?.() ?? [];
    return seatIds.find((seatId) => cardKnowledge.isSelfSeat(seatId)) ?? seatIds[0];
  }

  function refreshYuqi(runtime: PanelRuntime): void {
    const hand = readSelfHandColors(findSelfSeatId());
    if (hand) runtime.resultText = formatCaojinyu(hand);
  }

  function readSelfHandColors(selfSeatId: number | undefined) {
    const liveCards = readSelfHandRawCards(lastScene);
    if (liveCards) {
      return liveCards.flatMap((rawCard) => {
        const cardUi = asRecord(rawCard);
        const card = asRecord(cardUi?.Card) ?? asRecord(cardUi?.card) ?? cardUi;
        if (!card) return Number(rawCard) > 0 ? [{ suit: gameCardCatalog.resolve(Number(rawCard)).suit }] : [];
        const cardId = Number(card.cardId ?? card.cardID ?? card.CardId ?? card.CardID ?? card.id ?? card.ID);
        const known = cardId > 0 ? gameCardCatalog.resolve(cardId) : null;
        const redBlack = Number(card.Color ?? card.color);
        return [{
          suit: known?.suit || suitFromCardColor({ CardFlower: card.CardFlower ?? card.cardFlower ?? card.Flower ?? card.flower }),
          redBlack: redBlack === 1 || redBlack === 2 ? redBlack : undefined
        }];
      });
    }
    if (selfSeatId === undefined) return null;
    return resolveCards(mingpaiEngine.getHandCardIds(selfSeatId).filter((cardId) => cardId > 0));
  }

  function refreshQuandao(runtime: PanelRuntime): void {
    const liveHand = readSelfHandFaces(lastScene);
    if (liveHand) {
      runtime.resultText = formatQuandao(liveHand);
      return;
    }
    const selfSeatId = findSelfSeatId();
    if (selfSeatId === undefined) return;
    const handCardIds = mingpaiEngine.getHandCardIds(selfSeatId).filter((cardId) => cardId > 0);
    runtime.resultText = formatQuandao(resolveCards(handCardIds));
  }

  function readSelfHandCardIds(scene: GameSceneSeatSource | null): number[] | null {
    const rawCards = readSelfHandRawCards(scene);
    if (!rawCards) return null;
    const ids = rawCards.flatMap((rawCard) => {
      const cardUi = asRecord(rawCard);
      const card = asRecord(cardUi?.Card) ?? asRecord(cardUi?.card) ?? cardUi;
      const cardId = Number(card?.cardId ?? card?.cardID ?? card?.CardId ?? card?.CardID ?? card?.id ?? card?.ID ?? rawCard);
      return cardId > 0 ? [cardId] : [];
    });
    return [...new Set(ids)];
  }

  function readSelfHandRawCards(scene: GameSceneSeatSource | null): unknown[] | null {
    const seatUi = asRecord(scene?.SelfSeatUi);
    if (!seatUi) return null;
    const seat = asRecord(seatUi.seat) ?? seatUi;
    const container = asRecord(seatUi.cardContainer);
    const listed = firstCardList(seat, ['HandCards', 'handCards']);
    const shown = firstCardList(container, ['cardUis', 'cardUIs', 'handCardUis', 'handCardUIs']);
    return listed?.length ? listed : shown ?? null;
  }

  /** 自己的手牌以场面为准。明牌引擎里常常没有本家整手牌，权道会一直是 0。 */
  function readSelfHandFaces(
    scene: GameSceneSeatSource | null
  ): Array<Pick<GameCardMetadata, 'name' | 'suit' | 'suitGlyph' | 'rank' | 'cardType'>> | null {
    const rawCards = readSelfHandRawCards(scene);
    if (!rawCards) return null;
    return rawCards.flatMap((rawCard) => {
      const cardUi = asRecord(rawCard);
      const card = asRecord(cardUi?.Card) ?? asRecord(cardUi?.card) ?? cardUi;
      if (!card) return [];
      const cardId = Number(card.cardId ?? card.cardID ?? card.CardId ?? card.CardID ?? card.id ?? card.ID);
      const known = cardId > 0 ? gameCardCatalog.resolve(cardId) : null;
      const name = readCardText(card, ['CardName', 'cardName', 'Name', 'name']) || known?.name || '';
      const cardType = Number(card.CardType ?? card.cardType ?? card.Type ?? card.type) || known?.cardType || 0;
      const suit = suitFromCardColor(card) || known?.suit || '';
      if (!name && !cardType && !suit) return [];
      return [{
        name,
        suit,
        suitGlyph: known?.suitGlyph ?? '',
        rank: known?.rank ?? '',
        cardType
      }];
    });
  }

  function suitFromCardColor(card: Record<string, unknown>): GameCardMetadata['suit'] {
    const color = Number(card.Color ?? card.color ?? card.CardColor ?? card.cardColor
      ?? card.CardFlower ?? card.cardFlower ?? card.Flower ?? card.flower);
    if (color === 1) return 'heart';
    if (color === 2) return 'diamond';
    if (color === 3) return 'spade';
    if (color === 4) return 'club';
    return '';
  }

  function firstCardList(record: Record<string, unknown> | null, keys: readonly string[]): unknown[] | null {
    if (!record) return null;
    for (const key of keys) {
      const value = record[key];
      if (Array.isArray(value)) return value;
    }
    return null;
  }

  function readCardText(record: Record<string, unknown>, keys: readonly string[]): string {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
  }

  function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' ? value as Record<string, unknown> : null;
  }

  /** 牌堆候选：本局全部卡号去掉明牌引擎已知不在牌堆中的牌。 */
  function possibleDrawPileCardIds(excluded: readonly number[]): number[] {
    const elsewhere = new Set(excluded);
    for (const record of mingpaiEngine.getSnapshot().records) {
      if (record.location && record.location.zone !== DRAW_PILE_ZONE) elsewhere.add(record.cardId);
    }
    return gameCardIds.filter((cardId) => !elsewhere.has(cardId));
  }

  function resolveCards(cardIds: readonly number[]): Readonly<GameCardMetadata>[] {
    return cardIds.map((cardId) => gameCardCatalog.resolve(cardId));
  }

  function isControlledSeat(seatId: number): boolean {
    return cardKnowledge.isSelfSeat(seatId)
      || (cardKnowledge.getControlledSeatIds?.() ?? []).includes(seatId);
  }

  function handleYanxiSpell(
    casterSeatId: number,
    spellId: number,
    candidateIds: readonly number[]
  ): void {
    if (!isYanxiSpellId(spellId) || !candidateIds.length) return;
    if (!cardKnowledge.isSelfSeat(casterSeatId)) return;
    const runtime = panels.get('yanxi');
    if (!runtime) return;
    pin(runtime);
    const inferenceFaces = partitionCandidatesByMingpai(mingpaiEngine, candidateIds, {
      deckTopCount: cardKnowledge.isNationWar?.() ? null : YANXI_DECK_WINDOW
    });
    // 本家手牌面优先：若 findKZ 尚无手牌命中，再并入引擎已登记手牌区
    const faces = collectHandAndDeckFaces(mingpaiEngine);
    const inference = formatYanxiResult({
      candidateIds: [...candidateIds],
      handCardIds: inferenceFaces.handCardIds.length
        ? inferenceFaces.handCardIds
        : faces.handCardIds,
      deckCardIds: inferenceFaces.deckCardIds.length
        ? inferenceFaces.deckCardIds
        : faces.deckCardIds,
      drawPile: mingpaiEngine.getSnapshot().drawPile,
      gameCardCatalog
    });
    runtime.resultText = inference.resultText;
    const selfSeatId = findSelfSeatId();
    if (selfSeatId !== undefined) {
      anchorYanxiCandidates(selfSeatId, inference.candidateIds, inference.handCardIds);
    }
    mingpaiEngine.projectSkillCards(MINGPAI_ZONE.YANXI, inference.candidateIds);
  }

  function handleZhouxuanTarget(
    seatId: number,
    spellId: number,
    effectIndex: number | null,
    cardIds: readonly number[]
  ): void {
    if (spellId !== 3065 || effectIndex !== 1 || !cardIds.length || !cardKnowledge.isSelfSeat(seatId)) return;
    const runtime = panels.get('zhouxuan');
    if (!runtime) return;
    const names = cardIds.map((cardId) => gameCardCatalog.resolve(cardId).name || `牌${cardId}`);
    pin(runtime);
    runtime.resultText = `【周旋】放置牌：${names.join('、')}\n命中状态：待游戏结算\n后续提示：等待牌移入周旋区`;
    runtime.resultOptions = [];
    runtime.highlightedOptions = [];
  }

  function handleZhouxuanMove(event: CardsMovedEvent): void {
    if (event.spellId !== 3065) return;
    const runtime = panels.get('zhouxuan');
    if (!runtime?.pinned || !runtime.resultText) return;
    if (event.toZone === SKILL_ZONE && event.toZoneParam === 3065) {
      runtime.resultText = runtime.resultText
        .replace('后续提示：等待牌移入周旋区', '后续提示：牌已放置，等待后续结算')
        .replace('命中状态：待游戏结算', '命中状态：协议未提供结果');
    } else if (event.fromZone === SKILL_ZONE && event.fromZoneParam === 3065) {
      runtime.resultText = runtime.resultText.replace(
        '后续提示：牌已放置，等待后续结算',
        '后续提示：牌已离开周旋区，请查看当前技能结算'
      );
    }
  }
}

function sameSnapshot(
  left: Readonly<SkillAssistSnapshot>,
  right: Readonly<SkillAssistSnapshot>
): boolean {
  if (left.inGame !== right.inGame || left.currentSeatId !== right.currentSeatId) return false;
  if (left.panels.length !== right.panels.length) return false;
  return left.panels.every((panel, index) => {
    const other = right.panels[index];
    return panel.id === other.id
      && panel.visible === other.visible
      && panel.resultText === other.resultText
      && sameList(panel.resultOptions, other.resultOptions)
      && sameList(panel.highlightedOptions, other.highlightedOptions)
      && sameList(panel.suitTokens, other.suitTokens)
      && sameList(panel.cardIds, other.cardIds)
      && panel.assignable === other.assignable;
  });
}

function sameList<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

/** 卡牌点数 1–13；牌面未知或非普通点数时返回 0，由计算器过滤。 */
function cardRankNumber(cardId: number, gameCardCatalog: GameCardCatalog): number {
  return rankNumber(gameCardCatalog.resolve(cardId));
}
