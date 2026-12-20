/**
 * 浏览器里单独挂 Vue 面板，不启动 Electron / 游戏。
 * 假数据只服务 UI 预览，不参与正式注入产物。
 */
import { shallowRef } from 'vue'
import { getDefaultConfig } from '../../src/config/config-schema.ts'
import { createConfigStore } from '../../src/config/config-store.ts'
import { createTurnStatusStore } from '../../src/features/turn-status/turn-status-store.ts'
import { mountXiaochaoApp } from '../../src/ui/mount-xiaochao-app.ts'
import type { RecentCardStore } from '../../src/features/recent-cards/recent-card-store.ts'
import type { DeckRecordStore } from '../../src/features/deck-record/deck-record-store.ts'
import type { GameCardCatalog } from '../../src/features/cards/game-card-catalog.ts'
import type { SkillAssistStore } from '../../src/features/skill-assist/skill-assist-store.ts'
import type { PeixiuRouteStore } from '../../src/features/extra-assist/peixiu-route-store.ts'
import type { DeckDistribution } from '../../src/features/deck-record/deck-distribution.ts'

const hashTab = location.hash.slice(1)
const initialTab = ['cards', 'settings', 'others'].includes(hashTab)
  ? hashTab
  : 'cards'
const memory = {
  ...getDefaultConfig(),
  'panel.activeTab': initialTab,
  'panel.collapsed': false,
  'panel.dockedRight': false,
}
const configStore = createConfigStore({
  read: () => ({ ...memory }),
  write: (next) => {
    Object.assign(memory, next)
  },
  clear: () => {},
})

const turnStatusStore = createTurnStatusStore()
turnStatusStore.handleGameEvent({ type: 'phase-changed', seatId: 1, phase: 4 })
turnStatusStore.handleGameEvent({
  type: 'sha-count-updated',
  seatId: 1,
  used: 0,
  limit: 1,
})

const emptySubscribe =
  <T,>(snapshot: T) =>
  (listener: (value: T) => void) => {
    listener(snapshot)
    return () => {}
  }

const recentCardStore = {
  getSnapshot: () => ({
    displayMode: 'current',
    activeSeatId: null,
    lastPlayerCardId: null,
    currentTurnCardId: null,
    displayedCardId: null,
  }),
  setDisplayMode: () => {},
  subscribe: emptySubscribe({
    displayMode: 'current',
    activeSeatId: null,
    lastPlayerCardId: null,
    currentTurnCardId: null,
    displayedCardId: null,
  }),
  clear: () => {},
} as unknown as RecentCardStore

const sampleCards = [
  { name: '杀', suit: 'spade', suitGlyph: '♠', rank: '4', isRed: false },
  { name: '酒', suit: 'spade', suitGlyph: '♠', rank: '9', isRed: false },
  { name: '桃', suit: 'heart', suitGlyph: '♥', rank: '3', isRed: true },
  { name: '闪', suit: 'heart', suitGlyph: '♥', rank: '7', isRed: true },
  { name: '决斗', suit: 'club', suitGlyph: '♣', rank: '6', isRed: false },
  { name: '闪', suit: 'diamond', suitGlyph: '♦', rank: '8', isRed: true },
  { name: '顺手牵羊', suit: 'diamond', suitGlyph: '♦', rank: 'J', isRed: true },
  { name: '闪', suit: 'heart', suitGlyph: '♥', rank: 'K', isRed: true },
  { name: '杀', suit: 'diamond', suitGlyph: '♦', rank: '6', isRed: true },
  { name: '诸葛连弩', suit: 'club', suitGlyph: '♣', rank: 'A', isRed: false },
  { name: '杀', suit: 'spade', suitGlyph: '♠', rank: '8', isRed: false },
  { name: '闪', suit: 'heart', suitGlyph: '♥', rank: '2', isRed: true },
]
const sampleSnapshot = {
  movements: [],
  discardCardIds: [],
  hiddenDiscardCount: 0,
  currentTurnDiscardCardIds: sampleCards.slice(0, 7).map((_, i) => i + 1),
  currentTurnHiddenDiscardCount: 0,
  currentTurnCount: 7,
  currentRound: 1,
  deckTopCardIds: [8, 9, 10],
  deckBottomCardIds: [11, 12],
}
const deckRecordStore = {
  getSnapshot: () => sampleSnapshot,
  subscribe: emptySubscribe(sampleSnapshot),
  clear: () => {},
} as unknown as DeckRecordStore

const gameCardCatalog = {
  resolve: (cardId: number) => {
    const sample = sampleCards[(cardId - 1) % sampleCards.length]
    return {
      cardId,
      cardType: 0,
      ...sample,
    }
  },
  clear: () => {},
} as unknown as GameCardCatalog

const distribution = {
  ids: shallowRef(Array.from({ length: 40 }, (_, i) => i + 1)),
  unseen: shallowRef(new Set(Array.from({ length: 32 }, (_, i) => i + 1))),
} as unknown as DeckDistribution

const skillAssistStore = {
  getSnapshot: () => ({
    inGame: false,
    currentSeatId: null,
    panels: [],
  }),
  setInGame: () => {},
  setCurrentSeatId: () => {},
  setPanelVisible: () => {},
  refreshVisibility: () => {},
  handleGameEvent: () => {},
  subscribe: emptySubscribe({
    inGame: false,
    currentSeatId: null,
    panels: [],
  }),
  clear: () => {},
} as unknown as SkillAssistStore

mountXiaochaoApp(
  'electron',
  {
    top: 48,
    right: 48,
    width: '360px',
    height: Math.max(520, window.innerHeight - 96),
    fontFamily: 'Microsoft YaHei UI, Microsoft YaHei, system-ui, sans-serif',
  },
  configStore,
  recentCardStore,
  deckRecordStore,
  distribution,
  gameCardCatalog,
  skillAssistStore,
  {
    getSnapshot: () => ({ active: false, mapName: '', variants: [] }),
    publish: () => {},
    clear: () => {},
    subscribe: emptySubscribe({ active: false, mapName: '', variants: [] }),
  } as unknown as PeixiuRouteStore,
  turnStatusStore,
  {
    openShop: () => {
      window.alert('沙盒：打开集市（无游戏）')
      return true
    },
    getShopPreview: () => [],
    subscribeShopPreview: () => () => {},
    filterMessage: () => {},
    dispose: () => {},
  },
)

