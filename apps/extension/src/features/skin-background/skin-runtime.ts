/**
 * 皮肤运行时工具：查找皮肤资源与应用状态。
 */

import { readBrowserSetting, removeBrowserSetting, writeBrowserSetting } from '../../adapters/browser-settings.ts';
import type { LayaObjectLocator, LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import { locateSceneManager } from '../seat-display/game-scene-locator.ts';
import { PANEL_MOUNT_ENGINE_READY_FALLBACK_MS } from '../../const/panel-startup.ts';
import {
  WALLPAPER_FAVORITES_ATTACH_EXCLUDED_MENU_NAMES,
  WALLPAPER_FAVORITES_ATTACH_MAX_TAB_COUNT
} from '../../const/wallpaper-favorites-tab-layout.ts';
import {
  WALLPAPER_MENU_STAGE_SEARCH_DEPTH,
  WALLPAPER_MENU_TREE_SEARCH_DEPTH,
  WALLPAPER_TOP_MENU_OPEN_METHODS,
  WALLPAPER_TOP_MENU_SEARCH_DEPTH,
  WALLPAPER_TOP_MENU_SKIN_BUTTON_KEY
} from '../../const/wallpaper-menu.ts';
import type { MethodPatcher } from '../../runtime/method-patch.ts';
import { measureXiaochao } from '../../runtime/perf-monitor.ts';
import { resolveGameAccountId } from '../../runtime/game-account-session.ts';
import { ACCOUNT_STORAGE_KEY_MAX_LENGTH } from '../../const/account-storage.ts';
import { GENERAL_SKIN_QUERY_BY_PLAYER, GENERAL_SKIN_QUERY_BY_SEAT } from '../../const/general-skin-protocol.ts';

export type UnknownRecord = Record<string, unknown>;

/** 把未知值收成对象，不是对象时返回空。 */
export function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
    ? value as UnknownRecord
    : null;
}

/** 安全调用对象上的方法。 */
export function callMethod(target: unknown, name: string, ...args: unknown[]): unknown {
  const record = asRecord(target);
  const method = record?.[name];
  return typeof method === 'function' ? method.apply(record, args) : undefined;
}

/** 读取对象原型。 */
export function prototypeOf(target: unknown): UnknownRecord | null {
  const record = asRecord(target);
  // null 就是原型链终点，不能用 constructor.prototype 兜底：
  // Object.prototype.constructor.prototype 仍是它自己，会让向上查找永不结束。
  return asRecord(record ? Object.getPrototypeOf(record) : null);
}

const TRACE_LIMIT = 300;
const SKIN_TRACE_DIAG_INIT = '__XIAOCHAO_SKIN_TRACE_DIAG_INIT__';

function pushSkinTraceEntryDirect(
  host: Record<string, unknown>,
  bufferKey: '__XIAOCHAO_SKIN_TRACE__' | '__XIAOCHAO_SKIN_TRACE_RECENT__',
  entry: { time: number; kind: string; detail: Record<string, unknown> },
  maxLength: number
): void {
  const buffer = Array.isArray(host[bufferKey]) ? host[bufferKey] as typeof entry[] : [];
  host[bufferKey] = buffer;
  buffer.push(entry);
  if (buffer.length > maxLength) buffer.splice(0, buffer.length - maxLength);
}

/** 控制台诊断用：微端会抽走 __XIAOCHAO_SKIN_TRACE__，RECENT 与 STARTUP 副本保留最近记录。 */
export function ensureSkinTraceDiagnostics(host?: Record<string, unknown>): void {
  const roots: Record<string, unknown>[] = [];
  if (typeof window !== 'undefined') roots.push(window as Record<string, unknown>);
  if (typeof globalThis !== 'undefined') {
    const globalRecord = globalThis as Record<string, unknown>;
    if (!roots.includes(globalRecord)) roots.push(globalRecord);
  }
  if (host && !roots.includes(host)) roots.push(host);
  for (const root of roots) {
    if (!Array.isArray(root.__XIAOCHAO_SKIN_TRACE__)) root.__XIAOCHAO_SKIN_TRACE__ = [];
    if (!Array.isArray(root.__XIAOCHAO_SKIN_TRACE_RECENT__)) root.__XIAOCHAO_SKIN_TRACE_RECENT__ = [];
    const startup = root.__XIAOCHAO_STARTUP__;
    if (startup && typeof startup === 'object') {
      const panel = startup as Record<string, unknown>;
      if (!Array.isArray(panel.favoritesTrace)) panel.favoritesTrace = [];
      if (!Array.isArray(panel.wallpaperTrace)) panel.wallpaperTrace = [];
      if (!Array.isArray(panel.skinDetailTrace)) panel.skinDetailTrace = [];
    }
    if (root[SKIN_TRACE_DIAG_INIT]) continue;
    root[SKIN_TRACE_DIAG_INIT] = true;
    const bootEntry = {
      time: Date.now(),
      kind: 'skin-trace-diagnostics-ready',
      detail: { note: '若仍为空，说明控制台不在游戏页 window 上' }
    };
    pushSkinTraceEntryDirect(root, '__XIAOCHAO_SKIN_TRACE__', bootEntry, TRACE_LIMIT);
    pushSkinTraceEntryDirect(root, '__XIAOCHAO_SKIN_TRACE_RECENT__', bootEntry, 50);
  }
}

/** 挂到 __XIAOCHAO_ENGINEERING__.dumpSkinTrace，避免控制台选错 iframe 时误判。 */
export function installSkinTraceConsoleBridge(globalObject: Record<string, unknown>): void {
  ensureSkinTraceDiagnostics(globalObject);
  const bridge = (globalObject.__XIAOCHAO_ENGINEERING__ as Record<string, unknown> | undefined) ?? {};
  globalObject.__XIAOCHAO_ENGINEERING__ = bridge;
  bridge.dumpSkinTrace = () => {
    ensureSkinTraceDiagnostics(globalObject);
    const startup = globalObject.__XIAOCHAO_STARTUP__ as Record<string, unknown> | undefined;
    return {
      recent: [...(globalObject.__XIAOCHAO_SKIN_TRACE_RECENT__ as unknown[] | undefined ?? [])],
      favorites: [...(startup?.favoritesTrace as unknown[] | undefined ?? [])],
      wallpaper: [...(startup?.wallpaperTrace as unknown[] | undefined ?? [])],
      startupState: startup?.state,
      wallpaperController: startup?.wallpaperController,
      skinPaperEnabled: startup?.skinPaperEnabled,
      logFile: 'apps/extension/.dev-data/skin-trace.log'
    };
  };
}

