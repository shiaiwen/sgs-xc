/**
 * 右停靠时压缩游戏画布区域；解除停靠后恢复全宽。
 */

interface CanvasHostInlineSize {
  id: string;
  width: string;
  widthPriority: string;
  maxWidth: string;
  maxWidthPriority: string;
}

interface DockingSnapshot {
  padding: unknown;
  backgroundWidth: string;
  backgroundWidthPriority: string;
  /** 停靠前画布容器自己的行内宽。还画面时必须写回去，否则最小化后大厅仍停在让出侧栏的宽度。 */
  canvasHosts: CanvasHostInlineSize[];
  layaBrowser: object | undefined;
  layaClientWidthDescriptor: PropertyDescriptor | undefined;
  /** 原始 clientWidth getter，扣除侧栏时以它为基数。 */
  originalClientWidthGet: (() => number) | undefined;
}

/** 停靠时会被写成定宽的画布容器。游戏按这些节点的宽度排大厅，不能只改记录。 */
const DOCKED_CANVAS_HOST_IDS = ['layaContainer', 'laya_container', 'GameDiv'] as const;

let dockingSnapshot: DockingSnapshot | undefined;
let reservedPanelWidth = 0;
let lastNotifiedPanelWidth = -1;
let lastNotifiedGameWidth = -1;
let dockLayoutRetryTimer: ReturnType<typeof setInterval> | undefined;
let dockKeepaliveTimer: ReturnType<typeof setInterval> | undefined;
let bgDivObserver: MutationObserver | undefined;
let watchedBgDiv: HTMLElement | undefined;
let dockWindowListenersInstalled = false;
/** 正在把尺寸变化告诉游戏。这段时间里不再跟着重算，否则会自己套自己。 */
let notifyingResize = false;

/** 小抄主动派发 resize 期间为 true；面板 resize 监听应跳过，避免与 requestGameResize 互锁死循环。 */
export function isXiaochaoDockResizeNotify(): boolean {
  return notifyingResize;
}

/** 缩小游戏视口，并让 Laya 使用扣除侧栏后的宽度重新排版。宽度为 0 时把画面还回去。 */
export function reserveGameAreaForDockedPanel(panelWidth: number): void {
  const nextPanelWidth = Math.max(0, Math.round(panelWidth));
  // 折叠胶囊不占位。先还画面，避免只把记录改成 0、游戏仍留着上一次让出的宽度。
  if (nextPanelWidth <= 0) {
    restoreFullGameArea();
    return;
  }
  const panelWidthChanged = nextPanelWidth !== reservedPanelWidth;
  reservedPanelWidth = nextPanelWidth;
  const gameBackground = document.getElementById('bgDiv');

  if (!dockingSnapshot) {
    const layaBrowser = (window as any).Laya?.Browser as object | undefined;
    const descriptor = layaBrowser
      ? Object.getOwnPropertyDescriptor(layaBrowser, 'clientWidth')
      : undefined;
    const originalGet =
      descriptor && typeof descriptor.get === 'function' && descriptor.get !== getAvailableGameWidth
        ? (descriptor.get as () => number).bind(layaBrowser)
        : undefined;
    dockingSnapshot = {
      padding: (window as any).padding,
      backgroundWidth: gameBackground?.style.getPropertyValue('width') || '',
      backgroundWidthPriority: gameBackground?.style.getPropertyPriority('width') || '',
      canvasHosts: captureCanvasHostInlineSize(),
      layaBrowser,
      layaClientWidthDescriptor: descriptor,
      originalClientWidthGet: originalGet
    };
    installLayaClientWidthOverride(layaBrowser);
    installDockWindowListeners();
  } else {
    // 快照已在、但上次 Laya 未就绪或 override 未挂上时补装。
    ensureLayaClientWidthOverride();
  }

  applyDockedViewportLayout(panelWidthChanged || lastNotifiedGameWidth < 0);
  watchGameBackground(gameBackground);
  scheduleDockLayoutRetry();
  startDockKeepalive();
}

