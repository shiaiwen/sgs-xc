/**
 * 其他座位的名字：真人用游戏名字层自己的方法画出等级和昵称并打开，人机关掉。自己的座位不动。
 */

import {
  locateGameScene,
  locateSceneManager,
  type GameRuntimeWindow,
} from '../seat-display/game-scene-locator.ts'
import { playNameVisible, readNestedClientId } from './ai-client.ts'
import {
  drawRealPlayerName,
  readGameNameLabel,
  readGameShowName,
  readRequestedShowName,
} from './real-player-name-init.ts'
import { shouldDeferSeatTopManagerSync } from '../../runtime/game-native-dialog.ts'

type UnknownRecord = Record<string, unknown>

const PLAY_NAME_VISIBLE_APPLIED_KEY = '__xcPlayNameVisibleApplied'
const SOLO_MODE_TYPES = new Set([160, 166])

export function locatePlayNameScene(root: GameRuntimeWindow) {
  const scene = asRecord(locateGameScene(root))
  if (scene) return scene
  const current = asRecord(locateSceneManager(root)?.CurrentScene)
  const replay = asRecord(current?.replayBar)
  return replay && !replay.destroyed && current?.seatContainer ? current : null
}

export function readPlayNameMode(root: GameRuntimeWindow) {
  const browser = asRecord(asRecord(root.Laya)?.Browser)
  const contexts = [asRecord(root), asRecord(browser?.window)].map((owner) =>
    asRecord(owner?.GameContext),
  )
  for (const context of new Set(contexts)) {
    try {
      const mode =
        typeof context?.GetModeType === 'function'
          ? Number(context.GetModeType())
          : 0
      if (
        mode ||
        context?.IsRoguelike1v1 === true ||
        context?.IsRoguelike1v1PracticeAI === true
      )
        return {
          context,
          mode,
          solo:
            SOLO_MODE_TYPES.has(mode) ||
            context?.IsRoguelike1v1 === true ||
            context?.IsRoguelike1v1PracticeAI === true,
          practiceAI:
            context?.IsRoguelike1v1PracticeAI === true ||
            (SOLO_MODE_TYPES.has(mode) &&
              typeof context?.GetGroupID === 'function' &&
              Number(context.GetGroupID()) === 3),
        }
    } catch {
      continue
    }
  }
  return { context: null, mode: 0, solo: false, practiceAI: false }
}

export function readSoloOpponent(root: GameRuntimeWindow) {
  const { context, solo, practiceAI } = readPlayNameMode(root)
  if (!solo || !context) return null
  const seats = asRecord(context.Seats)
  const self =
    asRecord(context.SelfSeat) ??
    asRecord(seats?.[String(context.SelfSeatIndex)])
  if (!self || !seats) return null
  for (const value of Object.values(seats)) {
    const seat = asRecord(value)
    if (
      !seat ||
      seat === self ||
      seat.IsSelf ||
      seat.isSelf ||
      (seat.Index === context.SelfSeatIndex && seat.Index != null)
    )
      continue
    if (
      !readSeatPlayerInfo(seat) &&
      readSeatClientId(seat) == null &&
      !seat.IsRobot
    )
      continue
    return { seat, ai: practiceAI || seatNameVisible(seat) === false }
  }
  return null
}

/**
 * 单骑系列与排位、天梯、斗地主、八人匹配共用顶部名字层。
 * 这些局里名字开关有时只在 topManager，普通房间仍只认 otherTopManager，避免把房间和身份局的名字打开。
 */
