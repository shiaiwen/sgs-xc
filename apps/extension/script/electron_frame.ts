/**
 * 微端外框脚本：跑在壳层窗口（非 guest），驱动顶栏/底栏、游戏 webview、
 * 本地小抄脚本注入，以及 webview 焦点同步。
 *
 * 主要块：
 * 1. 开发态构建后清脚本缓存，刷新游戏页后再注入新版
 * 2. 运行时全局兼容层（remote.getGlobal / getPath 的 IPC 降级）
 * 3. 读取并注入本地小抄脚本（userData 或主进程 read-local-script）
 * 4. 壳层 UI：最大化/最小化/关闭、全屏、更新进度、大区切换
 *
 * 与 electron_renderer.cjs 配合：guest preload 发 xiaochao-focus-webview，
 * 本文件在外框侧对 webview 调用 focus()，修好中文输入。
 */

import * as electron from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isEmpty } from '../src/utils'

type GameWebview = Electron.WebviewTag & {
  __sgsolF6Bound?: boolean
  __xcFocusWebviewBound?: boolean
}

declare const window: Window & {
  ChannelId: unknown
  PackageId: unknown
  loadElectronFrame: () => Promise<void>
  msgList: Record<string, (param: unknown) => void>
  electron?: { openWindow?: (url: string) => Promise<unknown> }
  __XIAOCHAO_REPORT_WINDOW_BRIDGE__?: boolean
  __XIAOCHAO_MICROCLIENT_INJECTED__?: boolean
}

const { ipcRenderer } = electron
const nativeRemote = (electron as typeof electron & {
  remote?: {
    getGlobal(name: string): unknown
    app: { getPath(name: string): string }
  }
}).remote
/** remote.getGlobal 不可用时的包配置缓存（version、LoginURL 等）。 */
const runtimeGlobalFallback: Record<string, unknown> = {}
/** app.getPath 结果缓存，避免反复 IPC。 */
const appPathCache: Record<string, string> = {}
let runtimeGlobalsLoaded = false
/** 本地小抄脚本原文缓存，避免每次 dom-ready 都读盘/IPC。 */
let localScriptResponseCache: { success: true; data: string } | null = null
/** 已转义可 executeJavaScript 的注入代码缓存（与原文成对）。 */
let localScriptInjectCache: { data: string; code: string } | null = null
let developmentWebviewReady = false

/** 在游戏页中执行，接收报告窗口请求并将结果回传给发起方。 */
function bindReportWindowMessages() {
  if (window.__XIAOCHAO_REPORT_WINDOW_BRIDGE__) return

  async function openReportWindow(url: string) {
    if (!/^data:text\/html(?:;[^,]*)?,/i.test(url)) return false
    if (typeof window.electron?.openWindow !== 'function') return false

    try {
      return Boolean(await window.electron.openWindow(url))
    } catch (error) {
      console.error('打开小抄原生报告窗口失败：', error)
      return false
    }
  }

  window.addEventListener('message', async ({ data, source, origin }) => {
    if (data?.type !== 'xiaochao-open-report-window') return
    const { requestId, url } = data
    if (typeof requestId !== 'string') return

    const success = await openReportWindow(String(url || ''))
    const targetOrigin = origin && origin !== 'null' ? origin : '*'
    try {
      (source as Window | null)?.postMessage({
        type: 'xiaochao-open-report-window-result',
        requestId,
        success,
      }, targetOrigin)
    } catch (error) {
      console.error('返回小抄原生报告窗口结果失败：', error)
    }
  })
  window.__XIAOCHAO_REPORT_WINDOW_BRIDGE__ = true
}

