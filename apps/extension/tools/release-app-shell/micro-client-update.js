/**
 * 微端更新：后台下载新脚本换进用户目录，不刷新游戏页；游戏页里的小抄问到新版就绪后，
 * 自己挑不打牌的时候刷新。外壳有新版时后台准备整包，正常退出后替换。
 */
const { spawn } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const https = require('https')
const path = require('path')
/** 整包更新才需要；勿顶层 require，缺文件时不应拖垮主进程启动。 */
function loadWindowsMicroClientUpdater() {
  const updaterModulePath = path.join(__dirname, 'micro-client-updater.js')
  if (!fs.existsSync(updaterModulePath)) {
    throw new Error(
      '缺少微端更新辅助模块 micro-client-updater.js（请重新安装完整包）',
    )
  }
  try {
    return require('./micro-client-updater')
  } catch (error) {
    const message = error && error.message ? error.message : String(error)
    throw new Error(
      '无法加载微端更新辅助模块 micro-client-updater.js: ' + message,
    )
  }
}

const MANIFEST_URL = 'https://95chong.cn/api/xiaochao-version'
const APP_URL = 'https://xc.95chong.cn/downloads/app.zip'
/** 稳定地址：勿在常量上加会变的 query；下载时再临时加 t= 防缓存。 */
const SCRIPT_URL = 'https://xc.95chong.cn/downloads/xiaochao.js'
const REQUEST_TIMEOUT_MS = 15000
const DOWNLOAD_TIMEOUT_MS = 120000
const MAX_UPDATE_BYTES = 100 * 1024 * 1024
const MAX_SCRIPT_BYTES = 8 * 1024 * 1024
const MAX_REDIRECTS = 5
/** 和小抄里 MICRO_CLIENT_UPDATE_STATUS_CHANNEL 一致。 */
const UPDATE_STATUS_CHANNEL = 'xiaochao-update-status'
const MANUAL_CHECK_THROTTLE_MS = 5000
/** 脚本下载出错后过多久自己再试一次，每个版本只自动重试一次。 */
const SCRIPT_RETRY_DELAY_MS = 2 * 60 * 1000

function sha256File(filePath) {
  return crypto
    .createHash('sha256')
    .update(fs.readFileSync(filePath))
    .digest('hex')
}

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

function compareVersions(left, right) {
  const leftParts = String(left || '0')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0)
  const rightParts = String(right || '0')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0)
  const length = Math.max(leftParts.length, rightParts.length)
  for (let index = 0; index < length; index += 1) {
    if ((leftParts[index] || 0) > (rightParts[index] || 0)) return 1
    if ((leftParts[index] || 0) < (rightParts[index] || 0)) return -1
  }
  return 0
}

function requestBuffer(
  url,
  maxBytes,
  timeoutMs = REQUEST_TIMEOUT_MS,
  onProgress,
  redirectCount = 0,
) {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const client = target.protocol === 'http:' ? http : https
    let settled = false
    let received = 0
    let responseLength = 0
    const chunks = []
    let timeout
    const finish = (error, result) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      if (error) reject(error)
      else resolve(result)
    }
    const request = client.get(target, (response) => {
      const statusCode = response.statusCode || 0
      if (statusCode >= 300 && statusCode < 400 && response.headers.location) {
        if (redirectCount >= MAX_REDIRECTS) {
          response.resume()
          finish(new Error('too many redirects while downloading update'))
          return
        }
        response.resume()
        requestBuffer(
          new URL(response.headers.location, target).toString(),
          maxBytes,
          timeoutMs,
          onProgress,
          redirectCount + 1,
        ).then(
          (result) => finish(null, result),
          (error) => finish(error),
        )
        return
      }
      responseLength = Number(response.headers['content-length'])
      if (
        maxBytes &&
        Number.isFinite(responseLength) &&
        responseLength > maxBytes
      ) {
        response.resume()
        finish(new Error('update response is too large'))
        return
      }
      if (onProgress) onProgress({ received, total: responseLength })
      response.on('data', (chunk) => {
        received += chunk.length
        if (maxBytes && received > maxBytes) {
          request.destroy(new Error('update response is too large'))
          return
        }
        chunks.push(chunk)
        if (onProgress) onProgress({ received, total: responseLength })
      })
      response.on('end', () => {
        if (Number.isFinite(responseLength) && received !== responseLength) {
          finish(
            new Error(
              `incomplete update response (${received}/${responseLength} bytes)`,
            ),
          )
          return
        }
        finish(null, { statusCode, body: Buffer.concat(chunks) })
      })
      response.on('aborted', () =>
        finish(new Error('update response was interrupted')),
      )
      response.on('error', (error) => finish(error))
    })
    timeout = setTimeout(() => {
      request.destroy(
        new Error(
          `request timed out after ${Math.round(timeoutMs / 1000)} seconds`,
        ),
      )
    }, timeoutMs)
    request.setTimeout(timeoutMs, () => {
      request.destroy(
        new Error(
          `connection idle for ${Math.round(timeoutMs / 1000)} seconds`,
        ),
      )
    })
    request.on('error', (error) => finish(error))
  })
}

