/**
 * 上传的背景图片、视频按游戏账号保存在服务器，每个账号最多三份。
 * 选中文件先存本机并显示，后台上传；成功后保留最多三份本机缓存以便立即播放。
 * 列表、当前背景沿用 `xc-upload:<编号>`，迁移不改变背景编号。
 */

import {
  assertBackgroundMediaFile,
  blobForBackgroundPlayback,
  detectBackgroundVideoFile,
  probeBackgroundFile
} from './background-media-file.ts';
import type { LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import { resolveGameAccountId } from '../../runtime/game-account-session.ts';
import { safeAccountKeyPart } from './skin-runtime.ts';
import { UPLOADED_BACKGROUND_ACCOUNT_KEY_PREFIX } from '../../const/account-storage.ts';
import { UPLOADED_BACKGROUND_FILE_KEY_SEPARATOR } from '../../const/uploaded-background.ts';
import {
  listCloudBackgrounds, loadCloudBackground, removeCloudBackground, saveCloudBackground,
  UPLOADED_BACKGROUND_MAX_BYTES, UPLOADED_BACKGROUND_MAX_COUNT
} from './uploaded-background-api.ts';
import { createBackgroundUploadQueue } from './background-upload-queue.ts';

/** 数据库名和微端磁盘接口名沿用已存数据的名字，改了就读不到用户已上传的文件。 */
const DB_NAME = 'xiaochao-custom-background';
const STORE = 'background';
const DB_VERSION = 1;

export interface UploadedBackgroundFile {
  id: string;
  isVideo: boolean;
  width: number;
  height: number;
  mime: string;
  fileName: string;
}

/** 早先每个账号只存一份的上传背景，读出来转成列表里的一项。 */
export interface LegacyUploadedBackground {
  file: UploadedBackgroundFile;
  /** 当时是不是正在用。 */
  active: boolean;
}

export interface UploadedBackgroundStore {
  save(file: File, existingIds?: string[]): Promise<UploadedBackgroundFile>;
  /** 背景设置完成后调用，不等待服务器。账号参数固定上传归属，避免换号串档。 */
  uploadInBackground(id: string, accountId?: string): void;
  load(id: string): Promise<Blob | null>;
  remove(id: string): Promise<void>;
  /** 迁移旧版收藏中的本机文件，返回服务器的完整上传列表。 */
  sync(ids: string[]): Promise<UploadedBackgroundFile[]>;
  /** 把这个账号早先那份上传背景改存成一个编号，旧记录删掉。没有就返回空。 */
  takeLegacy(): Promise<LegacyUploadedBackground | null>;
  clearAll(): Promise<void>;
  dispose(): Promise<void>;
}

interface UploadedBackgroundMeta {
  type?: string;
  mime?: string;
  isVideo?: boolean;
  width?: number;
  height?: number;
  fileName?: string;
  active?: boolean;
  updatedAt?: number;
  storage?: 'disk';
  uploaded?: boolean;
  pendingIds?: string[];
}

interface UploadedBackgroundRow extends UploadedBackgroundMeta {
  blob?: Blob;
}

type DiskBridge = (operation: Record<string, unknown>) => Promise<unknown>;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('打不开背景文件存储'));
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('背景文件读写失败'));
  });
}

/** 按游戏账号编号分。编号读不到时返回空，这时不读也不写。 */
function currentAccountKey(): string {
  try {
    const safe = safeAccountKeyPart(resolveGameAccountId(globalThis as LayaRuntimeWindow));
    return safe ? `${UPLOADED_BACKGROUND_ACCOUNT_KEY_PREFIX}${safe}` : '';
  } catch {
    return '';
  }
}

function accountIdOf(key: string): string {
  return key.slice(UPLOADED_BACKGROUND_ACCOUNT_KEY_PREFIX.length);
}

function fileKey(accountKey: string, id: string): string {
  return accountKey && id ? `${accountKey}${UPLOADED_BACKGROUND_FILE_KEY_SEPARATOR}${id}` : '';
}

