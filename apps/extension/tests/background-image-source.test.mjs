import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/features/skin-background/background-image-source.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'esm', write: false
});
const { fetchBackgroundImage } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
);
const original = 'https://example.com/general/big/bigSkin/123_1.png';
const full = 'https://example.com/general/big/static/123_1.png';

test('旧收藏的皮肤展示图地址优先读取壁纸全图，保留全图响应', async () => {
  const calls = [];
  const response = new Response('full-size-image');
  const result = await fetchBackgroundImage(original, async (url) => {
    calls.push(url); return response;
  });
  assert.deepEqual(calls, [full]);
  assert.equal(result.url, full);
  assert.equal(result.response, response);
});

test('全图地址不会再被替换成皮肤展示图，上传和其它图片地址保持原样', async () => {
  for (const url of [full, 'blob:uploaded-original', 'https://example.com/custom/photo.jpg']) {
    const calls = [];
    const result = await fetchBackgroundImage(url, async (requested) => {
      calls.push(requested); return new Response('image');
    });
    assert.deepEqual(calls, [url]);
    assert.equal(result.url, url);
  }
});

test('全图缺失或网络失败时回退原地址', async () => {
  for (const failWithError of [false, true]) {
    const calls = [];
    const result = await fetchBackgroundImage(original, async (url) => {
      calls.push(url);
      if (url === full) {
        if (failWithError) throw new Error('network error');
        return new Response('', { status: 404 });
      }
      return new Response('original-image');
    });
    assert.deepEqual(calls, [full, original]);
    assert.equal(result.url, original);
  }
});
