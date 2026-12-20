/**
 * 顶部跑马灯（狗托）定位与管理器识别。
 * 屏蔽只拦截跑马灯创建方法并调用原生 HideAllMarquee，不改写节点 visible 属性，
 * 避免误伤共用 ShowMsg / 提示层的聊天泡泡和提示节点。
 */

import type { MethodPatcher } from '../../runtime/method-patch.ts'

type UnknownRecord = Record<string, unknown>

/**
 * 给已定位的跑马灯管理器装上数据入口拦截；开关实时读取 isBlocked，
 * 关闭开关后无需恢复节点状态，下一次调用直接走原方法。
 */
export function installMarqueeDataBlock(
  manager: UnknownRecord,
  isBlocked: () => boolean,
  patcher: MethodPatcher,
): void {
  if (typeof manager[MARQUEE_BANNER_CREATE_METHOD] === 'function') {
    patcher.wrap(
      manager,
      MARQUEE_BANNER_CREATE_METHOD,
      (original) =>
        function (this: UnknownRecord, ...args: unknown[]) {
          if (isBlocked()) return undefined
          return original.apply(this, args)
        },
    )
  }
  for (const key of MARQUEE_ACTIVITY_CREATE_METHODS) {
    if (typeof manager[key] !== 'function') continue
    patcher.wrap(manager, key, (original) => {
      return function (this: UnknownRecord, ...args: unknown[]) {
        const result = original.apply(this, args)
        if (isBlocked() && typeof this.HideAllMarquee === 'function') {
          this.HideAllMarquee.call(this)
        }
        return result
      }
    })
  }
}

/** 普通横幅创建入口：开启时直接丢弃，由 ShowOldMarquee 正常出栈后把数据送进这里。 */
export const MARQUEE_BANNER_CREATE_METHOD = 'ShowMarquee'

/** 活动多行跑马灯在方法内部出栈并建节点，需在原方法出栈后再清场。 */
export const MARQUEE_ACTIVITY_CREATE_METHODS = [
  'intActDataMarquee',
  'ShowNextActMarquee',
] as const

const MARQUEE_EVENTS = [
  'CHAT_MARQUEE_ADD',
  'CHAT_MARQUEE2023_ADD',
  'CHAT_MARQUEE2023_ACT_ADD',
]
const PROMPT_LAYER_MARQUEE_SCAN_MAX = 96

export function isMarqueeManager(
  candidate?: UnknownRecord | null,
): candidate is UnknownRecord {
  return (
    typeof candidate?.ShowMarquee === 'function' &&
    typeof candidate.HideAllMarquee === 'function'
  )
}

export function findMarqueeManagerFromEvents(
  dispatcher: UnknownRecord | null,
): UnknownRecord | null {
  const events = asRecord(dispatcher?._events)
  if (!events) return null
  for (const name of MARQUEE_EVENTS) {
    const manager = managerFromEventBucket(events[name])
    if (manager) return manager
  }
  for (const key of Object.keys(events)) {
    if (!/MARQUEE/i.test(key)) continue
    const manager = managerFromEventBucket(events[key])
    if (manager) return manager
  }
  return null
}

function managerFromEventBucket(bucket: unknown): UnknownRecord | null {
  if (!bucket) return null
  for (const listener of Array.isArray(bucket) ? bucket : [bucket]) {
    const caller = asRecord(asRecord(listener)?.caller)
    if (isMarqueeManager(caller)) return caller
  }
  return null
}

/** 浏览器里分发器监听未必可读时，从 PromptLayer 子树按方法特征找回管理器。 */
export function findMarqueeManagerFromPromptLayer(
  promptLayer: UnknownRecord | null,
): UnknownRecord | null {
  if (!promptLayer || promptLayer.destroyed) return null
  const stack: UnknownRecord[] = [promptLayer]
  const seen = new Set<unknown>()
  let scanned = 0
  while (stack.length > 0 && scanned < PROMPT_LAYER_MARQUEE_SCAN_MAX) {
    const node = stack.pop()
    if (!node || node.destroyed || seen.has(node)) continue
    seen.add(node)
    scanned += 1
    if (isMarqueeManager(node)) return node
    const childCount = Number(node.numChildren ?? 0)
    const getChildAt = node.getChildAt
    if (Number.isInteger(childCount) && typeof getChildAt === 'function') {
      for (let index = 0; index < childCount; index += 1) {
        const child = asRecord(getChildAt.call(node, index))
        if (child) stack.push(child)
      }
    }
  }
  return null
}

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null &&
    (typeof value === 'object' || typeof value === 'function')
    ? (value as UnknownRecord)
    : null
}
