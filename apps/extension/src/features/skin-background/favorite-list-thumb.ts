/**
 * 小抄背景列表缩略图。
 * 格子不能直接塞全图，也不能只靠经常打不开的大图地址。
 * 列表优先下座位小图。小图直接用，只有退回立绘时才缩小。
 */

/** 95×40 格子保留两倍分辨率，避免每个格子再解码一张大图。 */
const THUMB_MAX_WIDTH = 190;
const THUMB_MAX_HEIGHT = 80;
const THUMB_JPEG_QUALITY = 0.78;
/** 座位小图体积小，可以多下几张；大图解码仍限制并发，避免把列表首屏卡死。 */
const THUMB_DOWNLOAD_SLOTS = 6;
const THUMB_DECODE_SLOTS = 2;
/** 已经是座位小图时不再解码缩放，直接交给格子。再大就要先缩小。 */
const THUMB_DIRECT_BLOB_BYTES = 180000;
/** 一个地址超过这么久还没下完就放弃，换下一个，避免空格子一直等。 */
const THUMB_FETCH_TIMEOUT_MS = 3000;
const BIG_SKIN_PATH = '/big/bigSkin/';
const BIG_STATIC_PATH = '/big/static/';
const SEAT_STATIC_PATH = '/seat/static/';

const thumbCache = new Map<string, Promise<string>>();
/** 已完成的 data URL，供首帧同步 peek，避免先画全图再替换闪一下。 */
const thumbResolved = new Map<string, string>();

function createSlotGate(limit: number): <T>(work: () => Promise<T>) => Promise<T> {
  const waiting: Array<() => void> = [];
  let active = 0;
  return async function run<T>(work: () => Promise<T>): Promise<T> {
    if (active < limit) active += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

const withDownloadSlot = createSlotGate(THUMB_DOWNLOAD_SLOTS);
const withDecodeSlot = createSlotGate(THUMB_DECODE_SLOTS);

/**
 * 收藏里存的是立绘大图。列表用同一张皮肤的座位小图，
 * 地址只差这一段路径，体积比立绘小一个数量级。
 */
function seatListUrl(sourceUrl: string): string {
  if (sourceUrl.includes(SEAT_STATIC_PATH)) return sourceUrl;
  if (sourceUrl.includes(BIG_SKIN_PATH)) return sourceUrl.replace(BIG_SKIN_PATH, SEAT_STATIC_PATH);
  if (sourceUrl.includes(BIG_STATIC_PATH)) return sourceUrl.replace(BIG_STATIC_PATH, SEAT_STATIC_PATH);
  return sourceUrl;
}

/** 座位小图没有时，退回普通立绘，不再下高清大图。 */
function regularListUrl(sourceUrl: string): string {
  if (sourceUrl.includes(BIG_SKIN_PATH)) return sourceUrl.replace(BIG_SKIN_PATH, BIG_STATIC_PATH);
  return sourceUrl;
}

/** 若该源图缩略图已算完，同步返回 data URL；否则空串。 */
export function peekFavoriteListThumbDataUrl(sourceUrl: string): string {
  const url = String(sourceUrl || '').trim();
  if (!url) return '';
  if (url.startsWith('data:')) return url;
  return thumbResolved.get(url) || '';
}

export type FavoriteThumbBg = {
  skin?: unknown;
  loadImage?: (...args: unknown[]) => unknown;
  loadComplete?: (texture: unknown, url: string) => unknown;
  __xcFavoriteDataUrlLoadPatched?: boolean;
  [key: string]: unknown;
};

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}

function fetchTimeoutSignal(): AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(THUMB_FETCH_TIMEOUT_MS);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), THUMB_FETCH_TIMEOUT_MS);
  return controller.signal;
}

async function fetchFavoriteImage(sourceUrl: string): Promise<Response> {
  const url = String(sourceUrl || '').trim();
  if (!url) throw new Error('empty favorite preview url');
  const response = await fetch(url, { signal: fetchTimeoutSignal() });
  if (!response.ok) throw new Error(`favorite preview download failed: ${response.status}`);
  return response;
}

/** 先下座位小图。没有时再下普通立绘，最后才用原来的地址。 */
async function downloadThumbSource(sourceUrl: string): Promise<{ blob: Blob; alreadySmall: boolean }> {
  const seat = seatListUrl(sourceUrl);
  if (seat !== sourceUrl) {
    try {
      const blob = await withDownloadSlot(async () => (await fetchFavoriteImage(seat)).blob());
      return { blob, alreadySmall: blob.size > 0 && blob.size <= THUMB_DIRECT_BLOB_BYTES };
    } catch {
      // 这张皮肤没有座位小图，继续用立绘。
    }
  }
  const regular = regularListUrl(sourceUrl);
  try {
    const blob = await withDownloadSlot(async () => (await fetchFavoriteImage(regular)).blob());
    return { blob, alreadySmall: false };
  } catch (error) {
    if (regular === sourceUrl) throw error;
    const blob = await withDownloadSlot(async () => (await fetchFavoriteImage(sourceUrl)).blob());
    return { blob, alreadySmall: false };
  }
}

