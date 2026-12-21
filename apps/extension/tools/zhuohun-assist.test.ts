import assert from 'node:assert/strict'
import test from 'node:test'
import type { LayaRuntimeWindow } from '../src/adapters/laya-object-locator.ts'
import type { XiaochaoConfigStore } from '../src/config/config-store.ts'
import { installExtraAssistController } from '../src/features/extra-assist/extra-assist-controller.ts'
import { createGameEventBus } from '../src/runtime/game-event-bus.ts'

class Sprite {
  children = new Set<Sprite>()
  parent?: Sprite
  text = ''
  addChild(child: Sprite) {
    this.children.add(child)
    child.parent = this
  }
  removeSelf() {
    this.parent?.children.delete(this)
  }
}

for (const event of [
  { type: 'game-started' },
  {
    type: 'turn-started',
    seatId: 0,
    seatIdKnown: false,
    turnCount: 1,
    round: 0,
  },
  { type: 'phase-changed', seatId: 1, phase: 2 },
] as const) {
  test(`灼魂同房再开：${event.type}`, () => {
    const gameEvents = createGameEventBus()
    const self = {
      IsSelf: true,
      seat: { seatID: 0, HasSkill: (id: number) => id === 3870 },
    }
    const other = { seat: { seatID: 1, MaxHp: 4 }, seatAvatar: new Sprite() }
    const globalObject = {
      __XIAOCHAO_GAME_SCENE__: { seatContainer: { seatUIs: [self, other] } },
      Laya: { Sprite, Text: Sprite },
    } as unknown as LayaRuntimeWindow
    const config = {
      get: (key: string) => key === 'assist.zhangfeiEnabled',
      subscribe: () => () => {},
    } as unknown as XiaochaoConfigStore
    const controller = installExtraAssistController(config, {
      globalObject,
      gameEvents,
    })
    const tip = () =>
      [...other.seatAvatar.children]
        .flatMap((node) => [...node.children].map((child) => child.text))
        .join('')
    try {
      assert.equal(tip(), '3血绿/2血黄/1血红')
      gameEvents.publish({ type: 'game-ended', settled: true })
      assert.equal(tip(), '')
      other.seat.MaxHp = 6
      gameEvents.publish(event)
      assert.equal(tip(), '5血绿/4血黄/2血红')
    } finally {
      controller.dispose()
    }
  })
}
