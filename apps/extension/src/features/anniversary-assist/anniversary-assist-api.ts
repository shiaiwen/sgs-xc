import { anniversaryAssistApiBaseUrl } from '../../const/anniversary-assist-endpoint.ts';
import { ANNIVERSARY_ASSIST_REQUEST_TIMEOUT_MS } from '../../const/anniversary-assist.ts';
import type { AnniversaryLedgerScope } from './anniversary-assist-scope.ts';
import type {
  AnniversaryAssistBindAttempt,
  AnniversaryAssistReadyReport,
  AnniversaryAssistReceipt,
  AnniversaryAssistStatusResponse,
  AnniversaryAssistSyncResponse,
} from './anniversary-assist-types.ts';

type AnniversaryAssistRequestBody = Record<string, unknown> & {
  account: string;
  userId: string;
  scopeKey: string;
  actId: number;
  action: string;
};

async function postAnniversaryAssist(
  scope: AnniversaryLedgerScope,
  body: Record<string, unknown> & { action: string }
): Promise<Record<string, unknown>> {
  const payload: AnniversaryAssistRequestBody = {
    ...body,
    account: scope.loginAccount,
    userId: scope.gameUserId,
    scopeKey: scope.scopeKey,
    actId: scope.actId,
    regionKey: scope.regionKey,
  };
  const abort = new AbortController();
  const cancel = () => abort.abort();
  const timer = setTimeout(cancel, ANNIVERSARY_ASSIST_REQUEST_TIMEOUT_MS);
  scope.signal?.addEventListener('abort', cancel, { once: true });
  if (scope.signal?.aborted) cancel();
  try {
    const response = await fetch(anniversaryAssistApiBaseUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      credentials: 'omit',
      mode: 'cors',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: abort.signal,
      body: JSON.stringify(payload),
    });
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (json.error === 'activity_closed') {
      const error = new Error('活动已结束或服务暂未开放');
      error.name = 'AnniversaryAssistClosed';
      throw error;
    }
    if (!response.ok) return { ok: false, error: String(json.error ?? `HTTP ${response.status}`) };
    return json;
  } catch (error) {
    if (error instanceof Error && error.name === 'AnniversaryAssistClosed') throw error;
    const aborted = error instanceof DOMException && error.name === 'AbortError';
    return { ok: false, error: aborted ? 'request_aborted' : 'network_failed' };
  } finally {
    clearTimeout(timer);
    scope.signal?.removeEventListener('abort', cancel);
  }
}

export async function fetchAnniversaryAssistStatus(
  scope: AnniversaryLedgerScope
): Promise<AnniversaryAssistStatusResponse> {
  const json = await postAnniversaryAssist(scope, { action: 'status' });
  return json as AnniversaryAssistStatusResponse;
}

export async function syncAnniversaryAssist(
  scope: AnniversaryLedgerScope,
  input: {
    ready?: AnniversaryAssistReadyReport;
    receipts?: AnniversaryAssistReceipt[];
    bindAttempts?: AnniversaryAssistBindAttempt[];
    participationVersion?: number;
    claimBeforeBind?: boolean;
  }
): Promise<AnniversaryAssistSyncResponse> {
  const json = await postAnniversaryAssist(scope, {
    action: 'sync',
    claimBeforeBind: input.claimBeforeBind ?? true,
    supportsReleasedVerify: true,
    ready: input.ready,
    receipts: input.receipts ?? [],
    bindAttempts: input.bindAttempts ?? [],
    participationVersion: input.participationVersion,
  });
  return json as AnniversaryAssistSyncResponse;
}

export async function claimAnniversaryAssistJob(
  scope: AnniversaryLedgerScope,
  jobId: string
): Promise<{ ok: boolean; code?: string; partnerUserId?: string; error?: string }> {
  const json = await postAnniversaryAssist(scope, { action: 'claim', id: jobId });
  return json as { ok: boolean; code?: string; partnerUserId?: string; error?: string };
}

export async function rejectAnniversaryAssistJob(
  scope: AnniversaryLedgerScope,
  jobId: string,
  result: unknown
): Promise<{ ok: boolean; error?: string }> {
  const json = await postAnniversaryAssist(scope, { action: 'reject', id: jobId, result });
  return json as { ok: boolean; error?: string };
}

export async function leaveAnniversaryAssist(scope: AnniversaryLedgerScope): Promise<{ ok: boolean }> {
  const json = await postAnniversaryAssist(scope, { action: 'leave' });
  return json as { ok: boolean };
}
