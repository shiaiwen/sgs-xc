import { accountApiUrl } from '../../config/account-api.ts';
import type { UploadedBackgroundFile } from './uploaded-background-store.ts';

export const UPLOADED_BACKGROUND_MAX_COUNT = 3;
export const UPLOADED_BACKGROUND_MAX_BYTES = 50 * 1024 * 1024;
const PATH = '/api/custom-backgrounds';

async function request(account: string, id = '', init: RequestInit = {}, query: Record<string, string> = {}): Promise<Response> {
  const params = new URLSearchParams({ account, ...query });
  const response = await fetch(`${accountApiUrl(PATH)}${id ? `/${encodeURIComponent(id)}` : ''}?${params}`, {
    mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(180_000), ...init
  });
  if (!response.ok && response.status !== 404) {
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(body?.error || `背景服务返回 ${response.status}`), { status: response.status });
  }
  return response;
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