export function isRankOrDoudizhuScene(
  globalObject: GameRuntimeWindow,
  sceneInput?: UnknownRecord | null,
  soloOnly = false,
): boolean {
  const scene = sceneInput ?? locatePlayNameScene(globalObject)
  if (!scene) return false
  const flagOn = (value: unknown) =>
    value === true || value === 1 || value === '1'
  if (!soloOnly && (flagOn(scene.isDouDiZhu) || flagOn(scene.IsDouDiZhu)))
    return true
  if (
    !soloOnly &&
    [
      scene.isRanked,
      scene.IsRanked,
      scene.isRank,
      scene.IsRank,
      scene.isRankMatch,
      scene.IsRankMatch,
      scene.isDuanWei,
      scene.IsDuanWei,
      scene.isJingJi,
      scene.IsJingJi,
    ].some(flagOn)
  )
    return true
  const roomList = asRecord(scene.roomListView)
  const topMenu = asRecord(scene.topMenu)
  const areaLabel = asRecord(topMenu?.areaServerLabel)?.text
  const parts: unknown[] = [
    scene.SceneName,
    scene.constructor?.name,
    scene.sceneName,
    scene.modeName,
    scene.ModeName,
    scene.gameModeName,
    scene.modelName,
    scene.ModelName,
    scene.sectionName,
    scene.SectionName,
    roomList?.modeName,
    roomList?.modeLabel,
    roomList?.title,
    roomList?.nameTxt,
    areaLabel,
    asRecord(topMenu?.modeLabel)?.text,
    asRecord(topMenu?.modeName)?.text,
  ]
  const browser = asRecord(asRecord(globalObject.Laya)?.Browser)
  const contexts = [asRecord(globalObject), asRecord(browser?.window)].map(
    (root) => asRecord(root?.GameContext),
  )
  if (readPlayNameMode(globalObject).solo) return true
  const context = contexts.find(
    (candidate) => typeof candidate?.GetModeVO === 'function',
  )
  try {
    const vo =
      typeof context?.GetModeVO === 'function'
        ? asRecord(context.GetModeVO())
        : null
    if (SOLO_MODE_TYPES.has(Number(vo?.Model ?? vo?.ModeType))) return true
    parts.push(
      vo?.ModeName,
      vo?.modeName,
      vo?.Name,
      vo?.name,
      vo?.SectionName,
      vo?.sectionName,
      vo?.ModelName,
      vo?.modelName,
      vo?.SectionDesc,
      vo?.Desc,
      vo?.desc,
    )
  } catch {
    // 读不到模式名时保持关闭，不凭空当成排位或斗地主。
  }
  if (
    parts.some(
      (part) =>
        typeof part === 'string' &&
        part
          .split(/[\\/]/)
          .some((name) =>
            /^(?:单骑(?:无双)?(?:场|模式)?(?:[（(]体验版[）)])?|RogueLike1v1Scene)$/.test(
              name.trim().replace(/\s*\[\d+\]$/, ''),
            ),
          ),
    )
  )
    return true
  if (soloOnly) return false
  return /斗地主|dou\s*di\s*zhu|排位|天梯|八人匹配|8人匹配|rank(?:ed|ing)?/i.test(
    parts.filter((part) => typeof part === 'string').join(' '),
  )
}

/** 一轮同步在这个座位上停在哪一步，排查时看。 */
export type PlayNameSyncStep =
  | 'deferred'
  | 'no-client-id'
  | 'own-seat'
  | 'no-manager'
  | 'no-player-info'
  | 'name-pending'
  | 'ai-hidden'
  | 'real-shown'

/** 单骑缺少原生名字层时，在武将牌上方补一行不可点击的昵称。 */
type NameLabel = {
  text: string
  width: number
  destroyed?: boolean
  destroy(): void
}
const extraNames = new Map<UnknownRecord, NameLabel>()
export function pruneExtraNames(seats: UnknownRecord[]) {
  for (const owner of extraNames.keys()) {
    if (owner.destroyed || !seats.includes(owner)) clearExtraNames(owner)
  }
}

