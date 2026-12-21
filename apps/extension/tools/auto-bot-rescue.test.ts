import assert from 'node:assert/strict'
import test from 'node:test'
import { readHelpRequest } from '../src/features/auto-bot/auto-bot-actions.ts'
import { declineEnemyRescue } from '../src/features/auto-bot/auto-bot-interaction.ts'
import { relationFromContext } from '../src/features/auto-bot/auto-bot-strategy.ts'

function setup(mine: number, other: number) {
  const clicks: string[] = []
  const self = {
    figureManager: { Figure: mine },
    seat: { index: 0, currentHp: 2 },
  }
  const target = {
    figureManager: { Figure: other },
    seat: { index: 1, currentHp: 0, IsAskingTao: true },
  }
  const ui = {
    self,
    seats: [self, target],
    skills: [],
    selector: null,
    container: null,
    selectContext: { message: '求桃' },
    help: readHelpRequest(self, false),
    relationOf: (seat: unknown) =>
      relationFromContext({ selfSeat: self, targetSeat: seat as typeof self }),
    buttons: ['btnOK', 'btnCancel'].map((name) => ({
      name,
      _enabled: true,
      visible: true,
      onClick: () => clicks.push(name),
    })),
  }
  return { ui, clicks, target }
}

test('反贼拒救主忠、内奸和未知身份，忽略上次指向自己的技能', () => {
  for (const other of [1, 2, 4, 0]) {
    const { ui, clicks } = setup(3, other)
    assert.equal(
      declineEnemyRescue(ui, {
        LastActivateSpell: { LastUseTargetFromServer: [0] },
      }),
      true,
    )
    assert.deepEqual(clicks, ['btnCancel'])
  }
})

test('保留同阵营救援和内奸自救', () => {
  for (const [mine, other] of [
    [3, 3],
    [1, 2],
    [2, 1],
  ] as const) {
    assert.equal(declineEnemyRescue(setup(mine, other).ui, {}), false)
  }
  const { ui } = setup(4, 4)
  ui.self.seat.currentHp = 0
  ui.seats = [ui.self]
  assert.equal(declineEnemyRescue(ui, {}), false)
})

test('目标不明确或取消不可用时不点确定，正常用桃不拦截', () => {
  const { ui, clicks } = setup(3, 2)
  ui.buttons.pop()
  assert.equal(declineEnemyRescue(ui, {}), true)
  ui.seats = [ui.self]
  assert.equal(declineEnemyRescue(ui, {}), true)
  assert.deepEqual(clicks, [])
  ui.selectContext.message = '请使用一张桃'
  assert.equal(declineEnemyRescue(ui, {}), false)
})
