/**
 * 屏蔽 MVP / 对局结果页：在 ShowWindow 与开窗事件后等待实例就绪，再多次 laterClose。
 */

import type {
  LayaObjectLocator,
  LayaRuntimeWindow,
} from '../../adapters/laya-object-locator.ts'
import {
  isMvpBlockWindowName,
  MVP_SHOW_WAIT_POLL_INTERVAL_MS,
  MVP_SHOW_WAIT_POLL_RETRIES,
  MVP_WINDOW_POLL_INTERVAL_MS,
  MVP_WINDOW_POLL_RETRIES,
} from '../../const/block-mvp-window.ts'
import {
  OPEN_WINDOW_EVENT,
  OPENED_WINDOW_EVENT,
  RESHOW_WINDOW_EVENT,
} from '../../const/game-window-events.ts'
import type { MethodPatcher } from '../../runtime/method-patch.ts'

type UnknownRecord = Record<string, unknown>

const MVP_PROTOTYPE_POLL_MS = 500
const MVP_PROTOTYPE_POLL_RETRIES = 120

const MVP_WINDOW_DISMISS_EVENTS = [
  OPEN_WINDOW_EVENT,
  OPENED_WINDOW_EVENT,
  RESHOW_WINDOW_EVENT,
] as const

export interface MvpWindowBlockOptions {
  locator: LayaObjectLocator
  patcher: MethodPatcher
  globalObject: LayaRuntimeWindow
  enabled: () => boolean
  isDisposed: () => boolean
  later: (callback: () => void, delay?: number) => void
  poll: <T>(
    probe: () => T | null | undefined | false,
    retries?: number,
    interval?: number,
  ) => Promise<T | null>
  consumeManualRecordView: () => boolean
  onOpenWindow: (windowName: string) => void
}

export interface MvpWindowBlock {
  /** 类晚加载时重试挂上 updateBg；返回尚未就绪的类名数量。 */
  installPrototypePatches(): number
  /** 打开结算窗后按间隔关闭。 */
  dismissSettlementWindow(name: string): void
  /** 重新绑定开窗事件，避免换场景后分发器换掉。 */
  ensureOpenWindowListener(): void
  /** 包装分发器 ShowWindow，结算窗不依赖 OPEN_WINDOW 是否派发。 */
  ensureShowWindowHook(): void
  dispose(): void
}

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object'
    ? (value as UnknownRecord)
    : null
}

function callMethod(
  target: unknown,
  name: string,
  ...args: unknown[]
): unknown {
  const record = asRecord(target)
  const method = record?.[name]
  return typeof method === 'function' ? method.apply(record, args) : undefined
}

function resolveOpenWindowName(event: unknown): string {
  if (typeof event === 'string') return event
  const record = asRecord(event)
  if (typeof record?.WindowName === 'string') return record.WindowName
  if (typeof record?.windowName === 'string') return record.windowName
  return ''
}