function pushSkinTraceEntry(
  host: { __XIAOCHAO_SKIN_TRACE__?: unknown[] },
  entry: { time: number; kind: string; detail: Record<string, unknown> }
): void {
  const buffer = Array.isArray(host.__XIAOCHAO_SKIN_TRACE__) ? host.__XIAOCHAO_SKIN_TRACE__ : [];
  host.__XIAOCHAO_SKIN_TRACE__ = buffer;
  buffer.push(entry);
  if (buffer.length > TRACE_LIMIT) buffer.splice(0, buffer.length - TRACE_LIMIT);
}

/** 实机诊断：记录到页面全局缓冲，开发版主进程定时取走写入 .dev-data/skin-trace.log。 */
export function skinTrace(kind: string, detail: Record<string, unknown> = {}): void {
  ensureSkinTraceDiagnostics();
  const entry = { time: Date.now(), kind, detail };
  const roots: unknown[] = [];
  if (typeof window !== 'undefined') roots.push(window);
  if (typeof globalThis !== 'undefined' && !roots.includes(globalThis)) roots.push(globalThis);
  for (const root of roots) {
    try {
      pushSkinTraceEntry(root as { __XIAOCHAO_SKIN_TRACE__?: unknown[] }, entry);
      const recentHost = root as { __XIAOCHAO_SKIN_TRACE_RECENT__?: typeof entry[] };
      const recentBuffer = Array.isArray(recentHost.__XIAOCHAO_SKIN_TRACE_RECENT__)
        ? recentHost.__XIAOCHAO_SKIN_TRACE_RECENT__
        : [];
      recentBuffer.push(entry);
      if (recentBuffer.length > 50) recentBuffer.splice(0, recentBuffer.length - 50);
      recentHost.__XIAOCHAO_SKIN_TRACE_RECENT__ = recentBuffer;
    } catch {
      // 诊断失败不影响功能。
    }
  }
  const mirrorToStartup = kind.includes('wallpaper') || kind.includes('skin-detail') || kind.includes('favorites');
  if (!mirrorToStartup) return;
  try {
    const startupHost = (typeof window !== 'undefined' ? window : globalThis) as {
      __XIAOCHAO_STARTUP__?: Record<string, unknown>;
    };
    const startup = startupHost.__XIAOCHAO_STARTUP__;
    if (!startup) return;
    if (kind.includes('skin-detail')) {
      const skinDetailTrace = Array.isArray(startup.skinDetailTrace)
        ? startup.skinDetailTrace as typeof entry[]
        : [];
      startup.skinDetailTrace = skinDetailTrace;
      skinDetailTrace.push(entry);
      if (skinDetailTrace.length > TRACE_LIMIT) skinDetailTrace.splice(0, skinDetailTrace.length - TRACE_LIMIT);
    }
    if (kind.includes('wallpaper')) {
      const wallpaperTrace = Array.isArray(startup.wallpaperTrace)
        ? startup.wallpaperTrace as typeof entry[]
        : [];
      startup.wallpaperTrace = wallpaperTrace;
      wallpaperTrace.push(entry);
      if (wallpaperTrace.length > TRACE_LIMIT) wallpaperTrace.splice(0, wallpaperTrace.length - TRACE_LIMIT);
    }
    if (kind.includes('favorites')) {
      const favoritesTrace = Array.isArray(startup.favoritesTrace)
        ? startup.favoritesTrace as typeof entry[]
        : [];
      startup.favoritesTrace = favoritesTrace;
      favoritesTrace.push(entry);
      if (favoritesTrace.length > TRACE_LIMIT) favoritesTrace.splice(0, favoritesTrace.length - TRACE_LIMIT);
    }
  } catch {
    // 诊断失败不影响功能。
  }
}

/** 从存储里读 JSON，失败时返回空。 */
export function readJson<T>(storage: Pick<Storage, 'getItem'> | undefined, key: string, fallback: T): T {
  try {
    const raw = readBrowserSetting(key) ?? storage?.getItem(key);
    return raw ? JSON.parse(raw) as T : fallback;
  } catch {
    return fallback;
  }
}

/** 把数据写成 JSON，同时写入本机配置，避免更新后丢失。 */
export function writeJson(storage: Pick<Storage, 'setItem'> | undefined, key: string, value: unknown): void {
  const raw = JSON.stringify(value);
  writeBrowserSetting(key, raw);
  try {
    storage?.setItem(key, raw);
  } catch {
    // 页面存储不可用时，本机配置里仍有一份。
  }
}

/** 从本机配置和页面存储里删掉同一条。 */
export function removeStored(storage: Pick<Storage, 'removeItem'> | undefined, key: string): void {
  removeBrowserSetting(key);
  try {
    storage?.removeItem(key);
  } catch {
    // 页面存储不可用时忽略。
  }
}

/**
 * 当前游戏账号编号，读不到时返回空。
 * 按账号分开的存储只认这个编号。最后登录名在多开或切号时会指向别的账号，不能拿来分账号。
 */
export function currentGameAccountId(): string {
  try {
    return resolveGameAccountId(globalThis as LayaRuntimeWindow);
  } catch {
    return '';
  }
}

/** 按账号区分的本地存储前缀。还没读到账号时用 default，这一份只在登录前用，不属于任何账号。 */
export function accountStorageKey(_storage?: unknown): string {
  return currentGameAccountId() || 'default';
}

/** 存储键里的账号部分：去掉存储后端不认的字符并限长。 */
export function safeAccountKeyPart(account: string): string {
  return account.replace(/[^\w.@+-]/g, '_').slice(0, ACCOUNT_STORAGE_KEY_MAX_LENGTH);
}

/** 配置项按当前游戏账号分开存。账号还没有时用 default。 */
export function accountScopedStorageKey(base: string, _storage?: unknown): string {
  return storageKeyForAccount(base, accountStorageKey());
}

/** 指定账号的存储键。请求回来时账号可能已经换了，写回要用发请求时的那个账号。 */
export function storageKeyForAccount(base: string, account: string): string {
  return `${base}::${safeAccountKeyPart(account) || 'default'}`;
}

/** 游戏账号还没取到时返回空。身份锁定和明牌不能落到 default。 */
export function loggedInAccountStorageKey(base: string, _storage?: unknown): string | null {
  const safe = safeAccountKeyPart(currentGameAccountId());
  if (!safe) return null;
  return `${base}::${safe}`;
}

