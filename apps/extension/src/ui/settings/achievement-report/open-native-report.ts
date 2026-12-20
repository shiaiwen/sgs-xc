const OPEN_REPORT_MESSAGE = 'xiaochao-open-report-window'
const OPEN_REPORT_RESULT_MESSAGE = 'xiaochao-open-report-window-result'
const OPEN_REPORT_TIMEOUT_MS = 10_000

/** 通知微端外壳用独立原生窗口打开报表；超时或外壳不支持时返回 false。 */
export function openNativeReport(html: string): Promise<boolean> {
  const requestId = crypto.getRandomValues(new Uint32Array(4)).join('-')
  const url = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
  const targetOrigin = window.origin === 'null' ? '*' : window.origin

  return new Promise((resolve) => {
    function finish(success: boolean): void {
      window.clearTimeout(timer)
      window.removeEventListener('message', receive)
      resolve(success)
    }

    function receive(event: MessageEvent): void {
      if (event.source !== window) return
      const data = event.data
      if (
        data?.type === OPEN_REPORT_RESULT_MESSAGE &&
        data.requestId === requestId
      ) {
        finish(data.success === true)
      }
    }

    const timer = window.setTimeout(
      () => finish(false),
      OPEN_REPORT_TIMEOUT_MS,
    )
    window.addEventListener('message', receive)
    window.postMessage(
      { type: OPEN_REPORT_MESSAGE, requestId, url },
      targetOrigin,
    )
  })
}