/** 检查更新直接请求版本接口，不再用浏览器打开页面再抠正文。 */
async function fetchJson(url) {
  const { statusCode, body } = await requestBuffer(url, 1024 * 1024)
  if (statusCode !== 200)
    throw new Error(`Failed to get '${url}' (${statusCode})`)
  try {
    return JSON.parse(body.toString('utf8'))
  } catch (error) {
    throw new Error(
      `invalid JSON response from '${url}': ${error.message || error}`,
    )
  }
}

function downloadFile(url, localFilePath, onProgress) {
  return requestBuffer(
    url,
    MAX_UPDATE_BYTES,
    DOWNLOAD_TIMEOUT_MS,
    onProgress,
  ).then(({ statusCode, body }) => {
    if (statusCode !== 200)
      throw new Error(`Failed to get '${url}' (${statusCode})`)
    fs.mkdirSync(path.dirname(localFilePath), { recursive: true })
    fs.writeFileSync(localFilePath, body)
  })
}

function isValidAppManifest(manifest) {
  return (
    Boolean(manifest) &&
    /^\d+\.\d+\.\d+$/.test(String(manifest.version || '')) &&
    String(manifest.appUrl || '').split('?')[0] === APP_URL &&
    /^[a-f0-9]{64}$/.test(String(manifest.appSha256 || ''))
  )
}

/** 脚本级无感热更：稳定 scriptUrl + sha256。 */
function isValidScriptManifest(manifest) {
  return (
    Boolean(manifest) &&
    /^\d+\.\d+\.\d+$/.test(String(manifest.version || '')) &&
    String(manifest.scriptUrl || '').split('?')[0] === SCRIPT_URL &&
    /^[a-f0-9]{64}$/.test(String(manifest.scriptSha256 || ''))
  )
}

function isValidManifest(manifest) {
  return isValidAppManifest(manifest) || isValidScriptManifest(manifest)
}

function readScriptVersion(scriptPath) {
  try {
    if (!scriptPath || !fs.existsSync(scriptPath)) return ''
    const text = fs.readFileSync(scriptPath, 'utf8')
    const match = text.match(/@version\s+(\d+\.\d+\.\d+)/)
    return match ? match[1] : ''
  } catch (error) {
    return ''
  }
}

function readScriptVersionFromText(text) {
  const match = String(text || '').match(/@version\s+(\d+\.\d+\.\d+)/)
  return match ? match[1] : ''
}

/** 用户目录里的脚本和安装包里的脚本都看，取读得到的较新号。读不到就不拿 0.0.0 充数。 */
function readLocalScriptVersion(getScriptPath) {
  const versions = [
    readScriptVersion(getScriptPath()),
    readScriptVersion(path.join(__dirname, 'xiaochao.js')),
  ].filter((version) => /^\d+\.\d+\.\d+$/.test(version))
  return versions.reduce(
    (best, version) =>
      best && compareVersions(version, best) <= 0 ? best : version,
    '',
  )
}

/** 壳版本写在 package.json 的 xiaochaoShellVersion，是个整数；没有这个字段的旧壳当成 0。 */
function readShellVersion() {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'),
    )
    return normalizeShellVersion(pkg.xiaochaoShellVersion)
  } catch (error) {
    return 0
  }
}

function normalizeShellVersion(value) {
  const version = Number(value)
  return Number.isSafeInteger(version) && version > 0 ? version : 0
}

function writeScriptAtomically(scriptPath, body) {
  const directory = path.dirname(scriptPath)
  const tempPath = path.join(directory, `xiaochao.js.${process.pid}.hot.tmp`)
  fs.mkdirSync(directory, { recursive: true })
  fs.writeFileSync(tempPath, body)
  if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath)
  fs.renameSync(tempPath, scriptPath)
}

/**
 * 正式包启动后检查门户清单。
 * 脚本：scriptUrl → 写入 userData/xiaochao.js → 清缓存，等游戏页自己刷新（无确认、无 UAC）。
 * 整包：外壳落后或缺少独立脚本时，校验 app.zip，退出时重新检查静默开关。
 * 传了 ipcMain 才登记进度通道；不登记时游戏页里的小抄只提示手动更新。
 */
