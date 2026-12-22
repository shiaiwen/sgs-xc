import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const mod = await build({
  entryPoints: [fileURLToPath(new URL('../src/features/mingpai/rules/tanque-label.ts', import.meta.url))],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { TANQUE_STATE_ID, cardPointOf, readTanquePoint, tanqueDiffLabel } = await import(
  `data:text/javascript;base64,${Buffer.from(mod.outputFiles[0].text).toString('base64')}`
);

test('弹雀状态读取只认已开启的正数状态', () => {
  assert.equal(TANQUE_STATE_ID, 3433);
  const seat = { SeatStateDic: { getNumberKey: (id) => (id === 3433 ? { Value: 8, Opened: true } : null) } };
  assert.equal(readTanquePoint(seat), 8);
  seat.SeatStateDic.getNumberKey = () => ({ Value: 8, Opened: false });
  assert.equal(readTanquePoint(seat), null);
  seat.SeatStateDic.getNumberKey = () => ({ Value: 0, Opened: true });
  assert.equal(readTanquePoint(seat), null);
  assert.equal(readTanquePoint({}), null);
});

test('弹雀标签按牌面点数与对照点数的差值生成', () => {
  assert.equal(cardPointOf({ CardNumber: 6 }, { Number: 9 }, 10601), 6);
  assert.equal(cardPointOf(null, { Number: 9 }, 10601), 9);
  assert.equal(cardPointOf(null, null, 10901), 9);
  assert.equal(cardPointOf({ CardNumber: 0 }, null, 10001), 0);
  assert.equal(tanqueDiffLabel(6, 9), '[弹雀] 差3');
  assert.equal(tanqueDiffLabel(9, 9), '[弹雀] 差0');
  assert.equal(tanqueDiffLabel(6, 0), null);
});
