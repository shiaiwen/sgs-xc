import assert from 'node:assert/strict'
import test from 'node:test'
import { executeLocalFallback } from '../src/features/auto-bot/auto-bot-interaction.ts'
import { createAutoBotWatchdog } from '../src/features/auto-bot/auto-bot-watchdog.ts'
import type { LayaObjectLocator } from '../src/adapters/laya-object-locator.ts'

test('出牌本地兜底：允许时优先点主动技能，达到尝试上限后改为点结束出牌', () => {
  let skillClicks = 0
  let discardClicks = 0
  const skill = {
    visible: true,
    activated: true,
    selected: false,
    onMouse: () => {
      skillClicks += 1
    },
  }
  const createUi = () => ({
    selectContext: { Purpose: 'deal' },
    container: {
      cardUis: [
        { visible: true, activated: false, Card: { CardId: 1, Name: '闪' } },
        { visible: true, activated: false, Card: { CardId: 2, Name: '桃' } },
      ],
    },
    self: {},
    buttons: [
      { name: 'btnOK', visible: true, _enabled: false },
      { name: 'btnCancel', visible: true, _enabled: false },
      {
        name: 'btnDiscard',
        label: '结束',
        visible: true,
        _enabled: true,
        onClick: () => {
          discardClicks += 1
        },
      },
    ],
    seats: [],
    skills: [skill],
  })

  executeLocalFallback(createUi() as never, 1)
  assert.equal(skillClicks, 1)
  assert.equal(discardClicks, 0)

  executeLocalFallback(createUi() as never, 1, { allowPlaySkill: false })
  assert.equal(skillClicks, 1, '超过主动技能尝试上限后不应再点技能')
  assert.equal(discardClicks, 1, '超过主动技能尝试上限后应点结束出牌')
})

test('挂机看门狗：托管无法处理询问而撤销后保留失败次数，不反复重开托管烧条', () => {
  const seat: Record<string, unknown> = {
    Index: 0,
    GeneralId: 100,
    InOwnRound: true,
    OnlineState: 1,
  }
  let trusteeClicks = 0
  const selfUi = {
    RemainValue: 20,
    seat,
    onTrusteeshipClick: () => {
      trusteeClicks += 1
      seat.OnlineState = seat.OnlineState === 1 ? 7 : 1
    },
  }
  const locator = {
    gameScene: () => ({ SelfSeatUi: selfUi }),
    gameContext: () => ({ LastProtocolAskTargetIsMe: true }),
    window: () => null,
    findWindows: () => [],
  } as unknown as LayaObjectLocator
  const watchdog = createAutoBotWatchdog(locator)

  watchdog.tick(0)
  assert.equal(watchdog.tick(3100), 'confirmed')
  assert.equal(trusteeClicks, 1)

  assert.equal(watchdog.tick(3200), 'confirmed')
  assert.equal(watchdog.tick(7300), 'released')
  assert.equal(trusteeClicks, 2, '第 1 次托管 4 秒无推进后撤销')

  // 旧逻辑在撤销时 reset() 会把 attempts 清零，3 秒无推进后会再次开启托管形成死循环
  watchdog.tick(10500)
  assert.equal(watchdog.tick(14000), 'waiting')
  assert.equal(trusteeClicks, 2, '同一回合托管已失败，不应再次开启托管')
})
