import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { startUserscriptDevLoader } from '../tools/userscript-dev-live-loader.js';
import { createUserscriptDevLoader } from '../tools/userscript-dev-loader.js';

const script = (value) => `// ==UserScript==\nwindow.__XIAOCHAO_STARTUP__={state:'ready'};window.label=${JSON.stringify(value)};`;
function setup() {
  const page = {};
  let source = script('first');
  let fail = false;
  let injections = 0;
  const menus = new Map();
  const loader = startUserscriptDevLoader({
    page, readSource: async () => { if (fail) throw new Error('offline'); return source; },
    inject(code) { injections++; vm.runInNewContext(code, { window: page }); return { remove() {} }; },
    wait: async () => {}, every() {}, now: () => 123, log() {}, alert() {},
    registerMenu: (name, callback) => menus.set(name, callback)
  });
  return { page, loader, menus, injections: () => injections,
    source: (value) => { source = script(value); },
    rawSource: (value) => { source = value; }, offline: (value) => { fail = value; } };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('首次启动执行完整构建；大厅改文字后无需页面 fetch 或 eval 即可更新', async () => {
  const s = setup(); await settle();
  assert.equal(s.page.label, 'first');
  s.source('changed'); await s.loader.check();
  assert.equal(s.page.label, 'changed');
  assert.equal(s.loader.status.state, 'ready');
  assert.equal(s.menus.size, 2);
});
test('牌局内暂存新文字，退出到大厅后替换', async () => {
  const s = setup(); await settle();
  let inGame = true;
  s.page.__XIAOCHAO_ENGINEERING__ = { getSeatState: () => ({ inGame }) };
  s.source('new'); await s.loader.check();
  assert.equal(s.page.label, 'first');
  assert.equal(s.loader.status.state, 'pending');
  inGame = false; await s.loader.check();
  assert.equal(s.page.label, 'new');
});
test('请求失败显示错误，恢复后仍能更新；不依赖面板运行', async () => {
  const s = setup(); await settle();
  s.offline(true); await s.loader.check();
  assert.equal(s.loader.status.state, 'error');
  assert.match(s.loader.status.message, /offline/);
  s.offline(false); s.source('repaired'); await s.loader.check();
  assert.equal(s.page.label, 'repaired');
});

test('启动失败的同一构建不能每三秒重新拆装；新构建仍可修复', async () => {
  const s = setup(); await settle();
  s.rawSource("// ==UserScript==\nwindow.__XIAOCHAO_STARTUP__={state:'failed',error:'启动异常'};");
  await s.loader.check();
  const attempted = s.injections();
  await s.loader.check();
  await s.loader.check();
  assert.equal(s.injections(), attempted, '失败的构建被重复注入');
  assert.equal(s.loader.status.state, 'error');
  assert.match(s.loader.status.message, /启动异常/);
  s.source('fixed'); await s.loader.check();
  assert.equal(s.page.label, 'fixed');
  assert.equal(s.loader.status.state, 'ready');
});

test('脚本执行中抛错时，同一构建也只尝试一次', async () => {
  const s = setup(); await settle();
  s.rawSource("// ==UserScript==\nwindow.__XIAOCHAO_STARTUP__={state:'starting'};throw new Error('脚本异常');");
  await s.loader.check();
  const attempted = s.injections();
  await s.loader.check();
  assert.equal(s.injections(), attempted);
  assert.equal(s.loader.status.state, 'error');
});

test('自动挂机运行中暂存新构建，状态里说明原因；关闭后自动生效', async () => {
  const s = setup(); await settle();
  s.page.__XIAOCHAO_ENGINEERING__ = {
    allowScriptReplace: () => false,
    scriptReplaceBlockedReason: () => '自动挂机运行中'
  };
  s.source('while-busy'); await s.loader.check();
  assert.equal(s.page.label, 'first');
  assert.equal(s.loader.status.state, 'pending');
  assert.match(s.loader.status.message, /自动挂机运行中/);
  s.page.__XIAOCHAO_ENGINEERING__ = { allowScriptReplace: () => true };
  await s.loader.check();
  assert.equal(s.page.label, 'while-busy');
});

test('牌局中撤回新构建后，不应在回大厅时注入已经撤回的版本', async () => {
  const s = setup(); await settle();
  let inGame = true;
  s.page.__XIAOCHAO_ENGINEERING__ = { getSeatState: () => ({ inGame }) };
  s.source('withdrawn'); await s.loader.check();
  s.source('first'); await s.loader.check();
  inGame = false; await s.loader.check();
  assert.equal(s.page.label, 'first');
  assert.equal(s.injections(), 1);
});
test('新版安装包使用扩展接口，不再依赖文件 require 和页面网络权限', () => {
  const source = createUserscriptDevLoader();
  assert.match(source, /@version\s+2\.0\.3/);
  assert.match(source, /@grant\s+GM_xmlhttpRequest/);
  assert.match(source, /@grant\s+GM_addElement/);
  assert.match(source, /@updateURL\s+http:\/\/127\.0\.0\.1:5174\/xiaochao-dev-loader\.user\.js/);
  assert.doesNotMatch(source, /@require/);
  new vm.Script(source);
});
