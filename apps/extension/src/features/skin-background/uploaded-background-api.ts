import { accountApiUrl } from '../../config/account-api.ts';
import { UPLOADED_BACKGROUND_REQUEST_TIMEOUT_MS } from '../../const/uploaded-background.ts';
import type { UploadedBackgroundFile } from './uploaded-background-store.ts';

export const UPLOADED_BACKGROUND_MAX_COUNT = 3;
export const UPLOADED_BACKGROUND_MAX_BYTES = 50 * 1024 * 1024;
const PATH = '/api/custom-backgrounds';

/**
 * 向背景服务发请求。
 * 游戏页面的浏览器没有 AbortSignal.timeout，直接调用会报「is not a function」并让同步、上传、删除全部失败。
 * 这里用计时器到点中止；请求先结束就清掉计时器，避免空等。
 */
async function request(account: string, id = '', init: RequestInit = {}, query: Record<string, string> = {}): Promise<Response> {
  const params = new URLSearchParams({ account, ...query });
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), UPLOADED_BACKGROUND_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${accountApiUrl(PATH)}${id ? `/${encodeURIComponent(id)}` : ''}?${params}`, {
      mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer',
      ...init,
      signal: abort.signal
    });
    if (!response.ok && response.status !== 404) {
      const body = await response.json().catch(() => null);
      throw Object.assign(new Error(body?.error || `背景服务返回 ${response.status}`), { status: response.status });
    }
    return response;
  } finally {
    clearTimeout(timer);
  }
}

export async function listCloudBackgrounds(account: string): Promise<UploadedBackgroundFile[]> {
  const response = await request(account, '', { cache: 'no-store' });
  if (!response.ok) throw new Error('背景服务尚未就绪');
  const body = await response.json();
  return body.files;
}

export async function saveCloudBackground(account: string, file: UploadedBackgroundFile, blob: Blob): Promise<UploadedBackgroundFile> {
  const response = await request(account, file.id, {
    method: 'PUT', headers: { 'Content-Type': file.mime }, body: blob
  }, { fileName: file.fileName, width: String(file.width), height: String(file.height) });
  if (!response.ok) throw new Error('背景服务尚未就绪');
  return (await response.json()).file;
}

export async function loadCloudBackground(account: string, id: string): Promise<Blob | null> {
  const response = await request(account, id);
  return response.ok ? response.blob() : null;
}

export async function removeCloudBackground(account: string, id = ''): Promise<void> {
  const response = await request(account, id, { method: 'DELETE' });
  if (!response.ok) throw new Error('删除背景失败，请稍后重试');
}
