import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['apps/extension/src/features/block-effects/bless-background-block.ts'],
  bundle: true, platform: 'node', format: 'esm', write: false });
const { installBlessBackgroundBlock } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('page checkbox uses the native style, sits above the rate, and toggles from its whole row', () => {
  let enabled = false;
  let subscriber;
  const configStore = { get: () => enabled, set: (_key, value) => { enabled = value; subscriber(); }, subscribe: (_key, fn) => {
    subscriber = fn;
    return () => { subscriber = null; };
  } };
  const timers = new Map(); let id = 0;
  const globalObject = { setTimeout: fn => (timers.set(++id, fn), id), clearTimeout: key => timers.delete(key) };
  const prototype = {
    updateBackground() { this.nativeUpdates++; return 'updated'; },
    UpdateBg() { this.bgEffectSp = { alpha: 0.8, visible: true }; }
  };
  class Checkbox {
    constructor(label) { this.label = label; this.width = 100; this.height = 21; }
    on(_event, _caller, callback) { this.change = callback; }
    off() { this.change = null; }
  }
  class FlatImage {
    constructor(texture) { this.texture = texture; }
  }
  class Sprite {
    constructor() { this.textureList = []; this.handlers = new Map(); }
    addDrawChild(node) { this.textureList.push(node); }
    removeDrawChild(node) { this.textureList.splice(this.textureList.indexOf(node), 1); }
    on(event, _caller, callback) { this.handlers.set(event, callback); }
    off(event) { this.handlers.delete(event); }
    pos(x, y) { this.x = x; this.y = y; }
    size(width, height) { this.width = width; this.height = height; }
    destroy() { this.destroyed = true; }
  }
  const contentSprite = new Sprite();
  contentSprite.children = [];
  contentSprite.addChild = node => contentSprite.children.push(node);
  contentSprite.getChildByName = name => contentSprite.children.find(node => node.name === name && !node.destroyed);
  const taskUI = new Sprite();
  Object.assign(taskUI, { x: 200, y: 300, timesTitleTxt: { x: 3, y: -21 },
    bgTex: Object.assign(new FlatImage('native-strip'), { x: 0, y: -21, width: 129, height: 21, alpha: 0.7 }) });
  const view = Object.assign(Object.create(prototype), { nativeUpdates: 0, contentSprite, taskUI, btnSp: new Sprite(),
    checkBox: Object.assign(new Checkbox('跳过动画'), { labelFont: '宋体', labelColors: '#F2E4C0' }),
    bgEffectSp: { alpha: 0.7, visible: true }, blessOneBtn: { visible: true } });
  const locator = { classPrototype: () => prototype, findWindows: () => [view], window: () => null };
  const originalUpdate = prototype.updateBackground;
  const dispose = installBlessBackgroundBlock(configStore, { globalObject, locator });
  assert.equal(view.bgEffectSp.alpha, 0.7);
  assert.equal(contentSprite.children.length, 1);
  const layer = contentSprite.children[0];
  const [strip, control] = layer.textureList;
  assert.equal(strip.texture, 'native-strip');
  assert.equal(control.label, '屏蔽背景');
  assert.equal(control.labelFont, view.checkBox.labelFont);
  assert.equal(control.labelColors, '#FFFFFF');
  assert.equal(control.labelSize, 14);
  assert.equal(control.labelBold, true);
  assert.equal(layer.x, 200);
  assert.equal(layer.y, 300 - 21 - 21 - 26 - 8);
  assert.equal(layer.height, 26);
  assert.equal(control.selected, false);
  layer.handlers.get('click')();
  assert.equal(control.selected, true);
  assert.equal(view.bgEffectSp.alpha, 0);
  assert.equal(view.bgEffectSp.visible, true);
  assert.equal(view.updateBackground(), 'updated');
  assert.equal(view.nativeUpdates, 1);
  assert.equal(view.blessOneBtn.visible, true);
  layer.handlers.get('click')();
  assert.equal(control.selected, false);
  assert.equal(view.bgEffectSp.alpha, 0.7);
  enabled = true; subscriber();
  view.UpdateBg();
  assert.equal(view.bgEffectSp.alpha, 0);
  dispose();
  assert.equal(view.bgEffectSp.alpha, 0.8);
  assert.equal(prototype.updateBackground, originalUpdate);
  assert.equal(subscriber, null);
  assert.equal(timers.size, 0);
  assert.equal(layer.destroyed, true);
  assert.equal(control.change, null);
});
