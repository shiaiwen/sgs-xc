declare const __XIAOCHAO_DEV_RELOAD_URL__: string;

interface HotReloadOptions {
  readSource(): Promise<string>;
  isSafe(): boolean;
  /** 当前不能换脚本的原因；为空时按默认文案提示。 */
  blockedReason?(): string;
  execute(source: string): void;
  report(message: string): void;
  /** 新构建需要保持稳定这么久才替换，避免构建多次写入时频繁重载；0 表示不等待。 */
  settleMs?: number;
  now?: () => number;
}

/** 构建内容变化后暂存，到大厅再替换小抄，保留游戏页面和登录会话。 */
export function createDevHotReload(options: HotReloadOptions) {
  let previous: string | null = null;
  let pending: string | null = null;
  let candidate: string | null = null;
  let candidateAt = 0;
  const settleMs = options.settleMs ?? 0;
  const now = options.now ?? Date.now;
  let running = false;
  let disposed = false;
  return {
    async check(): Promise<void> {
      if (running || disposed) return;
      running = true;
      try {
        const source = await options.readSource();
        if (disposed) return;
        if (!source.includes('==UserScript==') || !source.includes('__XIAOCHAO_STARTUP__')) return;
        if (previous === null) previous = source;
        else if (source !== previous) {
          if (source !== candidate) {
            candidate = source;
            candidateAt = now();
            if (settleMs > 0) return;
          } else if (settleMs > 0 && now() - candidateAt < settleMs) return;
          previous = source;
          candidate = null;
          pending = source;
          const reason = options.blockedReason?.() || '';
          options.report(reason
            ? `发现新构建，${reason}，恢复后自动生效，无需刷新或重新登录`
            : '发现新构建，回到大厅后自动生效，无需刷新或重新登录');
        } else {
          candidate = null;
        }
        if (pending && options.isSafe()) {
          const next = pending;
          pending = null;
          options.execute(next);
          options.report('本地新构建已生效，游戏页面未刷新');
        }
      } catch {
        // 构建中或本机服务暂时停止时，继续保留当前运行代码。
      } finally {
        running = false;
      }
    },
    dispose(): void { disposed = true; pending = null; }
  };
}

export function installUserscriptDevHotReload(): void {
  const url = typeof __XIAOCHAO_DEV_RELOAD_URL__ === 'string' ? __XIAOCHAO_DEV_RELOAD_URL__ : '';
  if (!url) return;
  const bag = window as unknown as Record<string, unknown>;
  if (typeof bag.__xcDevHotReloadDispose === 'function') bag.__xcDevHotReloadDispose();
  if (bag.__xcDevLoaderManaged === true) return;
  const reload = createDevHotReload({
    async readSource() {
      const response = await fetch(`${url}?hot=${Date.now()}`, {
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(4000)
      });
      if (!response.ok) throw new Error('本地构建未就绪');
      return response.text();
    },
    isSafe() {
      const engineering = bag.__XIAOCHAO_ENGINEERING__ as {
        allowScriptReplace?: () => boolean;
        getSeatState?: () => { inGame?: boolean };
      } | undefined;
      // 新桥直接告诉能不能换。旧桥只把房间里的座位也报成在局里，那种情况不能再挡热更新。
      if (typeof engineering?.allowScriptReplace === 'function') return engineering.allowScriptReplace();
      return engineering?.getSeatState?.()?.inGame === false;
    },
    blockedReason() {
      const engineering = bag.__XIAOCHAO_ENGINEERING__ as {
        scriptReplaceBlockedReason?: () => string;
      } | undefined;
      return typeof engineering?.scriptReplaceBlockedReason === 'function'
        ? String(engineering.scriptReplaceBlockedReason() || '')
        : '';
    },
    execute(source) {
      // 先编译成功，再由 bootstrap 卸载上一轮的小抄生命周期；不重载游戏。
      const run = new Function(source);
      run();
    },
    report(message) { console.info('[小抄热更新]', message); },
    settleMs: 1500
  });
  const timer = window.setInterval(() => { void reload.check(); }, 5000);
  bag.__xcDevHotReloadDispose = () => { window.clearInterval(timer); reload.dispose(); };
  void reload.check();
}
