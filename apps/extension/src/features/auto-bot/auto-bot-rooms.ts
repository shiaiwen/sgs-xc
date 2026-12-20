/**
 * 自动托管大厅与房间流程：识别模式、建房/填位/开局、桌内 AI 提示与会话状态。
 */

import type {
  LayaObjectLocator,
  LayaRuntimeWindow,
} from '../../adapters/laya-object-locator.ts'
import { readUserDataSelf } from '../../runtime/game-account-session.ts'
import { locateSceneManager } from '../seat-display/game-scene-locator.ts'
import { locateGameScene } from '../seat-display/game-scene-locator.ts'
import {
  clickLayaNode,
  confirmNamedPrompt,
  confirmPromptButton,
  locateTableScene,
  readSelfUserId,
} from '../auto-hg/auto-hg-runtime.ts'
import { AI_PROMPT_TITLE, isEnabledFlag } from '../auto-hg/auto-hg-actions.ts'
import {
  AUTO_BOT_CREATE_RETRY_MS,
  AUTO_BOT_CREATE_WINDOW_WAIT_MS,
  AUTO_BOT_IDENTITY_DRILL_MODE_ID,
  AUTO_BOT_IDENTITY_DRILL_SECTION,
  AUTO_BOT_HUANGGAI_LORD_SEAT_NUMBER,
  AUTO_BOT_HUANGGAI_POINT_ITEM_ID,
  AUTO_BOT_HUANGGAI_POINT_RETRY_MS,
  AUTO_BOT_HUANGGAI_REBEL_FIGURE,
  AUTO_BOT_HUANGGAI_REBEL_SEAT_NUMBERS,
  AUTO_BOT_LEAVE_RETRY_MS,
  AUTO_BOT_SIT_RETRY_MS,
  AUTO_BOT_START_RETRY_MS,
} from '../../const/auto-bot.ts'
import {
  applyCreateTableDefaults,
  canAutoStartTable,
  detectAutoBotKind,
  hallCreatePlan,
  aiPromptLabel,
  ROGUE_1V1_SCENE,
  type AutoBotKind,
} from './auto-bot-mode.ts'
import { readSeatUis } from './auto-bot-ui.ts'
import { seatIdentityFigure } from './auto-bot-strategy.ts'

type UnknownRecord = Record<string, unknown>

export interface AutoBotRoomSession {
  originalRoom?: { id: number; mode: number; password: string }
  recovery?: {
    settledAt: number
    hallAt?: number
    restored?: boolean
    joinAt?: number
    attempts: number
  }
  recoveryMessage?: string
  tableMessage?: string
  managedRoom: boolean
  kind: AutoBotKind
  lastHallMark: string
  lastCreateAt: number
  createAttemptAt: number
  /** 最近一次点开身份建房窗口的时间；窗口出现前用短间隔补查。 */
  createWindowAt: number
  lastStartAt: number
  lastReadyAt?: number
  modeLabel?: string
  difficulty?: string
  lastSitAt: number
  lastLeaveAt: number
  countryCreateAt: number
  baiShengGeneralId: number
  /** 盖主速苦上次点将黄盖的时间，避免每拍重复触发点将。 */
  huangGaiPointAt: number
  /** 本会话的补人机冷却；放进会话后切账号/重开不会再被上一轮挡住。 */
  robotChainUntil: number
  recentAiSeats: WeakMap<object, number>
}

/** 创建空白房间会话状态（未托管、默认模式 1）。 */
export function emptyRoomSession(): AutoBotRoomSession {
  return {
    managedRoom: false,
    kind: 1,
    lastHallMark: '',
    lastCreateAt: 0,
    createAttemptAt: 0,
    createWindowAt: 0,
    lastStartAt: 0,
    lastSitAt: 0,
    lastLeaveAt: 0,
    countryCreateAt: 0,
    baiShengGeneralId: 0,
    huangGaiPointAt: 0,
    robotChainUntil: 0,
    recentAiSeats: new WeakMap(),
  }
}

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' ? (value as UnknownRecord) : null
}

/** 定位当前活动场景（大厅 / 桌面 / 山河等）。 */
export function locateCurrentScene(
  globalObject: LayaRuntimeWindow,
): UnknownRecord | null {
  const manager = locateSceneManager(globalObject)
  return asRecord(manager?.CurrentScene)
}

/**
 * 游戏正在切场景：新页面的资源还在加载，进度条没撤。
 * 这时点建房、坐下、准备或开始会打断加载，表现就是卡在读条。
 */
export function sceneSwitchPending(globalObject: LayaRuntimeWindow): boolean {
  const manager = asRecord(locateSceneManager(globalObject))
  return Boolean(manager?.currentCreateScene || manager?.nextScene)
}

function textOf(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number')
    return String(value)
  const record = asRecord(value)
  return String(record?.text ?? record?.label ?? '')
}

function pushText(bucket: string[], value: unknown): void {
  const text = textOf(value)
  if (text && /[\u4e00-\u9fff]/.test(text)) bucket.push(text)
}

function descendantTexts(root: unknown, bucket: string[], depth = 0): void {
  const record = asRecord(root)
  if (!record || depth > 3 || bucket.length > 24) return
  pushText(bucket, record.text)
  pushText(bucket, record.label)
  pushText(bucket, record.name)
  const children = (record._childs || record._children) as unknown[] | undefined
  if (!Array.isArray(children)) return
  for (const child of children) descendantTexts(child, bucket, depth + 1)
}

function selectedModeTexts(root: unknown, bucket: string[], depth = 0): void {
  const record = asRecord(root)
  if (!record || depth > 6 || bucket.length > 24) return
  const selected = record.selected === true || record.Selected === true
  if (selected) descendantTexts(record, bucket)
  if (Array.isArray(record.labels) && record.selectedIndex != null) {
    const current = record.labels[Number(record.selectedIndex)]
    if (current != null) pushText(bucket, current)
  }
  const children = (record._childs || record._children) as unknown[] | undefined
  if (!Array.isArray(children)) return
  for (const child of children) selectedModeTexts(child, bucket, depth + 1)
}

function mousePress(node: unknown): boolean {
  const record = asRecord(node)
  if (!record) return false
  try {
    if (typeof record.onMouse === 'function') {
      record.onMouse({ type: 'click' })
      return true
    }
    if (typeof record.event === 'function') {
      record.event('click', record.name)
      return true
    }
    if (typeof record.onClick === 'function') {
      record.onClick()
      return true
    }
  } catch {
    return false
  }
  return false
}

