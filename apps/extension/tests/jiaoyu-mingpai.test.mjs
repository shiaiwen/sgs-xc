import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const colorModule = await build({
  entryPoints: [fileURLToPath(new URL('../src/features/mingpai/jiaoyu-color.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'esm', write: false
});
const { readJiaoyuSeatColor } = await import(
  `data:text/javascript;base64,${Buffer.from(colorModule.outputFiles[0].text).toString('base64')}`
);

test('中途启用时从游戏已有状态读取红黑声明，并定位正确座位', () => {
  const scene = { seatContainer: { seatUIs: [{ seat: {
    index: 2, SeatStateDic: { getNumberKey: (id) => id === 3571 ? { Value: 100, Opened: true } : null }
  } }] } };
  assert.equal(readJiaoyuSeatColor(scene, 2), 1);
  assert.equal(readJiaoyuSeatColor(scene, 3), null);
  scene.seatContainer.seatUIs[0].seat.SeatStateDic.getNumberKey = () => ({ Value: 200, Opened: true });
  assert.equal(readJiaoyuSeatColor(scene, 2), 2);
  scene.seatContainer.seatUIs[0].seat.SeatStateDic.getNumberKey = () => ({ Value: 100, Opened: false });
  assert.equal(readJiaoyuSeatColor(scene, 2), null);
});

const result = await build({
  entryPoints: [new URL('../src/features/mingpai/spell-move-judge.ts', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')],
  bundle: true, platform: 'node', format: 'esm', write: false
});
const { correctMoveCard, resetSpellMoveState, recordJudgeColorGain } = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
);

function recover(ids, count, color, red = (id) => id % 2 === 1, judgments = []) {
  resetSpellMoveState();
  if (color) recordJudgeColorGain(2, [color]);
  for (const cardId of judgments) {
    correctMoveCard({
      cardCount: 1, cardIds: [cardId], fromId: 2,
      fromZone: 3, fromPosition: 0, fromZoneParam: 0,
      toId: 255, toZone: 8, toPosition: 0, toZoneParam: 0,
      moveType: 1, spellId: 3571, srcSeatId: 2
    }, {
      myId: 1, nationWar: false, cardType: () => 0, isRedCard: red,
      zoneCardIds: () => [], handCardIds: () => [], equipmentCardIds: () => []
    });
  }
  return correctMoveCard({
    cardCount: count, cardIds: Array(count).fill(0), fromId: 255,
    fromZone: 8, fromPosition: 0, fromZoneParam: 0,
    toId: 2, toZone: 5, toPosition: 0, toZoneParam: 0,
    moveType: 1, spellId: 3571, srcSeatId: 2
  }, {
    myId: 1, nationWar: false, cardType: () => 0, isRedCard: red,
    zoneCardIds: () => ids, handCardIds: () => [], equipmentCardIds: () => []
  }).cardIds;
}

test('椒遇多张同色判定牌按实际回手张数登记为明牌', () => {
  assert.deepEqual(recover([11, 12, 13], 2, 1), [11, 13]);
});
test('五张连续判定只剩最后一张展示时，四张红牌全部回手为确定牌并排除黑牌', () => {
  assert.deepEqual(recover([17], 4, 1, (id) => id % 2 === 1,
    [11, 13, 15, 12, 17]), [11, 13, 15, 17]);
});
test('黑色声明也恢复整批黑色判定牌', () => {
  assert.deepEqual(recover([14], 2, 2, (id) => id % 2 === 1,
    [12, 13, 14]), [12, 14]);
});
test('未提供颜色时，唯一公开判定牌仍能确定回手', () => {
  assert.deepEqual(recover([11], 1), [11]);
});
test('多个同色候选不能任取一张当作确定牌', () => {
  assert.ok(recover([11, 13], 1, 1).every((id) => id <= 0));
});
test('不把颜色不符或颜色未知的牌误认成明牌', () => {
  assert.ok(recover([12], 1, 1).every((id) => id <= 0));
  assert.ok(recover([11, 12], 1, 1, (id) => id === 11 ? true : null).every((id) => id <= 0));
});
