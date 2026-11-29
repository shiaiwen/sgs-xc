import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-background-test-'));
process.env.CUSTOM_BACKGROUND_DIR = fixture;
const { createCustomBackgroundRoutes } = await import('./routes.js');
const { mediaType, saveBackground, listBackgrounds, removeBackgrounds } = await import('./store.js');
const { getPool } = await import('../db.js');
const { Hono } = await import('hono');
const app = new Hono().route('/', createCustomBackgroundRoutes());
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const input = { width: 1, height: 1, fileName: '测试.png' };

after(async () => {
  if (process.env.DATABASE_URL) await getPool().end();
  assert.equal(path.dirname(path.resolve(fixture)), path.resolve(os.tmpdir()));
  assert.ok(path.basename(fixture).startsWith('xc-background-test-'));
  fs.rmSync(fixture, { recursive: true, force: true });
});

test('reject missing accounts and unsafe identifiers before accessing storage', async () => {
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const response = await app.request('/api/custom-backgrounds', { method });
    assert.equal(response.status, 400);
  }
  assert.equal((await app.request('/api/custom-backgrounds/bad!?account=123')).status, 400);
  assert.equal(mediaType(png), 'image/png');
  assert.throws(() => mediaType(Buffer.from('<svg onload=alert(1)>')), /请选择/);
});

test('real PostgreSQL and disk: concurrent quota, retry, restart read, ranges, isolation and released slots', {
  skip: !process.env.DATABASE_URL
}, async () => {
  const account = `xc-upload-test-${randomUUID()}`;
  const other = `${account}-other`;
  try {
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) =>
      saveBackground(account, `upload-${index}`, png, input)
    ));
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 3);
    for (const result of results.filter((result) => result.status === 'rejected')) assert.equal(result.reason.status, 409);
    const files = await listBackgrounds(account);
    assert.equal(files.length, 3);
    assert.equal(fs.readdirSync(fixture).length, 3, 'failed uploads leave no files');
    const saved = files[0];
    assert.deepEqual(await saveBackground(account, saved.id, png, input), saved, 'retry is idempotent at quota');
    const url = `/api/custom-backgrounds/${saved.id}?account=${account}`;
    const freshApp = new Hono().route('/', createCustomBackgroundRoutes());
    assert.deepEqual(Buffer.from(await (await freshApp.request(url)).arrayBuffer()), png);
    const range = await freshApp.request(url, { headers: { Range: 'bytes=0-7' } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('Content-Range'), `bytes 0-7/${png.length}`);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), png.subarray(0, 8));
    assert.equal((await app.request(url, { headers: { Range: 'bytes=999999-' } })).status, 416);
    assert.equal((await app.request(url.replace(account, other))).status, 404);
    assert.equal((await app.request(`/api/custom-backgrounds/ninth-file?account=${account}&width=1&height=1`, {
      method: 'PUT', body: png
    })).status, 409);
    assert.equal((await app.request(url, { method: 'DELETE' })).status, 200);
    assert.equal((await app.request(url)).status, 404);
    assert.equal((await listBackgrounds(account)).length, 2);
    assert.equal(fs.readdirSync(fixture).length, 2);
    await saveBackground(account, 'new-file-9', png, input);
    assert.equal((await listBackgrounds(account)).length, 3);
    const otherUrl = `/api/custom-backgrounds/other-file?account=${other}&width=1&height=1&fileName=test.png`;
    assert.equal((await app.request(otherUrl, { method: 'PUT', body: png })).status, 200);
    assert.equal((await app.request(otherUrl, { method: 'PUT', body: png })).status, 200);
    assert.equal((await listBackgrounds(other)).length, 1);
    const tooBig = await app.request(otherUrl.replace('other-file', 'too-large-file'), {
      method: 'PUT', headers: { 'Content-Length': String(51 * 1024 * 1024) }, body: png
    });
    assert.equal(tooBig.status, 413);
    assert.match((await tooBig.json()).error, /50 MB/);
    const invalid = await app.request(otherUrl.replace('other-file', 'fake-png-file'), { method: 'PUT', body: '<html>bad</html>' });
    assert.equal(invalid.status, 400);
    assert.equal((await app.request(`/api/custom-backgrounds?account=${account}`, { method: 'DELETE' })).status, 200);
    assert.equal((await listBackgrounds(account)).length, 0);
    assert.equal((await listBackgrounds(other)).length, 1, 'reset only removes requested account');
  } finally {
    await removeBackgrounds(account);
    await removeBackgrounds(other);
  }
  assert.equal(fs.readdirSync(fixture).length, 0);
});
