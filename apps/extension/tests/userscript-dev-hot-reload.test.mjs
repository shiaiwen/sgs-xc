import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/runtime/userscript-dev-hot-reload.ts', import.meta.url))],
  bundle: true, format: 'esm', platform: 'node', write: false
});
const { createDevHotReload } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
);
const script = (version) => `// ==UserScript==\nwindow.__XIAOCHAO_STARTUP__ = ${version};`;

test('新构建在牌局中暂存，返回大厅后替换一次，不执行页面刷新', async () => {
  let source = script(1);
  let safe = false;
  const executed = [];
  const reload = createDevHotReload({
    readSource: async () => source, isSafe: () => safe,
    execute: (next) => executed.push(next), report() {}
  });
  await reload.check();
  source = script(2);
  await reload.check();
  assert.deepEqual(executed, []);
  source = script(3);
  await reload.check();
  safe = true;
  await reload.check();
  await reload.check();
  assert.deepEqual(executed, [script(3)]);
});

test('自动挂机运行时提示具体原因，恢复后再替换', async () => {
  let source = script(1);
  let safe = false;
  const messages = [];
  const executed = [];
  const reload = createDevHotReload({
    readSource: async () => source, isSafe: () => safe,
    blockedReason: () => '自动挂机运行中',
    execute: (next) => executed.push(next),
    report(message) { messages.push(message); }
  });
  await reload.check();
  source = script(2);
  await reload.check();
  assert.match(messages[messages.length - 1], /自动挂机运行中/);
  safe = true;
  await reload.check();
  assert.deepEqual(executed, [script(2)]);
});

test('不执行构建中间文件、错误页面，卸载后忽略未完成请求', async () => {
  let source = script(1);
  const executed = [];
  let finish;
  const reload = createDevHotReload({
    readSource: async () => source === 'pending' ? new Promise((resolve) => { finish = resolve; }) : source,
    isSafe: () => true, execute: (next) => executed.push(next), report() {}
  });
  await reload.check();
  source = '<html>building</html>';
  await reload.check();
  source = 'pending';
  const request = reload.check();
  reload.dispose();
  finish(script(2));
  await request;
  assert.deepEqual(executed, []);
});
