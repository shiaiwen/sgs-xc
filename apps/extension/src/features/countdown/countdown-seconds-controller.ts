/**
 * 倒计时秒数显示：在游戏进度条旁叠加剩余秒数 Label，不改动游戏自带进度条。
 * 受 display.countdownEnabled 控制；轮询时只绑定最接近舞台中心的活动实例以免闪烁。
 */

import type { XiaochaoConfigStore } from '../../config/config-store'
import { everyInterval } from '../../runtime/shared-ticker.ts'
import { COUNTDOWN_SYNC_MS } from '../../const/poll-intervals.ts'
import {
  locateGameScene,
  type GameRuntimeWindow,
} from '../seat-display/game-scene-locator.ts'
import type { GameEventBus } from '../../runtime/game-event-bus.ts'

interface CountdownTextNode {
  visible?: boolean
  destroyed?: boolean
  parent?: LayaDisplayNode | null
  x?: number
  y?: number
  width?: number
  height?: number
  label?: string
  labelSize?: number
  text?: string
  fontSize?: number
  bold?: boolean
  color?: string
  stroke?: number
  strokeColor?: string
  align?: string
  valign?: string
  mouseEnabled?: boolean
  zOrder?: number
  name?: string
  pos?: (x: number, y: number) => void
  __xiaochaoCountdownSeconds?: boolean
  __xiaochaoCountdownValue?: string
  removeSelf?: () => void
  destroy?: (destroyChildren?: boolean) => void
}

interface LayaDisplayNode {
  RemainValue?: unknown
  countdownTimer?: LayaDisplayNode
  reserveTime?: number
  reserveTimeMax?: number
  onReserveTime?: boolean
  tweenPos?: number
  countTween?: unknown
  x?: number
  y?: number
  width?: number
  height?: number
  scaleX?: number
  visible?: boolean
  alpha?: number
  destroyed?: boolean
  parent?: LayaDisplayNode | null
  localToGlobal?: (
    point: { x: number; y: number },
    createNewPoint?: boolean,
  ) => { x: number; y: number }
  _children?: Array<LayaDisplayNode | CountdownTextNode>
  numChildren?: number
  getChildAt?: (index: number) => LayaDisplayNode | null
  addChild?: (child: CountdownTextNode) => unknown
}

type DisplayConstructor = new () => CountdownTextNode

interface CountdownRuntimeWindow extends Window {
  Laya?: {
    stage?: LayaDisplayNode
    Label?: DisplayConstructor
    Text?: DisplayConstructor
    ClassUtils?: {
      getClass?: (className: string) => DisplayConstructor | undefined
    }
  }
}

/**
 * 独立实现进度条旁的剩余秒数。
 * 游戏自己的进度条保持原样；本控制器只创建和管理小抄附加的文字节点。
 */
