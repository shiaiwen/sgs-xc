import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/features/skin-background/background-scene-handoff.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'esm', write: false
});
const { shouldKeepMatchBackground: keep } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
);

test('退出请求发出但旧牌局仍在显示时，不提前恢复官方底图', () => {
  const match = {};
  assert.equal(keep(true, false, match, null), true);
  assert.equal(keep(true, true, match, match), true);
});
test('房间页已替换旧场景时，即使旧牌局引用尚未清理也不保留背景', () => {
  assert.equal(keep(true, true, {}, {}), false);
  assert.equal(keep(false, true, {}, {}), false);
  assert.equal(keep(true, true, null, null), false);
});
