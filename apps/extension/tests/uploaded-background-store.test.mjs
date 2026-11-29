import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createUploadedBackgroundStore } from '../src/features/skin-background/uploaded-background-store.ts';

const original = { fetch: globalThis.fetch, Laya: globalThis.Laya, storage: globalThis.xiaochaoStorage, indexedDB: globalThis.indexedDB, window: globalThis.window, document: globalThis.document };
const blob = new Blob(['video bytes'], { type: 'video/mp4' });
const meta = { isVideo: true, width: 1920, height: 1080, type: 'video/mp4', fileName: 'old.mp4', active: true };
let account;
let disk;
let cloud;
let puts;
let offline;
let full;
let uploadGate;
let requests;
let stores;
let online;

function createStore() {
  const store = createUploadedBackgroundStore();
  stores.push(store);
  return store;
}
async function until(condition) {
  for (let i = 0; i < 100; i++) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('background work did not finish');
}

beforeEach(() => {
  account = '12345'; disk = new Map(); cloud = new Map(); puts = []; offline = false; full = false;
  uploadGate = null; requests = []; stores = []; online = new Set();
  globalThis.window = {
    setTimeout, clearTimeout,
    addEventListener: (name, listener) => { if (name === 'online') online.add(listener); },
    removeEventListener: (name, listener) => { if (name === 'online') online.delete(listener); }
  };
  globalThis.document = { createElement: () => ({
    videoWidth: 1920, videoHeight: 1080, naturalWidth: 1920, naturalHeight: 1080,
    set src(value) { queueMicrotask(() => { this.onloadedmetadata?.(); this.onload?.(); }); },
    pause() {}, load() {}, removeAttribute() {}
  }) };
  // 故意没有 IndexedDB，验证换多开窗口/清站点数据后的恢复不依赖索引。
  delete globalThis.indexedDB;
  globalThis.Laya = { ClassUtils: { getClass: (name) => name === 'UserData' ? { Self: { clientId: account } } : null } };
  globalThis.xiaochaoStorage = { customBackground: async ({ action, accountKey, buffer, meta }) => {
    if (action === 'get') return disk.get(accountKey) || null;
    if (action === 'remove') disk.delete(accountKey);
    if (action === 'put') disk.set(accountKey, { buffer, meta });
  } };
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ input, method: init.method || 'GET' });
    if (offline) throw new Error('network offline');
    const url = new URL(input);
    const owner = url.searchParams.get('account');
    const id = url.pathname.split('/')[3] || '';
    const key = `${owner}:${id}`;
    if (init.method === 'PUT') {
      puts.push({ owner, id });
      if (uploadGate) await uploadGate;
      if (full) return Response.json({ error: '每个账号最多上传 3 个背景，请先删除一个' }, { status: 409 });
      const file = { id, isVideo: true, width: 1920, height: 1080, mime: 'video/mp4', fileName: url.searchParams.get('fileName') };
      cloud.set(key, { file, blob: init.body });
      return Response.json({ file });
    }
    if (init.method === 'DELETE') {
      for (const key of cloud.keys()) if (id ? key === `${owner}:${id}` : key.startsWith(`${owner}:`)) cloud.delete(key);
      return Response.json({ ok: true });
    }
    if (!id) return Response.json({ files: [...cloud].filter(([key]) => key.startsWith(`${owner}:`)).map(([, item]) => item.file) });
    return cloud.has(key) ? new Response(cloud.get(key).blob) : Response.json({ error: 'not_found' }, { status: 404 });
  };
});

afterEach(async () => {
  await Promise.all(stores.map(store => store.dispose()));
  globalThis.fetch = original.fetch; globalThis.Laya = original.Laya;
  globalThis.xiaochaoStorage = original.storage;
  if (original.window === undefined) delete globalThis.window; else globalThis.window = original.window;
  if (original.document === undefined) delete globalThis.document; else globalThis.document = original.document;
  if (original.indexedDB === undefined) delete globalThis.indexedDB; else globalThis.indexedDB = original.indexedDB;
});

async function local(id = 'old-file-1') {
  disk.set(id ? `account:12345:upload:${id}` : 'account:12345', { buffer: await blob.arrayBuffer(), meta });
}

test('missing index: local playback is immediate; background sync preserves id and cloud survives cache loss', async () => {
  await local();
  const store = createStore();
  assert.equal(await (await store.load('old-file-1')).text(), 'video bytes');
  assert.equal(requests.length, 0, 'playback must not wait for network');
  await store.sync(['old-file-1']);
  await until(() => disk.get('account:12345:upload:old-file-1')?.meta.uploaded === true);
  assert.deepEqual(puts, [{ owner: '12345', id: 'old-file-1' }]);
  disk.clear();
  const fresh = createStore();
  assert.equal((await fresh.sync([]))[0].id, 'old-file-1');
  assert.equal(await (await fresh.load('old-file-1')).text(), 'video bytes');
  assert.equal(puts.length, 1, 'cloud playback never re-uploads');
  account = '99999';
  assert.equal(await fresh.load('old-file-1'), null, 'another account cannot load the file');
});