/** 脱离、折叠或卸载小抄时恢复 Laya 原始视口 getter、背景宽度和画布容器行内宽。 */
export function restoreFullGameArea(): void {
  teardownDockGuards();
  const snapshot = dockingSnapshot;
  const dockClassOn = document.documentElement.classList.contains('xiaochao-game-viewport--docked');
  // 没停靠过就不要动游戏自己的宽度。停靠标记还在但快照丢了时，仍要把定宽清掉。
  if (!snapshot && !dockClassOn) return;
  dockingSnapshot = undefined;
  reservedPanelWidth = 0;
  lastNotifiedPanelWidth = -1;
  lastNotifiedGameWidth = -1;

  // 先拆掉定宽，再还 clientWidth。游戏读容器宽度，行内宽度留着的话大厅仍会空出右侧。
  restoreCanvasHostInlineSize(snapshot?.canvasHosts ?? []);
  if (snapshot?.layaBrowser && snapshot.layaClientWidthDescriptor) {
    Object.defineProperty(
      snapshot.layaBrowser,
      'clientWidth',
      snapshot.layaClientWidthDescriptor
    );
  }
  if (snapshot) {
    (window as any).padding = snapshot.padding;
  } else if (typeof (window as any).padding === 'number') {
    (window as any).padding = 0;
  }
  const gameBackground = document.getElementById('bgDiv');
  if (snapshot?.backgroundWidth) {
    gameBackground?.style.setProperty(
      'width',
      snapshot.backgroundWidth,
      snapshot.backgroundWidthPriority
    );
  } else {
    gameBackground?.style.removeProperty('width');
  }
  document.documentElement.classList.remove('xiaochao-game-viewport--docked');
  document.documentElement.style.removeProperty('--sgs-center-x');
  document.documentElement.style.removeProperty('--xc-docked-panel-width');
  document.documentElement.style.removeProperty('--xc-game-viewport-width');
  requestGameResize();
}

function applyDockedViewportLayout(forceResize = false): void {
  if (reservedPanelWidth <= 0) return;
  ensureLayaClientWidthOverride();
  (window as any).padding = reservedPanelWidth;
  const gameBackground = document.getElementById('bgDiv') ?? watchedBgDiv;
  const gameWidth = getAvailableGameWidth();
  document.documentElement.style.setProperty('--xc-docked-panel-width', `${reservedPanelWidth}px`);
  document.documentElement.style.setProperty('--xc-game-viewport-width', `${gameWidth}px`);
  if (gameBackground) {
    enforceBgDivWidth(gameBackground);
    watchGameBackground(gameBackground);
  }
  // 同步裁切常见 Laya 画布容器，避免只缩 bgDiv、canvas 仍全宽叠在侧栏下。
  enforceGameCanvasHostWidth(gameWidth);
  document.documentElement.style.setProperty('--sgs-center-x', `${gameWidth / 2}px`);
  document.documentElement.classList.add('xiaochao-game-viewport--docked');
  // Only notify the game when the docked viewport size actually changed.
  // Periodic force-resize was spamming GAME_ADAPTATION → HideUserOptMenu (seat menu).
  const sizeChanged =
    forceResize
    || lastNotifiedPanelWidth !== reservedPanelWidth
    || lastNotifiedGameWidth !== gameWidth;
  lastNotifiedPanelWidth = reservedPanelWidth;
  lastNotifiedGameWidth = gameWidth;
  if (sizeChanged) {
    requestGameResize();
  }
}

/** 登录/大厅阶段 bgDiv、Laya 常晚于面板；先密集补同步，再交给 keepalive。 */
function scheduleDockLayoutRetry(): void {
  stopDockLayoutRetry();
  let attempts = 0;
  dockLayoutRetryTimer = setInterval(() => {
    if (reservedPanelWidth <= 0) {
      stopDockLayoutRetry();
      return;
    }
    attempts += 1;
    // 前几次强制通知：拖贴右后布局变量刚写入时，需让 UpdateGameSize 吃到新的 clientWidth。
    applyDockedViewportLayout(attempts <= 5);
    if (attempts >= 90) stopDockLayoutRetry();
  }, 400);
}

