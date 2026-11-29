import { ANNIVERSARY_ASSIST_ACT_ID } from '../../const/anniversary-assist.ts';
import { gameLoginAccountOf, resolveGameAccountId } from '../../runtime/game-account-session.ts';
import type { LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';

export type AnniversaryLedgerScope = {
  actId: number;
  gameUserId: string;
  loginAccount: string;
  scopeKey: string;
  regionKey: string;
  signal?: AbortSignal;
};

export function buildAnniversaryLedgerScope(gameUserId: string, regionKey = ''): AnniversaryLedgerScope | null {
  const trimmedUserId = String(gameUserId || '').trim();
  if (!/^[0-9]{1,32}$/.test(trimmedUserId) || /^0+$/.test(trimmedUserId)) return null;
  // 与账号配置同步一致：读不到登录名时退回用游戏编号，避免大厅里永远拼不出 scope。
  const loginAccount = gameLoginAccountOf(trimmedUserId) || trimmedUserId;
  // 区服字段尚未实机核实，空值沿用当前作用域；不把域名或猜测字段冒充区服。
  const scopeKey = regionKey
    ? `${ANNIVERSARY_ASSIST_ACT_ID}:${encodeURIComponent(regionKey)}:${encodeURIComponent(loginAccount)}:${trimmedUserId}`
    : `${ANNIVERSARY_ASSIST_ACT_ID}:${loginAccount}:${trimmedUserId}`;
  return {
    actId: ANNIVERSARY_ASSIST_ACT_ID,
    gameUserId: trimmedUserId,
    loginAccount,
    scopeKey,
    regionKey,
  };
}

export function resolveAnniversaryLedgerScope(
  globalObject: LayaRuntimeWindow
): AnniversaryLedgerScope | null {
  const gameUserId = resolveGameAccountId(globalObject);
  if (!gameUserId) return null;
  return buildAnniversaryLedgerScope(gameUserId);
}