export function installCountdownSecondsController(
  configStore: XiaochaoConfigStore,
  globalObject: CountdownRuntimeWindow = window,
  gameEvents?: GameEventBus,
): () => void {
  let enabled = configStore.get('display.countdownEnabled')
  const secondsByCountdown = new Map<LayaDisplayNode, CountdownTextNode>()
  let primaryCountdown: LayaDisplayNode | null = null

  const synchronize = () => {
    if (!enabled) {
      for (const secondsText of secondsByCountdown.values())
        destroyTextNode(secondsText)
      secondsByCountdown.clear()
      primaryCountdown = null
      return
    }
    const stage = globalObject.Laya?.stage
    if (!stage) return
    const activeCountdowns = new Set<LayaDisplayNode>()
    const candidates: LayaDisplayNode[] = []

    visitDisplayTree(stage, (node) => {
      if (!isCountdownDisplay(node)) return
      removeDuplicateSecondsTexts(node, secondsByCountdown.get(node))
      if (isVisiblyAttached(node, stage)) candidates.push(node)
    })

    // 游戏会把未使用的倒计时组件留在显示树中复用。只选择最接近舞台水平中心的
    // 活动进度条，避免给左下角的缓存组件也添加数字。
    // 同一阶段可能同时残留多个可见倒计时实例。优先沿用当前实例，避免轮询
    // 在两个候选间反复销毁/创建文字，造成数字明显闪烁。
    const countdown =
      primaryCountdown && candidates.includes(primaryCountdown)
        ? primaryCountdown
        : selectPrimaryCountdown(candidates, stage)
    primaryCountdown = countdown
    if (countdown) {
      activeCountdowns.add(countdown)

      let secondsText = secondsByCountdown.get(countdown)
      if (secondsText?.destroyed) {
        secondsByCountdown.delete(countdown)
        secondsText = undefined
      }
      if (!secondsText) {
        secondsText = createSecondsText(globalObject)
        if (secondsText) {
          secondsText.visible = false
          secondsByCountdown.set(countdown, secondsText)
        }
      }
      if (secondsText) {
        if (secondsText.parent !== countdown) countdown.addChild?.(secondsText)
        layoutSecondsText(secondsText, countdown)
        updateSecondsText(secondsText, countdown)
      }
    }

    for (const [countdown, secondsText] of secondsByCountdown) {
      if (!activeCountdowns.has(countdown)) {
        destroyTextNode(secondsText)
        secondsByCountdown.delete(countdown)
      }
    }
    if (!countdown) primaryCountdown = null
  }

  const unsubscribe = configStore.subscribe(
    'display.countdownEnabled',
    ({ value }) => {
      enabled = Boolean(value)
      synchronize()
    },
  )

  /** 每秒只做廉价更新：已定位的倒计时节点仍有效时直接改秒数，不做整树遍历。 */
  const tickSeconds = () => {
    if (!enabled) {
      synchronize()
      return
    }
    const stage = globalObject.Laya?.stage
    if (!stage) return
    if (primaryCountdown && isVisiblyAttached(primaryCountdown, stage)) {
      const secondsText = secondsByCountdown.get(primaryCountdown)
      if (
        secondsText &&
        !secondsText.destroyed &&
        secondsText.parent === primaryCountdown
      ) {
        updateSecondsText(secondsText, primaryCountdown)
        return
      }
      // 游戏复用进度条时可能清空子节点，缓存文字已脱离显示树，交给 synchronize 重挂。
    }
    // 缓存的倒计时失效（切场景/阶段变化）才重新整树定位一次。
    // 不在牌局时没有倒计时条，不做整树遍历。
    if (!locateGameScene(globalObject as GameRuntimeWindow)) return
    synchronize()
  }

  let stopSynchronizing: (() => void) | null = null
  const ensureSynchronizing = () => {
    if (stopSynchronizing) return
    stopSynchronizing = everyInterval(
      '倒计时秒数',
      COUNTDOWN_SYNC_MS,
      tickSeconds,
      { visualOnly: true },
      globalObject,
    )
  }
  const stopGameEvents =
    gameEvents?.subscribe((event) => {
      if (
        event.type === 'game-started' ||
        event.type === 'game-reconnected' ||
        event.type === 'game-ended'
      ) {
        synchronize()
      }
    }) ?? (() => {})
  // 常驻 800ms 轻量轮询兜底：非牌局只查一次场景；漏接 game-started 或同房再开时也能自动挂上。
  ensureSynchronizing()
  synchronize()

  return () => {
    stopSynchronizing?.()
    stopGameEvents()
    unsubscribe()
    secondsByCountdown.forEach(destroyTextNode)
    secondsByCountdown.clear()
  }
}

function isVisiblyAttached(
  node: LayaDisplayNode,
  stage: LayaDisplayNode,
): boolean {
  let current: LayaDisplayNode | null | undefined = node
  let depth = 0
  while (current && depth++ < 20) {
    if (
      current.destroyed === true ||
      current.visible === false ||
      Number(current.alpha ?? 1) <= 0
    ) {
      return false
    }
    if (current === stage) return true
    current = current.parent
  }
  return false
}

/** 从候选中选出最接近舞台水平中心的活动倒计时。 */
function selectPrimaryCountdown(
  candidates: readonly LayaDisplayNode[],
  stage: LayaDisplayNode,
): LayaDisplayNode | null {
  if (!candidates.length) return null
  const stageWidth = Number(stage.width) || 1920
  const centralCandidates = candidates.filter((candidate) => {
    const position = readGlobalPosition(candidate)
    const width = Math.max(0, Number(candidate.width ?? 0))
    const height = Math.max(0, Number(candidate.height ?? 0))
    // 不能用中心点判断：左侧缓存组件可能有很大的逻辑宽度。主进度条本体的
    // 左上角必须已经位于画面中央，同时具有正常的横向进度条尺寸。
    return (
      position.x >= Math.max(100, stageWidth * 0.2) &&
      position.x <= stageWidth * 0.75 &&
      position.y >= 0 &&
      width >= 120 &&
      height > 0
    )
  })
  if (!centralCandidates.length) return null
  return [...centralCandidates].sort(
    (left, right) =>
      countdownPositionScore(right, stageWidth) -
      countdownPositionScore(left, stageWidth),
  )[0]
}

function countdownPositionScore(
  node: LayaDisplayNode,
  stageWidth: number,
): number {
  const position = readGlobalPosition(node)
  const width = Math.max(0, Number(node.width ?? 0))
  const centerX = position.x + width / 2
  // 出牌阶段主进度条位于画面上方；顶部位置优先级高于水平居中程度。
  return (
    -Math.max(0, position.y) * 4 - Math.abs(centerX - stageWidth / 2) * 0.25
  )
}

function readGlobalPosition(node: LayaDisplayNode): { x: number; y: number } {
  if (typeof node.localToGlobal === 'function') {
    try {
      const point = node.localToGlobal({ x: 0, y: 0 }, true)
      if (Number.isFinite(point?.x) && Number.isFinite(point?.y)) {
        return { x: Number(point.x), y: Number(point.y) }
      }
    } catch {
      // 某些旧 Laya 版本要求 Point 实例，回退到父链坐标。
    }
  }
  let x = 0
  let y = 0
  let scaleX = 1
  let current: LayaDisplayNode | null | undefined = node
  let depth = 0
  while (current && depth++ < 20) {
    x += Number(current.x ?? 0) * scaleX
    y += Number(current.y ?? 0)
    scaleX *= Number(current.scaleX ?? 1) || 1
    current = current.parent
  }
  return { x, y }
}

