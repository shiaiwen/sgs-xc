import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { createElectronDevHotReload } from '../tools/electron-dev-hot-reload.js';

function fixture() {
  let source = 'window.applied = 1';
  let inGame = true;
  let loading = false;
  let destroyed = false;
  const context = createContext({ window: {
    __XIAOCHAO_STARTUP__: { state: 'ready' },
    __XIAOCHAO_ENGINEERING__: { getSeatState: () => ({ inGame }) }
  }, console: { info() {} } });
  const contents = {
    isDestroyed: () => destroyed, getType: () => 'webview', isLoadingMainFrame: () => loading,
    async executeJavaScript(code) { return runInContext(code, context); }
  };
  const reload = createElectronDevHotReload({
    readSource: () => source, getContents: () => [contents], report() {}
  });
  return { reload, context, setSource: (next) => { source = next; },
    setInGame: (value) => { inGame = value; }, setLoading: (value) => { loading = value; },
    destroy: () => { destroyed = true; } };
}

test('微端牌局中暂存最新构建，空闲后仅执行一次且不刷新页面', async () => {
  const f = fixture();
  await f.reload.check();
  f.setSource('window.applied = 2');
  await f.reload.check();
  f.setSource('window.applied = 3; window.executions = (window.executions || 0) + 1');
  await f.reload.check();
  assert.equal(f.context.window.applied, undefined);
  f.setInGame(false);
  await f.reload.check();
  await f.reload.check();
  assert.equal(f.context.window.applied, 3);
  assert.equal(f.context.window.executions, 1);
});

test('自动挂机运行中即使在大厅也不替换；关闭后自动生效', async () => {
  const f = fixture();
  await f.reload.check();
  f.context.window.__XIAOCHAO_ENGINEERING__.allowScriptReplace = () => false;
  f.setInGame(false);
  f.setSource('window.applied = 2');
  await f.reload.check();
  assert.equal(f.context.window.applied, undefined);
  f.context.window.__XIAOCHAO_ENGINEERING__.allowScriptReplace = () => true;
  await f.reload.check();
  assert.equal(f.context.window.applied, 2);
});

test('不执行不完整构建，恢复完整构建后仍能更新', async () => {
  const f = fixture();
  await f.reload.check();
  f.setInGame(false);
  f.setSource('window.applied = (');
  await f.reload.check();
  assert.equal(f.context.window.applied, undefined);
  f.setSource('window.applied = 2');
  await f.reload.check();
  assert.equal(f.context.window.applied, 2);
});

test('游戏状态未知时等待，页面导航由正常 preload 加载，销毁后停止', async () => {
  const f = fixture();
  await f.reload.check();
  f.context.window.__XIAOCHAO_ENGINEERING__.getSeatState = () => null;
  f.setSource('window.applied = 2');
  await f.reload.check();
  assert.equal(f.context.window.applied, undefined);
  f.setLoading(true);
  await f.reload.check();
  f.setLoading(false);
  f.setInGame(false);
  f.context.window.__XIAOCHAO_ENGINEERING__.getSeatState = () => ({ inGame: false });
  await f.reload.check();
  assert.equal(f.context.window.applied, undefined);
  f.reload.dispose();
  f.setSource('window.applied = 3');
  await f.reload.check();
  assert.equal(f.context.window.applied, undefined);
});