test('offline and quota failure preserve old bytes; reconnect retries without blocking playback', async () => {
  await local();
  const store = createStore();
  offline = true;
  assert.equal(await (await store.load('old-file-1')).text(), 'video bytes');
  assert.equal(disk.size, 1);
  await assert.rejects(store.sync(['old-file-1']), /offline/);
  await new Promise(resolve => setTimeout(resolve, 5));
  offline = false; full = true;
  for (const listener of online) listener();
  await until(() => puts.length > 0);
  assert.equal(await (await store.load('old-file-1')).text(), 'video bytes');
  assert.equal(disk.size, 1);
  full = false;
  for (const listener of online) listener();
  await until(() => disk.get('account:12345:upload:old-file-1')?.meta.uploaded === true);
  assert.equal(await (await store.load('old-file-1')).text(), 'video bytes');
  assert.equal(disk.size, 1, 'keep successful local cache for instant/offline playback');
});

test('legacy conversion does not wait for upload; reset clears cloud and local copies', async () => {
  await local('');
  const store = createStore();
  const legacy = await store.takeLegacy();
  assert.equal(legacy.file.id, 'legacy-background-v1');
  assert.equal(legacy.active, true);
  assert.equal(puts.length, 0);
  await store.sync([legacy.file.id]);
  await until(() => disk.get(`account:12345:upload:${legacy.file.id}`)?.meta.uploaded === true);
  await store.clearAll();
  assert.equal(cloud.size, 0);
  assert.equal(disk.size, 0);
});

test('failed cloud deletion keeps the local file; successful deletion removes both copies', async () => {
  await local();
  const store = createStore();
  offline = true;
  await assert.rejects(store.remove('old-file-1'), /offline/);
  assert.equal(disk.size, 1);
  offline = false;
  await store.remove('old-file-1');
  assert.equal(disk.size, 0);
});

test('save and playback finish before any network; slow upload stays bound to the original account', async () => {
  const store = createStore();
  const file = new File(['new video bytes'], 'new.mp4', { type: 'video/mp4' });
  const saved = await store.save(file);
  assert.equal(requests.length, 0, 'saving must not fetch a list or upload');
  assert.equal(await (await store.load(saved.id)).text(), 'new video bytes');
  assert.equal(requests.length, 0);
  let release;
  uploadGate = new Promise(resolve => { release = resolve; });
  store.uploadInBackground(saved.id, '12345');
  await until(() => puts.length === 1);
  assert.equal(await (await store.load(saved.id)).text(), 'new video bytes', 'in-flight upload does not block local playback');
  account = '99999';
  release();
  await until(() => disk.get(`account:12345:upload:${saved.id}`)?.meta.uploaded === true);
  assert.equal(cloud.has(`12345:${saved.id}`), true);
  assert.equal(cloud.has(`99999:${saved.id}`), false);
});

test('three pending local backgrounds fill the quota before any upload starts', async () => {
  const store = createStore();
  offline = true;
  const file = new File(['video'], 'new.mp4', { type: 'video/mp4' });
  const saved = await Promise.allSettled(Array.from({ length: 6 }, () => store.save(file)));
  assert.equal(saved.filter(item => item.status === 'fulfilled').length, 3);
  assert.equal(saved.filter(item => item.status === 'rejected').length, 3);
  for (const item of saved.filter(item => item.status === 'rejected')) assert.match(item.reason.message, /最多上传 3/);
  assert.equal(requests.length, 0);
});

test('restart sync queues old local files without waiting for a slow upload', async () => {
  await local();
  let release;
  uploadGate = new Promise(resolve => { release = resolve; });
  const store = createStore();
  assert.deepEqual(await store.sync(['old-file-1']), []);
  await until(() => puts.length === 1);
  assert.equal(cloud.size, 0);
  assert.equal(await (await store.load('old-file-1')).text(), 'video bytes');
  release();
  await until(() => cloud.size === 1);
});

test('deletion waits for an in-flight upload, then removes it without resurrection', async () => {
  const store = createStore();
  const saved = await store.save(new File(['video'], 'new.mp4', { type: 'video/mp4' }));
  let release;
  uploadGate = new Promise(resolve => { release = resolve; });
  store.uploadInBackground(saved.id, '12345');
  await until(() => puts.length === 1);
  const deleting = store.remove(saved.id);
  release();
  await deleting;
  assert.equal(cloud.size, 0);
  assert.equal(disk.size, 0);
});

test('reset also removes pending files that never reached the server', async () => {
  const store = createStore();
  await store.save(new File(['video'], 'new.mp4', { type: 'video/mp4' }));
  assert.equal(disk.size, 1);
  assert.equal(cloud.size, 0);
  await store.clearAll();
  assert.equal(disk.size, 0);
});
