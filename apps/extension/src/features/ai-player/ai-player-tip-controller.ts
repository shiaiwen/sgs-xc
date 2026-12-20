/**
 * 单骑、排位、斗地主、八人匹配：同步对手昵称，开局与查看资料时提示人机。
 */

import type { GameRuntimeWindow } from '../seat-display/game-scene-locator.ts'
import type { GameEventBus } from '../../runtime/game-event-bus.ts'
import {
  isUserInfoDialogOpen,
  isUserInfoViewUnderOpenWindow,
  shouldDeferSeatTopManagerSync,
} from '../../runtime/game-native-dialog.ts'
import { showToast } from '../../ui/toast/show-toast.ts'
import { isAiClientId, readNestedClientId } from './ai-client.ts'
import {
  clearExtraNames,
  isRankOrDoudizhuScene,
  locatePlayNameScene,
  pruneExtraNames,
  readPlayNameMode,
  readSeatClientId,
  readSoloOpponent,
  seatNameVisible,
  syncSeatPlayName,
} from './play-name-sync.ts'

type UnknownRecord = Record<string, unknown>
declare const __XIAOCHAO_DEV_RELOAD_URL__: string

let profileViewHookInstalled = false
const profileAiTipState = { clientId: 0 }
const openingDelays = [80, 150, 250, 500, 500, 500, 500, 500]

/**
 * 单骑选将和商店会重建座位，局内低频补同步，离场后停止。
 * 仅开局/重连往往早于 ClientId、ShowName，需跟发牌列表与回合开始再补一次。
 */
export function installAiPlayerTipController(
  gameEvents: GameEventBus,
  globalObject: GameRuntimeWindow = window,
): () => void {
  ensureProfileViewHook(globalObject)
  let aiTipShownThisGame = false
  let awaitingStart = true
  let activeReplay: UnknownRecord | null = null
  let replayTipShown = false
  let gameEnded = false
  let endedOpponent: UnknownRecord | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let lastSteps: string[] = []
  function diagnose(event: KeyboardEvent) {
    if (
      !event.altKey ||
      !event.shiftKey ||
      event.code !== 'KeyN' ||
      event.repeat
    )
      return
    const scene = locatePlayNameScene(globalObject)
    const mode = readPlayNameMode(globalObject)
    const count = scene ? readSeatUis(scene).length : 0
    const solo = scene && isRankOrDoudizhuScene(globalObject, scene, true)
    showToast(
      `昵称诊断 · 模式 ${mode.mode || '未知'} · ${!scene ? '未找到牌桌' : solo ? '单骑' : '非单骑'}${scene?.replayBar ? '录像' : ''} · ${count} 座 · ${gameEnded && !activeReplay ? '已结束' : lastSteps.join(' / ') || '未同步'}`,
      'warning',
      12000,
    )
  }
  if (
    typeof __XIAOCHAO_DEV_RELOAD_URL__ === 'string' &&
    __XIAOCHAO_DEV_RELOAD_URL__
  )
    globalObject.addEventListener('keydown', diagnose, true)
  function clearNames() {
    clearTimeout(retry)
    retry = undefined
    lastSteps = []
    clearExtraNames()
  }
  function sync(attempt = 0) {
    clearTimeout(retry)
    retry = undefined
    ensureProfileViewHook(globalObject)
    const scene = locatePlayNameScene(globalObject)
    const bar = asRecord(scene?.replayBar)
    const replay = bar && !bar.destroyed ? bar : null
    if (activeReplay !== replay) {
      clearNames()
      activeReplay = replay
      replayTipShown = false
      profileAiTipState.clientId = 0
    }
    const opponent = readSoloOpponent(globalObject)
    if (gameEnded && !replay) {
      if (!opponent || opponent.seat === endedOpponent) return
      gameEnded = false
      aiTipShownThisGame = false
    }
    const solo = !!scene && isRankOrDoudizhuScene(globalObject, scene, true)
    if (!solo) clearExtraNames()
    function notifyAi() {
      if (replay) {
        if (replayTipShown) return
        replayTipShown = true
      } else {
        if (aiTipShownThisGame) return
        aiTipShownThisGame = true
      }
      showToast('对战AI小杀！', 'warning', 4000)
    }
    if (opponent?.ai || (solo && readPlayNameMode(globalObject).practiceAI))
      notifyAi()
    if (scene && (solo || isRankOrDoudizhuScene(globalObject, scene)))
      lastSteps = syncPlayNamesForScene(globalObject, scene, notifyAi)
    const delay = openingDelays[attempt] ?? (solo ? 1500 : null)
    if (delay !== null) retry = setTimeout(() => sync(attempt + 1), delay)
  }

  const stopEvents = gameEvents.subscribe((event) => {
    if (event.type === 'game-ended') {
      clearNames()
      gameEnded = true
      awaitingStart = true
      endedOpponent = readSoloOpponent(globalObject)?.seat ?? null
      profileAiTipState.clientId = 0
      return
    }
    const isLifecycleStart =
      event.type === 'game-started' || event.type === 'game-reconnected'
    const isSeatDataReady =
      event.type === 'card-list-ready' ||
      (event.type === 'turn-started' &&
        (event.turnCount === 1 || event.round === 0))
    if (!isLifecycleStart && !isSeatDataReady) return
    if (gameEnded && !isLifecycleStart) return
    if (isLifecycleStart) clearNames()
    if (
      gameEnded ||
      (event.type === 'game-started' && event.freshGame && !awaitingStart)
    ) {
      aiTipShownThisGame = false
      profileAiTipState.clientId = 0
    }
    gameEnded = false
    if (event.type === 'game-started' && event.freshGame) awaitingStart = false
    sync()
    if (isLifecycleStart && isUserInfoDialogOpen(globalObject))
      refreshOpenProfile(globalObject)
  })

  function checkSoloScene() {
    if (retry !== undefined) return
    const scene = locatePlayNameScene(globalObject)
    if (
      activeReplay ||
      readSoloOpponent(globalObject) ||
      (scene &&
        (!gameEnded || scene.replayBar) &&
        isRankOrDoudizhuScene(globalObject, scene, true))
    )
      sync()
  }
  checkSoloScene()
  const watch = setInterval(checkSoloScene, 250)
  return () => {
    clearInterval(watch)
    globalObject.removeEventListener?.('keydown', diagnose, true)
    clearNames()
    stopEvents()
  }
}