/** 定时任务作用域：控制器销毁后所有回调自动失效。 */
export interface TaskScope {
  readonly disposed: boolean;
  /** 卡顿记录里这个功能的名字；为空时不计时。 */
  readonly label: string;
  later(callback: () => void, delay: number): void;
  poll<T>(probe: () => T | null | undefined | false, retries: number, interval: number): Promise<T | null>;
  dispose(): void;
}

/** 名字不为空时计入卡顿记录。 */
function runMeasured(label: string, run: () => void): void {
  if (label) measureXiaochao(label, run);
  else run();
}

/** 创建可取消的延时任务范围。传了名字时，回调计入卡顿记录。 */
export function createTaskScope(label = ''): TaskScope {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let disposed = false;

  function later(callback: () => void, delay: number): void {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!disposed) runMeasured(label, callback);
    }, delay);
    timers.add(timer);
  }

  return {
    get disposed() {
      return disposed;
    },
    label,
    later,
    poll(probe, retries, interval) {
      return new Promise((resolve) => {
        const attempt = (remaining: number) => {
          if (disposed) return resolve(null);
          let value = null as ReturnType<typeof probe>;
          try {
            value = probe();
          } catch {
            value = null;
          }
          if (value) return resolve(value);
          if (remaining <= 0) return resolve(null);
          later(() => attempt(remaining - 1), interval);
        };
        attempt(retries);
      });
    },
    dispose() {
      disposed = true;
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    }
  };
}

type WindowShowListener = (windowName: string, args: unknown[]) => void;

/** 同一个 patcher 对打开窗口的方法只能包一次，后挂的监听都由先包上的那层转发。 */
const windowShowListeners = new WeakMap<MethodPatcher, WindowShowListener[]>();

type SceneSwitchRequestListener = (sceneName: string) => void;

type SceneSwitchCompleteListener = {
  onSwitch: () => void;
  onBeforeSwitch?: () => void;
  onAfterSwitch?: () => void;
  sceneReady: () => boolean;
};

const sceneSwitchRequestListeners = new WeakMap<MethodPatcher, SceneSwitchRequestListener[]>();
const sceneSwitchCompleteListeners = new WeakMap<MethodPatcher, SceneSwitchCompleteListener[]>();

type SkinBackgroundHookContext = {
  locator: LayaObjectLocator;
  globalObject: LayaRuntimeWindow;
  tasks: TaskScope;
};

const skinBackgroundHookContext = new WeakMap<MethodPatcher, SkinBackgroundHookContext>();

function rememberSkinBackgroundHookContext(
  patcher: MethodPatcher,
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
  tasks: TaskScope
): void {
  if (!skinBackgroundHookContext.has(patcher)) {
    skinBackgroundHookContext.set(patcher, { locator, globalObject, tasks });
  }
}

function createShowWindowHook(forwardTo: WindowShowListener[]) {
  return (original: (...hookArgs: unknown[]) => unknown) => function (
    this: unknown,
    windowName: unknown,
    ...rest: unknown[]
  ) {
    const result = original.call(this, windowName, ...rest);
    if (typeof windowName !== 'string') return result;
    for (const listener of forwardTo) {
      try {
        listener(windowName, rest);
      } catch (error) {
        console.warn('[皮肤与背景] 窗口打开处理失败:', windowName, error);
      }
    }
    return result;
  };
}

function hookShowWindowOnTarget(
  patcher: MethodPatcher,
  target: UnknownRecord | null,
  forwardTo: WindowShowListener[],
  locator: LayaObjectLocator
): boolean {
  if (!target) return false;
  const methodNames = locator.listShowWindowMethodNames(target);
  if (!methodNames.length) return false;
  const hook = createShowWindowHook(forwardTo);
  let hooked = false;
  for (const methodName of methodNames) {
    if (patcher.isWrapped(target, methodName)) {
      hooked = true;
      continue;
    }
    if (patcher.wrap(target, methodName, hook)) hooked = true;
  }
  return hooked;
}

/** 场景管理器或分发器晚就绪时，在场景切换后再试挂 ShowWindow。 */
export function tryInstallShowWindowHook(
  locator: LayaObjectLocator,
  patcher: MethodPatcher,
  globalObject: LayaRuntimeWindow
): boolean {
  const forwardTo = windowShowListeners.get(patcher);
  if (!forwardTo?.length) return false;
  const dispatcher = locator.dispatcher();
  const hookedDispatcher = hookShowWindowOnTarget(patcher, dispatcher, forwardTo, locator);
  const hookedProto = hookShowWindowOnTarget(
    patcher,
    asRecord(Object.getPrototypeOf(dispatcher ?? {})),
    forwardTo,
    locator
  );
  if (hookedDispatcher || hookedProto) return true;
  void globalObject;
  return false;
}

function tryInstallSceneSwitchRequestHook(patcher: MethodPatcher, globalObject: LayaRuntimeWindow, tasks: TaskScope): boolean {
  const sceneManager = asRecord(locateSceneManager(globalObject));
  if (!sceneManager || typeof sceneManager.SwitchScene !== 'function') return false;
  if (patcher.isWrapped(sceneManager, 'SwitchScene')) return true;
  const listeners = () => sceneSwitchRequestListeners.get(patcher) ?? [];
  patcher.wrap(sceneManager, 'SwitchScene', (original) => function (this: unknown, ...args: unknown[]) {
    try {
      const [target, , recreate] = args;
      const sceneName = typeof target === 'string' ? target.trim() : '';
      if (sceneName && !switchIgnoredByGame(sceneManager, sceneName, recreate)) {
        for (const onRequest of listeners()) {
          runMeasured(tasks.label, () => onRequest(sceneName));
        }
      }
    } catch (error) {
      console.warn('[皮肤与背景] 场景切换开始处理失败:', error);
    }
    return original.apply(this, args);
  });
  return true;
}

function tryInstallSceneSwitchCompleteHook(patcher: MethodPatcher, globalObject: LayaRuntimeWindow, tasks: TaskScope): boolean {
  const sceneManager = asRecord(locateSceneManager(globalObject));
  if (!sceneManager || typeof sceneManager.executeSwitchScene !== 'function') return false;
  if (patcher.isWrapped(sceneManager, 'executeSwitchScene')) return true;
  const listeners = () => sceneSwitchCompleteListeners.get(patcher) ?? [];
  patcher.wrap(sceneManager, 'executeSwitchScene', (original) => function (this: unknown, ...args: unknown[]) {
    try {
      for (const entry of listeners()) {
        if (entry.sceneReady()) runMeasured(tasks.label, () => entry.onBeforeSwitch?.());
      }
    } catch (error) {
      console.warn('[皮肤与背景] 场景切换前处理失败:', error);
    }
    const result = original.apply(this, args);
    // 背景交接必须赶在本帧绘制之前，延到 setTimeout(0) 会露出官方底图一帧。
    for (const entry of listeners()) {
      try {
        if (entry.sceneReady()) runMeasured(tasks.label, () => entry.onAfterSwitch?.());
      } catch (error) {
        console.warn('[皮肤与背景] 场景背景交接失败:', error);
      }
    }
    tasks.later(() => {
      const ctx = skinBackgroundHookContext.get(patcher);
      for (const entry of listeners()) {
        try {
          if (entry.sceneReady()) entry.onSwitch();
        } catch (error) {
          console.warn('[皮肤与背景] 场景切换后处理失败:', error);
        }
      }
      if (ctx) retrySkinBackgroundEventHooks(ctx.locator, patcher, ctx.tasks, ctx.globalObject);
    }, 0);
    return result;
  });
  return true;
}