function nodeText(node: unknown, depth = 0): string {
  const record = asRecord(node)
  if (!record || depth > 2) return ''
  const own = [
    record.text,
    record.label,
    record.name,
    record.roomName,
    record.RoomName,
  ]
    .map(textOf)
    .filter((text) => /[\u4e00-\u9fff]/.test(text))
  if (own.length) return own.join('')
  const children = (record._childs || record._children) as unknown[] | undefined
  if (!Array.isArray(children)) return ''
  return children
    .map((child) => nodeText(child, depth + 1))
    .filter(Boolean)
    .join('')
}

function listedRoomTexts(scene: UnknownRecord | null): string[] {
  const list = asRecord(scene?.roomListView)
  const rooms = (list?.roomUis ||
    list?.itemUis ||
    list?.roomList ||
    list?.list) as unknown[] | undefined
  if (!Array.isArray(rooms)) return []
  return rooms
    .slice(0, 12)
    .map((room) => nodeText(room))
    .filter(Boolean)
}

/** 自动挂机只认身份演武大厅。 */
export function hallModeFromRoomNames(names: string[]): string {
  return names.join('').includes('身份演武') ? '身份演武' : ''
}

function tabSelectionText(root: unknown, bucket: string[], depth = 0): void {
  const record = asRecord(root)
  if (!record || depth > 8 || bucket.length > 8) return
  const index = Number(
    record.selectIndex ?? record.selectedIndex ?? record.tabIndex,
  )
  const buttons = (record.btnList ||
    record.tabBtns ||
    record.tabs ||
    record.labels) as unknown[] | undefined
  if (
    Number.isInteger(index) &&
    index >= 0 &&
    Array.isArray(buttons) &&
    buttons.length > index &&
    buttons.length <= 16
  ) {
    const text =
      typeof buttons[index] === 'string'
        ? String(buttons[index])
        : nodeText(buttons[index])
    if (text) bucket.push(text)
  }
  const children = (record._childs || record._children) as unknown[] | undefined
  if (!Array.isArray(children)) return
  for (const child of children) tabSelectionText(child, bucket, depth + 1)
}

function modeLabelOf(
  scene: UnknownRecord | null,
  locator?: LayaObjectLocator,
): string {
  const list = asRecord(scene?.roomListView)
  const selected: string[] = []
  selectedModeTexts(scene, selected)
  selectedModeTexts(list, selected)
  let modeVo: UnknownRecord | null = null
  try {
    const context = locator?.gameContext()
    modeVo =
      typeof context?.GetModeVO === 'function'
        ? asRecord(context.GetModeVO())
        : null
  } catch {
    modeVo = null
  }
  const tabs: string[] = []
  tabSelectionText(scene, tabs)
  return [
    ...tabs,
    textOf(asRecord(asRecord(scene?.topMenu)?.areaServerLabel)?.text),
    textOf(scene?.modeName),
    textOf(list?.modeName),
    textOf(list?.modeLabel),
    textOf(list?.title),
    textOf(list?.nameTxt),
    textOf(
      modeVo?.ModeName ?? modeVo?.modeName ?? modeVo?.Name ?? modeVo?.name,
    ),
    hallModeFromRoomNames(listedRoomTexts(scene)),
    ...selected,
  ]
    .filter(Boolean)
    .join(' ')
}

function officerLevel(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
): number {
  const user = locator.manager('UserInfoManger')
  const self =
    readUserDataSelf(globalObject) ??
    asRecord(user?.Self) ??
    asRecord(user?.self)
  if (self?.OfficerLevel != null) return Number(self.OfficerLevel) || 0
  if (typeof user?.getOfficalLevel === 'function') {
    try {
      return Number(user.getOfficalLevel()) || 0
    } catch {
      /* 兼容旧字段。 */
    }
  }
  return Number(user?.officerLevel ?? user?.OfficerLevel ?? 0) || 0
}

function waitInfoOf(
  seat: UnknownRecord | null | undefined,
): UnknownRecord | null {
  return asRecord(seat?.WaitInfo) ?? asRecord(seat?.waitInfo)
}

/** 在桌子座位里找到自己的座位。 */
export function findOwnTableSeat(
  seats: unknown[],
  userId: number,
): UnknownRecord | null {
  const records = seats
    .map(asRecord)
    .filter((seat): seat is UnknownRecord => !!seat)
  if (userId > 0) {
    const byId = records.find((seat) => {
      const info = waitInfoOf(seat)
      const id = Number(
        info?.clientId ??
          info?.ClientId ??
          info?.userID ??
          info?.UserID ??
          info?.playerid ??
          info?.playerID ??
          0,
      )
      return id === userId
    })
    if (byId) return byId
  }
  const flagged = records.find((seat) => {
    const info = waitInfoOf(seat)
    return !!(seat.isSelf || seat.IsSelf || info?.isSelf || info?.IsSelf)
  })
  if (flagged) return flagged
  // 找不到本人时不能把唯一房主当成本人，旁观入房也会看到这个房主。
  return null
}

function sitEmptySeat(
  scene: UnknownRecord,
  globalObject: LayaRuntimeWindow,
): boolean {
  const list = asRecord(scene.seatListView)
  const rows = tableSeats(scene)
  const target = [...rows].reverse().find((item) => item.empty)?.seat
  return !!list && !!target && sitTableSeat(list, target, globalObject)
}

/** 旁观者通过原生“坐下”加入房间；已入桌玩家才使用换座位请求。 */
function sitTableSeat(
  list: UnknownRecord,
  target: UnknownRecord,
  globalObject: LayaRuntimeWindow,
  joining = false,
): boolean {
  if (typeof list.showBtns === 'function') list.showBtns(target)
  const sitBtn = asRecord(list.sitBtn)
  if (joining || sitBtn?.visible === true) {
    if (typeof list.sitFromLookonCheck === 'function') {
      try {
        list.sitFromLookonCheck()
        return true
      } catch {
        return false
      }
    }
    if (typeof list.sitFromLookon === 'function') {
      try {
        list.sitFromLookon()
        return true
      } catch {
        return false
      }
    }
    return sitBtn?.visible === true && clickLayaNode(sitBtn, globalObject)
  }
  if (typeof list.sitHandler === 'function') {
    try {
      list.sitHandler()
      return true
    } catch {
      return false
    }
  }
  return clickLayaNode(target, globalObject)
}