export function clearExtraNames(seat?: UnknownRecord) {
  for (const [owner, label] of extraNames) {
    if (seat && owner !== seat) continue
    extraNames.delete(owner)
    if (!label.destroyed) label.destroy()
  }
}
function showExtraName(
  seatUi: UnknownRecord,
  text: string,
  globalObject: GameRuntimeWindow,
) {
  if (!text) return false
  const Label = asRecord(asRecord(globalObject)?.Laya)?.Label as
    | (new () => NameLabel)
    | undefined
  if (
    typeof Label !== 'function' ||
    typeof seatUi.addChild !== 'function' ||
    seatUi.destroyed
  )
    return false
  let label = extraNames.get(seatUi)
  if (!label || label.destroyed) {
    label = new Label()
    Object.assign(label, {
      mouseEnabled: false,
      color: '#ffffff',
      align: 'center',
      zOrder: 100,
      height: 18,
      strokeColor: '#000000',
      stroke: 2,
      fontSize: 15,
      y: -20,
    })
    seatUi.addChild(label)
    extraNames.set(seatUi, label)
  }
  label.width = Number(seatUi.width) || 150
  if (label.text !== text) label.text = text
  return true
}
export function syncSeatPlayName(
  seatUi: UnknownRecord,
  globalObject: GameRuntimeWindow = window,
): PlayNameSyncStep {
  if (shouldDeferSeatTopManagerSync(globalObject)) return 'deferred'

  const seat = asRecord(seatUi.seat) ?? seatUi
  if (isOwnSeat(seatUi, seat, globalObject)) {
    clearExtraNames(seatUi)
    return 'own-seat'
  }
  const visible = seatNameVisible(seat)
  if (
    readPlayNameMode(globalObject).practiceAI &&
    asRecord(seatUi.seat) &&
    locatePlayNameScene(globalObject)?.SelfSeatUi
  ) {
    clearExtraNames(seatUi)
    const manager = resolvePlayNameManager(seatUi, globalObject)
    if (manager) setGamePlayNameVisible(manager, false)
    return 'ai-hidden'
  }
  if (visible === null) {
    clearExtraNames(seatUi)
    return 'no-client-id'
  }

  const manager = resolvePlayNameManager(seatUi, globalObject)
  if (!visible) clearExtraNames(seatUi)
  if (visible) {
    const playerInfo = readSeatPlayerInfo(seat)
    const solo = isRankOrDoudizhuScene(globalObject, null, true)
    const showName = playerInfo && readGameShowName(playerInfo).trim()
    const text =
      showName ||
      (solo
        ? [
            playerInfo?.nickname,
            playerInfo?.NickName,
            playerInfo?.Nickname,
            seat.ShowName,
          ]
            .find(
              (value): value is string =>
                typeof value === 'string' && !!value.trim(),
            )
            ?.trim()
        : '')
    if (!text) {
      clearExtraNames(seatUi)
      return playerInfo ? 'name-pending' : 'no-player-info'
    }
    // 游戏还没写上昵称时先不打开，免得只露出一条空的名字底。
    if (
      manager &&
      playerInfo &&
      showName &&
      drawRealPlayerName(manager, playerInfo)
    ) {
      setGamePlayNameVisible(manager, true)
      const label = readGameNameLabel(manager)
      if (
        !solo ||
        (manager.visible !== false &&
          manager.playerNameVisible !== false &&
          manager.textVisible !== false &&
          label &&
          label.visible !== false &&
          !label.destroyed &&
          label.alpha !== 0 &&
          (!('parent' in label) || label.parent))
      ) {
        clearExtraNames(seatUi)
        return 'real-shown'
      }
    }
    if (solo && showExtraName(seatUi, text, globalObject)) {
      if (manager) setGamePlayNameVisible(manager, false)
      return 'real-shown'
    }
    return manager ? 'name-pending' : 'no-manager'
  }
  if (manager) setGamePlayNameVisible(manager, false)
  return 'ai-hidden'
}

export interface PlayNameRowDebug {
  text: string | null
  visible: unknown
  x: unknown
  y: unknown
  width: unknown
  height: unknown
  drawed: unknown
}

export interface PlayNameSeatDebug {
  clientId: unknown
  manager: string
  showName: string
  nickname: string
  userLevel: unknown
  requestedName: unknown
  layerVisible: unknown
  textVisible: unknown
  switchOn: unknown
  hasRoundTexture: boolean
  bar: PlayNameRowDebug | null
  nameRow: PlayNameRowDebug | null
  levelRow: PlayNameRowDebug | null
  nameFields: Record<string, string>
}

/** 排查用：座位资料里的昵称、游戏名字层三样东西现在的状态和游戏自己记的开关。 */
export function readSeatPlayNameForDebug(
  seatUi: UnknownRecord,
  globalObject: GameRuntimeWindow = window,
): PlayNameSeatDebug {
  const seat = asRecord(seatUi.seat)
  const manager = resolvePlayNameManager(seatUi, globalObject)
  const playerInfo = readSeatPlayerInfo(seat)
  return {
    clientId: readSeatClientId(seat),
    manager: manager ? String(manager.constructor?.name ?? '') : '',
    showName: playerInfo ? readGameShowName(playerInfo) : '',
    nickname: describeRawValue(readField(playerInfo, 'nickname')),
    userLevel: readField(playerInfo, 'UserLevel'),
    requestedName: manager ? readRequestedShowName(manager) : null,
    layerVisible: readField(manager, 'visible'),
    textVisible: readField(manager, 'textVisible'),
    switchOn: readField(manager, 'playerNameVisible'),
    hasRoundTexture: asRecord(manager?.roundTexture) !== null,
    bar: readRowForDebug(manager?.playerNameBg),
    nameRow: readRowForDebug(manager ? readGameNameLabel(manager) : null),
    levelRow: readRowForDebug(manager?.playerLevelTxt),
    nameFields: collectNameFields({ seat, info: playerInfo }),
  }
}