/** 场景切换或同步时重试挂 ShowWindow / SceneManager 钩子。 */
export function retrySkinBackgroundEventHooks(
  locator: LayaObjectLocator,
  patcher: MethodPatcher,
  tasks: TaskScope,
  globalObject: LayaRuntimeWindow,
  sceneReady: () => boolean = () => isBackgroundUiScene(locator, globalObject)
): void {
  rememberSkinBackgroundHookContext(patcher, locator, globalObject, tasks);
  tryInstallSceneSwitchRequestHook(patcher, globalObject, tasks);
  tryInstallSceneSwitchCompleteHook(patcher, globalObject, tasks);
  if (sceneReady()) tryInstallShowWindowHook(locator, patcher, globalObject);
}

/** 游戏打开指定窗口后回调（包装 GameEventDispatcher.ShowWindow）。 */
export function watchWindowShow(
  locator: LayaObjectLocator,
  patcher: MethodPatcher,
  tasks: TaskScope,
  windowNames: readonly string[],
  onShow: (windowName: string, args: unknown[]) => void,
  globalObject: LayaRuntimeWindow = window as LayaRuntimeWindow,
  sceneReady: () => boolean = () => isBackgroundUiScene(locator, globalObject)
): void {
  const followUpDelaysMs = [0, 200, 600];
  let listeners = windowShowListeners.get(patcher);
  if (!listeners) {
    listeners = [];
    windowShowListeners.set(patcher, listeners);
  }
  const forwardTo = listeners;
  forwardTo.push((windowName, args) => {
    if (!windowNames.includes(windowName) || !sceneReady()) return;
    for (const delay of followUpDelaysMs) {
      tasks.later(() => {
        try {
          onShow(windowName, args);
        } catch (error) {
          console.warn('[皮肤与背景] 窗口处理失败:', windowName, error);
        }
      }, delay);
    }
  });
  rememberSkinBackgroundHookContext(patcher, locator, globalObject, tasks);
  tryInstallShowWindowHook(locator, patcher, globalObject);
}

/** 大厅子控件已创建且未被隐藏。 */
export function isHallUiNodeReady(node: unknown): boolean {
  const record = asRecord(node);
  if (!record) return false;
  return record.visible !== false;
}

function hallSceneName(scene: UnknownRecord | null): string {
  return String(scene?.SceneName ?? scene?.sceneName ?? '');
}

const HALL_SCENE_NAME_PATTERN = /Hall|Lobby|MainCity/i;
const BLOCKED_LOBBY_PROBE_SCENE_PATTERN = /Login|Splash|Loading/i;

const HALL_BOTTOM_BAR_KEYS = [
  'bottomBar',
  'bottomMenu',
  'hallBottomBar',
  'mainBottom',
  'navBar',
  'tabBar',
  'menuBar'
] as const;

function isBlockedLobbyProbeScene(scene: UnknownRecord | null): boolean {
  return BLOCKED_LOBBY_PROBE_SCENE_PATTERN.test(hallSceneName(scene));
}

function isHallLikeSceneRecord(scene: UnknownRecord | null): boolean {
  if (!scene || isBlockedLobbyProbeScene(scene)) return false;
  const name = hallSceneName(scene);
  if (name === 'HallScene' || HALL_SCENE_NAME_PATTERN.test(name)) return true;
  if (scene.roomListView != null) return true;
  for (const key of HALL_BOTTOM_BAR_KEYS) {
    if (scene[key] != null) return true;
  }
  return false;
}

/** 活动大厅场景：SceneManager 未登记时从 SceneLayer 向下找 roomListView。 */
export function resolveHallScene(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow = globalThis as LayaRuntimeWindow
): UnknownRecord | null {
  const sceneManager = asRecord(locateSceneManager(globalObject));
  const managed = asRecord(locator.scene());
  if (managed && isHallLikeSceneRecord(managed)) return managed;

  const managerScene = asRecord(sceneManager?.CurrentScene);
  if (managerScene && isHallLikeSceneRecord(managerScene)) {
    return managerScene;
  }
  if (
    managerScene
    && !sceneManager?.IsGameScene
    && !isBlockedLobbyProbeScene(managerScene)
    && isHallUiNodeReady(managerScene)
  ) {
    return managerScene;
  }

  const stageChildren = asRecord(asRecord(globalObject.Laya?.stage)?._children);
  if (!Array.isArray(stageChildren)) return managed ?? managerScene;
  const sceneLayer = stageChildren
    .map((child) => asRecord(child))
    .find((child) => Number(child?.layerOrder) === 2);
  const roots = asRecord(sceneLayer)?._children;
  if (!Array.isArray(roots)) return managed ?? managerScene;
  const pending: Array<{ node: UnknownRecord; depth: number }> = roots
    .map((node) => ({ node: asRecord(node), depth: 0 }))
    .filter((entry): entry is { node: UnknownRecord; depth: number } => Boolean(entry.node));
  while (pending.length) {
    const entry = pending.shift();
    if (!entry) continue;
    const { node, depth } = entry;
    if (isHallLikeSceneRecord(node)) return node;
    if (depth >= 2 || !Array.isArray(node._children)) continue;
    for (const child of node._children) {
      const record = asRecord(child);
      if (record) pending.push({ node: record, depth: depth + 1 });
    }
  }
  return managed ?? managerScene;
}

function hasWallPaperMenuHostMethod(node: UnknownRecord): boolean {
  const proto = prototypeOf(node);
  for (const methodName of WALLPAPER_TOP_MENU_OPEN_METHODS) {
    if (typeof node[methodName] === 'function' || typeof proto?.[methodName] === 'function') {
      return true;
    }
  }
  return Boolean(asRecord(node.wallPaperUI));
}