/** 盖主速苦坐指定的 1 基座位号；座位已被别人占用时不抢。 */
function sitSeatNumber(
  scene: UnknownRecord,
  globalObject: LayaRuntimeWindow,
  seatNumber: number,
): boolean {
  const list = asRecord(scene.seatListView)
  const target = tableSeats(scene).find(
    (item) => item.empty && item.number === seatNumber,
  )?.seat
  return !!list && !!target && sitTableSeat(list, target, globalObject)
}

/** 房间座位的身份值：1 主公、2 忠臣、3 反贼、4 内奸。 */
function seatFigureOf(seat: unknown): number {
  const record = asRecord(seat)
  const inner = asRecord(record?.seat) ?? record
  const info = waitInfoOf(record)
  const value = Number(
    inner?.Figure ??
      inner?.figure ??
      record?.Figure ??
      record?.figure ??
      info?.Figure ??
      info?.figure ??
      0,
  )
  return Number.isFinite(value) ? value : 0
}

/** 房间座位是否已经准备；大小写字段都兼容。 */
function seatReadyOf(seat: unknown): boolean {
  const record = asRecord(seat)
  const info =
    asRecord(record?.WaitInfo) ??
    asRecord(record?.waitInfo) ??
    asRecord(record?.seat?.WaitInfo) ??
    asRecord(record?.seat?.waitInfo)
  return info?.isReady === true || info?.IsReady === true
}

function isRebelTableSeat(item: {
  seat: UnknownRecord
  number: number
}): boolean {
  if (
    !(AUTO_BOT_HUANGGAI_REBEL_SEAT_NUMBERS as readonly number[]).includes(
      item.number,
    )
  )
    return false
  const figure = seatFigureOf(item.seat)
  return figure === 0 || figure === AUTO_BOT_HUANGGAI_REBEL_FIGURE
}

export function availableAiLevel(
  list: UnknownRecord,
  requested: number,
): number | null {
  const names =
    requested >= 2
      ? ([
          [3, 'addAiSBtn'],
          [2, 'addAiMBtn'],
        ] as const)
      : ([[1, 'addAiBtn']] as const)
  const hasControls = names.some(([, name]) => !!asRecord(list[name]))
  if (!hasControls) return requested
  for (const [level, name] of names) {
    if (level > requested) continue
    const button = asRecord(list[name])
    if (button && button.visible === true && isEnabledFlag(button, '_enabled'))
      return level
  }
  return null
}

/**
 * 盖主速苦点将：在房间点将视图里把主公位设成黄盖。
 * 返回 done 表示主公位已经是黄盖，waiting 表示这一拍不要继续补人机和开局。
 */
export function pointHuangGaiGeneral(
  locator: LayaObjectLocator,
  scene: UnknownRecord,
  session: AutoBotRoomSession,
  now: number,
): { state: 'done' | 'waiting' | 'missing'; session: AutoBotRoomSession } {
  const view = asRecord(scene.dianjiangView)
  const manager = asRecord(view?.manger) ?? asRecord(view?.manager)
  if (!view) return { state: 'missing', session }
  if (!manager) {
    if (
      now - session.huangGaiPointAt >= AUTO_BOT_HUANGGAI_POINT_RETRY_MS &&
      typeof view.onOpenDJClick === 'function'
    ) {
      try {
        view.onOpenDJClick()
        return {
          state: 'waiting',
          session: { ...session, huangGaiPointAt: now },
        }
      } catch {
        /* 下一拍重试。 */
      }
    }
    return { state: 'waiting', session }
  }
  const getState = manager.getfigureState
  if (typeof getState === 'function') {
    try {
      // 选中只修改本地配置；服务端确认点将后 HaveDianJiang 才会变为 true。
      if (
        manager.HaveDianJiang === true &&
        Number(getState.call(manager, 0)) === AUTO_BOT_HUANGGAI_POINT_ITEM_ID
      ) {
        return { state: 'done', session }
      }
    } catch {
      return { state: 'waiting', session }
    }
  }
  if (
    session.huangGaiPointAt &&
    now - session.huangGaiPointAt < AUTO_BOT_HUANGGAI_POINT_RETRY_MS
  ) {
    return { state: 'waiting', session }
  }
  const next = { ...session, huangGaiPointAt: now }
  try {
    manager.allSame = 0
    manager.figureId = 0
    if (typeof manager.clearFigureState === 'function')
      manager.clearFigureState()
    if (typeof manager.event === 'function')
      manager.event('DJ_TAP_FIGURE_CHANGE', 0)
    if (typeof manager.updateAllFigureState === 'function') {
      manager.updateAllFigureState(AUTO_BOT_HUANGGAI_POINT_ITEM_ID)
    }
    if (
      typeof getState === 'function' &&
      Number(getState.call(manager, 0)) !== AUTO_BOT_HUANGGAI_POINT_ITEM_ID
    ) {
      return { state: 'waiting', session: next }
    }
    if (
      typeof manager.HasIllegalDianjiang === 'function' &&
      manager.HasIllegalDianjiang()
    ) {
      return { state: 'waiting', session: next }
    }
    if (typeof manager.canDianJiang === 'function' && !manager.canDianJiang()) {
      return { state: 'waiting', session: next }
    }
    if (typeof manager.event === 'function') {
      manager.event('DJ_SELECT_GENERAL', {
        ItemID: AUTO_BOT_HUANGGAI_POINT_ITEM_ID,
        Id: AUTO_BOT_HUANGGAI_POINT_ITEM_ID,
      })
    }
    if (typeof manager.saveFigureConfiger === 'function')
      manager.saveFigureConfiger()
    const win =
      locator.window('DianJiangWindow') ??
      locator.findWindows('DianJiangWindow')[0]
    if (win && typeof win.sendDianJiang === 'function') {
      win.sendDianJiang()
      if (typeof win.Remove === 'function') win.Remove(true)
    } else if (typeof view.onOpenDJClick === 'function') {
      view.onOpenDJClick()
    }
  } catch {
    return { state: 'waiting', session: next }
  }
  return { state: 'waiting', session: next }
}

