/**
 * 座位 inGame 变化 → game-started / game-ended，供功能模块统一订阅。
 */

import type { SeatStateStore } from '../features/seat-display/seat-state-store.ts'
import type { GameEventBus } from './game-event-bus.ts'

/**
 * 协议先于场景就绪时，不重复开局清空牌表。
 * 后续房间、回合和协议适配器都向同一事件总线发布，不让功能模块互相依赖。
 */
export function installGameLifecycleEvents(
  seatStateStore: SeatStateStore,
  gameEvents: GameEventBus,
): () => void {
  let wasInGame = false
  let protocolReady = false
  const stopEvents = gameEvents.subscribe((event) => {
    if (event.type === 'game-ended') protocolReady = false
    else if (
      event.type === 'game-started' ||
      event.type === 'game-reconnected' ||
      (event.type === 'card-list-ready' && event.cardIds.length)
    )
      protocolReady = true
  })
  const stopSeats = seatStateStore.subscribe((snapshot) => {
    if (snapshot.inGame === wasInGame) return
    wasInGame = snapshot.inGame
    if (wasInGame && protocolReady) return
    gameEvents.publish({
      type: snapshot.inGame ? 'game-started' : 'game-ended',
    })
  })
  return () => {
    stopSeats()
    stopEvents()
  }
}