/** 在场景或舞台子树里找带 onClickSkin / skinBtn 的顶栏宿主。 */
export function findWallPaperOpenHostInTree(
  root: unknown,
  maxDepth = WALLPAPER_TOP_MENU_SEARCH_DEPTH
): UnknownRecord | null {
  const pending: Array<{ node: UnknownRecord; depth: number }> = [];
  const push = (value: unknown, depth: number) => {
    const record = asRecord(value);
    if (record) pending.push({ node: record, depth });
  };
  push(root, 0);
  let best: UnknownRecord | null = null;
  while (pending.length) {
    const entry = pending.shift();
    if (!entry) continue;
    const { node, depth } = entry;
    if (hasWallPaperMenuHostMethod(node)) {
      if (asRecord(node[WALLPAPER_TOP_MENU_SKIN_BUTTON_KEY])) return node;
      if (!best) best = node;
    }
    if (depth >= maxDepth || !Array.isArray(node._children)) continue;
    for (const child of node._children) push(child, depth + 1);
  }
  return best;
}

function findWallPaperMenuHostInTree(root: UnknownRecord, maxDepth: number): UnknownRecord | null {
  return findWallPaperOpenHostInTree(root, maxDepth);
}

/** 当前对局或大厅场景上的顶栏，局内换背景也走这里。 */
export function findSceneTopMenu(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow = globalThis as LayaRuntimeWindow
): UnknownRecord | null {
  const scene = asRecord(locator.scene());
  if (!scene) return null;
  return asRecord(scene.topMenu) ?? asRecord(scene.TopMenu) ?? null;
}

/** 顶栏「设置」旁 T 恤（skinBtn）正在显示，可点开换背景；与旁观、对局无关。 */
export function hasVisibleWallPaperShirtEntry(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow = globalThis as LayaRuntimeWindow
): boolean {
  const topMenu = findWallPaperTopMenu(locator, globalObject);
  if (!topMenu) return false;
  const skinButton = asRecord(topMenu[WALLPAPER_TOP_MENU_SKIN_BUTTON_KEY]);
  return Boolean(skinButton && skinButton.visible !== false);
}

/** 顶栏上有皮肤按钮，或者已经挂了背景菜单。 */
export function topMenuCanOpenWallPaperMenu(topMenu: UnknownRecord): boolean {
  if (asRecord(topMenu[WALLPAPER_TOP_MENU_SKIN_BUTTON_KEY])) return true;
  if (asRecord(topMenu.wallPaperUI)) return true;
  const proto = prototypeOf(topMenu);
  for (const methodName of WALLPAPER_TOP_MENU_OPEN_METHODS) {
    if (typeof topMenu[methodName] === 'function') return true;
    if (typeof proto?.[methodName] === 'function') return true;
  }
  return false;
}

function scoreWallPaperTopMenuCandidate(topMenu: UnknownRecord): number {
  let score = 0;
  if (asRecord(topMenu[WALLPAPER_TOP_MENU_SKIN_BUTTON_KEY])) score += 12;
  if (asRecord(topMenu.wallPaperUI)) score += 6;
  if (topMenuCanOpenWallPaperMenu(topMenu)) score += 4;
  const skinButton = asRecord(topMenu[WALLPAPER_TOP_MENU_SKIN_BUTTON_KEY]);
  if (skinButton && skinButton.visible !== false) score += 3;
  return score;
}

/** 打开背景的方法可能在对象自己身上，也可能在原型上。 */
export function resolveWallPaperOpenMethodHost(
  topMenu: UnknownRecord,
  methodName: string
): UnknownRecord | null {
  if (Object.prototype.hasOwnProperty.call(topMenu, methodName) && typeof topMenu[methodName] === 'function') {
    return topMenu;
  }
  const constructorProto = asRecord(asRecord(topMenu.constructor)?.prototype);
  if (typeof constructorProto?.[methodName] === 'function') return constructorProto;
  const proto = prototypeOf(topMenu);
  if (proto && typeof proto[methodName] === 'function') return proto;
  if (typeof topMenu[methodName] === 'function') return topMenu;
  return null;
}

/** 先用当前场景的顶栏，再在场景和舞台里找带皮肤按钮的那一个。 */
export function findWallPaperTopMenu(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow = globalThis as LayaRuntimeWindow
): UnknownRecord | null {
  const candidates: UnknownRecord[] = [];
  const add = (value: unknown) => {
    const record = asRecord(value);
    if (record && !candidates.includes(record)) candidates.push(record);
  };
  add(findSceneTopMenu(locator, globalObject));
  const scene = asRecord(locator.scene());
  if (scene) add(findWallPaperOpenHostInTree(scene, WALLPAPER_TOP_MENU_SEARCH_DEPTH));
  const gameScene = asRecord(locator.gameScene());
  add(asRecord(gameScene?.topMenu));
  if (gameScene) add(findWallPaperOpenHostInTree(gameScene, WALLPAPER_TOP_MENU_SEARCH_DEPTH));
  const hall = resolveHallScene(locator, globalObject);
  add(asRecord(hall?.topMenu));
  add(findHallWallPaperMenuHost(locator, globalObject));
  const stage = asRecord(globalObject.Laya?.stage);
  if (stage) add(findWallPaperOpenHostInTree(stage, WALLPAPER_MENU_STAGE_SEARCH_DEPTH));

  let best: UnknownRecord | null = null;
  let bestScore = -1;
  for (const topMenu of candidates) {
    const score = scoreWallPaperTopMenuCandidate(topMenu);
    if (score > bestScore) {
      bestScore = score;
      best = topMenu;
    }
  }
  if (best && bestScore > 0) return best;
  for (const topMenu of candidates) {
    if (topMenuCanOpenWallPaperMenu(topMenu)) return topMenu;
  }
  return candidates[0] ?? null;
}

/** 顶栏对象：优先 scene.topMenu，否则在大厅子树里找带 onClickSkin 的宿主。 */
export function findHallWallPaperMenuHost(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow = globalThis as LayaRuntimeWindow,
  maxDepth = WALLPAPER_TOP_MENU_SEARCH_DEPTH
): UnknownRecord | null {
  const scene = resolveHallScene(locator, globalObject);
  if (!scene) return null;
  const direct = asRecord(scene.topMenu);
  if (direct) return direct;
  return findWallPaperMenuHostInTree(scene, maxDepth);
}

