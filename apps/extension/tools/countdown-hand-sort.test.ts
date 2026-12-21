import assert from 'node:assert/strict'
import test from 'node:test'
import { installCountdownSecondsController } from '../src/features/countdown/countdown-seconds-controller.ts'
import { installHandSortController } from '../src/features/cards/hand-sort-controller.ts'
import { createGameEventBus } from '../src/runtime/game-event-bus.ts'
import type { XiaochaoConfigStore } from '../src/config/config-store.ts'

function createFakeClock() {
  const originalNow = performance.now
  let now = originalNow.call(performance)
  let nextId = 1
  const timers = new Map<number, { dueAt: number; handler: () => void }>()
  performance.now = () => now
  const host = {
    document: { visibilityState: 'visible', addEventListener: () => {} },
    setTimeout: (handler: () => void, delay = 0) => {
      const id = nextId++
      timers.set(id, { dueAt: now + Math.max(0, delay), handler })
      return id
    },
    clearTimeout: (id?: number) => {
      if (id !== undefined) timers.delete(id)
    },
  }
  const advance = (ms: number) => {
    now += ms
    for (let guard = 0; guard < 30; guard += 1) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.dueAt <= now + 4)
        .sort((a, b) => a[1].dueAt - b[1].dueAt)[0]
      if (!due) break
      timers.delete(due[0])
      due[1].handler()
    }
  }
  const restore = () => {
    performance.now = originalNow
  }
  return { host, advance, restore }
}

function createConfigStore(
  values: Record<string, unknown>,
): XiaochaoConfigStore {
  return {
    get: (key: string) => values[key],
    subscribe: () => () => {},
  } as unknown as XiaochaoConfigStore
}

test('出牌读秒：漏发 game-started 时兜底轮询仍能挂载，文字被清空后自动重挂', () => {
  const clock = createFakeClock()
  class MockLabel {
    parent: unknown = null
    destroyed = false
    label = ''
    addChild(child: { parent: unknown }) {
      child.parent = this
    }
    pos(x: number, y: number) {
      Object.assign(this, { x, y })
    }
  }
  const secondsNodes: MockLabel[] = []
  class TrackedLabel extends MockLabel {
    constructor() {
      super()
      secondsNodes.push(this)
    }
  }
  const stage: Record<string, unknown> = {
    width: 1920,
    height: 1080,
    visible: true,
    alpha: 1,
    _children: [] as unknown[],
  }
  const runtime = {
    ...clock.host,
    Laya: { stage, Label: TrackedLabel },
    __XIAOCHAO_GAME_SCENE__: { seatContainer: { seatUIs: [] } },
  }
  try {
    const dispose = installCountdownSecondsController(
      createConfigStore({ 'display.countdownEnabled': true }),
      runtime as never,
      createGameEventBus(),
    )
    try {
      // 开局事件已错过，倒计时进度条在控制器安装后才创建
      const countdown: Record<string, unknown> = {
        RemainValue: 12.4,
        width: 200,
        height: 16,
        visible: true,
        alpha: 1,
        parent: stage,
        _children: [] as unknown[],
        localToGlobal: (p: { x: number; y: number }) => ({
          x: 860 + p.x,
          y: 40 + p.y,
        }),
        addChild(child: Record<string, unknown>) {
          ;(this._children as unknown[]).push(child)
          child.parent = this
        },
      }
      ;(stage._children as unknown[]).push(countdown)
      assert.equal(secondsNodes.length, 0)
      clock.advance(900)
      assert.equal(secondsNodes.length, 1)
      const node = secondsNodes[0] as MockLabel & Record<string, unknown>
      assert.equal(node.label, '12')
      assert.equal(node.fontSize, 18)
      assert.equal(node.bold, true)
      assert.equal(node.stroke, 2)
      assert.equal(node.align, 'center')
      assert.equal(node.x, 0)
      assert.equal(node.width, 200)
      assert.equal(node.parent, countdown)

      // 游戏复用进度条时清空子节点，但进度条本体还在舞台上
      ;(countdown._children as unknown[]).length = 0
      node.parent = null
      countdown.RemainValue = 8.2
      clock.advance(900)
      assert.equal(secondsNodes.length, 1, '应复用原文字节点而不是重建')
      assert.equal(node.parent, countdown)
      assert.equal(node.label, '8')
      countdown.reserveTime = 22
      clock.advance(900)
      assert.equal(node.label, '8+22')
      Object.assign(countdown, {
        onReserveTime: true,
        reserveTimeMax: 30,
        tweenPos: 1,
      })
      clock.advance(900)
      assert.equal(node.label, '0+22')
      Object.assign(countdown, { countTween: {}, tweenPos: 0.6 })
      clock.advance(900)
      assert.equal(node.label, '0+12')
      Object.assign(countdown, {
        onReserveTime: false,
        reserveTime: 0,
        RemainValue: 30,
      })
      clock.advance(900)
      assert.equal(node.label, '30')
    } finally {
      dispose()
    }
  } finally {
    clock.restore()
  }
})