function readRowForDebug(value: unknown): PlayNameRowDebug | null {
  const row = asRecord(value)
  if (!row) return null
  return {
    text: 'text' in row ? String(readField(row, 'text') ?? '') : null,
    visible: readField(row, 'visible'),
    x: readField(row, 'x'),
    y: readField(row, 'y'),
    width: readField(row, 'width'),
    height: readField(row, 'height'),
    drawed: readField(row, 'drawed'),
  }
}

/** 资料对象自己身上带名字字样的字符串字段，用来看昵称实际放在哪。 */
function collectNameFields(
  sources: Record<string, UnknownRecord | null>,
): Record<string, string> {
  const found: Record<string, string> = {}
  for (const [label, source] of Object.entries(sources)) {
    if (!source) continue
    for (const key of Object.keys(source)) {
      if (!/name|nick/i.test(key)) continue
      const value = readField(source, key)
      if (typeof value === 'string') found[`${label}.${key}`] = value
    }
  }
  return found
}

function describeRawValue(value: unknown): string {
  return typeof value === 'string'
    ? value
    : `<${value === null ? 'null' : typeof value}>`
}

function readField(
  record: UnknownRecord | null | undefined,
  key: string,
): unknown {
  if (!record) return undefined
  try {
    return record[key]
  } catch {
    return undefined
  }
}

export function seatNameVisible(seat: UnknownRecord | null): boolean | null {
  const player = readSeatPlayerInfo(seat)
  if (
    [
      seat?.IsRobot,
      seat?.isRobot,
      player?.IsRobot,
      player?.isRobot,
      player?.IsNormalRobot,
    ].some((flag) => flag === true || flag === 1 || flag === '1')
  )
    return false
  return playNameVisible(readSeatClientId(seat))
}

function managerWithPlayNameSwitch(value: unknown): UnknownRecord | null {
  const manager = asRecord(value)
  if (!manager || typeof manager.SetPlayNameVisible !== 'function') return null
  return manager
}

function resolvePlayNameManager(
  seatUi: UnknownRecord,
  globalObject: GameRuntimeWindow,
): UnknownRecord | null {
  const other = managerWithPlayNameSwitch(seatUi.otherTopManager)
  if (other) return other
  if (!isRankOrDoudizhuScene(globalObject)) return null
  const top = managerWithPlayNameSwitch(seatUi.topManager)
  if (top) return top
  return (
    managerWithPlayNameSwitch(seatUi.bottomManager) ??
    managerWithPlayNameSwitch(seatUi.leftManager) ??
    managerWithPlayNameSwitch(seatUi.rightManager) ??
    managerWithPlayNameSwitch(seatUi)
  )
}

/**
 * 名字层已经是要的状态就不再调用。
 * 游戏写名字时会按模式把名字关掉，所以先看游戏自己记的开关，读不到再看上次调用的结果。
 */
function setGamePlayNameVisible(
  manager: UnknownRecord,
  visible: boolean,
): void {
  const current =
    typeof manager.playerNameVisible === 'boolean'
      ? manager.playerNameVisible
      : manager[PLAY_NAME_VISIBLE_APPLIED_KEY]
  const label = readGameNameLabel(manager)
  if (
    current === visible &&
    (typeof label?.visible !== 'boolean' || label.visible === visible)
  )
    return
  try {
    ;(manager.SetPlayNameVisible as (visible: boolean) => void).call(
      manager,
      visible,
    )
    manager[PLAY_NAME_VISIBLE_APPLIED_KEY] = visible
  } catch {
    // 没切换成功时下一轮再试。
  }
}

function isOwnSeat(
  seatUi: UnknownRecord,
  seat: UnknownRecord | null,
  globalObject: GameRuntimeWindow,
): boolean {
  if (seat?.IsSelf === true || seat?.isSelf === true) return true
  const scene = locatePlayNameScene(globalObject)
  const selfUi = scene?.SelfSeatUi ?? scene?.selfSeatUi
  return selfUi != null && selfUi === seatUi
}

/** 游戏写名字时传的也是这一份。 */
function readSeatPlayerInfo(seat: UnknownRecord | null): UnknownRecord | null {
  return asRecord(seat?.PlayerInfo) ?? asRecord(seat?.playerInfo)
}

/** 与同步显隐同一套 ClientId 来源。 */
export function readSeatClientId(seat: UnknownRecord | null): unknown {
  const playerInfo = asRecord(seat?.playerInfo) ?? asRecord(seat?.PlayerInfo)
  const direct = playerInfo?.ClientId ?? playerInfo?.clientId
  if (direct != null && direct !== '') return direct
  return readNestedClientId(seat)
}

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null &&
    (typeof value === 'object' || typeof value === 'function')
    ? (value as UnknownRecord)
    : null
}