function maybeTipProfileAi(clientId: number): void {
  if (profileAiTipState.clientId === clientId) return
  profileAiTipState.clientId = clientId
  showToast('小抄: 这是个人机', 'warning', 5000)
}

function isProfileRobot(scene: UnknownRecord, clientId: number): boolean {
  return (
    isAiClientId(clientId) ||
    readSeatUis(scene).some((ui) => {
      const seat = asRecord(ui.seat)
      return (
        clientId > 0 &&
        Number(readSeatClientId(seat)) === clientId &&
        seatNameVisible(seat) === false
      )
    })
  )
}

function refreshOpenProfile(root: GameRuntimeWindow): void {
  const scene = locatePlayNameScene(root)
  if (!scene || !isRankOrDoudizhuScene(root, scene)) return
  const view = findUserInfoView(root)
  if (!view) return
  const rawClientId = readNestedClientId(view)
  if (rawClientId == null || rawClientId === '') return
  const clientId = Number(rawClientId)
  if (!Number.isFinite(clientId)) return
  const button = asRecord(view.result7Btn)
  if (button) button.visible = !isProfileRobot(scene, clientId)
  if (isProfileRobot(scene, clientId)) maybeTipProfileAi(clientId)
}

function syncPlayNamesForScene(
  globalObject: GameRuntimeWindow,
  scene: UnknownRecord,
  onAiOpponents: () => void,
): string[] {
  if (shouldDeferSeatTopManagerSync(globalObject)) return ['弹窗暂停']
  const steps: string[] = []
  const seatUis = readSeatUis(scene)
  pruneExtraNames(seatUis)
  let hasAi = false
  for (const seatUi of seatUis) {
    if (seatUi.destroyed || asRecord(seatUi.seat)?.isHide === true) {
      steps.push('座位隐藏')
      clearExtraNames(seatUi)
      continue
    }
    try {
      const step = syncSeatPlayName(seatUi, globalObject)
      steps.push(step)
      if (step === 'ai-hidden') hasAi = true
    } catch {
      steps.push('座位读取异常')
      // 单座资料未就绪时跳过，不影响其他座。
    }
  }
  if (hasAi) onAiOpponents()
  return steps
}

