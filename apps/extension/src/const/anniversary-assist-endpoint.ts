export const ANNIVERSARY_ASSIST_API_PATH = '/api/anniversary-assist';

export const ANNIVERSARY_ASSIST_REMOTE_ORIGIN = 'https://95chong.cn';
export const ANNIVERSARY_ASSIST_LOCAL_ORIGIN = 'http://127.0.0.1:8787';

/**
 * 互助需要共享参与池，默认始终连接正式服，不跟随账号配置的本机开发地址。
 * 隔离测试可显式注入独立的互助 URL，避免开发包意外落入没有匹配对象的本机池。
 */
export function anniversaryAssistApiBaseUrl(): string {
  const injected = typeof __XIAOCHAO_ANNIVERSARY_ASSIST_URL__ === 'string'
    ? __XIAOCHAO_ANNIVERSARY_ASSIST_URL__.trim()
    : '';
  return injected || `${ANNIVERSARY_ASSIST_REMOTE_ORIGIN}${ANNIVERSARY_ASSIST_API_PATH}`;
}
