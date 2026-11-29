import { createReadStream } from 'node:fs';
import { promises as fs } from 'node:fs';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { accountFrom } from '../account-param.js';
import {
  BACKGROUND_LIMITS, findBackground, listBackgrounds, removeBackgrounds, saveBackground, uploadError, validUploadId
} from './store.js';

let activeUploads = 0;

async function readUpload(request) {
  if (Number(request.headers.get('content-length')) > BACKGROUND_LIMITS.maxBytes) throw uploadError('每个文件最大 50 MB', 413);
  const reader = request.body?.getReader();
  if (!reader) throw uploadError('文件不能为空');
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BACKGROUND_LIMITS.maxBytes) {
        await reader.cancel();
        throw uploadError('每个文件最大 50 MB', 413);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } finally { reader.releaseLock(); }
}

export function createCustomBackgroundRoutes() {
  const routes = new Hono();
  routes.onError((error, context) => {
    if (!error.status) console.error('[背景]', error);
    return context.json({ error: error.status ? error.message : '背景服务暂时不可用，请稍后重试' }, error.status || 503);
  });
  routes.use('/api/custom-backgrounds/*', async (context, next) => {
    const account = accountFrom(context.req.query('account'));
    if (!account || account === '0') return context.json({ error: '请先登录游戏' }, 400);
    const rawId = context.req.path.slice('/api/custom-backgrounds'.length).replace(/^\//, '');
    try {
      if (rawId && !validUploadId(decodeURIComponent(rawId))) return context.json({ error: '背景编号无效' }, 400);
    } catch { return context.json({ error: '背景编号无效' }, 400); }
    context.set('backgroundAccount', account);
    await next();
  });
  routes.get('/api/custom-backgrounds', async (context) => context.json({
    files: await listBackgrounds(context.get('backgroundAccount')), limits: BACKGROUND_LIMITS
  }));
  routes.put('/api/custom-backgrounds/:id', async (context) => {
    if (activeUploads >= 4) return context.json({ error: '上传繁忙，请稍后重试' }, 429);
    activeUploads++;
    try {
      const account = context.get('backgroundAccount');
      const id = context.req.param('id');
      const existing = await findBackground(account, id);
      if (existing) return context.json({ file: existing.metadata });
      if ((await listBackgrounds(account)).length >= BACKGROUND_LIMITS.maxCount) {
        return context.json({ error: '每个账号最多上传 3 个背景，请先删除一个' }, 409);
      }
      const buffer = await readUpload(context.req.raw);
      const file = await saveBackground(account, id, buffer, context.req.query());
      return context.json({ file });
    } finally { activeUploads--; }
  });
  routes.get('/api/custom-backgrounds/:id', async (context) => {
    const stored = await findBackground(context.get('backgroundAccount'), context.req.param('id'));
    if (!stored) return context.json({ error: '背景文件不存在，请重新上传' }, 404);
    const size = await fs.stat(stored.filePath).then((stat) => stat.size).catch(() => 0);
    if (!size) return context.json({ error: '背景文件缺失，请重新上传' }, 404);
    const headers = {
      'Content-Type': stored.metadata.mime, 'Content-Length': String(size),
      'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes'
    };
    const range = context.req.header('range');
    let start = 0;
    let end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
      headers['Content-Length'] = String(end - start + 1);
    }
    return new Response(Readable.toWeb(createReadStream(stored.filePath, { start, end })), { status: range ? 206 : 200, headers });
  });
  routes.delete('/api/custom-backgrounds/:id', async (context) => {
    await removeBackgrounds(context.get('backgroundAccount'), context.req.param('id'));
    return context.json({ ok: true });
  });
  routes.delete('/api/custom-backgrounds', async (context) => {
    await removeBackgrounds(context.get('backgroundAccount'));
    return context.json({ ok: true });
  });
  return routes;
}