test('扩展理牌：座位 UI 晚于开局事件或短暂丢失时，由兜底轮询重新挂上', () => {
  const clock = createFakeClock()
  class MockSprite {
    children: MockSprite[] = []
    parent: MockSprite | null = null
    name = ''
    graphics = {
      clear: () => {},
      drawRoundRect: () => {},
      drawLine: () => {},
      drawRect: () => {},
    }
    visible = true
    destroyed = false
    addChild(child: MockSprite) {
      this.children.push(child)
      child.parent = this
    }
    size() {}
    pos(x: number, y: number) {
      Object.assign(this, { x, y })
    }
    on() {}
    off() {}
    destroy() {
      this.destroyed = true
      if (this.parent) {
        this.parent.children = this.parent.children.filter(
          (child) => child !== this,
        )
        this.parent = null
      }
    }
  }
  class MockText extends MockSprite {}
  const proto = {
    showSortCardbtn() {
      return undefined
    },
  }
  const sortCardBtn = Object.assign(new MockSprite(), {
    label: '整理',
    width: 60,
    height: 24,
    x: 0,
    y: 0,
  })
  const selfSeatUi = Object.assign(Object.create(proto), {
    width: 800,
    height: 600,
    HandCardRightSpace: 100,
    cardContainer: {
      cardUis: [
        { Card: { CardId: 2, FlowerOnSeat: 1, CardNumber: 5 } },
        { Card: { CardId: 1, FlowerOnSeat: 3, CardNumber: 9 } },
      ],
    },
    sortCardBtn,
    sortCardHandler: () => {},
  })
  const scene: Record<string, unknown> = {
    seatContainer: { seatUIs: [] },
    SelfSeatUi: null,
  }
  const runtime = {
    ...clock.host,
    Laya: { Sprite: MockSprite, Text: MockText, Event: { CLICK: 'click' } },
    __XIAOCHAO_GAME_SCENE__: scene,
  }
  const gameEvents = createGameEventBus()
  try {
    const dispose = installHandSortController(
      createConfigStore({
        'cards.handSortEnabled': true,
        'cards.handSortLockedMode': '',
      }),
      runtime as never,
      gameEvents,
    )
    try {
      gameEvents.publish({ type: 'game-started' } as never)
      clock.advance(5100)
      assert.equal(
        sortCardBtn.children.length,
        0,
        'SelfSeatUi 未就绪时不应误挂',
      )

      scene.SelfSeatUi = selfSeatUi
      clock.advance(1600)
      assert.equal(
        sortCardBtn.children.some(
          (child) => child.name === 'xcHandSortSegmentVisual',
        ),
        true,
        '座位 UI 就绪后兜底轮询应自动挂上三段理牌',
      )

      scene.SelfSeatUi = null
      clock.advance(1600)
      assert.equal(
        sortCardBtn.children.some(
          (child) => child.name === 'xcHandSortSegmentVisual',
        ),
        false,
        '座位短暂丢失时清理旧控件',
      )
      scene.SelfSeatUi = selfSeatUi
      clock.advance(1600)
      assert.equal(
        sortCardBtn.children.some(
          (child) => child.name === 'xcHandSortSegmentVisual',
        ),
        true,
        '座位恢复后无需再次开局事件即可重挂',
      )
    } finally {
      dispose()
    }
  } finally {
    clock.restore()
  }
})