function addAiSeat(
  scene: UnknownRecord,
  seat: UnknownRecord,
  recentAiSeats: WeakMap<object, number>,
  level = 1,
): number | null {
  const list = asRecord(scene.seatListView)
  if (!list || typeof list.addAiHandler !== 'function') return null
  const last = recentAiSeats.get(seat) ?? 0
  if (Date.now() - last < 800) return null
  recentAiSeats.set(seat, Date.now())
  if (typeof list.showBtns === 'function') list.showBtns(seat)
  const actualLevel = availableAiLevel(list, level)
  if (actualLevel === null) return null
  try {
    list.addAiHandler(actualLevel, seat)
    return actualLevel
  } catch {
    return null
  }
}

function seatNumber(seat: UnknownRecord, listIndex: number): number {
  const value = Number(
    seat.seatId ?? seat.SeatId ?? seat.seatID ?? seat.index ?? seat.Index,
  )
  if (Number.isFinite(value) && value > 0) return value
  return listIndex + 1
}

function tableSeats(
  scene: UnknownRecord,
): Array<{ seat: UnknownRecord; number: number; empty: boolean }> {
  const list = asRecord(scene.seatListView)
  const rows = ((list?.seatList as unknown[]) || [])
    .map((item, index) => {
      const seat = asRecord(item)
      if (!seat) return null
      const raw = Number(
        seat.seatId ?? seat.SeatId ?? seat.seatID ?? seat.index ?? seat.Index,
      )
      return { seat, index, raw, empty: !seat.WaitInfo && !seat.waitInfo }
    })
    .filter(
      (
        item,
      ): item is {
        seat: UnknownRecord
        index: number
        raw: number
        empty: boolean
      } => !!item,
    )
  const zeroBased = rows.some((item) => item.raw === 0)
  return rows.map((item) => ({
    seat: item.seat,
    empty: item.empty,
    number: zeroBased
      ? Number.isFinite(item.raw)
        ? item.raw + 1
        : item.index + 1
      : seatNumber(item.seat, item.index),
  }))
}

/** 房主补人机前先把空位提示关掉，否则开局按钮点不动。 */
function cancelSpareSeatPrompt(locator: LayaObjectLocator): boolean {
  return confirmPromptButton(locator, '取消', ['提示'], true)
}

/**
 * 点开始。按钮不可见或被游戏禁用时不点，也不走兜底方法，
 * 否则开局读条期间按钮状态还没刷新，会重复发开局请求。
 */
function clickStart(
  scene: UnknownRecord,
  globalObject: LayaRuntimeWindow,
): boolean {
  const startUi = asRecord(scene.startUI)
  if (!startUi || startUi.visible === false) return false
  const start = asRecord(startUi.startBtn)
  if (start) {
    if (start.visible === false || !isEnabledFlag(start, '_enabled'))
      return false
    const clickType =
      (globalObject.Laya as { Event?: { CLICK?: string } } | undefined)?.Event
        ?.CLICK || 'click'
    if (typeof start.onClick === 'function') {
      try {
        start.onClick({ type: clickType })
        return true
      } catch {
        /* ignore */
      }
    }
    if (clickLayaNode(start, globalObject)) return true
    return false
  }
  for (const name of ['onStartClick', 'startHandler', 'onClickStart']) {
    const fn = startUi[name]
    if (typeof fn !== 'function') continue
    try {
      fn.call(startUi)
      return true
    } catch {
      /* ignore */
    }
  }
  return false
}

/** 点准备。只有准备按钮正显示且可用时才点，避免把已经点过的准备又取消。 */
export function clickReadyButton(
  scene: UnknownRecord,
  globalObject: LayaRuntimeWindow,
): boolean {
  const ready = asRecord(asRecord(scene.startUI)?.readyBtn)
  if (!ready || ready.visible === false || !isEnabledFlag(ready, '_enabled'))
    return false
  const startUI = asRecord(scene.startUI)
  if (typeof startUI?.ut === 'function') {
    try {
      startUI.ut()
      return true
    } catch {
      return false
    }
  }
  return clickLayaNode(ready, globalObject)
}

function runRogue1v1Enter(
  scene: UnknownRecord,
  globalObject: LayaRuntimeWindow,
): boolean {
  const children =
    (scene._childs as unknown[]) || (scene._children as unknown[]) || []
  const robot = children
    .map(asRecord)
    .find((item) => item && String(item.name) === 'zgs_robot_tex')
  if (!robot) return false
  if (
    !clickLayaNode(robot, globalObject) &&
    typeof scene.onBtnClick === 'function'
  ) {
    try {
      scene.onBtnClick(robot)
    } catch {
      /* ignore */
    }
  }
  const go =
    asRecord(scene.btnListGo) ??
    asRecord(
      asRecord((globalObject as unknown as UnknownRecord).gamescene)?.btnListGo,
    )
  if (go && typeof go.onTouch === 'function') {
    try {
      go.onTouch(1)
      return true
    } catch {
      return false
    }
  }
  return true
}

function findByText(root: unknown, target: string, depth = 0): unknown {
  const record = asRecord(root)
  if (!record || depth > 8) return null
  const text = textOf(record.text ?? record.label)
  if (text.replace(/\s/g, '') === target) return record
  const children = (record._childs || record._children) as unknown[] | undefined
  if (!Array.isArray(children)) return null
  for (const child of children) {
    const found = findByText(child, target, depth + 1)
    if (found) return asRecord(found)?.parent ?? found
  }
  return null
}

/** 建房结果：已提交、已点开窗口等它出现、或这次没点动。 */
export type CreateIdentityResult = 'submitted' | 'opened' | 'failed'

export function runCreateIdentityRoom(
  locator: LayaObjectLocator,
  scene: UnknownRecord,
  globalObject: LayaRuntimeWindow,
  preferIdentity: boolean,
  banItems = true,
): CreateIdentityResult {
  let win =
    locator.window('CreateTableWindow') ??
    locator.findWindows('CreateTableWindow')[0]
  if (!win) {
    const list = asRecord(scene.roomListView)
    let nativeOpened = false
    try {
      if (typeof list?.onCreateRoomClickCheck === 'function') {
        ;(list.onCreateRoomClickCheck as () => void).call(list)
        nativeOpened = true
      }
    } catch {
      nativeOpened = false
    }
    const clicked =
      nativeOpened ||
      mousePress(list?.createRoomSBtn) ||
      mousePress(list?.createRoomBtn) ||
      mousePress(list?.createBtn) ||
      mousePress(findByText(scene, '创建房间')) ||
      clickLayaNode(list?.createRoomSBtn, globalObject)
    if (!clicked) return 'failed'
    // 部分包体会同步建出建房窗口，点完立刻再取一次，省掉一个轮询周期。
    win =
      locator.window('CreateTableWindow') ??
      locator.findWindows('CreateTableWindow')[0]
    if (!win) return 'opened'
  }
  if (!applyCreateTableDefaults(win, { preferIdentity, banItems }))
    return 'failed'
  return mousePress(win.sureBtn) || clickLayaNode(win.sureBtn, globalObject)
    ? 'submitted'
    : 'failed'
}

