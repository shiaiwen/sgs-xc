import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundle = await build({
  stdin: {
    contents: `export { watchWindowShow } from './src/features/skin-background/skin-runtime.ts';
      export { isPaperUiScene } from './src/features/skin-background/skin-background-session.ts';`,
    resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'ts'
  },
  bundle: true, platform: 'node', format: 'esm', write: false
});
const { watchWindowShow, isPaperUiScene } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
);

test('首页打开皮肤详情触发挂载，房间列表保持可用，登录界面不触发', () => {
  let sceneName = 'ModeScene';
  const pending = [];
  const calls = [];
  const dispatcher = { ShowWindow(name) { calls.push(`native:${name}`); return 'native-result'; } };
  const locator = {
    dispatcher: () => dispatcher, scene: () => ({ SceneName: sceneName }),
    gameScene: () => null, manager: () => null, classPrototype: () => null,
    layer: () => null, gameContext: () => null,
    listShowWindowMethodNames: (target) => target === dispatcher ? ['ShowWindow'] : []
  };
  const wrapped = new Set();
  const patcher = {
    isWrapped: (_target, name) => wrapped.has(name),
    wrap(target, name, create) { target[name] = create(target[name]); wrapped.add(name); return true; }
  };
  const tasks = { later: (fn) => pending.push(fn) };
  const runtime = {};
  watchWindowShow(locator, patcher, tasks, ['SkinInfoWindow'], () => calls.push('detail'), runtime,
    () => isPaperUiScene(locator, runtime));
  // 其它背景窗口仍使用原场景限制，不能因详情按钮的修复在首页提前执行。
  watchWindowShow(locator, patcher, tasks, ['ChangeSkinWindow'], () => calls.push('change-skin'), runtime);
  assert.equal(dispatcher.ShowWindow('SkinInfoWindow'), 'native-result');
  pending.splice(0).forEach((fn) => fn());
  assert.equal(calls.filter((value) => value === 'detail').length, 3);
  dispatcher.ShowWindow('ChangeSkinWindow');
  pending.splice(0).forEach((fn) => fn());
  assert.equal(calls.includes('change-skin'), false);
  sceneName = 'HallScene';
  dispatcher.ShowWindow('SkinInfoWindow');
  pending.splice(0).forEach((fn) => fn());
  assert.equal(calls.filter((value) => value === 'detail').length, 6);
  sceneName = 'LoginScene';
  dispatcher.ShowWindow('SkinInfoWindow');
  pending.splice(0).forEach((fn) => fn());
  assert.equal(calls.filter((value) => value === 'detail').length, 6);
});