/** 经典场等子界面：房间列表已经能刷新。登录过渡页也有列表控件，不能算。 */
export function isLobbyUiReady(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow = globalThis as LayaRuntimeWindow
): boolean {
  const scene = resolveHallScene(locator, globalObject);
  if (!scene || !isHallLikeSceneRecord(scene)) return false;
  const roomList = asRecord(scene.roomListView);
  if (!isHallUiNodeReady(roomList)) return false;
  if (typeof roomList?.ReloadRoomList !== 'function') return false;
  const topMenu = asRecord(scene.topMenu);
  if (topMenu && !isHallUiNodeReady(topMenu)) return false;
  return true;
}

function isHallBottomChromeReady(scene: UnknownRecord): boolean {
  for (const key of HALL_BOTTOM_BAR_KEYS) {
    if (isHallUiNodeReady(scene[key])) return true;
  }
  return false;
}

function isHallRoomListStillLoading(scene: UnknownRecord): boolean {
  const roomList = asRecord(scene.roomListView);
  return Boolean(
    roomList
    && roomList.visible !== false
    && typeof roomList.ReloadRoomList !== 'function'
  );
}

/** 已进 HallScene、弹窗系统可用，且不在房间列表加载中间态。 */
function isHallSceneInteractive(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow
): boolean {
  const scene = resolveHallScene(locator, globalObject);
  if (!scene || !isHallLikeSceneRecord(scene)) return false;
  if (locator.gameScene()) return false;
  if (isHallRoomListStillLoading(scene)) return false;
  return Boolean(locator.dispatcher());
}

/** 大厅首页：模式入口和底栏已出来，房间列表可能还没展开。 */
function isHallHomeUiReady(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow = globalThis as LayaRuntimeWindow
): boolean {
  const scene = resolveHallScene(locator, globalObject);
  if (!scene || !isHallLikeSceneRecord(scene)) return false;
  if (isHallRoomListStillLoading(scene)) return false;
  if (isHallBottomChromeReady(scene)) return true;
  return isHallSceneInteractive(locator, globalObject);
}

/** 登录过渡：房间列表已显示但还不能 Reload，此时不挂面板以免打断登录链。 */
export function isHallLoginTransitionLoading(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow = globalThis as LayaRuntimeWindow
): boolean {
  const sceneManager = asRecord(locateSceneManager(globalObject));
  const scene = resolveHallScene(locator, globalObject) ?? asRecord(sceneManager?.CurrentScene);
  if (!scene) return false;
  return isHallRoomListStillLoading(scene);
}

/** 首页场景名对不上时：引擎已就绪超过阈值且不在登录/进局中间态，仍挂面板。 */
export function shouldForcePanelMountOnFirstPage(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
  engineReadySinceMs: number,
  nowMs: number = Date.now()
): boolean {
  if (nowMs - engineReadySinceMs < PANEL_MOUNT_ENGINE_READY_FALLBACK_MS) return false;
  if (locator.gameScene()) return false;
  const sceneManager = asRecord(locateSceneManager(globalObject));
  if (sceneManager?.IsGameScene) return false;
  const scene = resolveHallScene(locator, globalObject) ?? asRecord(sceneManager?.CurrentScene);
  if (scene) {
    if (isBlockedLobbyProbeScene(scene)) return false;
    if (isHallRoomListStillLoading(scene)) return false;
    if (isHallUiNodeReady(scene)) return true;
  }
  return Boolean(globalObject.Laya?.stage && globalObject.SystemContext !== undefined);
}

/** 新版首页：已离开登录页、不在局内、当前场景可见且有事件分发器。 */
export function isMainLobbyShellReady(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow = globalThis as LayaRuntimeWindow
): boolean {
  const manager = asRecord(locateSceneManager(globalObject));
  if (!manager || manager.IsGameScene) return false;
  const scene = resolveHallScene(locator, globalObject) ?? asRecord(manager.CurrentScene);
  if (!scene || isBlockedLobbyProbeScene(scene)) return false;
  if (!isHallUiNodeReady(scene)) return false;
  if (isHallRoomListStillLoading(scene)) return false;
  if (locator.gameScene()) return false;
  return Boolean(locator.dispatcher());
}

/** 控制台诊断：为何 GameHallUi 一直不满足。 */
export function describeHallStartupProbe(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow = globalThis as LayaRuntimeWindow
): Record<string, unknown> {
  const manager = asRecord(locateSceneManager(globalObject));
  const scene = resolveHallScene(locator, globalObject);
  return {
    sceneName: hallSceneName(scene),
    currentSceneName: hallSceneName(asRecord(manager?.CurrentScene)),
    isGameScene: Boolean(manager?.IsGameScene),
    hasDispatcher: Boolean(locator.dispatcher()),
    hasWindowManager: Boolean(locator.manager('WindowManager')),
    hallLikeScene: isHallLikeSceneRecord(scene),
    hallGameplayReady: isHallGameplayUiReady(locator, globalObject),
    mainLobbyShellReady: isMainLobbyShellReady(locator, globalObject),
    gameplayReady: isXiaochaoGameplayUiReady(locator, globalObject)
  };
}

/** 大厅任意可交互界面：首页或房间列表页。 */
export function isHallGameplayUiReady(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow = globalThis as LayaRuntimeWindow
): boolean {
  return isLobbyUiReady(locator, globalObject) || isHallHomeUiReady(locator, globalObject);
}

const ROGUE_MAP_SCENE_NAMES = ['RogueLikeBigMapScene', 'RogueSmallMapScene'] as const;

/**
 * 小抄功能总入口可否启动：真进大厅、已在牌局、或山河地图。
 * 登录与 HallScene 未就绪时不启动，避免包装 ShowWindow 等打断底栏初始化。
 */
export function isXiaochaoGameplayUiReady(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow = globalThis as LayaRuntimeWindow
): boolean {
  if (isHallGameplayUiReady(locator, globalObject)) return true;
  if (isMainLobbyShellReady(locator, globalObject)) return true;
  if (locator.gameScene()) return true;
  const sceneName = String(locator.scene()?.SceneName ?? '');
  return (ROGUE_MAP_SCENE_NAMES as readonly string[]).includes(sceneName);
}

/** 选背景面板的页签容器，兼容大小写。 */
export function resolveWallPaperTabGroup(menu: UnknownRecord | null | undefined): UnknownRecord | null {
  const record = asRecord(menu);
  if (!record) return null;
  return asRecord(record.tabGroup) ?? asRecord(record.TabGroup);
}

/** 从 tabGroup 向上找 wallPaperUI，SelectTab 包装在 attach 前也要能命中菜单。 */
export function findWallPaperMenuByTabGroupParent(tabGroup: UnknownRecord): UnknownRecord | null {
  let node = asRecord(tabGroup.parent) ?? asRecord(tabGroup._parent);
  for (let depth = 0; depth < 12 && node; depth += 1) {
    const group = resolveWallPaperTabGroup(node);
    if (group === tabGroup && isWallPaperMenuRecord(node)) return node;
    node = asRecord(node.parent) ?? asRecord(node._parent);
  }
  return null;
}