/** 把原图缩成列表格子大小。缩放必须发生在交给格子之前，不能把整张原图塞进 95×40。 */
async function shrinkToListThumb(blob: Blob): Promise<string> {
  return withDecodeSlot(async () => {
    let sourceImage;
    if (typeof createImageBitmap === 'function') {
      // 解码时就缩到列表宽度，不再先解出整张立绘再往小画布上缩。
      const resize = { resizeWidth: THUMB_MAX_WIDTH, resizeQuality: 'low' as const };
      try {
        sourceImage = await createImageBitmap(blob, resize);
      } catch {
        sourceImage = await createImageBitmap(blob);
      }
    } else {
      sourceImage = await new Promise((resolve, reject) => {
        const objectUrl = URL.createObjectURL(blob);
        const image = new Image();
        image.onload = () => {
          URL.revokeObjectURL(objectUrl);
          resolve(image);
        };
        image.onerror = () => {
          URL.revokeObjectURL(objectUrl);
          reject(new Error('favorite preview image decode failed'));
        };
        image.src = objectUrl;
      });
    }
    try {
      const sourceWidth = Math.max(1, Number(sourceImage.width) || Number(sourceImage.naturalWidth) || 1);
      const sourceHeight = Math.max(1, Number(sourceImage.height) || Number(sourceImage.naturalHeight) || 1);
      const scale = Math.min(THUMB_MAX_WIDTH / sourceWidth, THUMB_MAX_HEIGHT / sourceHeight, 1);
      const width = Math.max(1, Math.round(sourceWidth * scale));
      const height = Math.max(1, Math.round(sourceHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('canvas 2d unavailable');
      context.drawImage(sourceImage, 0, 0, width, height);
      const out = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(resolve, 'image/jpeg', THUMB_JPEG_QUALITY);
      });
      return out
        ? await blobToDataUrl(out)
        : canvas.toDataURL('image/jpeg', THUMB_JPEG_QUALITY);
    } finally {
      if (sourceImage && typeof sourceImage.close === 'function') sourceImage.close();
    }
  });
}

/** 生成列表用 data URL；同 URL 共用进行中的 Promise。 */
export function resolveFavoriteListThumbDataUrl(sourceUrl: string): Promise<string> {
  const url = String(sourceUrl || '').trim();
  if (!url) return Promise.resolve('');
  if (url.startsWith('data:')) return Promise.resolve(url);
  const cached = thumbCache.get(url);
  if (cached) return cached;
  const pending = downloadThumbSource(url)
    .then(({ blob, alreadySmall }) => alreadySmall ? blobToDataUrl(blob) : shrinkToListThumb(blob))
    .then((dataUrl) => {
      thumbResolved.set(url, dataUrl);
      return dataUrl;
    })
    .catch((error) => {
      thumbCache.delete(url);
      thumbResolved.delete(url);
      throw error;
    });
  thumbCache.set(url, pending);
  return pending;
}

type LayaLike = {
  loader?: { load?: (...args: unknown[]) => unknown };
  Handler?: { create?: (caller: unknown, method: (...args: unknown[]) => unknown) => unknown };
  Loader?: { IMAGE?: unknown };
};

/** Laya 图片默认加载不吃 data: 地址，改走加载器。 */
export function patchFavoriteBgLoadImageForDataUrl(
  background: FavoriteThumbBg | null | undefined,
  laya: LayaLike | null | undefined
): void {
  if (!background || background.__xcFavoriteDataUrlLoadPatched) return;
  const native = background.loadImage;
  if (typeof native !== 'function') return;
  background.loadImage = function (this: FavoriteThumbBg, ...args: unknown[]) {
    const skin = String(this.skin || '');
    if (!skin.startsWith('data:')) {
      return native.apply(this, args);
    }
    const loader = laya?.loader;
    const Handler = laya?.Handler;
    const imageType = laya?.Loader?.IMAGE;
    if (typeof loader?.load !== 'function' || typeof Handler?.create !== 'function') {
      return native.apply(this, args);
    }
    const complete = Handler.create(this, (texture: unknown) => {
      if (typeof this.loadComplete === 'function') this.loadComplete(texture, skin);
    });
    return loader.load(skin, complete, null, imageType);
  };
  background.__xcFavoriteDataUrlLoadPatched = true;
}