function diskBridge(): DiskBridge | null {
  const bridge = (globalThis as { xiaochaoStorage?: { customBackground?: DiskBridge } }).xiaochaoStorage
    ?.customBackground;
  return typeof bridge === 'function' ? bridge : null;
}

function newUploadId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function rowMime(row: UploadedBackgroundMeta, isVideo: boolean): string {
  return String(row.mime || row.type || '') || (isVideo ? 'video/mp4' : 'image/png');
}

export function createUploadedBackgroundStore(): UploadedBackgroundStore {
  let database: Promise<IDBDatabase> | null = null;
  const knownIds = new Map<string, Set<string>>();
  const localEdits = new Map<string, Promise<void>>();
  const queue = createBackgroundUploadQueue(async (accountKey, id) => {
    const local = await readFile(fileKey(accountKey, id));
    if (!local) {
      await updatePending(accountKey, id, false);
      return;
    }
    await saveCloudBackground(accountIdOf(accountKey), fileInfo(id, local.meta), local.blob);
    // 文件留作本机缓存；缓存索引坏掉仍可从服务器读取。
    await writeFile(fileKey(accountKey, id), local.blob, { ...local.meta, uploaded: true });
    await updatePending(accountKey, id, false);
  });

  function db(): Promise<IDBDatabase> {
    database ??= openDb().catch((error) => { database = null; throw error; });
    return database;
  }

  async function readRow(key: string): Promise<UploadedBackgroundRow | null> {
    const database = await db();
    return new Promise((resolve, reject) => {
      const request = database.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      request.onerror = () => reject(request.error ?? new Error('背景文件读写失败'));
      request.onsuccess = () => {
        const row = request.result;
        if (!row || typeof row !== 'object') {
          resolve(null);
          return;
        }
        const record = row as UploadedBackgroundRow;
        if (!(record.blob instanceof Blob)) {
          resolve(record);
          return;
        }
        const mime = record.blob.type;
        const isVideo = record.isVideo === true;
        // 必须在这次读取的回调里立刻把字节复制出来。浏览器过一会儿会让原来的文件句柄失效，
        // 之后再播、再截预览都会失败，而且看起来还像有文件，不会去下服务器上的那份。
        record.blob.arrayBuffer().then((buffer) => {
          record.blob = new Blob([buffer], { type: mime || rowMime(record, isVideo) });
          resolve(record);
        }).catch(() => {
          record.blob = undefined;
          resolve(record);
        });
      };
    });
  }

  async function deleteRow(key: string): Promise<void> {
    const transaction = (await db()).transaction(STORE, 'readwrite');
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error('背景文件删除失败'));
      transaction.objectStore(STORE).delete(key);
    });
  }

  async function writeRow(key: string, row: UploadedBackgroundRow): Promise<void> {
    const transaction = (await db()).transaction(STORE, 'readwrite');
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error('背景文件保存失败'));
      transaction.objectStore(STORE).put(row, key);
    });
  }

  async function pendingIds(accountKey: string): Promise<string[]> {
    return (await readRow(`${accountKey}:pending`).catch(() => null))?.pendingIds ?? [];
  }

  function updatePending(accountKey: string, id: string, add: boolean): Promise<void> {
    const previous = localEdits.get(accountKey) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      const ids = new Set(await pendingIds(accountKey));
      if (add) ids.add(id); else ids.delete(id);
      await writeRow(`${accountKey}:pending`, { pendingIds: [...ids] }).catch((error) => {
        // 微端还有磁盘文件与收藏编号，无法写浏览器索引时仍可恢复。
        if (!diskBridge()) throw error;
      });
    });
    localEdits.set(accountKey, next);
    void next.finally(() => { if (localEdits.get(accountKey) === next) localEdits.delete(accountKey); }).catch(() => undefined);
    return next;
  }

  async function writeFile(key: string, blob: Blob, meta: UploadedBackgroundMeta): Promise<void> {
    const bridge = diskBridge();
    if (bridge) {
      await bridge({ action: 'put', accountKey: key, buffer: await blob.arrayBuffer(), meta });
      await writeRow(key, { ...meta, storage: 'disk' }).catch(() => undefined);
    } else await writeRow(key, { ...meta, blob });
  }

  /** 读出文件本体和说明。微端的本体在磁盘上，IndexedDB 只留说明。 */
  async function readFile(key: string): Promise<{ blob: Blob; meta: UploadedBackgroundMeta } | null> {
    // 索引被清掉或换了多开窗口时，仍然直接尝试读取磁盘。
    const row = await readRow(key).catch(() => null);
    const bridge = diskBridge();
    if (bridge) {
      const payload = await bridge({ action: 'get', accountKey: key }) as { buffer?: ArrayBuffer; meta?: UploadedBackgroundMeta } | null;
      if (payload?.buffer) {
        const meta = { ...row, ...(payload.meta || {}) };
        const isVideo = meta.isVideo === true;
        const mime = rowMime(meta, isVideo);
        return { blob: blobForBackgroundPlayback(new Blob([payload.buffer], { type: mime }), isVideo, mime), meta };
      }
    }
    if (!(row?.blob instanceof Blob)) return null;
    const isVideo = row.isVideo === true || detectBackgroundVideoFile(row.blob, String(row.fileName || ''));
    return { blob: blobForBackgroundPlayback(row.blob, isVideo, rowMime(row, isVideo)), meta: { ...row, isVideo } };
  }

  async function removeFile(key: string): Promise<void> {
    const bridge = diskBridge();
    if (bridge) await bridge({ action: 'remove', accountKey: key });
    await deleteRow(key).catch(() => undefined);
  }

  function fileInfo(id: string, meta: UploadedBackgroundMeta): UploadedBackgroundFile {
    const isVideo = meta.isVideo === true;
    return {
      id, isVideo, width: Number(meta.width) || 0, height: Number(meta.height) || 0,
      mime: rowMime(meta, isVideo), fileName: String(meta.fileName || '')
    };
  }

  return {
    async save(file, existingIds = []) {
      assertBackgroundMediaFile(file, file.name);
      if (file.size <= 0) throw new Error('文件不能为空');
      if (file.size > UPLOADED_BACKGROUND_MAX_BYTES) throw new Error('每个文件最大 50 MB');
      const accountKey = currentAccountKey();
      if (!accountKey) throw new Error('还没读到游戏账号，进大厅后再上传');
      const remembered = knownIds.get(accountKey) ?? new Set<string>();
      knownIds.set(accountKey, remembered);
      existingIds.filter(Boolean).forEach((id) => remembered.add(id));
      (await pendingIds(accountKey)).forEach((id) => remembered.add(id));
      if (remembered.size >= UPLOADED_BACKGROUND_MAX_COUNT) {
        throw new Error('每个账号最多上传 3 个背景，请先删除一个');
      }
      const id = newUploadId();
      remembered.add(id);
      try {
        const probed = await probeBackgroundFile(file);
        const mime = probed.mime;
        const meta: UploadedBackgroundMeta = {
          mime,
          isVideo: probed.isVideo,
          width: probed.width,
          height: probed.height,
          fileName: file.name,
          updatedAt: Date.now(),
          uploaded: false
        };
        await writeFile(fileKey(accountKey, id), blobForBackgroundPlayback(file, probed.isVideo, mime), meta);
        await updatePending(accountKey, id, true);
        return fileInfo(id, meta);
      } catch (error) {
        remembered.delete(id);
        await removeFile(fileKey(accountKey, id)).catch(() => undefined);
        throw error;
      }
    },
    uploadInBackground(id, accountId) {
      const accountKey = accountId ? `${UPLOADED_BACKGROUND_ACCOUNT_KEY_PREFIX}${safeAccountKeyPart(accountId)}` : currentAccountKey();
      if (accountKey && id) queue.enqueue(accountKey, id);
    },
    async load(id) {
      const accountKey = currentAccountKey();
      if (!accountKey || !id) return null;
      const local = await readFile(fileKey(accountKey, id));
      if (local) return local.blob;
      return loadCloudBackground(accountIdOf(accountKey), id);
    },
    async remove(id) {
      const accountKey = currentAccountKey();
      if (!accountKey || !id) return;
      await queue.cancel(accountKey, id);
      try {
        await removeCloudBackground(accountIdOf(accountKey), id);
        await removeFile(fileKey(accountKey, id));
        await updatePending(accountKey, id, false);
        knownIds.get(accountKey)?.delete(id);
        queue.retry();
      } catch (error) {
        const local = await readFile(fileKey(accountKey, id));
        if (local && !local.meta.uploaded) queue.enqueue(accountKey, id);
        throw error;
      }
    },
    async sync(ids) {
      const accountKey = currentAccountKey();
      if (!accountKey) return [];
      const account = accountIdOf(accountKey);
      const candidates = new Set([...ids.filter(Boolean), ...await pendingIds(accountKey)]);
      let remote: UploadedBackgroundFile[];
      try { remote = await listCloudBackgrounds(account); }
      catch (error) {
        for (const id of candidates) {
          const local = await readFile(fileKey(accountKey, id));
          if (local && !local.meta.uploaded) queue.enqueue(accountKey, id);
        }
        throw error;
      }
      const known = new Set(remote.map((file) => file.id));
      knownIds.set(accountKey, new Set([...known, ...candidates]));
      for (const id of candidates) {
        const local = await readFile(fileKey(accountKey, id));
        if (local && !known.has(id) && !local.meta.uploaded) {
          await updatePending(accountKey, id, true);
          queue.enqueue(accountKey, id);
        }
      }
      return remote;
    },
    async takeLegacy() {
      const accountKey = currentAccountKey();
      if (!accountKey) return null;
      const legacy = await readFile(accountKey);
      if (!legacy) return null;
      const isVideo = legacy.meta.isVideo === true;
      // 固定编号使网络重试或多开迁移不会产生重复文件、占满三个名额。
      const id = 'legacy-background-v1';
      const file: UploadedBackgroundFile = {
        id,
        isVideo,
        width: Number(legacy.meta.width) || 0,
        height: Number(legacy.meta.height) || 0,
        mime: rowMime(legacy.meta, isVideo),
        fileName: String(legacy.meta.fileName || '')
      };
      await writeFile(fileKey(accountKey, id), legacy.blob, { ...legacy.meta, uploaded: false });
      await updatePending(accountKey, id, true);
      await removeFile(accountKey).catch((error) => console.warn('[小抄背景] 清理旧版副本失败', error));
      return { file, active: legacy.meta.active !== false };
    },
    async clearAll() {
      const accountKey = currentAccountKey();
      if (accountKey) {
        const files = await listCloudBackgrounds(accountIdOf(accountKey));
        const ids = new Set([...files.map((file) => file.id), ...await pendingIds(accountKey), ...(knownIds.get(accountKey) ?? [])]);
        for (const id of ids) await queue.cancel(accountKey, id);
        await removeCloudBackground(accountIdOf(accountKey));
        for (const id of ids) await removeFile(fileKey(accountKey, id));
        await removeFile(accountKey);
        await deleteRow(`${accountKey}:pending`).catch(() => undefined);
        knownIds.delete(accountKey);
      }
      const bridge = diskBridge();
      const database = await db().catch(() => null);
      if (!database) return;
      const keys = await requestToPromise(database.transaction(STORE, 'readonly').objectStore(STORE).getAllKeys());
      for (const key of keys) {
        const text = String(key);
        if (bridge && text.startsWith(UPLOADED_BACKGROUND_ACCOUNT_KEY_PREFIX)) await bridge({ action: 'remove', accountKey: text });
        await requestToPromise(database.transaction(STORE, 'readwrite').objectStore(STORE).delete(key));
      }
    },
    dispose: () => queue.dispose()
  };
}

let shared: UploadedBackgroundStore | null = null;

export function getUploadedBackgroundStore(): UploadedBackgroundStore {
  shared ??= createUploadedBackgroundStore();
  return shared;
}

/** 删除当前账号的云端背景，并清理旧版本机背景。 */
export async function clearAllUploadedBackgrounds(): Promise<void> {
  await getUploadedBackgroundStore().clearAll();
}