function hasOwn(obj: object, key: string) {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

/** 把主进程全局写入本地兜底表，后续 remote 挂了也能用缓存。 */
function rememberRuntimeGlobal(name: string, value: unknown) {
  if (!isEmpty(value, { strict: true })) {
    runtimeGlobalFallback[name] = value
  }
  return value
}

/**
 * 读取主进程全局：优先 electron.remote.getGlobal，失败则同步 IPC get-global-sync。
 * 新 Electron 无 remote 时靠这条 IPC 兼容旧壳逻辑。
 */
function fetchRuntimeGlobal(name: string) {
  if (hasOwn(runtimeGlobalFallback, name)) return runtimeGlobalFallback[name]
  try {
    if (nativeRemote && typeof nativeRemote.getGlobal === 'function') {
      return rememberRuntimeGlobal(name, nativeRemote.getGlobal(name))
    }
    if (ipcRenderer && typeof ipcRenderer.sendSync === 'function') {
      return rememberRuntimeGlobal(
        name,
        ipcRenderer.sendSync('get-global-sync', name),
      )
    }
  } catch (error) {
    console.warn('get-global-sync unavailable:', name, error)
  }
  return runtimeGlobalFallback[name]
}

/** 读取 app.getPath(name)；无 remote 时走 get-app-path-sync。 */
function fetchAppPath(name: string) {
  if (hasOwn(appPathCache, name)) return appPathCache[name]
  try {
    if (
      nativeRemote &&
      nativeRemote.app &&
      typeof nativeRemote.app.getPath === 'function'
    ) {
      appPathCache[name] = nativeRemote.app.getPath(name)
      return appPathCache[name]
    }
    if (ipcRenderer && typeof ipcRenderer.sendSync === 'function') {
      appPathCache[name] = ipcRenderer.sendSync('get-app-path-sync', name)
      return appPathCache[name]
    }
  } catch (error) {
    console.warn('get app path failed:', name, error)
  }
  appPathCache[name] = ''
  return ''
}

/** 仿旧版 electron.remote 的薄封装，供下方 init / 读脚本路径使用。 */
const remote = {
  getGlobal: fetchRuntimeGlobal,
  app: {
    getPath: fetchAppPath,
  },
}
window.ChannelId = ''
window.PackageId = ''


/** 仅缓存运行时需要的包配置，字段名与 remote.getGlobal 保持一致。 */
function applyPackageSnapshotCompat(pkg: Record<string, unknown>) {
  if (!pkg || typeof pkg !== 'object') return

  Object.assign(runtimeGlobalFallback, {
    Version: pkg.version,
    PackageId: pkg.packageId,
    ChannelId: pkg.ChannelId,
    platform: pkg.platform,
    IsTest: pkg.IsTest,
    IsDebug: pkg.IsDebug,
    URLOffTest: pkg.URLOffTest,
    URLLYTest: pkg.URLLYTest,
    AutoUpdaterURL: pkg.AutoUpdaterURL,
    JumpURL: pkg.JumpURL,
    FeedURL: pkg.FeedURL,
    LoginURL: pkg.LoginURL,
  })
}

/** 首次拉齐 ChannelId / PackageId 等，后续调用直接返回。 */
async function ensureRuntimeGlobalsCompat() {
  if (runtimeGlobalsLoaded) return
  runtimeGlobalsLoaded = true
  try {
    if (ipcRenderer && typeof ipcRenderer.invoke === 'function') {
      applyPackageSnapshotCompat(await ipcRenderer.invoke('get-package'))
    }
  } catch (error) {
    console.warn('get-package unavailable:', error)
  }
  window.ChannelId = getRemoteGlobalCompat(
    'ChannelId',
    runtimeGlobalFallback.ChannelId,
  )
  window.PackageId = getRemoteGlobalCompat(
    'PackageId',
    runtimeGlobalFallback.PackageId,
  )
}

/**
 * 壳层入口：拉齐运行时全局 → 绑 UI/webview → 通知主进程检查更新。
 * 页面 onload 会调 window.loadElectronFrame。
 */
async function loadElectronFrame() {
  await ensureRuntimeGlobalsCompat()
  initElectronFrame()
  ipcRenderer.send('checkForUpdate')
}

window.loadElectronFrame = loadElectronFrame

// ---------- 主进程 → 壳层 / webview 的状态同步 ----------
ipcRenderer.on('payment-authorized', (event, message) => {
  const webview = document.querySelector<GameWebview>('#wb')
  if (webview) webview.send('payment-authorized', message)
})

/** 显示更新下载进度条（百分比与已下/总量 MB）。 */
ipcRenderer.on('downloadProgress', (event, progressObj) => {
  const updateDiv = document.getElementById('updateDiv')
  if (!updateDiv) return
  updateDiv.style.visibility = 'visible'
  const percent = progressObj.percent || 1
  const updateTxt = document.getElementById('updateTxt')
  if (updateTxt) updateTxt.innerHTML = '文件下载中：' + percent.toFixed(2) + '%'
  const updateTxt2 = document.getElementById('updateTxt2')
  if (updateTxt2)
    updateTxt2.innerHTML =
      (progressObj.transferred / 1024 / 1024).toFixed(2) +
      'M/' +
      (progressObj.total / 1024 / 1024).toFixed(2) +
      'M'
})

/**
 * 全屏时藏顶栏底栏，并把 webview 容器贴满；退出则恢复 30px 顶栏留白。
 * msg == 1 表示进入全屏。
 */
ipcRenderer.on('enter-full-screen', (e, msg) => {
  const top = document.getElementById('topDiv')
  const bottom = document.getElementById('topBottmDiv')
  const wd = document.querySelector<GameWebview>('#wb')
  const wbContainer = document.getElementById('wbContainer')
  const full = msg == 1
  if (top) top.style.visibility = full ? 'hidden' : 'visible'
  if (bottom) bottom.style.visibility = full ? 'hidden' : 'visible'
  if (wbContainer) {
    wbContainer.style.top = full ? '0px' : '30px'
    wbContainer.style.bottom = full ? '0px' : '0px'
  }
  if (wd && !wbContainer) {
    wd.style.top = full ? '0px' : '30px'
    wd.style.bottom = full ? '0px' : bottom ? '50px' : '0px'
  }
})

ipcRenderer.on('resize', (e, msg) => {})

/** 读 remote 全局，失败或 undefined 时用调用方给的 fallback。 */
function getRemoteGlobalCompat(name: string, fallbackValue: unknown) {
  try {
    if (remote && typeof remote.getGlobal === 'function') {
      const value = remote.getGlobal(name)
      return typeof value === 'undefined' ? fallbackValue : value
    }
  } catch (error) {
    console.warn('get remote global failed:', name, error)
  }
  return fallbackValue
}

/**
 * 读应用路径；userData 在 IPC/remote 都失败时回退到 %APPDATA%/SGSOL
 *（与官方微端默认目录对齐）。
 */
function getAppPathCompat(name: string) {
  try {
    if (remote && remote.app && typeof remote.app.getPath === 'function') {
      const value = remote.app.getPath(name)
      if (value) return value
    }
  } catch (error) {
    console.warn('get app path failed:', name, error)
  }
  if (name === 'userData') {
    try {
      const appData = process.env.APPDATA || ''
      if (appData) return join(appData, 'SGSOL')
    } catch (error) {
      console.warn('fallback userData path failed:', error)
    }
  }
  return ''
}

/** ipcRenderer.invoke 的容错封装，通道不存在时返回 null。 */
async function invokeCompat(channel: string, ...args: unknown[]) {
  try {
    if (ipcRenderer && typeof ipcRenderer.invoke === 'function') {
      return await ipcRenderer.invoke(channel, ...args)
    }
  } catch (error) {
    console.warn('ipc invoke failed:', channel, error)
  }
  return null
}

/**
 * 最后兜底：直接从磁盘读本地小抄脚本。
 * 候选路径：主进程 scriptPath，或 userData 下「三国杀打小抄.js」。
 */
function readLocalScriptFromDisk() {
  try {
    const userData = getAppPathCompat('userData')
    const candidates = [
      getRemoteGlobalCompat('scriptPath', ''),
      userData ? join(userData, '三国杀打小抄.js') : '',
    ].filter((path): path is string => typeof path === 'string' && path.length > 0)

    for (const filePath of candidates) {
      if (existsSync(filePath)) {
        return readFileSync(filePath, 'utf8')
      }
    }
  } catch (error) {
    console.warn('read local script from disk failed:', error)
  }
  return ''
}

/**
 * 读取本地小抄脚本，优先级：内存缓存 → 异步 IPC → 同步 IPC → 磁盘。
 * 成功结果写入 localScriptResponseCache，供后续注入复用。
 */
async function readLocalScriptCompat() {
  if (
    localScriptResponseCache &&
    localScriptResponseCache.success &&
    localScriptResponseCache.data
  ) {
    return localScriptResponseCache
  }

  const asyncResponse = await invokeCompat('read-local-script')
  if (asyncResponse && asyncResponse.success && asyncResponse.data) {
    localScriptResponseCache = asyncResponse
    return asyncResponse
  }

  try {
    const syncResponse =
      ipcRenderer.sendSync && ipcRenderer.sendSync('read-local-script-sync')
    if (syncResponse && syncResponse.success && syncResponse.data) {
      localScriptResponseCache = syncResponse
      return syncResponse
    }
  } catch (error) {
    console.warn('sync read local script failed:', error)
  }

  const data = readLocalScriptFromDisk()
  if (data) {
    localScriptResponseCache = { success: true, data }
    return localScriptResponseCache
  }
  return {
    success: false,
    error:
      asyncResponse && asyncResponse.error
        ? asyncResponse.error
        : 'local script not found',
  }
}

/** 转义嵌入 executeJavaScript 的数据，避免特殊字符破坏脚本语法。 */
function jsonLiteralForExecuteJavaScript(value: string) {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/** 在游戏页中执行，不能引用外框作用域中的变量。 */
function injectLocalScript(source: string) {
  if (window.__XIAOCHAO_MICROCLIENT_INJECTED__) {
    if (document.getElementById('xiaochao-app')) return

    const bridge = window.__XIAOCHAO_ENGINEERING__
    if (typeof bridge?.mountPanelShell === 'function') {
      try {
        bridge.mountPanelShell()
      } catch (error) {
        console.error('[xiaochao] remount panel failed:', error)
      }
    }
    return
  }

  const script = document.createElement('script')
  script.textContent = source
  const root = document.body || document.documentElement
  window.__XIAOCHAO_MICROCLIENT_INJECTED__ = true
  try {
    root.appendChild(script)
  } catch (error) {
    delete window.__XIAOCHAO_MICROCLIENT_INJECTED__
    throw error
  }
}

function getLocalScriptInjection(data: string) {
  if (localScriptInjectCache && localScriptInjectCache.data === data) {
    return localScriptInjectCache.code
  }
  const source = jsonLiteralForExecuteJavaScript(data)
  const code = `(${injectLocalScript.toString()})(${source})`
  localScriptInjectCache = { data, code }
  return code
}

/** 读本地小抄脚本并注入当前游戏 webview；失败只打日志，不挡登录。 */
async function loadScript(webview: GameWebview) {
  const pageUrl = webview.getURL()
  const response = await readLocalScriptCompat()
  // const videoPath = remote.getGlobal('videoPath'); // 你的视频文件路径

  if (response.success) {
    // 首次登录会连续跳转；读取脚本期间页面变了就交给下一次 dom-ready 注入。
    if (!webview.isConnected || webview.getURL() !== pageUrl) return
    // const videoFilePath = 'myprotocol:/3.mp4'; // 替换为你实际的3.mp4路径

    const result = webview.executeJavaScript(
      getLocalScriptInjection(response.data),
    )
    if (result && typeof result.catch === 'function') {
      result.catch((error) =>
        console.error('local script injection failed:', error),
      )
    }
  } else {
    console.error(response.error || '本地小抄脚本不可用，已跳过注入')
  }
}

/** 在 webview 里装报告窗口 postMessage 桥。 */
function installReportWindowPageBridge(webview: GameWebview) {
  const code = `(${bindReportWindowMessages.toString()})()`
  const result = webview.executeJavaScript(code)
  if (result && typeof result.catch === 'function') {
    result.catch((error) =>
      console.error('安装小抄原生报告窗口桥接失败：', error),
    )
  }
}

/**
 * 绑定壳层控件与游戏 webview：
 * 顶栏按钮、登录 URL（测试/正式/按大区）、IPC 消息表、F6 开 DevTools、
 * 焦点回交、dom-ready 时注入小抄脚本。
 */
function initElectronFrame() {
  const max = document.getElementById('max')
  if (max) {
    max.addEventListener('click', () => {
      //发送最大化命令
      ipcRenderer.send('window-max')
      //最大化图形切换
      if (max.getAttribute('name') == 'max') {
        max.setAttribute('name', 'min')
      } else {
        max.setAttribute('name', 'max')
      }
      if (max.getAttribute('name') == 'max') {
        max.setAttribute('src', 'res/button_05.png')
      } else {
        max.setAttribute('src', 'res/button_01.png')
      }
    })

    max.addEventListener('mousemove', () => {
      //最大化图形切换
      if (max.getAttribute('name') == 'max') {
        max.setAttribute('src', 'res/button_06.png')
      } else {
        max.setAttribute('src', 'res/button_02.png')
      }
    })
    max.addEventListener('mouseout', () => {
      if (max.getAttribute('name') == 'max') {
        max.setAttribute('src', 'res/button_05.png')
      } else {
        max.setAttribute('src', 'res/button_01.png')
      }
    })
  }

  var min = document.getElementById('min')
  if (min) {
    min.addEventListener('click', () => {
      //发送最小化命令
      ipcRenderer.send('window-min')
    })
  }

  var close = document.getElementById('close')
  if (close) {
    close.addEventListener('click', () => {
      ipcRenderer.send('window-close')
    })
  }
  const feed = document.getElementById('eFeed')
  if (feed) feed.addEventListener('click', () => ipcRenderer.send('e-feed'))
  const office = document.getElementById('eOffice')
  if (office)
    office.addEventListener('click', () => ipcRenderer.send('e-office'))
  const chagre = document.getElementById('eChagre')
  if (chagre) {
    chagre.addEventListener('click', () => {
      const webview = document.querySelector<GameWebview>('#wb')
      if (!webview) return
      webview.executeJavaScript('if(window.OpenPay){ window.OpenPay(); }')
    })
  }
  const clear = document.getElementById('eClear')
  if (clear) clear.addEventListener('click', () => ipcRenderer.send('e-clear'))
  const searchBtn = document.getElementById('eBtn')
  if (searchBtn) {
    searchBtn.addEventListener('click', () => {
      const input = document.querySelector<HTMLInputElement>('#eInput')
      ipcRenderer.send('e-search', input ? input.value : '三国杀OL')
    })
  }
  let setting =
    document.getElementById('icon') ||
    document.getElementById('setting') ||
    document.getElementById('WDVerSion') ||
    document.querySelector<HTMLImageElement>('#topDiv img')
  if (setting) {
    setting.style.setProperty('-webkit-app-region', 'no-drag')
    setting.addEventListener('click', () => {
      ipcRenderer.send('show-context-menu')
    })
    setting.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      ipcRenderer.send('show-context-menu')
    })
  }

  const webview = document.querySelector<GameWebview>('#wb')
  if (!webview) return

  var loginURL = getRemoteGlobalCompat('LoginURL', [])
  var loginForm = Number(getRemoteGlobalCompat('PackageId', 1)) || 1

  if (getRemoteGlobalCompat('IsTest', false)) {
    if (loginForm == 1 || loginForm == 2) {
      webview.src = String(getRemoteGlobalCompat('URLOffTest', ''))
    } else {
      webview.src = String(getRemoteGlobalCompat('URLLYTest', ''))
    }
  } else {
    let src = Array.isArray(loginURL) ? loginURL[loginForm - 1] : loginURL
    if (!src && Array.isArray(loginURL)) src = loginURL[0]
    if (src) {
      src +=
        src.indexOf('?') !== -1
          ? '&t=' + Math.floor(Date.now())
          : '?t=' + Math.floor(Date.now())
      webview.src = src
    }
  }
  //webview.src = 'http://10.225.11.80:8080'
  // 主进程 rendererMsg 分发表：大区切换、执行 JS、改游戏最小宽高
  const msgList: typeof window.msgList = {
    /** 按 PackageId 切登录大区；webview 已就绪用 loadURL，否则改 src。 */
    channel(packageId) {
      const list = Array.isArray(loginURL) ? loginURL : []
      const index = Number(packageId) - 1
      let url = list[index] || list[0]
      if (!url) return
      url += url.indexOf('?') !== -1 ? '&t=' + Date.now() : '?t=' + Date.now()
      try {
        if (developmentWebviewReady) {
          webview.loadURL(url)
          return
        }
      } catch (error) {
        console.warn('切换大区时 loadURL 失败，改为设置 src', error)
      }
      webview.src = url
    },
    executeJS(str) {
      if (typeof str !== 'string' || !str.trim()) return
      const result = webview.executeJavaScript(
        `(()=>{try{${str}}catch(error){console.error('[xiaochao] rendererMsg executeJS failed:',error);}})()`,
      )
      if (result && typeof result.catch === 'function') {
        result.catch((error) =>
          console.error('[xiaochao] rendererMsg executeJS failed:', error),
        )
      }
    },
    changeSize(wh) {
      if (typeof wh !== 'string') return
      const [width, height] = wh.split('*')
      if (!width || !height) return
      webview
        .executeJavaScript(
          `if(window.SystemContext){
                    window.SystemContext.GAME_MIN_WIDTH = ${jsonLiteralForExecuteJavaScript(width)}
                    window.SystemContext.GAME_MIN_HEIGHT = ${jsonLiteralForExecuteJavaScript(height)}
                  }`,
        )
        .then(() => {
          ipcRenderer.send('setBounds')
        })
    },
  }

  window.msgList = msgList
  ipcRenderer.on('rendererMsg', (e, msg: string, param: unknown) => {
    if (hasOwn(msgList, msg)) msgList[msg](param)
  })
  const isDebug = getRemoteGlobalCompat('IsDebug', false)
  webview.setAttribute('IsDebug', String(isDebug))
  if (!webview.__sgsolF6Bound) {
    webview.__sgsolF6Bound = true
    ipcRenderer.on('onF6', () => {
      const openTools = () => {
        try {
          webview.openDevTools()
        } catch (error) {
          console.warn('[xiaochao-dev] 开发者工具要等游戏页就绪后再打开', error)
        }
      }
      if (developmentWebviewReady) openTools()
      else (webview as EventTarget).addEventListener('dom-ready', openTools, { once: true })
    })
  }
  if (!webview.__xcFocusWebviewBound) {
    webview.__xcFocusWebviewBound = true
    // 输入框聚焦时（经 electron_renderer.cjs 的 focusWebview 转发）把原生键盘
    // 焦点和输入法状态交回 webview，修 guest 焦点脱钩导致的中文打不进去。
    webview.addEventListener('ipc-message', (event) => {
      if (event.channel === 'xiaochao-focus-webview') webview.focus()
    })
  }
  webview.addEventListener('dom-ready', function () {
    developmentWebviewReady = true
    installReportWindowPageBridge(webview)
    loadScript(webview)
  })
}

ipcRenderer.on('set-video-path', (event, url) => {
  const index = url.indexOf('?')
  if (index !== -1) {
    url = url.substring(0, index)
  }
  // 创建视频元素
  const webview = document.querySelector<GameWebview>('#wb')
  if (!webview) return
  const safeUrl = jsonLiteralForExecuteJavaScript(url)
  const result = webview.executeJavaScript(
    `(()=>{try{var node=document.getElementById('sgsBgVideo');if(node)node.src=${safeUrl};}catch(error){console.error('[xiaochao] set-video-path failed:',error);}})()`,
  )
  if (result && typeof result.catch === 'function') {
    result.catch((error) =>
      console.error('[xiaochao] set-video-path failed:', error),
    )
  }
})
