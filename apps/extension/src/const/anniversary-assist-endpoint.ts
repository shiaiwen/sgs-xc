import { ACCOUNT_CONFIG_REMOTE_URL } from './account-config-endpoint.ts';

export const ANNIVERSARY_ASSIST_API_PATH = '/api/anniversary-assist';

export const ANNIVERSARY_ASSIST_REMOTE_ORIGIN = 'https://95chong.cn';
export const ANNIVERSARY_ASSIST_LOCAL_ORIGIN = 'http://127.0.0.1:8787';

/**
 * 互助账本与账号配置在开发构建中共用同一服务源：注入本机账号地址时同步走本机互助路由。
 * 正式构建未注入时仍固定正式服，避免线上误连 127.0.0.1。
 */
export function anniversaryAssistApiBaseUrl(): string {
  const injected = typeof __XIAOCHAO_ACCOUNT_CONFIG_URL__ === 'string'
    ? __XIAOCHAO_ACCOUNT_CONFIG_URL__.trim()
    : '';
  const fallback = new URL(ACCOUNT_CONFIG_REMOTE_URL).origin;
  const origin = injected ? new URL(injected).origin : fallback;
  return `${origin}${ANNIVERSARY_ASSIST_API_PATH}`;
}