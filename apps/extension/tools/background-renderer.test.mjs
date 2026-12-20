import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/features/skin-background/skin-background-renderer.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'esm', write: false
});
const { createSkinBackgroundRenderer } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
);

test('静态背景异步载入原图后只缩放一次，加载完成前保留官方底图', async () => {
  class Sprite {
    children = []; scaleX = 1; scaleY = 1; visible = true;
    addChild(child) { this.children.push(child); child._parent = this; }
    get numChildren() { return this.children.length; }
    getChildAt(i) { return this.children[i]; }
    scale(x, y) { this.scaleX = x; this.scaleY = y; }
    pos(x, y) { this.x = x; this.y = y; }
    size(width, height) { this.width = width; this.height = height; }
    on() {} off() {} once() {}
  }
  const images = []
  let finish;
  class Image extends Sprite {
    constructor() {
      super()
      images.push(this)
    }
    set skin(value) {
      this._skin = value
      if (!value) this.texture = null
    }
    get skin() {
      return this._skin
    }
    loadImage() {
      assert.fail('不调用签名随引擎版本变化的 loadImage')
    }
  }
  const layer = new Sprite();
  layer.bg = { visible: true };
  const stage = new Sprite();
  stage.width = 1600; stage.height = 900;
  const locator = {
    layer: (name) => name === 'BackgroundLayer' ? layer : { scrollRect: { width: 1600, height: 900 } },
    createInstance: (name) => {
      assert.equal(name, 'SgsSprite', '自建背景不再使用会自行缩放的原生平面图');
      return new Sprite();
    },
    scene: () => ({}), gameScene: () => ({})
  };
  const renderer = createSkinBackgroundRenderer({
    locator, globalObject: { Laya: { stage, Sprite: Image,
      Event: { COMPLETE: 'complete', RESIZE: 'resize' },
      Loader: { IMAGE: 'image' },
      loader: { load(url, handler, _progress, type) {
        assert.equal(type, 'image');
        images.at(-1).url = url
        finish = (texture) => handler.runWith(texture);
      } },
      Handler: { create: (owner, fn) => ({ runWith: (texture) => fn.call(owner, texture) }) }
    } },
    store: { loadResource: () => ({}), saveResource() {} },
    tasks: { poll: async (fn) => fn(), later() {} }
  });
  await renderer.setEnabled(true);
  await renderer.setBackground({ url: 'blob:full-background-image', type: 0, width: 800, height: 450 });
  const image = images.at(-1)
  assert.equal(image.url, 'blob:full-background-image')
  assert.equal(layer.bg.visible, true);
  image.texture = { width: 1920, height: 1080, sourceWidth: 1920, sourceHeight: 1080 };
  image.scaleX = image.scaleY = 4;
  finish(image.texture);
  assert.equal(image.scaleX, 1);
  assert.equal(image.scaleY, 1);
  const parent = image._parent;
  assert.equal(parent.scaleX, 1600 / 1920);
  assert.equal(parent.scaleY, 900 / 1080);
  assert.equal(image.width * parent.scaleX, 1600);
  assert.equal(image.height * parent.scaleY, 900);
  assert.equal(parent.x, 800);
  assert.equal(parent.y, 450);
  assert.equal(parent.visible, true);
  assert.equal(layer.bg.visible, false);
  await renderer.setBackground({ url: 'blob:second-background', type: 0, width: 800, height: 450 });
  assert.equal(layer.bg.visible, true, '切换收藏时新图未加载，不能只剩纯色舞台');
  assert.equal(parent.visible, false);
  image.texture = { width: 2560, height: 1440, sourceWidth: 2560, sourceHeight: 1440 };
  finish(image.texture);
  assert.equal(parent.visible, true);
  assert.equal(parent.scaleX, 1600 / 2560);
  assert.equal(layer.bg.visible, false);
  // 动态背景沿用历史资源路径与等比铺满，atlas 自身的 scale 不等于父节点比例。
  const effectUrls = [];
  const pendingEffects = [];
  class SpineEffect extends Sprite {
    static SPINE_EFFECT_LOAD_COMPLETE = 'spine-ready';
    once(_event, _owner, ready) { pendingEffects.push(ready); }
    InitEffect(url) { effectUrls.push(url); }
    playEffect() {}
  }
  renderer.rememberEffectClass('BaseSpineEffect', SpineEffect);
  const dynamicUrl = 'https://web.sanguosha.com/220/h5_2/res/runtime/pc/general/big/dynamic/12807';
  await renderer.setBackground({ url: dynamicUrl, type: 4, width: 594, height: 335 });
  assert.deepEqual(effectUrls, [`${dynamicUrl}/beijing.json`, `${dynamicUrl}/xingxiang.json`]);
  assert.equal(parent.visible, false, '动态资源未完成前保留官方底图');
  assert.equal(layer.bg.visible, true);
  pendingEffects.forEach(ready => ready());
  assert.equal(parent.visible, true);
  assert.equal(layer.bg.visible, false);
  assert.equal(parent.scaleX, Math.max(1600 / 594, 900 / 335));
  assert.equal(parent.scaleY, parent.scaleX);
  assert.equal(parent.x, 800);
  assert.equal(parent.y, 450);
});