/** 判断节点是否为带 RemainValue 的倒计时进度条。 */
function isCountdownDisplay(node: LayaDisplayNode): boolean {
  return (
    typeof node.RemainValue === 'number' &&
    Number.isFinite(node.RemainValue) &&
    typeof node.addChild === 'function'
  )
}

/** 创建用于显示剩余秒数的 Label/Text 节点。 */
function createSecondsText(
  globalObject: CountdownRuntimeWindow,
): CountdownTextNode | null {
  const laya = globalObject.Laya
  const constructors = [
    laya?.ClassUtils?.getClass?.('SgsText'),
    laya?.ClassUtils?.getClass?.('SgsLabel'),
    laya?.Label,
    laya?.Text,
  ].filter((Constructor): Constructor is DisplayConstructor =>
    Boolean(Constructor),
  )
  for (const Constructor of constructors) {
    try {
      const textNode = new Constructor()
      textNode.labelSize = 18
      textNode.fontSize = 18
      textNode.bold = true
      textNode.color = '#ffe2a3'
      textNode.stroke = 2
      textNode.strokeColor = '#201406'
      textNode.align = 'center'
      textNode.valign = 'middle'
      textNode.mouseEnabled = false
      textNode.zOrder = 1000
      textNode.name = 'xiaochao-countdown-seconds'
      textNode.__xiaochaoCountdownSeconds = true
      return textNode
    } catch {
      // 某些游戏组件构造函数要求内部参数，继续尝试 Laya 原生文字组件。
    }
  }
  return null
}

/** 秒数文字跟随进度条宽度水平居中，避免使用默认 (0,0) 坐标压住进度条左端。 */
function layoutSecondsText(
  textNode: CountdownTextNode,
  countdown: LayaDisplayNode,
): void {
  const width = Math.max(40, Number(countdown.width) || 0)
  const height = 22
  const x = 0
  const y = Math.floor(((Number(countdown.height) || height) - height) / 2) - 1
  textNode.width = width
  textNode.height = height
  if (typeof textNode.pos === 'function') textNode.pos(x, y)
  else {
    textNode.x = x
    textNode.y = y
  }
}

/** 热更新或重复初始化时只保留当前控制器登记的一个节点。 */
function removeDuplicateSecondsTexts(
  countdown: LayaDisplayNode,
  currentText: CountdownTextNode | undefined,
): void {
  const children = Array.isArray(countdown._children) ? countdown._children : []
  for (const child of children) {
    const candidate = child as CountdownTextNode
    if (candidate === currentText) continue
    if (
      candidate.__xiaochaoCountdownSeconds === true ||
      candidate.name === 'xiaochao-countdown-seconds'
    ) {
      destroyTextNode(candidate)
    }
  }
}

/** 备用阶段原生条只更新 tweenPos，不再更新普通剩余秒数。 */
function updateSecondsText(
  textNode: CountdownTextNode,
  countdown: LayaDisplayNode,
): void {
  const timer = countdown.countdownTimer ?? countdown
  const reserve = Number(timer.reserveTime)
  const remaining = Number(timer.RemainValue ?? countdown.RemainValue)
  let value = Math.max(0, remaining).toFixed(0)
  if (Number.isFinite(reserve) && reserve > 0) {
    let extra = reserve
    if (timer.onReserveTime) {
      value = '0'
      const left = Number(timer.reserveTimeMax) * (1 - Number(timer.tweenPos))
      if (timer.countTween && Number.isFinite(left)) {
        extra = Math.max(0, Math.min(reserve, left))
      }
    }
    value += `+${extra.toFixed(0)}`
  }
  textNode.visible = true
  if (textNode.__xiaochaoCountdownValue === value) return
  textNode.__xiaochaoCountdownValue = value
  if ('label' in textNode) textNode.label = value
  else textNode.text = value
}

function destroyTextNode(textNode: CountdownTextNode): void {
  try {
    textNode.removeSelf?.()
    textNode.destroy?.(true)
  } catch {
    // 游戏场景可能已先一步销毁该节点，清理保持幂等。
  }
}

/** 深度遍历 Laya 显示树。 */
function visitDisplayTree(
  root: LayaDisplayNode,
  visitor: (node: LayaDisplayNode) => void,
): void {
  const pending = [root]
  const visited = new Set<LayaDisplayNode>()
  while (pending.length > 0 && visited.size < 5000) {
    const node = pending.pop()
    if (!node || visited.has(node)) continue
    visited.add(node)
    visitor(node)

    if (Array.isArray(node._children)) {
      pending.push(...node._children)
      continue
    }
    if (
      typeof node.numChildren !== 'number' ||
      typeof node.getChildAt !== 'function'
    )
      continue
    for (let index = 0; index < node.numChildren; index += 1) {
      const child = node.getChildAt(index)
      if (child) pending.push(child)
    }
  }
}
