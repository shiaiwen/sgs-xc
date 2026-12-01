export type AnniversaryAssistReadyReport = {
  code: string;
  resetAt: number;
  observedAt: number;
  used: number;
  boundUsed: number;
  receiveLimit: number | null;
  canBind: boolean;
  canReceive: boolean;
};

export type AnniversaryAssistReceipt = {
  id: string;
  otherAccountId: string;
  bindTime: number;
  direction: number;
  missing?: boolean;
};

export type AnniversaryAssistVerifyItem = {
  id: string;
  otherAccountId: string;
  direction: number;
  since: number;
  until: number;
  checkMissing?: boolean;
  released?: boolean;
};

export type AnniversaryAssistBindAttempt = {
  jobId: string;
  partnerUserId: string;
  attemptedAt: number;
  result: number | null;
};

export type AnniversaryAssistJob = {
  id: string;
  code?: string;
  actId: number;
  expiresAt: number;
  partnerUserId?: string;
};

export type AnniversaryAssistTotals = {
  given: number;
  received: number;
  pending: number;
};

export type AnniversaryAssistSyncResponse = {
  ok: boolean;
  job?: AnniversaryAssistJob | null;
  verify?: AnniversaryAssistVerifyItem[];
  totals?: AnniversaryAssistTotals;
  error?: string;
  participationVersion?: number;
  acknowledgedAttempts?: string[];
  rejectedAttempts?: string[];
  acknowledgedReceipts?: string[];
  rejectedReceipts?: number;
};

export type AnniversaryAssistStatusResponse = {
  ok: boolean;
  totals?: AnniversaryAssistTotals;
  active?: boolean;
  error?: string;
  participationVersion?: number;
};

export type AnniversaryAssistUiStatus = {
  phase: 'idle' | 'syncing' | 'binding' | 'verifying' | 'error';
  state?: 'off' | 'loading' | 'waiting' | 'receiving' | 'limit_reached' | 'verifying'
    | 'waiting_login' | 'unavailable' | 'error' | 'ended';
  message: string;
  totals: AnniversaryAssistTotals;
  todayUsed: string;
  activityOpen: boolean;
  enabled: boolean;
  activityEnded?: boolean;
  lastSyncedAt?: number;
  nextSyncAt?: number;
};