/** 页签按钮列表：兼容 BtnList / btnList / 类数组。 */
export function wallPaperTabButtons(group: UnknownRecord | null): UnknownRecord[] {
  if (!group) return [];
  const raw = group.BtnList ?? group.btnList;
  if (Array.isArray(raw)) {
    return raw.map(asRecord).filter((button): button is UnknownRecord => button !== null);
  }
  if (raw && typeof raw === 'object' && 'length' in raw) {
    const length = Number((raw as { length: unknown }).length);
    if (!Number.isFinite(length) || length <= 0) return [];
    const buttons: UnknownRecord[] = [];
    for (let index = 0; index < length; index += 1) {
      const button = asRecord((raw as Record<number, unknown>)[index]);
      if (button) buttons.push(button);
    }
    return buttons;
  }
  return [];
}

/** 是否为游戏内选背景面板节点。 */
export function isWallPaperMenuRecord(menu: unknown): menu is UnknownRecord {
  const record = asRecord(menu);
  if (!record) return false;
  const group = resolveWallPaperTabGroup(record);
  const hasTabs = wallPaperTabButtons(group).length > 0
    || group?.SelectedValue !== undefined;
  const hasLists = Array.isArray(record.wallPaperItems) || Array.isArray(record.wallPaperSkinItems);
  if (hasLists && hasTabs) return true;
  if (typeof record.onShowSkinitems === 'function' && hasTabs) return true;
  if (typeof record.RefreList === 'function' && hasLists) return true;
  if (hasTabs && (record.panel || record.panelHeight) && typeof record.onShowSkinitems === 'function') {
    return true;
  }
  return false;
}

/** 是否允许在此菜单上挂「小抄背景」页签与收藏列表。 */
export function isWallPaperBackgroundMenuForFavoritesAttach(menu: unknown): boolean {
  if (!isWallPaperMenuRecord(menu)) return false;
  const record = asRecord(menu)!;
  const menuName = String(record.name ?? '');
  if ((WALLPAPER_FAVORITES_ATTACH_EXCLUDED_MENU_NAMES as readonly string[]).includes(menuName)) {
    return false;
  }
  const constructorName = typeof record.constructor === 'function' ? record.constructor.name : '';
  if (constructorName === 'SkinWindow') return false;
  const group = resolveWallPaperTabGroup(record);
  const tabCount = wallPaperTabButtons(group).length;
  if (tabCount > WALLPAPER_FAVORITES_ATTACH_MAX_TAB_COUNT) return false;
  const hasSkinTabApi = typeof record.onShowSkinitems === 'function';
  const hasOfficialLists = Array.isArray(record.wallPaperItems) || Array.isArray(record.wallPaperSkinItems);
  if (hasSkinTabApi) return true;
  if (typeof record.RefreList === 'function' && hasOfficialLists) return true;
  return false;
}

/** 从 Laya 舞台各层搜索选背景面板。 */
export function findWallPaperMenuOnStage(
  globalObject: LayaRuntimeWindow,
  maxDepth = WALLPAPER_MENU_STAGE_SEARCH_DEPTH
): UnknownRecord | null {
  const stage = asRecord(globalObject.Laya?.stage);
  if (!stage) return null;
  return findWallPaperMenuInTree(stage, maxDepth);
}

/** 在场景子树里找选背景面板，顶栏未挂 wallPaperUI 时兜底。 */
export function findWallPaperMenuInTree(
  root: unknown,
  maxDepth = WALLPAPER_MENU_TREE_SEARCH_DEPTH
): UnknownRecord | null {
  const pending: Array<{ node: UnknownRecord; depth: number }> = [];
  const push = (value: unknown, depth: number) => {
    const record = asRecord(value);
    if (record) pending.push({ node: record, depth });
  };
  push(root, 0);
  while (pending.length) {
    const entry = pending.shift();
    if (!entry) continue;
    const { node, depth } = entry;
    if (isWallPaperMenuRecord(node)) return node;
    const nested = asRecord(node.wallPaperUI);
    if (nested && isWallPaperMenuRecord(nested)) return nested;
    if (depth >= maxDepth || !Array.isArray(node._children)) continue;
    for (const child of node._children) push(child, depth + 1);
  }
  return null;
}

/** 大厅已就绪，或已经在对局场景里，脚本才允许动背景和相关钩子。 */
export function isBackgroundUiScene(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow = globalThis as LayaRuntimeWindow
): boolean {
  if (isHallGameplayUiReady(locator, globalObject)) return true;
  const scene = asRecord(locator.scene());
  if (!scene) return false;
  const name = String(scene.SceneName ?? scene.sceneName ?? '');
  if (name === 'HallScene' && !isHallLoginTransitionLoading(locator, globalObject)) return true;
  if (!name || !locator.gameScene()) return false;
  return /Game|Table|Mode|Rogue|Arena|Battle/i.test(name);
}

/** 游戏遇到这两种情况会直接返回、不切页面：正在切去这个页面，或者已经在这个页面上又没要求重建。 */
function switchIgnoredByGame(sceneManager: UnknownRecord, sceneName: string, recreate: unknown): boolean {
  if (sceneManager.currentCreateScene === sceneName) return true;
  return !recreate && hallSceneName(asRecord(sceneManager.CurrentScene)) === sceneName;
}

/**
 * 游戏刚开始切页面时回调，这时新页面还在加载、旧页面还在显示。
 * 退出牌局是直接调场景管理器的切换方法，不发切场景通知，所以包在场景管理器这一个对象上。
 * 切换完成的那个方法归 watchSceneSwitch 包；同一个 patcher 对同一个方法只能包一次，这里再包会让它装不上。
 */
export function watchSceneSwitchRequest(
  locator: LayaObjectLocator,
  patcher: MethodPatcher,
  tasks: TaskScope,
  onRequest: (sceneName: string) => void,
  globalObject: LayaRuntimeWindow = window as LayaRuntimeWindow
): void {
  let listeners = sceneSwitchRequestListeners.get(patcher);
  if (!listeners) {
    listeners = [];
    sceneSwitchRequestListeners.set(patcher, listeners);
  }
  listeners.push(onRequest);
  rememberSkinBackgroundHookContext(patcher, locator, globalObject, tasks);
  tryInstallSceneSwitchRequestHook(patcher, globalObject, tasks);
}