/** 房间单例不进管理器查找表，按退房方法和房间字段从监听者里回捞。 */
function roomControllerOf(locator: LayaObjectLocator): UnknownRecord | null {
  return locator.findManagerByPredicate(
    (manager) =>
      typeof manager.SendLeaveTable === 'function' &&
      (manager.TableSetting !== undefined ||
        manager.TableId !== undefined ||
        manager.TableID !== undefined ||
        manager.tableId !== undefined),
  )
}

/** 客户端还记着上一局的房间号；这时再建房会弹“你已经在房间里了”。 */
export function staleRoomTableId(room: UnknownRecord | null): number {
  return Number(room?.TableId ?? room?.TableID ?? room?.tableId ?? 0) || 0
}

export function staleRoomNeedsLeave(
  tableId: number,
  now: number,
  lastLeaveAt: number,
): boolean {
  return (
    tableId > 0 &&
    (lastLeaveAt <= 0 || now - lastLeaveAt >= AUTO_BOT_LEAVE_RETRY_MS)
  )
}

function leaveStaleRoom(room: UnknownRecord | null): boolean {
  if (!room || typeof room.SendLeaveTable !== 'function') return false
  try {
    ;(room.SendLeaveTable as (why: number, force: boolean) => void)(1, true)
    return true
  } catch {
    return false
  }
}

/** 场上反贼已全部确认阵亡（不含濒死）时返回 true；8 人局须完整识别出 4 名反贼，避免部分同步时误退。 */
export function areAllRebelsDead(scene: UnknownRecord | null): boolean {
  if (!scene) return false
  const seats = readSeatUis(scene)
  const minRebels = seats.length >= 8 ? 4 : 2
  const rebels = seats.filter((seat) => seatIdentityFigure(seat) === 3)
  if (rebels.length < minRebels) return false
  return rebels.every((ui) => {
    const seat = asRecord(asRecord(ui)?.seat) ?? asRecord(asRecord(ui)?.Seat) ?? asRecord(ui)
    return seat?.isDead === true || seat?.IsDead === true
  })
}

/** 反贼全灭后直接退出当前牌局并切回房间，后续由大厅轮询开下一局。 */
export function exitDeadRebelsMatch(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
): boolean {
  const left = leaveStaleRoom(roomControllerOf(locator))
  let switched = false
  try {
    const manager = locateSceneManager(globalObject)
    if (typeof manager?.SwitchScene === 'function') {
      ;(manager.SwitchScene as (name: string) => void)('TableScene')
      switched = true
    }
  } catch {
    // 退房协议已发出时，等服务器回包切场景即可。
  }
  return left || switched
}

export function rememberTaskRoom(
  locator: LayaObjectLocator,
  session: AutoBotRoomSession,
): void {
  const room = roomControllerOf(locator)
  const id = staleRoomTableId(room)
  const context = locator.gameContext()
  const mode = Number(
    typeof context?.GetModeType === 'function' && context.GetModeType(),
  )
  if (!(id > 0 && mode > 0)) return
  const password = asRecord(room?.TableSetting)?.Password
  session.originalRoom = {
    id,
    mode,
    password: String(
      password ??
        (session.originalRoom?.id === id ? session.originalRoom.password : ''),
    ),
  }
}

function recoverTaskRoom(
  locator: LayaObjectLocator,
  session: AutoBotRoomSession,
  now: number,
): AutoBotRoomSession {
  const target = session.originalRoom
  const recovery = session.recovery
  if (!target || !recovery) return session
  const stop = (recoveryMessage = '') => ({
    ...session,
    recovery: undefined,
    originalRoom: undefined,
    recoveryMessage,
  })
  if (now - recovery.settledAt > 30000)
    return stop('回房超时，请手动确认原房间')
  const room = roomControllerOf(locator)
  const context = locator.gameContext()
  if (!room || typeof context?.GetModeType !== 'function') return session
  const mode = Number(context.GetModeType())
  if (!mode) return session
  const current = staleRoomTableId(room)
  if (mode !== target.mode || (current && current !== target.id))
    return stop('房间或模式已变化，已停止回房')
  if (
    room.SearchRoomStatus ||
    locator.managerFromList(
      (manager) =>
        manager.isMatching === true ||
        manager.IsMatching === true ||
        manager.searchRoomStatus === true,
    )
  )
    return stop('匹配中，已暂停自动回房')
  if (!recovery.hallAt)
    return {
      ...session,
      recovery: { ...recovery, hallAt: now },
      recoveryMessage: '等待原房间同步',
    }
  if (now - recovery.hallAt < 2000 || asRecord(room.joinOrViewTable)?.Value)
    return session
  if (current) {
    if (recovery.restored || recovery.joinAt) return session
    const dispatcher = asRecord(room.Ged)
    const userId = readSelfUserId(locator)
    if (
      !userId ||
      typeof room.IsInSeat !== 'function' ||
      typeof dispatcher?.SwitchScene !== 'function'
    )
      return session
    try {
      if (!room.IsInSeat(userId)) return session
      dispatcher.SwitchScene('TableScene')
      return {
        ...session,
        recovery: { ...recovery, restored: true },
        recoveryMessage: '正在恢复原牌桌',
      }
    } catch {
      return stop('无法恢复牌桌，请手动确认原房间')
    }
  }
  if (Number(room.TableId ?? room.TableID ?? room.tableId) !== 0) return session
  if (recovery.joinAt && now - recovery.joinAt < 5000) return session
  if (recovery.attempts >= 2 || typeof room.SendJoinTable !== 'function')
    return stop('自动回房失败，请手动确认原房间')
  try {
    room.SendJoinTable(target.id, target.mode, 255, 0, target.password)
    return {
      ...session,
      recovery: { ...recovery, joinAt: now, attempts: recovery.attempts + 1 },
      recoveryMessage: '正在返回原房间',
    }
  } catch {
    return stop('自动回房失败，请手动确认原房间')
  }
}

