import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const result = await build({
  entryPoints: [fileURLToPath(new URL('../src/features/skin-background/skin-runtime.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'esm', write: false
});
const { watchSceneSwitch } = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
);

test('背景场景监听入口在游戏尚未就绪时也能安装，不阻断后续面板启动', () => {
  const patcher = { isWrapped: () => false, wrap: () => false };
  assert.doesNotThrow(() => watchSceneSwitch({}, patcher, {}, () => {}, {}, undefined, () => false));
  assert.doesNotThrow(() => watchSceneSwitch({}, {}, {}, () => {}, {}, undefined, () => false, () => {}));
});

test('沿用原生切场景方法和返回值，背景交接在延后检查之前完成', async () => {
  const { watchSceneSwitch: install } = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}#native-switch`
  );
  const calls = [];
  const deferred = [];
  const manager = {
    CurrentScene: {},
    executeSwitchScene() { calls.push('native'); this.CurrentScene = {}; return 'native-result'; }
  };
  const dispatcher = { _events: { SWITCH_SCENE: { caller: manager } } };
  class Popup {}
  Object.defineProperty(Popup.prototype, 'ged', { get: () => dispatcher });
  const host = { Laya: { ClassUtils: { getClass: () => Popup } } };
  const wrapped = new Set();
  const patcher = {
    isWrapped: (_target, name) => wrapped.has(name),
    wrap(target, name, create) { target[name] = create(target[name]); wrapped.add(name); return true; }
  };
  let ready = false;
  install({}, patcher, { label: 'test', later: (fn) => deferred.push(fn) },
    () => calls.push('deferred'), host, undefined, () => ready, () => calls.push('immediate'));
  ready = true;
  assert.equal(manager.executeSwitchScene(), 'native-result');
  assert.deepEqual(calls, ['native', 'immediate']);
  assert.equal(deferred.length, 1);
});
