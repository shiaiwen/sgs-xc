const backgroundColor = '#000000'

// 窗口和游戏页使用同一底色，首帧绘制后再显示窗口。
function loadShell(window) {
  window.once('ready-to-show', () => window.show())
  const syncMaximized = () => {
    window.webContents.send('window-maximized', window.isMaximized())
  }
  window.on('maximize', syncMaximized)
  window.on('unmaximize', syncMaximized)
  window.webContents.on('did-finish-load', syncMaximized)
  window.loadFile('./index_wd.html')
}

// 退出全屏或最大化后再设置普通窗口尺寸，避免还原时覆盖新尺寸。
function applyResolution(window, size) {
  if (window.isDestroyed()) return
  if (window.isFullScreen()) {
    window.once('leave-full-screen', () => applyResolution(window, size))
    window.setFullScreen(false)
    return
  }
  if (window.isMaximized()) {
    window.once('unmaximize', () => applyResolution(window, size))
    window.unmaximize()
    return
  }
  const { width, height } = size
  const bounds = window.getBounds()
  const { workArea } = require('electron').screen.getDisplayMatching(bounds)
  const x = Math.max(
    workArea.x,
    Math.min(bounds.x, workArea.x + workArea.width - width),
  )
  const y = Math.max(
    workArea.y,
    Math.min(bounds.y, workArea.y + workArea.height - height),
  )
  window.setBounds({ x, y, width, height })
  window.webContents.send('rendererMsg', 'changeSize', `${width}*${height}`)
}

module.exports = { backgroundColor, loadShell, applyResolution }