/** 按精确可见文本找可点节点（如“经典场”“身份演武”“演武”），跳过隐藏和销毁节点。 */
function findVisibleTextEntry(
  root: unknown,
  target: string,
  depth = 0,
  maxDepth = 6,
): UnknownRecord | null {
  const record = asRecord(root)
  if (!record || depth > maxDepth || record.visible === false || record.destroyed === true)
    return null
  const text = textOf(record.text ?? record.label).replace(/\s/g, '')
  if (text === target) {
    let node: UnknownRecord | null = record
    for (let i = 0; i < 3 && node; i++) {
      if (
        typeof node.onMouse === 'function' ||
        typeof node.onClick === 'function' ||
        typeof node.event === 'function'
      )
        return node
      node = asRecord(node.parent)
    }
    return asRecord(record.parent) ?? record
  }
  const children = (record._childs || record._children) as unknown[] | undefined
  if (!Array.isArray(children)) return null
  for (const child of children) {
    const found = findVisibleTextEntry(child, target, depth + 1, maxDepth)
    if (found) return found
  }
  return null
}

function clickTextEntry(
  scene: UnknownRecord,
  globalObject: LayaRuntimeWindow,
  targets: readonly string[],
): boolean {
  for (const target of targets) {
    const entry = findVisibleTextEntry(scene, target)
    if (entry && (mousePress(entry) || clickLayaNode(entry, globalObject))) return true
  }
  return false
}

/** 从首页直接调原生 SwitchSceneByModeId(74, 4) 进入身份演武房间列表，避免首页卡片文字烘在图里点不到。 */
function enterIdentityDrillByNative(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
): boolean {
  const dispatcher = asRecord(locator.dispatcher())
  const manager = locateSceneManager(globalObject)
  const handlers = dispatcher?._events
    ? asRecord(dispatcher._events)?.SWITCH_SCENE
    : undefined
  const callers = (Array.isArray(handlers) ? handlers : [handlers])
    .map((item) => asRecord(item)?.caller)
  const nativeManager = [manager, ...callers].find(
    (item) => typeof item?.SwitchSceneByModeId === 'function',
  )
  try {
    if (nativeManager && typeof dispatcher?.SwitchScene === 'function') {
      ;(nativeManager.SwitchSceneByModeId as (mode: number, section: number) => void)(
        AUTO_BOT_IDENTITY_DRILL_MODE_ID,
        AUTO_BOT_IDENTITY_DRILL_SECTION,
      )
      ;(dispatcher.SwitchScene as (name: string) => void)('HallScene')
      return true
    }
  } catch {
    return false
  }
  return false
}

/** 首页可开局时优先用原生接口进身份演武；不支持时回退点“经典场 / 身份演武”。 */
function enterIdentityDrillHall(
  locator: LayaObjectLocator,
  scene: UnknownRecord,
  globalObject: LayaRuntimeWindow,
  session: AutoBotRoomSession,
  now: number,
): AutoBotRoomSession {
  const name = String(scene.SceneName || '')
  if (/Login|Splash|Loading|Room|Table|Game/i.test(name)) return session
  if (now - session.createAttemptAt < AUTO_BOT_CREATE_RETRY_MS) return session
  if (enterIdentityDrillByNative(locator, globalObject))
    return { ...session, createAttemptAt: now }
  const clicked = clickTextEntry(scene, globalObject, ['身份演武', '经典场'])
  return clicked ? { ...session, createAttemptAt: now } : session
}

/** 已在经典场大厅但列表还不是身份演武时，优先用原生 gotoUI(74, 4) 切换。 */
function selectIdentityDrillTab(
  locator: LayaObjectLocator,
  scene: UnknownRecord,
  globalObject: LayaRuntimeWindow,
  session: AutoBotRoomSession,
  now: number,
): AutoBotRoomSession {
  if (now - session.createAttemptAt < AUTO_BOT_CREATE_RETRY_MS) return session
  try {
    if (typeof scene.gotoUI === 'function') {
      ;(scene.gotoUI as (mode: number, section: number) => void)(
        AUTO_BOT_IDENTITY_DRILL_MODE_ID,
        AUTO_BOT_IDENTITY_DRILL_SECTION,
      )
      return { ...session, createAttemptAt: now }
    }
  } catch {
    // 原生切换不可用时回退点页签文字。
  }
  const clicked = clickTextEntry(scene, globalObject, ['身份演武', '演武'])
  return clicked ? { ...session, createAttemptAt: now } : session
}

