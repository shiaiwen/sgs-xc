import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getPool, inTransaction } from '../db.js';

export const BACKGROUND_LIMITS = { maxCount: 3, maxBytes: 50 * 1024 * 1024 };
const RESERVE_BYTES = 512 * 1024 * 1024;
const ROOT = path.resolve(process.env.CUSTOM_BACKGROUND_DIR || 'data/custom-backgrounds');
let schemaReady;

export function uploadError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

export function validUploadId(id) {
  return /^[a-zA-Z0-9_-]{8,80}$/.test(String(id || ''));
}

function ensureSchema() {
  schemaReady ??= getPool().query(`CREATE TABLE IF NOT EXISTS custom_background_uploads (
    account TEXT NOT NULL, id TEXT NOT NULL, stored_name TEXT NOT NULL,
    metadata JSONB NOT NULL, PRIMARY KEY (account, id)
  )`).catch((error) => { schemaReady = undefined; throw error; });
  return schemaReady;
}

/** 只接受图片和视频的实际文件头，不能把 HTML/SVG 伪装成媒体托管。 */
export function mediaType(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(buffer.toString('ascii', 0, 6))) return 'image/gif';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buffer.toString('ascii', 0, 2) === 'BM') return 'image/bmp';
  if (buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp') return 'video/mp4';
  if (buffer.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]))) return 'video/webm';
  throw uploadError('请选择 PNG、JPG、WebP、GIF、BMP、MP4 或 WebM 文件');
}

export async function listBackgrounds(account) {
  await ensureSchema();
  const result = await getPool().query(
    'SELECT metadata FROM custom_background_uploads WHERE account = $1 ORDER BY id', [account]
  );
  return result.rows.map((row) => row.metadata);
}

export async function findBackground(account, id) {
  await ensureSchema();
  const result = await getPool().query(
    'SELECT metadata, stored_name FROM custom_background_uploads WHERE account = $1 AND id = $2', [account, id]
  );
  const row = result.rows[0];
  return row ? { metadata: row.metadata, filePath: path.join(ROOT, row.stored_name) } : null;
}

export async function saveBackground(account, id, buffer, input) {
  if (!validUploadId(id)) throw uploadError('背景编号无效');
  if (!buffer.length || buffer.length > BACKGROUND_LIMITS.maxBytes) throw uploadError('每个文件最大 50 MB', 413);
  const mime = mediaType(buffer);
  const width = Number(input.width);
  const height = Number(input.height);
  if (![width, height].every((size) => Number.isInteger(size) && size > 0 && size <= 16384)) {
    throw uploadError('文件尺寸无效');
  }
  const metadata = {
    id, mime, isVideo: mime.startsWith('video/'), width, height,
    // eslint-disable-next-line no-control-regex -- 清除文件名中的路径分隔符和控制字符
    fileName: String(input.fileName || '背景').replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200),
    size: buffer.length, updatedAt: Date.now()
  };
  await ensureSchema();
  // 重试同一编号不占新名额，也不覆盖已经保存的文件。
  const existing = await findBackground(account, id);
  if (existing) return existing.metadata;
  await fs.mkdir(ROOT, { recursive: true });
  const disk = await fs.statfs(ROOT);
  if (disk.bavail * disk.bsize < buffer.length + RESERVE_BYTES) throw uploadError('服务器空间不足，请稍后再试', 507);
  const storedName = `${randomUUID()}.bin`;
  const filePath = path.join(ROOT, storedName);
  try {
    await fs.writeFile(filePath, buffer, { flag: 'wx' });
    const result = await inTransaction(async (client) => {
      // 数据库锁在多进程、并发上传时仍保证一个账号最多三个。
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`custom-background:${account}`]);
      const rows = await client.query('SELECT id, metadata FROM custom_background_uploads WHERE account = $1', [account]);
      const duplicate = rows.rows.find((row) => row.id === id);
      if (duplicate) return { metadata: duplicate.metadata, inserted: false };
      if (rows.rows.length >= BACKGROUND_LIMITS.maxCount) throw uploadError('每个账号最多上传 3 个背景，请先删除一个', 409);
      await client.query(
        'INSERT INTO custom_background_uploads (account, id, stored_name, metadata) VALUES ($1, $2, $3, $4::jsonb)',
        [account, id, storedName, JSON.stringify(metadata)]
      );
      return { metadata, inserted: true };
    });
    if (!result.inserted) await fs.unlink(filePath);
    return result.metadata;
  } catch (error) {
    await fs.unlink(filePath).catch(() => undefined);
    throw error;
  }
}

export async function removeBackgrounds(account, id) {
  await ensureSchema();
  const removed = await inTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`custom-background:${account}`]);
    const query = id
      ? ['DELETE FROM custom_background_uploads WHERE account = $1 AND id = $2 RETURNING stored_name', [account, id]]
      : ['DELETE FROM custom_background_uploads WHERE account = $1 RETURNING stored_name', [account]];
    return (await client.query(...query)).rows;
  });
  for (const row of removed) {
    await fs.unlink(path.join(ROOT, row.stored_name)).catch((error) => {
      if (error.code !== 'ENOENT') console.error('[背景] 删除文件失败', error.message);
    });
  }
}