export function createMvpWindowBlock(
  options: MvpWindowBlockOptions,
): MvpWindowBlock {
  const {
    locator,
    patcher,
    enabled,
    isDisposed,
    later,
    consumeManualRecordView,
    onOpenWindow,
  } = options

  let updateBgHooked = false
  let openWindowDispatcher: UnknownRecord | null = null
  const openWindowHandlers = new Map<string, (event: unknown) => void>()
  const showWindowHookedTargets = new WeakSet<object>()
  const dismissedWindows = new WeakSet<object>()
  const handlingWindows = new WeakSet<object>()
  const activeWaits = new Set<string>()
  const cancelWaiters = new Set<() => void>()

  function tryHookUpdateBg(): boolean {
    if (updateBgHooked || !enabled()) return updateBgHooked
    const prototype = locator.classPrototype('GameMvpWindow')
    if (!prototype || typeof prototype.updateBg !== 'function') return false
    if (
      patcher.wrap(
        prototype,
        'updateBg',
        (original) =>
          function (this: UnknownRecord, ...args) {
            if (enabled() && typeof this.SetSkin === 'function')
              return this.SetSkin(args[0])
            return original.apply(this, args)
          },
      )
    ) {
      updateBgHooked = true
    }
    return updateBgHooked
  }

  function currentWindow(name: string): UnknownRecord | null {
    const win = locator.window(name) ?? locator.findWindows(name)[0]
    return win && !win.destroyed ? win : null
  }

  /** 窗口必须加载完成并挂到显示层后才能走 laterClose，否则流程会带着空数据提前推进。 */
  function isWindowReady(win: UnknownRecord): boolean {
    if (win.destroyed || win.closeing) return false
    if (win.loading === true || win.isShowWait === true) return false
    if (win.visible === false) return false
    return Boolean(win.parent)
  }

  function waitForReadyWindow(
    name: string,
    alive: () => boolean,
  ): Promise<UnknownRecord | null> {
    return new Promise((resolve) => {
      let settled = false
      let findRetries = MVP_WINDOW_POLL_RETRIES
      let waitRetries = MVP_SHOW_WAIT_POLL_RETRIES
      let seen: UnknownRecord | null = null
      const finish = (value: UnknownRecord | null) => {
        if (settled) return
        settled = true
        cancelWaiters.delete(cancelWait)
        resolve(value)
      }
      const cancelWait = () => finish(null)
      cancelWaiters.add(cancelWait)
      const tick = () => {
        if (settled) return
        if (!alive()) return finish(null)
        const win = currentWindow(name)
        if (win && win !== seen) {
          seen = win
          waitRetries = MVP_SHOW_WAIT_POLL_RETRIES
        }
        if (win) {
          if (handlingWindows.has(win) || dismissedWindows.has(win))
            return finish(null)
          if (isWindowReady(win)) return finish(win)
          if (waitRetries <= 0) return finish(null)
          waitRetries -= 1
          later(tick, MVP_SHOW_WAIT_POLL_INTERVAL_MS)
          return
        }
        if (findRetries <= 0) return finish(null)
        findRetries -= 1
        later(tick, MVP_WINDOW_POLL_INTERVAL_MS)
      }
      tick()
    })
  }

  /** laterClose 只推进结算事件，部分窗口不会自己关闭；流程推进后把残留窗口直接关掉。 */
  function closeIfStillOpen(win: UnknownRecord): void {
    if (win.destroyed || win.closeing) return
    try {
      if (typeof win.Close === 'function') callMethod(win, 'Close')
      else if (typeof win.close === 'function') callMethod(win, 'close')
    } catch {
      // 窗口已销毁时忽略。
    }
  }

  function closeRogueWindow(win: UnknownRecord): void {
    if (
      win.isShare ||
      typeof win.onClickClose !== 'function' ||
      dismissedWindows.has(win)
    ) {
      handlingWindows.delete(win)
      return
    }
    dismissedWindows.add(win)
    try {
      callMethod(win, 'onClickClose')
    } catch {
      // 已标记处理，避免反复触发。
    }
  }

  function attemptCloseWindow(name: string, scheduled: UnknownRecord): void {
    if (isDisposed()) return
    if (!enabled()) {
      handlingWindows.delete(scheduled)
      return
    }
    const win = currentWindow(name)
    if (!win) {
      handlingWindows.delete(scheduled)
      return
    }
    if (win !== scheduled) {
      // 旧实例已被新窗口替换，重新等待当前窗口就绪。
      handlingWindows.delete(scheduled)
      dismissSettlementWindow(name)
      return
    }
    if (!isWindowReady(win) || dismissedWindows.has(win)) {
      handlingWindows.delete(win)
      return
    }
    if (name === 'RogueLike1v1ZhanJiWindow' || name === 'RogueZhanJiWindow') {
      closeRogueWindow(win)
      return
    }
    if (name === 'OfflineMatchObGameResultWindow') {
      handlingWindows.delete(win)
      if (!win.msgGameOver || locator.gameContext()?.IsHaveNextGame !== false)
        return
      dismissedWindows.add(win)
      closeIfStillOpen(win)
      return
    }
    if (consumeManualRecordView()) {
      handlingWindows.delete(win)
      return
    }
    if (typeof win.laterClose !== 'function') {
      handlingWindows.delete(win)
      return
    }
    dismissedWindows.add(win)
    try {
      callMethod(win, 'laterClose')
    } catch {
      // laterClose 抛错时仍继续直接关闭窗口。
    }
    closeIfStillOpen(win)
  }

  function dismissSettlementWindow(name: string): void {
    if (
      !enabled() ||
      isDisposed() ||
      !isMvpBlockWindowName(name) ||
      activeWaits.has(name)
    )
      return
    const existing = currentWindow(name)
    if (
      existing &&
      (handlingWindows.has(existing) || dismissedWindows.has(existing))
    )
      return
    activeWaits.add(name)
    void (async () => {
      let win: UnknownRecord | null = null
      try {
        win = await waitForReadyWindow(name, () => enabled() && !isDisposed())
      } finally {
        activeWaits.delete(name)
      }
      if (!win || !enabled() || isDisposed()) return
      if (handlingWindows.has(win) || dismissedWindows.has(win)) return
      handlingWindows.add(win)
      if (name === 'RogueLike1v1ZhanJiWindow' || name === 'RogueZhanJiWindow') {
        closeRogueWindow(win)
        return
      }
      attemptCloseWindow(name, win)
    })()
  }

  function scheduleDismissFromName(windowName: string): void {
    if (!windowName || !isMvpBlockWindowName(windowName) || !enabled()) return
    onOpenWindow(windowName)
  }

  function unbindOpenWindowListeners(): void {
    if (!openWindowDispatcher) {
      openWindowHandlers.clear()
      return
    }
    for (const [eventName, handler] of openWindowHandlers) {
      try {
        ;(openWindowDispatcher.off as (...args: unknown[]) => void).call(
          openWindowDispatcher,
          eventName,
          null,
          handler,
        )
      } catch {
        // 旧分发器已销毁时忽略。
      }
    }
    openWindowHandlers.clear()
    openWindowDispatcher = null
  }

  function ensureOpenWindowListener(): void {
    const dispatcher = locator.dispatcher()
    if (!dispatcher || typeof dispatcher.on !== 'function') return
    if (
      openWindowDispatcher === dispatcher &&
      openWindowHandlers.size === MVP_WINDOW_DISMISS_EVENTS.length
    ) {
      return
    }

    unbindOpenWindowListeners()

    const handler = (event: unknown) => {
      const windowName = resolveOpenWindowName(event)
      scheduleDismissFromName(windowName)
    }

    try {
      for (const eventName of MVP_WINDOW_DISMISS_EVENTS) {
        ;(dispatcher.on as (...args: unknown[]) => void).call(
          dispatcher,
          eventName,
          null,
          handler,
        )
        openWindowHandlers.set(eventName, handler)
      }
      openWindowDispatcher = dispatcher
    } catch {
      unbindOpenWindowListeners()
    }
  }

  function hookShowWindowTarget(target: UnknownRecord | null): void {
    if (!target || showWindowHookedTargets.has(target)) return
    let hooked = false
    for (const methodName of locator.listShowWindowMethodNames(target)) {
      if (patcher.isWrapped(target, methodName)) continue
      if (
        patcher.wrap(
          target,
          methodName,
          (original) =>
            function (this: unknown, windowName: unknown, ...rest: unknown[]) {
              const result = original.apply(this, [windowName, ...rest])
              if (typeof windowName === 'string')
                scheduleDismissFromName(windowName)
              return result
            },
        )
      )
        hooked = true
    }
    if (hooked) showWindowHookedTargets.add(target)
  }

  function ensureShowWindowHook(): void {
    if (!enabled() || isDisposed()) return
    const dispatcher = locator.dispatcher()
    hookShowWindowTarget(dispatcher)
    hookShowWindowTarget(asRecord(Object.getPrototypeOf(dispatcher)))
  }

  return {
    installPrototypePatches() {
      if (tryHookUpdateBg()) return 0
      return 1
    },
    dismissSettlementWindow,
    ensureOpenWindowListener,
    ensureShowWindowHook,
    dispose() {
      for (const cancel of [...cancelWaiters]) cancel()
      cancelWaiters.clear()
      activeWaits.clear()
      unbindOpenWindowListeners()
    },
  }
}

/** 开局后轮询挂上 GameMvpWindow.updateBg。 */
export function scheduleMvpPrototypePatchInstall(
  block: MvpWindowBlock,
  poll: MvpWindowBlockOptions['poll'],
  later: MvpWindowBlockOptions['later'],
  isDisposed: () => boolean,
): void {
  void poll(
    () => block.installPrototypePatches() === 0,
    MVP_PROTOTYPE_POLL_RETRIES,
    MVP_PROTOTYPE_POLL_MS,
  )
  later(() => {
    if (isDisposed()) return
    block.installPrototypePatches()
  }, 0)
}