/** 大厅轮询：首页自动进入身份演武，进入后直接创建自选身份房间。 */
export function runAutoBotHall(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
  session: AutoBotRoomSession,
  now: number,
  options: { huangGai?: boolean; wins?: boolean; taskRoom?: boolean } = {},
): AutoBotRoomSession {
  const scene = locateCurrentScene(globalObject)
  if (!scene) return session
  if (
    options.huangGai ||
    (options.taskRoom && (session.recovery || session.recoveryMessage))
  ) {
    if (scene.SceneName !== 'HallScene' || locateTableScene(globalObject))
      return session
    return recoverTaskRoom(locator, session, now)
  }
  if (options.wins && locateTableScene(globalObject)) return session
  const name = String(scene.SceneName || '')
  if (options.wins && name === ROGUE_1V1_SCENE) return session
  if (name === ROGUE_1V1_SCENE) {
    if (session.lastHallMark === name && now - session.lastCreateAt < 8000)
      return { ...session, kind: 11 }
    runRogue1v1Enter(scene, globalObject)
    return {
      ...session,
      kind: 11,
      managedRoom: true,
      lastHallMark: name,
      lastCreateAt: now,
    }
  }
  if (!scene?.roomListView)
    return enterIdentityDrillHall(locator, scene, globalObject, session, now)
  const listView = asRecord(scene.roomListView)
  const listMode = Number(listView?.modeId ?? listView?.ModeID)
  const listSection = Number(listView?.groupId ?? listView?.GroupID)
  if (
    (Number.isFinite(listMode) && listMode > 0 && listMode !== AUTO_BOT_IDENTITY_DRILL_MODE_ID) ||
    (Number.isFinite(listSection) && listSection > 0 && listSection !== AUTO_BOT_IDENTITY_DRILL_SECTION)
  )
    return selectIdentityDrillTab(locator, scene, globalObject, session, now)
  const label = modeLabelOf(scene, locator)
  const plan = hallCreatePlan(label)
  if (plan === 'none') return selectIdentityDrillTab(locator, scene, globalObject, session, now)
  // 上一局的房间还没退干净：先发退房协议，下一轮 TableId 清掉后再建房。
  const room = roomControllerOf(locator)
  const staleTableId = staleRoomTableId(room)
  if (staleTableId > 0) {
    if (options.taskRoom) return session
    if (
      room &&
      staleRoomNeedsLeave(staleTableId, now, session.lastLeaveAt) &&
      leaveStaleRoom(room)
    ) {
      return { ...session, lastLeaveAt: now, createAttemptAt: now }
    }
    return session
  }
  const mark = `${name}:${plan}`
  if (session.lastHallMark === mark && now - session.lastCreateAt < 8000)
    return session
  const createWindow =
    locator.window('CreateTableWindow') ??
    locator.findWindows('CreateTableWindow')[0]
  if (!createWindow) {
    // 刚点开窗口：短间隔补查等它出现，不能被下面的失败冷却挡住。
    if (
      session.createWindowAt > 0 &&
      now - session.createWindowAt < AUTO_BOT_CREATE_WINDOW_WAIT_MS
    )
      return session
    // 失败也节流：窗口没开、模式不可选或按钮点不动时不要每 2 秒重复点击。
    if (now - session.createAttemptAt < AUTO_BOT_CREATE_RETRY_MS) return session
  }
  const next = { ...session, createAttemptAt: now }
  const result = runCreateIdentityRoom(
    locator,
    scene,
    globalObject,
    true,
    !options.wins,
  )
  if (result === 'submitted') {
    return {
      ...next,
      kind: 1,
      managedRoom: true,
      lastHallMark: mark,
      lastCreateAt: now,
      createWindowAt: 0,
    }
  }
  if (result === 'opened') return { ...next, createWindowAt: now }
  return { ...next, createWindowAt: 0 }
}

