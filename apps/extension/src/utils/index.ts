/** 判空时保留 0、false 等有效值。配置项可用 strict 模式保留空集合和空白字符串。 */
export function isEmpty(value: unknown, { strict = false }: { strict?: boolean } = {}): boolean {
  if (value === null || value === undefined || value === '') return true
  if (strict) return false

  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  if (value instanceof Map || value instanceof Set) return value.size === 0
  if (typeof value !== 'object') return false

  // 只检查普通对象，避免把 Date 等没有可枚举属性的实例判为空。
  const proto = Object.getPrototypeOf(value)
  return (proto === Object.prototype || proto === null) && Object.keys(value).length === 0
}

/** 最后一次调用后等待 delay 毫秒执行，调用 cancel 可取消待执行的回调。 */
export function debounce(
  globalObject: Pick<Window, 'setTimeout' | 'clearTimeout'>,
  callback: () => void,
  delay: number,
) {
  let timer: number | undefined

  function cancel() {
    if (timer === undefined) return
    globalObject.clearTimeout(timer)
    timer = undefined
  }

  function wrapped() {
    cancel()
    timer = globalObject.setTimeout(() => {
      timer = undefined
      callback()
    }, delay)
  }

  wrapped.cancel = cancel
  return wrapped
}