function scheduleMicroClientUpdate(deps) {
  const {
    app,
    getMainWindow,
    logMessage,
    getScriptPath,
    clearLocalScriptCache,
    notifyScriptStaged,
    ipcMain,
  } = deps
  if (process.platform !== 'win32') return

  let pendingPackage = null
  const localShellVersion = readShellVersion()
  /** 不装整包就换不上的线上版本，例如清单里没有可用的脚本地址；成功或重新检查时清空。下载出错不算，过一会儿会再试。 */
  let failedVersion = ''
  /** 整包无法自动准备时，游戏页才提示手动安装。 */
  /** 线上要求更新外壳时记下线上版本，游戏页据此提示手动装整包。 */
  let shellUpdateVersion = ''
  const injectedVersionCache = {
    sourcePath: '',
    mtimeMs: -1,
    size: -1,
    version: '',
  }

  /** 下次刷新游戏页时会注入的脚本版本：用户目录有脚本就用它，否则用安装包里的。 */
  function readInjectedScriptVersion() {
    const userScriptPath = getScriptPath()
    const sourcePath =
      userScriptPath && fs.existsSync(userScriptPath)
        ? userScriptPath
        : path.join(__dirname, 'xiaochao.js')
    try {
      const stat = fs.statSync(sourcePath)
      if (
        injectedVersionCache.sourcePath === sourcePath &&
        injectedVersionCache.mtimeMs === stat.mtimeMs &&
        injectedVersionCache.size === stat.size
      ) {
        return injectedVersionCache.version
      }
      const version = readScriptVersion(sourcePath)
      Object.assign(injectedVersionCache, {
        sourcePath,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        version,
      })
      return version
    } catch (error) {
      return ''
    }
  }

  app.once('quit', () => {
    if (!pendingPackage || !deps.silentUpdateEnabled()) return
    try {
      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          pendingPackage.command,
        ],
        {
          cwd: app.getPath('userData'),
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        },
      )
      child.on('error', (error) =>
        logMessage('micro-client updater failed: ' + error.message),
      )
      child.unref()
    } catch (error) {
      logMessage('micro-client updater failed: ' + error.message)
    }
  })
  let running = false
  let queued = false
  let lastCheckAt = 0

  function arm(target) {
    if (!target || target.isDestroyed?.() || target.__xcUpdateCheckArmed) return
    target.__xcUpdateCheckArmed = true
    const kick = () => {
      queueCheck()
    }
    target.on?.('show', kick)
    target.on?.('focus', kick)
    target.webContents?.on?.('did-finish-load', kick)
  }

  function queueCheck() {
    if (!deps.silentUpdateEnabled()) return
    const now = Date.now()
    if (now - lastCheckAt < MANUAL_CHECK_THROTTLE_MS && lastCheckAt !== 0)
      return
    arm(getMainWindow())
    if (running) {
      queued = true
      return
    }
    running = true
    lastCheckAt = now
    run()
      .catch((error) => {
        logMessage(`micro-client update failed: ${error.message}`)
      })
      .finally(() => {
        running = false
        if (queued) {
          queued = false
          lastCheckAt = 0
          queueCheck()
        }
      })
  }

  setTimeout(queueCheck, 500)
  setTimeout(queueCheck, 8000)

  if (ipcMain && typeof ipcMain.handle === 'function') {
    ipcMain.removeHandler(UPDATE_STATUS_CHANNEL)
    ipcMain.handle(UPDATE_STATUS_CHANNEL, (_event, request) => {
      if (typeof request?.silent === 'boolean') {
        deps.setSilentUpdate(request.silent)
        lastCheckAt = 0
        if (request.silent) queueCheck()
      }
      if (request && request.check === true) {
        failedVersion = ''
        lastCheckAt = 0
        queueCheck()
      }
      return {
        silent: deps.silentUpdateEnabled(),
        supported: true,
        scriptVersion: readInjectedScriptVersion(),
        failedVersion,
        shellUpdateVersion,
      }
    })
  }

  /** 无感：下载脚本 → userData → 清缓存，不刷新游戏页。失败只记日志，不弹窗。 */
  async function applySilentScriptHotUpdate(manifest) {
    const scriptPath = getScriptPath()
    if (!scriptPath) {
      logMessage('micro-client script hot update skipped: scriptPath empty')
      return false
    }
    const downloadUrl = new URL(manifest.scriptUrl)
    downloadUrl.searchParams.set('t', String(Date.now()))
    logMessage(
      `micro-client script hot update downloading ${downloadUrl.toString()}`,
    )
    const { statusCode, body } = await requestBuffer(
      downloadUrl.toString(),
      MAX_SCRIPT_BYTES,
      DOWNLOAD_TIMEOUT_MS,
    )
    if (statusCode !== 200) {
      throw new Error(`script download failed (${statusCode})`)
    }
    if (sha256Buffer(body) !== String(manifest.scriptSha256)) {
      throw new Error('script sha256 mismatch')
    }
    const remoteVersion = readScriptVersionFromText(body.toString('utf8'))
    if (
      !remoteVersion ||
      compareVersions(remoteVersion, manifest.version) < 0
    ) {
      throw new Error(
        `script @version invalid or older than manifest (${remoteVersion || 'none'})`,
      )
    }
    const latestLocalVersion = readLocalScriptVersion(getScriptPath)
    if (
      latestLocalVersion &&
      compareVersions(remoteVersion, latestLocalVersion) <= 0
    ) {
      logMessage(
        `micro-client script already current before write, script=${latestLocalVersion}`,
      )
      return true
    }
    if (!deps.silentUpdateEnabled()) return false
    writeScriptAtomically(scriptPath, body)
    if (typeof clearLocalScriptCache === 'function') clearLocalScriptCache()
    if (typeof notifyScriptStaged === 'function') {
      try {
        notifyScriptStaged()
      } catch (error) {
        logMessage(`micro-client script staged notify failed: ${error.message}`)
      }
    }
    logMessage(
      `micro-client script staged v${remoteVersion}, waiting for page reload (silent, no UAC)`,
    )
    return true
  }

  async function run() {
    const currentVersion = readLocalScriptVersion(getScriptPath)
    logMessage(
      `micro-client update check started, script=${currentVersion}, shell=${localShellVersion}`,
    )
    let manifest
    try {
      manifest = await fetchJson(`${MANIFEST_URL}?t=${Date.now()}`)
    } catch (error) {
      logMessage(
        `micro-client manifest fetch failed, skip update check: ${error.message}`,
      )
      return
    }
    if (!isValidManifest(manifest)) {
      logMessage('micro-client manifest invalid')
      return
    }

    if (!deps.silentUpdateEnabled()) return
    const shellOutdated =
      normalizeShellVersion(manifest.shellVersion) > localShellVersion
    const scriptOutdated =
      !currentVersion || compareVersions(manifest.version, currentVersion) > 0
    const needsPackage =
      shellOutdated ||
      (scriptOutdated &&
        !isValidScriptManifest(manifest) &&
        normalizeShellVersion(manifest.shellVersion) >= localShellVersion)
    if (!needsPackage || pendingPackage?.hash !== manifest.appSha256)
      pendingPackage = null
    shellUpdateVersion = ''
    failedVersion = ''
    const staging =
      needsPackage && !pendingPackage
        ? stagePackage(manifest).catch((error) => {
            logMessage('micro-client package staging failed: ' + error.message)
            shellUpdateVersion = manifest.version
            scheduleScriptRetry('app:' + manifest.appSha256)
          })
        : null
    if (scriptOutdated && isValidScriptManifest(manifest)) {
      try {
        if (!(await applySilentScriptHotUpdate(manifest)))
          failedVersion = manifest.version
      } catch (error) {
        logMessage('micro-client script hot update failed: ' + error.message)
        scheduleScriptRetry(manifest.version)
      }
    }
    await staging
    if (scriptOutdated && !isValidScriptManifest(manifest) && !pendingPackage)
      failedVersion = manifest.version
  }

  function scheduleScriptRetry(version) {
    if (retriedVersions.has(version)) return
    retriedVersions.add(version)
    setTimeout(() => {
      lastCheckAt = 0
      queueCheck()
    }, SCRIPT_RETRY_DELAY_MS)
  }

  async function stagePackage(manifest) {
    if (!app.isPackaged || !isValidAppManifest(manifest))
      throw new Error('full package unavailable')
    const directory = path.join(app.getPath('userData'), 'xiaochao-update')
    const hash = manifest.appSha256
    const archivePath = path.join(directory, 'app-' + hash + '.zip')
    if (!fs.existsSync(archivePath) || sha256File(archivePath) !== hash) {
      const url = new URL(manifest.appUrl)
      url.searchParams.set('t', String(Date.now()))
      const temp = archivePath + '.' + process.pid + '.tmp'
      try {
        await downloadFile(url.toString(), temp)
        if (sha256File(temp) !== hash) throw new Error('app sha256 mismatch')
        fs.renameSync(temp, archivePath)
      } finally {
        if (fs.existsSync(temp)) fs.unlinkSync(temp)
      }
    }
    if (!deps.silentUpdateEnabled()) return
    const { buildWindowsMicroClientUpdater } = loadWindowsMicroClientUpdater()
    const command = buildWindowsMicroClientUpdater({
      parentPid: process.pid,
      archivePath,
      resourcesPath: process.resourcesPath,
      hash,
      shellVersion: normalizeShellVersion(manifest.shellVersion),
      localShellVersion,
    })
    pendingPackage = { hash, command }
    logMessage('micro-client package staged for exit: ' + manifest.version)
  }
}

module.exports = {
  scheduleMicroClientUpdate,
  fetchJson,
  compareVersions,
  isValidManifest,
  isValidScriptManifest,
  isValidAppManifest,
  readScriptVersion,
  SCRIPT_URL,
  APP_URL,
}