function startDockKeepalive(): void {
  if (dockKeepaliveTimer !== undefined) return;
  dockKeepaliveTimer = setInterval(() => {
    if (reservedPanelWidth <= 0) {
      stopDockKeepalive();
      return;
    }
    applyDockedViewportLayout(false);
  }, 2000);
}

function stopDockLayoutRetry(): void {
  if (dockLayoutRetryTimer !== undefined) {
    clearInterval(dockLayoutRetryTimer);
    dockLayoutRetryTimer = undefined;
  }
}

function stopDockKeepalive(): void {
  if (dockKeepaliveTimer !== undefined) {
    clearInterval(dockKeepaliveTimer);
    dockKeepaliveTimer = undefined;
  }
}

function teardownDockGuards(): void {
  stopDockLayoutRetry();
  stopDockKeepalive();
  disconnectBgDivObserver();
  removeDockWindowListeners();
}

function installDockWindowListeners(): void {
  if (dockWindowListenersInstalled) return;
  dockWindowListenersInstalled = true;
  window.addEventListener('resize', onDockWindowSync);
  window.addEventListener('focus', onDockWindowSync);
  document.addEventListener('visibilitychange', onDockWindowSync);
}

function removeDockWindowListeners(): void {
  if (!dockWindowListenersInstalled) return;
  dockWindowListenersInstalled = false;
  window.removeEventListener('resize', onDockWindowSync);
  window.removeEventListener('focus', onDockWindowSync);
  document.removeEventListener('visibilitychange', onDockWindowSync);
}

function onDockWindowSync(): void {
  if (notifyingResize || reservedPanelWidth <= 0) return;
  // Do not force: focus/visibility often fire with unchanged size and would
  // spam GAME_ADAPTATION. Real window resize still changes gameWidth.
  applyDockedViewportLayout(false);
}

function watchGameBackground(gameBackground: HTMLElement | null | undefined): void {
  if (!gameBackground || watchedBgDiv === gameBackground) return;
  disconnectBgDivObserver();
  watchedBgDiv = gameBackground;
  bgDivObserver = new MutationObserver(() => {
    if (reservedPanelWidth <= 0) return;
    enforceBgDivWidth(gameBackground);
  });
  bgDivObserver.observe(gameBackground, {
    attributes: true,
    attributeFilter: ['style', 'class']
  });
}

function disconnectBgDivObserver(): void {
  bgDivObserver?.disconnect();
  bgDivObserver = undefined;
  watchedBgDiv = undefined;
}

function enforceBgDivWidth(gameBackground: HTMLElement): void {
  const expected = `${getAvailableGameWidth()}px`;
  const current = gameBackground.style.getPropertyValue('width').trim();
  if (current === expected) return;
  gameBackground.style.setProperty('width', expected, 'important');
}

/** 记下停靠前各画布容器的行内宽，后面还画面时按这份写回。 */
function captureCanvasHostInlineSize(): CanvasHostInlineSize[] {
  return DOCKED_CANVAS_HOST_IDS.map((id) => {
    const el = document.getElementById(id);
    return {
      id,
      width: el?.style.getPropertyValue('width') || '',
      widthPriority: el?.style.getPropertyPriority('width') || '',
      maxWidth: el?.style.getPropertyValue('max-width') || '',
      maxWidthPriority: el?.style.getPropertyPriority('max-width') || ''
    };
  });
}

/** 把画布容器行内宽还成停靠前的值。停靠后才出现的容器没有旧值，直接清掉我们写上的定宽。 */
function restoreCanvasHostInlineSize(hosts: CanvasHostInlineSize[]): void {
  const recorded = new Map(hosts.map((host) => [host.id, host]));
  for (const id of DOCKED_CANVAS_HOST_IDS) {
    const el = document.getElementById(id);
    if (!el) continue;
    const previous = recorded.get(id);
    restoreInlineSize(el, 'width', previous?.width || '', previous?.widthPriority || '');
    restoreInlineSize(el, 'max-width', previous?.maxWidth || '', previous?.maxWidthPriority || '');
  }
}