function ensureProfileViewHook(globalObject: GameRuntimeWindow): void {
  if (profileViewHookInstalled) return
  hookUserInfoView(globalObject, maybeTipProfileAi)
}

/** 资料刷新结束后立刻判断，不等开局扫描。 */
function hookUserInfoView(
  globalObject: GameRuntimeWindow,
  tip: (clientId: number) => void,
): void {
  const classUtils = asRecord(asRecord(globalObject.Laya)?.ClassUtils)
  const getClass = classUtils?.getClass
  if (typeof getClass !== 'function') return
  let ctor: { prototype?: UnknownRecord } | null = null
  try {
    ctor = getClass.call(classUtils, 'UserInfoView') as {
      prototype?: UnknownRecord
    } | null
  } catch {
    return
  }
  const proto = ctor?.prototype
  const original = proto?.onWinInfo
  if (
    !proto ||
    typeof original !== 'function' ||
    original.__xcAiProfileWrapped === true
  )
    return
  const wrapped = function (this: UnknownRecord, ...args: unknown[]) {
    const result = original.apply(this, args)
    const scene = locatePlayNameScene(globalObject)
    if (!scene || !isRankOrDoudizhuScene(globalObject, scene)) return result
    const rawClientId = readNestedClientId(this)
    const clientId = Number(rawClientId)
    if (
      rawClientId != null &&
      rawClientId !== '' &&
      Number.isFinite(clientId)
    ) {
      const button = asRecord(this.result7Btn)
      if (button) button.visible = !isProfileRobot(scene, clientId)
      if (isProfileRobot(scene, clientId)) tip(clientId)
    }
    return result
  }
  wrapped.__xcAiProfileWrapped = true
  try {
    Object.defineProperty(proto, 'onWinInfo', {
      configurable: true,
      writable: true,
      value: wrapped,
    })
    profileViewHookInstalled = true
  } catch {
    // 原型不可写时无法挂钩，资料页提示不可用。
  }
}

function findUserInfoView(
  globalObject: GameRuntimeWindow,
): UnknownRecord | null {
  const stage = asRecord(asRecord(globalObject.Laya)?.stage)
  if (!stage) return null
  const layers = childNodes(stage).filter((child) =>
    [4, 5, 6].includes(Number(child.layerOrder)),
  )
  let scanned = 0
  for (const layer of layers) {
    const found = findView(layer, 0, () => scanned++ < 4000)
    if (found) return found
  }
  return null
}

function findView(
  node: UnknownRecord,
  depth: number,
  allow: () => boolean,
): UnknownRecord | null {
  if (
    depth > 16 ||
    node.destroyed === true ||
    node.visible === false ||
    !allow()
  )
    return null
  const ctor =
    typeof node.constructor === 'function' ? node.constructor.name : ''
  const looksLikeUserInfoView =
    'userData' in node &&
    'result7Btn' in node &&
    typeof node.onWinInfo === 'function'
  if (
    ctor === 'UserInfoView' ||
    node.name === 'UserInfoView' ||
    looksLikeUserInfoView
  ) {
    if (isUserInfoViewUnderOpenWindow(node)) return node
  }
  for (const child of childNodes(node)) {
    const found = findView(child, depth + 1, allow)
    if (found) return found
  }
  return null
}

function readSeatUis(scene: UnknownRecord): UnknownRecord[] {
  const container = asRecord(scene.seatContainer)
  const list = container?.seatUIs ?? container?.seatUis
  if (!Array.isArray(list)) return []
  return list
    .map(asRecord)
    .filter((seat): seat is UnknownRecord => seat !== null)
}

function childNodes(node: UnknownRecord): UnknownRecord[] {
  const lists = [node._children, node.children]
  const result: UnknownRecord[] = []
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const child of list) {
      const record = asRecord(child)
      if (record) result.push(record)
    }
  }
  return result
}

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object'
    ? (value as UnknownRecord)
    : null
}
