/** 独立于小抄生命周期的开发加载器，通过油猴接口读取和注入完整构建。 */
export function startUserscriptDevLoader(env) {
  let installed = '';
  let pending = '';
  let attempted = '';
  let injectionError = '';
  let busy = false;
  let sequence = 0;
  let candidate = '';
  let candidateAt = 0;
  const settleMs = Number(env.settleMs) || 0;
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
    let injecting = false;
    try {
      let source;
      let offline = false;
      try {
        source = await env.readSource();
      } catch (error) {
        if (injectionError) throw new Error(injectionError);
        if (installed) {
          const startup = env.page.__XIAOCHAO_STARTUP__;
          if (startup?.state === 'failed') throw new Error(startup.error || '小抄启动失败');
          report('offline', '本地服务不可用，继续使用当前构建，恢复后自动检查更新');
          return;
        }
        if (!env.snapshot) throw error;
        source = env.snapshot;
        offline = true;
      }
      status.checkedAt = env.now();
      if (!source.includes('==UserScript==') || !source.includes('__XIAOCHAO_STARTUP__')) throw new Error('本地服务未返回完整构建');
      // 启动失败后继续轮询新代码，但同一份失败构建不能反复拆装游戏钩子。
      if (source === attempted && injectionError) throw new Error(injectionError);
      const changed = source !== installed;
      if (installed && changed && settleMs > 0) {
        if (source !== candidate) {
          candidate = source;
          candidateAt = env.now();
          return;
        }
        if (env.now() - candidateAt < settleMs) return;
      }
      candidate = '';
      pending = changed ? source : '';
      if (!pending) {
        const startup = env.page.__XIAOCHAO_STARTUP__;
        if (startup?.state === 'failed') throw new Error(startup.error || '小抄启动失败');
        report('ready', '本地构建已生效');
        return;
      }
      const engineering = env.page.__XIAOCHAO_ENGINEERING__;
      // 新脚本会标明房间和大厅可以换。没这个标记时，仍只在座位记录离开牌局后换。
      const blocked = typeof engineering?.allowScriptReplace === 'function'
        ? engineering.allowScriptReplace() === false
        : engineering?.getSeatState?.()?.inGame === true;
      if (installed && blocked) {
        const reason = typeof engineering?.scriptReplaceBlockedReason === 'function'
          ? String(engineering.scriptReplaceBlockedReason() || '')
          : '';
        report('pending', reason
          ? `发现新构建，${reason}，恢复后自动生效`
          : '发现新构建，退出牌局后自动生效');
        return;
      }
      const token = ++sequence;
      const next = pending;
      attempted = next;
      injectionError = '';
      injecting = true;
      const script = env.inject(`window.__xcDevLoaderManaged = true;\n${next}\n;window.__xcDevLoaderApplied = ${token};`);
      if (script && typeof script.then === 'function') await script;
      const deadline = env.now() + 8000;
      while (env.page.__xcDevLoaderApplied !== token && env.now() < deadline) await env.wait();
      script?.remove?.();
      if (env.page.__xcDevLoaderApplied !== token) throw new Error('脚本未执行，当前页面可能阻止了注入');
      const startup = env.page.__XIAOCHAO_STARTUP__;
      if (startup?.state === 'failed') throw new Error(startup.error || '小抄启动失败');
      installed = next;
      pending = '';
      status.appliedAt = env.now();
      if (offline) report('offline', '本地服务不可用，已加载安装时的构建');
      else report('ready', '本地新构建已生效，无需刷新游戏');
    } catch (error) {
      const message = String(error?.message || error);
      if (injecting) injectionError = message;
      report('error', `热更新失败：${message}`);
    } finally { busy = false; }
  }
  env.registerMenu('检查小抄热更新', () => { void check(); });
  env.registerMenu('查看小抄热更新状态', () => env.alert(`加载器 ${env.version}：${status.message || status.state}`));
  env.every(() => { void check(); }, 5000);
  void check();
  return { check, status };
}

export function liveLoaderSource(snapshot = '', version = '') {
  return `(${startUserscriptDevLoader.toString()})({
page: unsafeWindow,
version: ${JSON.stringify(version)},
snapshot: ${JSON.stringify(snapshot)},
settleMs: 1500,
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