/** 场景切换完成后回调。进大厅前不挂钩子，避免登录切场景时被脚本打断。 */
export function watchSceneSwitch(
  locator: LayaObjectLocator,
  patcher: MethodPatcher,
  tasks: TaskScope,
  onSwitch: () => void,
  globalObject: LayaRuntimeWindow = window as LayaRuntimeWindow,
  onBeforeSwitch?: () => void,
  sceneReady: () => boolean = () => isBackgroundUiScene(locator, globalObject),
  onAfterSwitch?: () => void
): void {
  let listeners = sceneSwitchCompleteListeners.get(patcher);
  if (!listeners) {
    listeners = [];
    sceneSwitchCompleteListeners.set(patcher, listeners);
  }
  listeners.push({ onSwitch, onBeforeSwitch, onAfterSwitch, sceneReady });
  rememberSkinBackgroundHookContext(patcher, locator, globalObject, tasks);
  tryInstallSceneSwitchCompleteHook(patcher, globalObject, tasks);
  if (sceneReady()) tryInstallShowWindowHook(locator, patcher, globalObject);
}

/** 座位上主将、副将的武将与皮肤信息。 */
export interface SeatGeneralInfo {
  seat: UnknownRecord;
  isZhu: boolean;
  general: UnknownRecord;
  generalID: number;
  skinID: number;
  isDynamic: boolean;
  skinType: number;
}

/** 读取座位上的武将对象。 */
export function seatGeneral(seat: unknown, isZhu = true): SeatGeneralInfo | null {
  const record = asRecord(seat);
  if (!record) return null;
  const general = asRecord(isZhu ? record.General ?? record.general : record.General2 ?? record.general2);
  const generalID = Number(isZhu
    ? record.GeneralId ?? record.generalID ?? general?.GeneralId ?? general?.CardId
    : record.General2Id ?? record.general2ID ?? general?.GeneralId ?? general?.CardId);
  if (!(generalID > 0) || !general || general.IsShibing) return null;
  const skinID = isZhu ? record.SkinID ?? general.SkinID : record.Skin2ID ?? general.SkinID;
  const skinType = isZhu ? general.DySkinType ?? record.DySkinType : general.DySkinType ?? record.DySkinType2;
  return {
    seat: record,
    isZhu,
    general,
    generalID,
    skinID: Number(skinID) || 0,
    isDynamic: Boolean(general.IsDynamic),
    skinType: Number(skinType) || 1
  };
}

/** 座位是否持有该武将（含皮肤映射的武将 ID）。 */
export function seatHoldsGeneral(seat: UnknownRecord, info: SeatGeneralInfo, generalID: number): boolean {
  if (info.generalID === generalID) return true;
  try {
    return typeof seat.inSkinGeneralId === 'function'
      && Boolean((seat.inSkinGeneralId as (a: number, b: number) => unknown).call(seat, info.generalID, generalID));
  } catch {
    return false;
  }
}

/** 皮肤下发协议的正文。经游戏分发时外面还包着一层，正文挂在 Protocol 上。 */
export function generalSkinMessage(payload: UnknownRecord): UnknownRecord | null {
  for (const candidate of [payload, asRecord(payload.Protocol)]) {
    if (candidate && Array.isArray(candidate.GeneralSkinList)) return candidate;
  }
  return null;
}

/**
 * 皮肤回包是不是发给自己的。回包里的编号和查询时一样：牌局里按座位号查的是座位号，
 * 其余是玩家编号，认自己座位上的玩家或当前账号。
 * 观战和看回放时画面上的自己是别人的座位，牌局里的回包一律不算。
 */
export function isOwnSkinMessage(locator: LayaObjectLocator, message: UnknownRecord): boolean {
  let seat: UnknownRecord | null = null;
  const scene = locator.gameScene();
  if (scene) {
    const context = locator.gameContext();
    try {
      if (callMethod(context, 'IsViewerOrReplay') === true) return false;
      seat = asRecord(context?.SelfSeat) ?? asRecord(asRecord(scene.SelfSeatUi)?.seat);
    } catch {
      return false;
    }
  }
  const target = Number(message.ClientID);
  if (Number(message.Type) === GENERAL_SKIN_QUERY_BY_SEAT) {
    return seat !== null && Number(seat.Index ?? seat.index) === target;
  }
  if (Number(asRecord(seat?.PlayerInfo ?? seat?.playerInfo)?.ClientId) === target) return true;
  const account = currentGameAccountId();
  return account !== '' && String(message.ClientID) === account;
}

/**
 * 皮肤回包是不是别的玩家的。只认按座位号和按玩家编号查的两种回包，
 * 其余几种查的都是自己的皮肤。认不出自己坐几号位、自己是谁时一律不算别人，
 * 不然会把自己的动态皮肤改成静态。观战和看回放时桌上没有自己，牌局里的回包都算别人的。
 */
export function isOtherPlayerSkinMessage(locator: LayaObjectLocator, message: UnknownRecord): boolean {
  const type = Number(message.Type);
  if (type !== GENERAL_SKIN_QUERY_BY_SEAT && type !== GENERAL_SKIN_QUERY_BY_PLAYER) return false;
  const context = locator.gameContext();
  try {
    if (locator.gameScene() && callMethod(context, 'IsViewerOrReplay') === true) return true;
  } catch {
    return false;
  }
  const target = Number(message.ClientID);
  if (type === GENERAL_SKIN_QUERY_BY_SEAT) {
    const selfSeatIndex = Number(context?.SelfSeatIndex);
    return Number.isInteger(selfSeatIndex) && selfSeatIndex >= 0 && target !== selfSeatIndex;
  }
  if (!(target > 0)) return false;
  const selfSeat = asRecord(context?.SelfSeat);
  const selfIds = [currentGameAccountId(), asRecord(selfSeat?.PlayerInfo ?? selfSeat?.playerInfo)?.ClientId]
    .map(Number)
    .filter((id) => id > 0);
  return selfIds.length > 0 && !selfIds.includes(target);
}

/** 皮肤详情或换肤项是否支持动态。 */
export function supportsDynamicSkin(item: UnknownRecord): boolean {
  if (item.dynamicState) return true;
  const data = asRecord(item.skinData);
  try {
    if (typeof data?.canUpdateDynamic === 'function' && (data.canUpdateDynamic as () => unknown).call(data)) return true;
  } catch {
    // 忽略游戏数据异常。
  }
  return Boolean(data?.CanUpdate || data?.IsSkillEffect || data?.IsDynamic || Number(data?.ResType) > 0
    || data?.DynamicSkinBigSkeletonUrl || data?.DynamicSkinBigUrl);
}
