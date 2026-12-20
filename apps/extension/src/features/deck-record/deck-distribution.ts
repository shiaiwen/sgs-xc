import { shallowRef } from 'vue'
import type { GameEventBus } from '../../runtime/game-event-bus.ts'
import type { GameCardMetadata } from '../cards/game-card-catalog.ts'
import { CardZone } from '../mingpai/graph/card-graph.ts'
import type { MingpaiEngine } from '../mingpai/mingpai-engine.ts'

const names = [
  '杀 闪 桃 酒 火杀 雷杀 冰杀',
  '顺手 过拆 五谷 无中 决斗 南蛮 万箭 桃园 无懈 借刀 火攻 铁索 闪电 乐 兵',
  '连弩 雌雄剑 青釭剑 古锭刀 寒冰剑 青龙刀 丈八矛 贯石斧 方天戟 朱雀扇 麒麟弓 八卦 藤甲 白银狮 仁王盾 绝影+1 的卢+1 爪黄+1 骅骝+1 赤兔-1 紫骍-1 大宛-1 木马',
].map((line) => line.split(' '))
const aliases: Record<string, string> = {
  普通杀: '杀',
  顺手牵羊: '顺手',
  过河拆桥: '过拆',
  五谷丰登: '五谷',
  无中生有: '无中',
  南蛮入侵: '南蛮',
  万箭齐发: '万箭',
  桃园结义: '桃园',
  无懈可击: '无懈',
  借刀杀人: '借刀',
  铁索连环: '铁索',
  乐不思蜀: '乐',
  兵粮寸断: '兵',
  诸葛连弩: '连弩',
  雌雄双股剑: '雌雄剑',
  青龙偃月刀: '青龙刀',
  丈八蛇矛: '丈八矛',
  方天画戟: '方天戟',
  朱雀羽扇: '朱雀扇',
  八卦阵: '八卦',
  白银狮子: '白银狮',
  绝影: '绝影+1',
  的卢: '的卢+1',
  爪黄飞电: '爪黄+1',
  骅骝: '骅骝+1',
  赤兔: '赤兔-1',
  紫骍: '紫骍-1',
  大宛: '大宛-1',
  木牛流马: '木马',
}
const ranks = 'A 2 3 4 5 6 7 8 9 10 J Q K'.split(' ')
const suits = ['♥', '♦', '♠', '♣']
type Face = Readonly<GameCardMetadata>

export function shortCardName(name: string) {
  return aliases[name] ?? name
}

export function distributionGroups(cards: Face[]) {
  const groups = names.map(() => new Map<string, Face[]>())
  const points = new Map(['⚡', ...ranks].map((key) => [key, [] as Face[]]))
  const colors = new Map(
    ['♠', '♥', '♣', '♦', '红杀', '黑杀'].map((key) => [key, [] as Face[]]),
  )
  const sorted = cards
    .filter((card) => card.name)
    .sort(
      (left, right) =>
        suits.indexOf(left.suitGlyph) - suits.indexOf(right.suitGlyph) ||
        ranks.indexOf(left.rank) - ranks.indexOf(right.rank) ||
        left.cardId - right.cardId,
    )
  for (const card of sorted) {
    const label = shortCardName(card.name)
    const index = names.findIndex((list) => list.includes(label))
    const group = groups[index] ?? groups[card.cardType - 1] ?? groups[2]
    if (!group.has(label)) group.set(label, [])
    group.get(label)?.push(card)
    points.get(card.rank)?.push(card)
    if (card.suit === 'spade' && /^[2-9]$/.test(card.rank))
      points.get('⚡')?.push(card)
    colors.get(card.suitGlyph)?.push(card)
    if (card.suit && /^(冰|火|雷)?杀$/.test(label))
      colors.get(card.isRed ? '红杀' : '黑杀')?.push(card)
  }
  return [...groups, points, colors].map((group, index) => {
    const order = names[index]
    const keys = order
      ? [...new Set([...order, ...group.keys()])]
      : [...group.keys()]
    return keys
      .filter((key) => group.has(key))
      .map((key) => ({
        key: `${index}:${key}`,
        label: index === 3 && key !== '⚡' ? ` [${key}]` : key,
        byName: Boolean(order),
        cards: group.get(key) ?? [],
      }))
  })
}

export function createDeckDistribution(
  events: GameEventBus,
  engine: MingpaiEngine,
) {
  const ids = shallowRef<number[]>([])
  const unseen = shallowRef(new Set<number>())
  function refresh() {
    if (!ids.value.length) return
    const next = new Set(CardZone.unknown.filter((id) => id > 0))
    for (const record of engine.getSnapshot().records)
      next.delete(record.cardId)
    if (
      next.size !== unseen.value.size ||
      [...next].some((id) => !unseen.value.has(id))
    )
      unseen.value = next
  }
  const stopEngine = engine.subscribe(refresh)
  const stopEvents = events.subscribe((event) => {
    if (event.type === 'card-list-ready') {
      ids.value = [...new Set(event.cardIds.filter((id) => id > 0))]
      refresh()
    } else if (event.type === 'game-started' || event.type === 'game-ended') {
      ids.value = []
      unseen.value = new Set()
    } else if (event.type === 'game-reconnected') refresh()
  })
  return {
    ids,
    unseen,
    dispose() {
      stopEvents()
      stopEngine()
    },
  }
}
export type DeckDistribution = ReturnType<typeof createDeckDistribution>