/** 有旧值就写回，没有就去掉属性，避免 important 定宽继续占住右侧。 */
function restoreInlineSize(
  el: HTMLElement,
  property: 'width' | 'max-width',
  value: string,
  priority: string
): void {
  if (value) el.style.setProperty(property, value, priority);
  else el.style.removeProperty(property);
}

function enforceGameCanvasHostWidth(gameWidth: number): void {
  const expected = `${gameWidth}px`;
  // 只收 DOM 容器；canvas 宽高交给 Laya.stage.setScreenSize（由 clientWidth override + resize 驱动）。
  for (const id of DOCKED_CANVAS_HOST_IDS) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (el.style.getPropertyValue('width').trim() !== expected) {
      el.style.setProperty('width', expected, 'important');
      el.style.setProperty('max-width', expected, 'important');
    }
  }
}

function ensureLayaClientWidthOverride(): void {
  if (!dockingSnapshot) return;
  const layaBrowser = (window as any).Laya?.Browser as object | undefined;
  if (!layaBrowser) return;

  const current = Object.getOwnPropertyDescriptor(layaBrowser, 'clientWidth');
  if (current?.get === getAvailableGameWidth) {
    dockingSnapshot.layaBrowser = layaBrowser;
    return;
  }

  // Laya 晚于首次停靠出现，或先前 install 失败：重新抓原始 getter 并挂上。
  if (!dockingSnapshot.layaClientWidthDescriptor || dockingSnapshot.layaBrowser !== layaBrowser) {
    dockingSnapshot.layaBrowser = layaBrowser;
    dockingSnapshot.layaClientWidthDescriptor = current;
    dockingSnapshot.originalClientWidthGet =
      current && typeof current.get === 'function' && current.get !== getAvailableGameWidth
        ? (current.get as () => number).bind(layaBrowser)
        : dockingSnapshot.originalClientWidthGet;
  }
  installLayaClientWidthOverride(layaBrowser);
}

let resolvingAvailableGameWidth = false;

function getAvailableGameWidth(): number {
  const fallbackBase = document.documentElement.clientWidth || window.innerWidth || 0;
  if (resolvingAvailableGameWidth) {
    return Math.max(320, fallbackBase - reservedPanelWidth);
  }
  resolvingAvailableGameWidth = true;
  try {
    const original = dockingSnapshot?.originalClientWidthGet;
    let base = 0;
    if (original && original !== getAvailableGameWidth) {
      try {
        base = Number(original()) || 0;
      } catch {
        base = 0;
      }
    }
    if (!(base > 0)) base = fallbackBase;
    return Math.max(320, base - reservedPanelWidth);
  } finally {
    resolvingAvailableGameWidth = false;
  }
}

function installLayaClientWidthOverride(layaBrowser: object | undefined): void {
  if (!layaBrowser) return;
  const descriptor = Object.getOwnPropertyDescriptor(layaBrowser, 'clientWidth');
  if (!descriptor?.configurable) return;
  // 已是我们的 getter 则跳过。
  if (descriptor.get === getAvailableGameWidth) return;
  // 无 getter 时（偶发成 value）也尽量覆盖成 getter。
  Object.defineProperty(layaBrowser, 'clientWidth', {
    configurable: true,
    enumerable: descriptor.enumerable,
    get: getAvailableGameWidth
  });
}

function requestGameResize(): void {
  if (notifyingResize) return;
  notifyingResize = true;
  try {
    window.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('SGSresize'));
    const Laya = (window as any).Laya;
    const stage = Laya?.stage;
    if (stage && typeof stage.event === 'function') {
      const type = Laya?.Event?.RESIZE || 'resize';
      try {
        stage.event(type);
      } catch {
        // 舞台未就绪时忽略。
      }
    }
    // 直调游戏适配入口（若已暴露），比只派 DOM resize 更稳。
    try {
      const njt = (window as any).Njt?.I?.();
      if (njt && typeof njt.ScreenSizeChange === 'function') {
        njt.ScreenSizeChange(false);
      }
    } catch {
      // 压缩名/未加载时忽略。
    }
  } finally {
    notifyingResize = false;
  }
}