/** 桌内轮询：填 AI、准备/开局、处理 AI 提示框。 */
export function runAutoBotTable(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow,
  session: AutoBotRoomSession,
  options: {
    baiSheng: boolean
    huangGai?: boolean
    wins?: boolean
    taskRoom?: boolean
    prepareWin?: () => boolean
    onBaiSheng?: (scene: UnknownRecord, currentId: number) => number
    schedule?: (callback: () => void, delay: number) => void
  },
): AutoBotRoomSession {
  const now = Date.now()
  const huangGai = options.huangGai === true
  const wins = options.wins === true
  const scene = locateTableScene(globalObject)
  if (!scene) {
    const current = locateCurrentScene(globalObject)
    const seated =
      current &&
      String(current.SceneName) === 'TableScene' &&
      now - session.lastSitAt >= AUTO_BOT_SIT_RETRY_MS &&
      !wins &&
      !huangGai &&
      sitEmptySeat(current, globalObject)
    if (seated) return { ...session, lastSitAt: now }
    return session
  }
  const seats = asRecord(scene.seatListView)?.seatList
  if (!Array.isArray(seats) || !seats.length || !scene.startUI) return session
  // 刚点过开始，给游戏一回合时间切场景；这期间只观察，不再点座位、准备和补人机。
  if (now - session.lastStartAt < AUTO_BOT_START_RETRY_MS) return session
  const modeLabel = modeLabelOf(scene)
  const kind = detectAutoBotKind({
    sceneName: String(scene.SceneName || ''),
    modeLabel,
  })
  const next = { ...session, kind, modeLabel, tableMessage: '' }
  const prepare = () => {
    if (
      now - (next.lastReadyAt ?? 0) >= AUTO_BOT_START_RETRY_MS &&
      clickReadyButton(scene, globalObject)
    )
      next.lastReadyAt = now
  }
  const wait = (tableMessage: string) => ({ ...next, tableMessage })
  if (options.baiSheng && options.onBaiSheng) {
    const picked = options.onBaiSheng(scene, session.baiShengGeneralId)
    if (picked) next.baiShengGeneralId = picked
  }
  const userId = readSelfUserId(locator, globalObject)
  const mine = findOwnTableSeat(seats, userId)
  const info = asRecord(mine?.WaitInfo) ?? asRecord(mine?.waitInfo)
  const isHost = !!(info?.isMaster || info?.IsMaster)
  if ((huangGai || wins) && !userId) return wait('等待本人账号同步')
  if (huangGai && isHost) return wait('请将房主移交给大号')
  if ((huangGai || options.taskRoom) && info) {
    if (next.recovery || next.recoveryMessage) {
      next.recovery = undefined
      next.recoveryMessage = ''
    }
    if (!next.originalRoom) rememberTaskRoom(locator, next)
  }
  if (wins && !isHost)
    return wait(info ? '请将房主移交给大号' : '等待大号入座反贼位')
  const drill = /身份演武|国战演武|欢乐/.test(modeLabel)
  const rowsNow = tableSeats(scene)
  const mineRow = mine ? rowsNow.find((item) => item.seat === mine) : undefined
  // 普通模式坐最下面的空位；盖主速苦必须坐主公位，之后才能点将和开局。
  const seatedCorrect =
    !!mine &&
    (huangGai
      ? mineRow?.number === AUTO_BOT_HUANGGAI_LORD_SEAT_NUMBER
      : rowsNow[rowsNow.length - 1]?.seat === mine)
  if (huangGai && !seatedCorrect) next.tableMessage = '等待小号坐到主公位'
  if (!wins && (next.managedRoom || drill || huangGai)) {
    if (cancelSpareSeatPrompt(locator)) return next
    if (!seatedCorrect) {
      // 已经坐在房间里但座位信息还没刷新时，再发坐下请求会弹“你已经在房间里了”。
      if (!mine && staleRoomTableId(roomControllerOf(locator)) > 0) return next
      if (now - next.lastSitAt >= AUTO_BOT_SIT_RETRY_MS) {
        const sat = huangGai
          ? sitSeatNumber(
              scene,
              globalObject,
              AUTO_BOT_HUANGGAI_LORD_SEAT_NUMBER,
            )
          : sitEmptySeat(scene, globalObject)
        if (sat) next.lastSitAt = now
      }
      return next
    }
  }
  if (huangGai) {
    if (
      !info ||
      !seatedCorrect ||
      !mineRow ||
      ![0, 1].includes(seatFigureOf(mineRow.seat))
    )
      return wait('等待小号坐到主公位')
    if (seatReadyOf(mine)) return wait('已准备，等待大号开局')
    const pointed = pointHuangGaiGeneral(locator, scene, next, now)
    next.huangGaiPointAt = pointed.session.huangGaiPointAt
    if (pointed.state !== 'done') return wait('等待主公位黄盖点将确认')
    prepare()
    return wait('黄盖点将已确认，等待准备生效')
  }
  if (wins) {
    if (cancelSpareSeatPrompt(locator)) return next
    if (!mineRow) return wait('等待大号座位同步')
    if (!isRebelTableSeat(mineRow)) {
      const target = rowsNow
        .filter((row) => row.empty && isRebelTableSeat(row))
        .sort((left, right) => right.number - left.number)[0]
      if (!target) return wait('等待空闲反贼位')
      if (
        now - next.lastSitAt >= AUTO_BOT_SIT_RETRY_MS &&
        !sceneSwitchPending(globalObject)
      ) {
        next.lastSitAt = now
        sitSeatNumber(scene, globalObject, target.number)
      }
      return wait(`等待大号换到 ${target.number} 号反贼位`)
    }
    if (options.prepareWin && !options.prepareWin())
      return wait('等待任务进度和反贼位点将确认')
    const canHost = () => {
      const currentRows = tableSeats(scene)
      const ownSeat = findOwnTableSeat(
        currentRows.map((item) => item.seat),
        userId,
      )
      const host = currentRows.find((row) => row.seat === ownSeat)
      const hostInfo = waitInfoOf(host?.seat)
      const lord = currentRows.find(
        (row) => row.number === AUTO_BOT_HUANGGAI_LORD_SEAT_NUMBER,
      )
      const lordInfo = waitInfoOf(lord?.seat)
      return (
        !!host &&
        !!(hostInfo?.IsMaster || hostInfo?.isMaster) &&
        isRebelTableSeat(host) &&
        !!lord &&
        !!lordInfo &&
        !lordInfo.IsRobot &&
        !lordInfo.isRobot &&
        [0, 1].includes(seatFigureOf(lord.seat)) &&
        seatReadyOf(lord.seat)
      )
    }
    if (!canHost()) return wait('等待主公位小号准备')
    next.tableMessage = '正在补齐普通小杀'
    if (now < next.robotChainUntil) return next
    const rows = tableSeats(scene)
    const emptySeats = rows.filter((item) => item.empty)
    if (emptySeats.length) {
      const list = asRecord(scene.seatListView)
      if (!list || typeof list.addAiHandler !== 'function') return next
      const schedule =
        options.schedule ?? ((callback: () => void) => callback())
      const gap = 200
      emptySeats.forEach((item, index) => {
        schedule(() => {
          if (
            sceneSwitchPending(globalObject) ||
            locateTableScene(globalObject) !== scene ||
            !canHost() ||
            waitInfoOf(item.seat) ||
            !tableSeats(scene).some(
              (row) => row.seat === item.seat && row.empty,
            )
          )
            return
          const actualLevel = addAiSeat(scene, item.seat, next.recentAiSeats, 1)
          if (actualLevel !== null)
            confirmNamedPrompt(
              locator,
              AI_PROMPT_TITLE,
              aiPromptLabel(actualLevel),
            )
        }, index * gap)
      })
      next.robotChainUntil = now + (emptySeats.length + 1) * gap + 400
      return next
    }
    next.tableMessage = '等待房间开局'
    if (
      canHost() &&
      !locateGameScene(globalObject) &&
      !sceneSwitchPending(globalObject) &&
      now - next.lastStartAt >= AUTO_BOT_START_RETRY_MS &&
      clickStart(scene, globalObject)
    ) {
      next.lastStartAt = now
    }
    return next
  }
  if (!info) return next
  if (!isHost) {
    if (!info.isReady && !info.IsReady) prepare()
    return next
  }
  if (next.managedRoom || drill) {
    if (now < next.robotChainUntil) return next
    const rows = tableSeats(scene)
    const list = asRecord(scene.seatListView)!
    // 原生按钮已按模式和官阶判断王者资格，优先以它为准；兼容层才读官阶。
    const kingLevel = asRecord(list.addAiSBtn)
      ? 3
      : officerLevel(locator, globalObject) >= 23
        ? 3
        : 2
    const steps = rows
      .filter((item) => item.empty)
      .map((item) => ({
        seat: item.seat,
        level: item.number > rows.length / 2 ? kingLevel : 1,
      }))
      .sort((left, right) => right.level - left.level)
    if (steps.length) {
      next.difficulty =
        '计划混合 ' + [...new Set(steps.map((step) => step.level))].join('/')
      const gap = 120
      const schedule =
        options.schedule ?? ((callback: () => void) => callback())
      steps.forEach((step, index) => {
        schedule(() => {
          if (
            sceneSwitchPending(globalObject) ||
            locateTableScene(globalObject) !== scene
          )
            return
          const actualLevel = addAiSeat(
            scene,
            step.seat,
            next.recentAiSeats,
            step.level,
          )
          if (actualLevel !== null)
            confirmNamedPrompt(
              locator,
              AI_PROMPT_TITLE,
              aiPromptLabel(actualLevel),
            )
        }, index * gap)
      })
      // 下一轮只重试尚未补齐的目标座位，不用一键普通小杀填掉高难度位。
      next.robotChainUntil = now + (steps.length + 1) * gap + 400
      return next
    }
  }
  const hasEmptySeats = tableSeats(scene).some((item) => item.empty)
  if ((next.managedRoom || drill) && hasEmptySeats) return next
  // 自建托管房、演武房，或自己是房主且座位已满时代开；进他人房只准备。
  if (
    canAutoStartTable({
      managedRoom: next.managedRoom,
      drill,
      isHost,
      hasEmptySeats,
    }) &&
    !locateGameScene(globalObject) &&
    now - next.lastStartAt >= AUTO_BOT_START_RETRY_MS &&
    clickStart(scene, globalObject)
  ) {
    next.lastStartAt = now
  }
  return next
}
