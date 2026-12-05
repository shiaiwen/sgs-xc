import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['apps/extension/src/features/bless/bless-rate-controller.ts'],
  bundle: true, platform: 'node', format: 'esm', write: false });
const { formatBlessRate, readBlessKnots, installBlessRateController } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const raw = { root: { Common: [{ type: 3, pram: 8, id: 80,
  goods: [{ Id: 1, exchangecount1: 5 }] }, { type: 3, pram: 9, id: 90,
  goods: [{ Id: 1, exchangecount1: 100 }] }] } };
const manager = { ActIsLimit: () => true, GetChangeInfoById: () => ({}),
  CoinCount: () => 1, MyScoreCount: () => 1 };
const activity = { ExchangeItems: [], GetExchangeTimes: (shop) => shop === 80 ? 2 : 0 };

test('percentage precedes the counts with at most one decimal and guards zero draws', () => {
  assert.equal(formatBlessRate(1, 1), '100%(1/1)');
  assert.equal(formatBlessRate(1, 3), '33.3%(1/3)');
  assert.equal(formatBlessRate(0, 0), '0%(0/0)');
});
test('restores spent knots from the selected period only', () => {
  assert.equal(readBlessKnots(manager, activity, 8, raw), 11);
  assert.equal(readBlessKnots({ ...manager, CoinCount: () => 0 }, activity, 8, raw), 10);
});
test('does not fabricate totals from missing data or historical mystery discounts', () => {
  assert.equal(readBlessKnots(manager, activity, 8, null), null);
  assert.equal(readBlessKnots({ ...manager, ActIsLimit: () => false }, activity, 8, raw), null);
  assert.equal(readBlessKnots({ ...manager, GetChangeInfoById: () => ({ secretExchangeData: [{ exchangeTimes: 1 }] }) }, activity, 8, raw), null);
});
test('native draw nodes inherit style, align above the count and cleanly detach', () => {
  const writes = new WeakMap();
  class DrawNode {
    constructor(texture) {
      this.texture = texture; this.alpha = 1;
      const proxy = new Proxy(this, { set(target, key, value) {
        writes.set(proxy, (writes.get(proxy) ?? 0) + 1);
        target[key] = value;
        return true;
      } });
      return proxy;
    }
    get textWidth() { return (this.text?.length ?? 0) * 7; }
    // Native flat draw nodes require property setters to invalidate their commands.
    size() { throw new Error('Use native width/height setters'); }
    pos() { throw new Error('Use native x/y setters'); }
  }
  const source = Object.assign(new DrawNode(), { font: '黑体', fontSize: 14, color: '#F2E4C0',
    valign: 'middle', align: 'left', x: 3, y: -21, visible: true });
  const num = Object.assign(new DrawNode(), source, { color: '#FFE54E', text: '1' });
  const bg = Object.assign(new DrawNode('native-texture'), { width: 129, height: 21, x: 0, y: -21 });
  const oldBg = Object.assign(new DrawNode(bg.texture), { y: 0 });
  const oldTitle = Object.assign(new DrawNode(), { text: '出节率：', y: 0 });
  const oldValue = Object.assign(new DrawNode(), { text: '1÷1=100.0%', y: 0 });
  const nodes = [bg, source, num, oldBg, oldTitle, oldValue];
  let times = 1;
  const task = { timesTitleTxt: source, timesTitleNumTxt: num, bgTex: bg,
    UpdateProUI() { num.text = String(times); },
    textureList: nodes,
    addDrawChild: node => nodes.push(node), removeDrawChild: node => nodes.splice(nodes.indexOf(node), 1) };
  const proto = { UpdateTask() {}, OnStageResize() {} };
  const view = Object.assign(Object.create(proto), { taskUI: task, selectId: 8 });
  let scoreReads = 0;
  const liveManager = { ...manager, MyScoreCount: () => { scoreReads++; return times; } };
  const locator = { classPrototype: () => proto, findWindows: () => [view], window: () => null,
    manager: name => name === 'BlessNewManager' ? liveManager : activity };
  const timers = new Map(); let id = 0;
  const host = { setTimeout: fn => (timers.set(++id, fn), id), clearTimeout: key => timers.delete(key) };
  const dispose = installBlessRateController({ locator, globalObject: host,
    cardConfigSource: { getBlessExchangeRaw: () => raw } });
  assert.equal(nodes.length, 6);
  assert.ok(!nodes.includes(oldBg));
  assert.ok(!nodes.includes(oldTitle));
  assert.ok(!nodes.includes(oldValue));
  assert.equal(oldTitle.visible, false);
  const [newBg, title, value] = nodes.slice(3);
  assert.equal(newBg.texture, bg.texture);
  assert.equal(title.font, source.font);
  assert.equal(title.fontSize, source.fontSize);
  assert.equal(title.color, source.color);
  assert.equal(value.color, num.color);
  assert.equal(title.text, '出节率');
  assert.equal(title.bold, true);
  assert.equal(value.text, '1100%(11/1)');
  assert.equal(title.x, source.x);
  assert.equal(title.y, -46);
  assert.equal(value.y, -46);
  assert.equal(newBg.y + newBg.height, bg.y - 4);
  assert.ok(title.y + title.height < source.y);
  assert.equal(value.x, title.x + title.textWidth);
  assert.ok(newBg.width >= title.textWidth + value.textWidth);
  assert.equal(timers.size, 0, 'no polling after the game class is ready');
  const renderWrites = () => writes.get(title) + writes.get(value) + writes.get(newBg);
  const stableWrites = renderWrites();
  const stableReads = scoreReads;
  view.UpdateTask();
  view.UpdateTask();
  assert.equal(scoreReads, stableReads, 'native task refreshes must not recalculate the same count');
  assert.equal(renderWrites(), stableWrites, 'native task refreshes must not repaint the same count');
  task.UpdateProUI();
  task.UpdateProUI();
  assert.equal(renderWrites(), stableWrites, 'same count must not write any row properties');
  assert.equal(scoreReads, stableReads);
  times = 2;
  task.UpdateProUI();
  assert.equal(value.text, '550%(11/2)');
  assert.equal(scoreReads, stableReads + 1);
  const updatedWrites = renderWrites();
  task.UpdateProUI();
  assert.equal(renderWrites(), updatedWrites);
  source.x = 20;
  view.OnStageResize();
  assert.equal(title.x, 20);
  assert.equal(scoreReads, stableReads + 1, 'resizing only adjusts layout');
  dispose();
  assert.deepEqual(nodes, [bg, source, num]);
  assert.equal(timers.size, 0);
});
