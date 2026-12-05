import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/features/skin-background/favorite-list-thumb.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'cjs', write: false
});

test('上传文件的 blob 预览缩成格子图片，并显式以 IMAGE 类型交给游戏加载', async () => {
  const canvases = [];
  let closed = false;
  const dataUrl = 'data:image/jpeg;base64,dGh1bWI=';
  const context = createContext({
    module: { exports: {} },
    fetch: async (url) => {
      assert.equal(url, 'blob:uploaded-photo');
      return { ok: true, blob: async () => new Blob(['uploaded-photo'], { type: 'image/jpeg' }) };
    },
    createImageBitmap: async () => ({ width: 1200, height: 1052, close() { closed = true; } }),
    document: { createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = { width: 0, height: 0,
        getContext: () => ({ drawImage() {} }),
        toBlob: (done) => done(new Blob(['thumb'], { type: 'image/jpeg' })) };
      canvases.push(canvas);
      return canvas;
    } },
    FileReader: class {
      readAsDataURL(blob) { assert.equal(blob.type, 'image/jpeg'); this.result = dataUrl; this.onload(); }
    }
  });
  runInContext(bundle.outputFiles[0].text, context);
  const { resolveFavoriteListThumbDataUrl, patchFavoriteBgLoadImageForDataUrl } = context.module.exports;
  const preview = await resolveFavoriteListThumbDataUrl('blob:uploaded-photo');
  assert.equal(preview, dataUrl);
  assert.equal(canvases[0].width, 91);
  assert.equal(canvases[0].height, 80);
  assert.equal(closed, true);
  let loaded = false;
  const texture = {};
  const background = { skin: preview,
    loadImage() { assert.fail('临时上传地址不能走依赖扩展名的原生加载'); },
    loadComplete(value, url) { assert.equal(value, texture); assert.equal(url, preview); loaded = true; } };
  patchFavoriteBgLoadImageForDataUrl(background, {
    Loader: { IMAGE: 'image' }, Handler: { create: (_owner, complete) => complete },
    loader: { load(url, complete, _progress, type) {
      assert.equal(url, dataUrl); assert.equal(type, 'image'); complete(texture);
    } }
  });
  background.loadImage();
  assert.equal(loaded, true);
});
