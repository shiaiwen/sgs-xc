/** 独立于小抄生命周期的开发加载器，通过油猴接口读取和注入完整构建。 */
export function startUserscriptDevLoader(env) {
  let installed = '';
  let pending = '';
  let busy = false;
  let sequence = 0;
  const status = { state: 'starting', message: '', checkedAt: 0, appliedAt: 0 };
  env.page.__XIAOCHAO_DEV_LOADER_STATUS__ = status;
  const report = (state, message) => {
    status.state = state;
    if (status.message !== message) env.log(message);
    status.message = message;
  };
  async function check() {
    if (busy) return;
    busy = true;
    try {
      const source = await env.readSource();
      status.checkedAt = env.now();
      if (!source.includes('==UserScript==') || !source.includes('__XIAOCHAO_STARTUP__')) throw new Error('本地服务未返回完整构建');
      if (source !== installed) pending = source;
      if (!pending) {
        const startup = env.page.__XIAOCHAO_STARTUP__;
        if (startup?.state === 'failed') throw new Error(startup.error || '小抄启动失败');
        report('ready', '本地构建已生效');
        return;
      }
      if (installed && env.page.__XIAOCHAO_ENGINEERING__?.getSeatState?.()?.inGame === true) {
        report('pending', '发现新构建，退出牌局后自动生效');
        return;
      }
      const token = ++sequence;
      const next = pending;
      const script = env.inject(`window.__xcDevLoaderManaged = true;\n${next}\n;window.__xcDevLoaderApplied = ${token};`);
      await env.wait();
      script?.remove?.();
      if (env.page.__xcDevLoaderApplied !== token) throw new Error('脚本未执行，当前页面可能阻止了注入');
      const startup = env.page.__XIAOCHAO_STARTUP__;
      if (startup?.state === 'failed') throw new Error(startup.error || '小抄启动失败');
      installed = next;
      pending = '';
      status.appliedAt = env.now();
      report('ready', '本地新构建已生效，无需刷新游戏');
    } catch (error) {
      report('error', `热更新失败：${error?.message || error}`);
    } finally { busy = false; }
  }
  env.registerMenu('检查小抄热更新', () => { void check(); });
  env.registerMenu('查看小抄热更新状态', () => env.alert(status.message || status.state));
  env.every(() => { void check(); }, 3000);
  void check();
  return { check, status };
}

export function liveLoaderSource() {
  return `(${startUserscriptDevLoader.toString()})({
page: unsafeWindow,
readSource: () => new Promise((resolve, reject) => GM_xmlhttpRequest({
method: 'GET', url: 'http://127.0.0.1:5174/xiaochao-dev.user.js?hot=' + Date.now(),
timeout: 8000, anonymous: true, headers: { 'Cache-Control': 'no-cache' },
onload: r => r.status === 200 ? resolve(r.responseText) : reject(new Error('本地构建服务 HTTP ' + r.status)),
onerror: () => reject(new Error('无法连接本地开发服务 5174')),
ontimeout: () => reject(new Error('读取本地构建超时')) })),
inject: textContent => GM_addElement('script', { textContent }),
wait: () => new Promise(resolve => setTimeout(resolve, 500)),
every: (fn, ms) => setInterval(fn, ms), now: () => Date.now(),
log: message => console.info('[小抄热更新]', message),
registerMenu: (name, callback) => GM_registerMenuCommand(name, callback), alert: message => alert(message)
});`;
}
