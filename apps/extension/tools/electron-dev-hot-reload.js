import { Script } from 'node:vm'

/**
 * 在游戏页内执行新构建，注入时通过 toString() 拼进 executeJavaScript。
 * 函数里不能引用本模块作用域的任何变量；返回 true 表示已替换，false 表示下一轮再试。
 */
function runUpdatedScriptInGamePage(source) {
  const bridge = window.__XIAOCHAO_ENGINEERING__
  if (!window.__XIAOCHAO_STARTUP__ || !bridge) return false
  // 新桥直接告诉能不能换；自动挂机运行中会返回 false。旧桥只认座位是否在局里。
  const replaceAllowed =
    typeof bridge.allowScriptReplace === 'function'
      ? bridge.allowScriptReplace() === true
      : typeof bridge.getSeatState === 'function' &&
        bridge.getSeatState()?.inGame === false
  if (!replaceAllowed) return false
  new Function(source)()
  console.info('[小抄开发热更新] 新构建已生效，游戏页面未刷新')
  return true
}

/** 仅供开发主进程使用：等待游戏空闲后重新执行构建，不刷新 WebContents。 */
export function createElectronDevHotReload({
  readSource,
  getContents,
  report = console.log,
  /** 新构建需要保持稳定这么久才替换，避免构建多次写入时频繁重载；0 表示不等待。 */
  settleMs = 0,
  now = Date.now,
}) {
  let source = null
  let pendingSource = null
  let pendingSince = 0
  let running = false
  let disposed = false
  const applied = new Map()

  return {
    async check() {
      if (running || disposed) return
      running = true
      try {
        const next = await readSource()
        if (disposed || !next?.trim()) return
        if (next !== source) {
          if (next !== pendingSource) {
            // 文件可能正被构建器写入，语法不完整时保留上一版。
            new Script(next)
            pendingSource = next
            pendingSince = now()
            if (settleMs > 0 && source !== null) return
          } else if (
            settleMs > 0 &&
            source !== null &&
            now() - pendingSince < settleMs
          ) {
            return
          }
          if (source !== null) report('发现新构建，未打牌时自动替换小抄')
          source = next
          pendingSource = null
        } else if (pendingSource !== null) {
          pendingSource = null
        }
        const contents = getContents().filter(
          (item) => !item.isDestroyed() && item.getType() === 'webview',
        )
        const live = new Set(contents)
        for (const item of applied.keys())
          if (!live.has(item)) applied.delete(item)
        for (const item of contents) {
          if (disposed) return
          // 新页面走正常 preload 注入；导航时同样由 preload 读取最新构建。
          if (!applied.has(item) || item.isLoadingMainFrame()) {
            applied.set(item, source)
            continue
          }
          if (applied.get(item) === source) continue
          const result = await item.executeJavaScript(
            `(${runUpdatedScriptInGamePage.toString()})(${JSON.stringify(source)})`,
          )
          if (result === true && !disposed) {
            applied.set(item, source)
            report('小抄开发热更新已生效，游戏页面未刷新')
          }
        }
      } catch (error) {
        // 写入中、导航中或渲染进程销毁时，下轮重试，不影响正在运行的游戏。
        report(`开发热更新暂未应用：${error.message}`)
      } finally {
        running = false
      }
    },
    dispose() {
      disposed = true
      applied.clear()
      pendingSource = null
    },
  }
}
