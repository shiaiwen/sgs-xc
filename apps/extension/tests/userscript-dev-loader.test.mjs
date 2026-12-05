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
  const menus = new Map();
  const loader = startUserscriptDevLoader({
    page, readSource: async () => { if (fail) throw new Error('offline'); return source; },
    inject(code) { vm.runInNewContext(code, { window: page }); return { remove() {} }; },
    wait: async () => {}, every() {}, now: () => 123, log() {}, alert() {},
    registerMenu: (name, callback) => menus.set(name, callback)
  });
  return { page, loader, menus, source: (value) => { source = script(value); }, offline: (value) => { fail = value; } };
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
test('新版安装包使用扩展接口，不再依赖文件 require 和页面网络权限', () => {
  const source = createUserscriptDevLoader();
  assert.match(source, /@version\s+2\.0\.0/);
  assert.match(source, /@grant\s+GM_xmlhttpRequest/);
  assert.match(source, /@grant\s+GM_addElement/);
  assert.doesNotMatch(source, /@require/);
  new vm.Script(source);
});
