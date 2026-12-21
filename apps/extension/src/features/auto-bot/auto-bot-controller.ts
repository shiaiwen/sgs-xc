/** 普通挂机：新开关驱动大厅、牌桌、选将和出牌；按本人胜利结算累计日目标。 */
import type { XiaochaoConfigStore } from '../../config/config-store.ts'
import { NO_CONFIG_ACCOUNT } from '../../config/config-storage.ts'
import { CONFIG_ACCOUNT_SYNC_EVENT } from '../../config/config-store.ts'
import {
  createLayaObjectLocator,
  type LayaObjectLocator,
  type LayaRuntimeWindow,
} from '../../adapters/laya-object-locator.ts'
import type { GameEventBus } from '../../runtime/game-event-bus.ts'
import {
  AUTO_BOT_ENABLED_KEY,
  AUTO_BOT_MODE_KEY,
  AUTO_BOT_TARGET_MINUTES_KEY,
  AUTO_BOT_DAILY_PROGRESS_KEY,
  AUTO_BOT_POLL_MS,
  AUTO_BOT_HALL_MS,
  AUTO_BOT_TABLE_MS,
  AUTO_BOT_PROGRESS_MS,
  AUTO_BOT_STATUS_PUBLISH_MS,
  AUTO_BOT_EXTRA_WINDOWS_MS,
  AUTO_BOT_PROGRESS_REQUEST_MS,
  AUTO_BOT_SETTLEMENT_STUCK_MS,
  AUTO_BOT_SECONDS_PER_MINUTE,
  AUTO_BOT_WATCHDOG_MS,
  AUTO_BOT_ONLINE_STATUS_STATE_ID,
  AUTO_BOT_HUANG_GAI_SPEED_KEY,
  AUTO_BOT_HUANGGAI_GENERAL_ID,
  AUTO_BOT_MODE_FLAG_HUANG_GAI,
  AUTO_BOT_MODE_FLAG_NORMAL,
  AUTO_BOT_DEGRADED_TRUSTEE_STATE,
  AUTO_BOT_TRUSTEE_COOLDOWN_MS,
  AUTO_BOT_CREATE_WINDOW_POLL_MS,
  AUTO_BOT_CREATE_WINDOW_WAIT_MS,
  AUTO_BOT_WINDOW_SCAN_MS,
  AUTO_BOT_GENERAL_SCAN_MS,
  AUTO_BOT_IDLE_DEAL_CHECK_MS,
  AUTO_BOT_LEAVE_RETRY_MS,
} from '../../const/auto-bot.ts'
import { createBotMetrics } from './auto-bot-metrics.ts'
import { showToast } from '../../ui/toast/show-toast.ts'
import { locateTableScene, readSelfUserId } from '../auto-hg/auto-hg-runtime.ts'
import { locateGameScene } from '../seat-display/game-scene-locator.ts'
import { isSelfOperationWindow } from './auto-bot-actions.ts'
import { readSelfSeatId } from './auto-bot-leave.ts'
import {
  areAllRebelsDead,
  emptyRoomSession,
  exitDeadRebelsMatch,
  rememberTaskRoom,
  runAutoBotHall,
  runAutoBotTable,
  sceneSwitchPending,
} from './auto-bot-rooms.ts'
import {
  createAutoBotPlayContext,
  runAutoBotDeal,
  type AutoBotPlayContext,
} from './auto-bot-play.ts'
import { createAiHelpSettingsPatch } from './auto-bot-ai-help.ts'
import { createRandomBaiShengRecord } from './auto-bot-random-baisheng.ts'
import {
  createAutoBotWinTask,
  type AutoBotWinTaskStatus,
} from './auto-bot-win-task.ts'
import type { CardConfigSource } from '../../adapters/card-config-source.ts'
import {
  createAutoBotWatchdog,
  isConfirmedServerTrustee,
} from './auto-bot-watchdog.ts'
import { isTrusteeOnlyMode } from './auto-bot-mode.ts'
import { createAutoBotUiHooks } from './auto-bot-ui-hooks.ts'
import { everyInterval } from '../../runtime/shared-ticker.ts'
import { autoBotDay, readAutoBotWinSeconds } from './auto-bot-progress.ts'
import {
  readTavernProgress,
  requestTavernProgress,
  formatTavernSeconds,
  isTavernTaskMessage,
  isTaskDataMessage,
  AUTO_BOT_TAVERN_OPTIONS,
} from './auto-bot-tavern.ts'
import {
  clickBestGeneral,
  clickRandomIncompleteGeneral,
  clickPreferredGeneral,
  findGeneralWindows,
  handleExtraBotWindows,
  handlePlayWindows,
  handleResultWindows,
  resetAutoBotWindowHooks,
} from './auto-bot-windows.ts'

type UnknownRecord = Record<string, unknown>

export type AutoBotPhase = 'off' | 'lobby' | 'table' | 'game' | 'settlement'

export interface AutoBotStatus {
  tavernText: string
  managedRoom: boolean
  kind: number
  phase: AutoBotPhase
  phaseText: string
  enabled: boolean
  winSeconds: number
  targetMinutes: number | null
  stopPending: boolean
  winTask: AutoBotWinTaskStatus | null
}

export interface AutoBotController {
  readAchievements(): Promise<
    import('./auto-bot-win-task.ts').AchievementStat[]
  >
  dispose(): void
  filterMessage(payload: UnknownRecord, className: string): void
  getStatus(): AutoBotStatus
  subscribe(listener: (status: AutoBotStatus) => void): () => void
}

export interface AutoBotControllerOptions {
  globalObject?: LayaRuntimeWindow
  locator?: LayaObjectLocator
  gameEvents?: GameEventBus
  pollIntervalMs?: number
  /** 颜色选项按牌面判断红黑；由启动层注入牌表读取。 */
  isRedCard?: (cardId: number) => boolean | null
  cardConfigSource?: CardConfigSource
}

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' ? (value as UnknownRecord) : null
}

/** 停止、切模式、换账号时先清理旧轮次的延时动作和任务监听。 */
export function installAutoBotController(
  configStore: XiaochaoConfigStore,
  options: AutoBotControllerOptions = {},
): AutoBotController {
  const globalObject = options.globalObject ?? (window as LayaRuntimeWindow)
  const locator = options.locator ?? createLayaObjectLocator(globalObject)
  const watchdog = createAutoBotWatchdog(locator, (field) =>
    metrics.count(field),
  )
  /** 挂机期间强制打开官方小杀；停止后恢复玩家自己的设置。 */
  const aiHelpSettings = createAiHelpSettingsPatch(locator, globalObject)
  const randomBaiSheng = createRandomBaiShengRecord(locator, globalObject)
  const winTask = createAutoBotWinTask({
    locator,
    globalObject,
    getMode: () => {
      if (!enabled || configStore.get(AUTO_BOT_MODE_KEY) !== 'wins') return null
      const mode = configStore.get('autoBot.winMode')
      return mode === 'directed' || mode === 'officer' ? mode : null
    },
    reuseDianJiang: () => configStore.get('autoBot.reuseDianJiang'),
    getConfig: (mode) =>
      options.cardConfigSource?.getAutoBotTaskData?.(mode) ?? null,
    onOfficerUpdated: () => publishStatus(false),
    getGeneralName: (id) =>
      options.cardConfigSource?.getGeneralName(id) ?? null,
    account: () => configStore.account(),
    pause: () => configStore.set(AUTO_BOT_ENABLED_KEY, false),
  })
  const timers = new Set<number>()
  const cleanups: Array<() => void> = []
  const statusListeners = new Set<(status: AutoBotStatus) => void>()
  let disposed = false
  let enabled = false
  let runId = 0
  let account = configStore.account()
  let metrics = createBotMetrics(account)
  let officerAccount = ''
  let officerSettled = false
  let session = emptyRoomSession()
  let play: AutoBotPlayContext = createAutoBotPlayContext()
  let pollTimer: number | null = null
  let generalScanPending = false
  let nextIdleCheck = 0
  let nextGeneralCheck = 0
  let generalVisible = false
  let waitingSince = 0
  let waitingFor = ''
  let stopWatchdog: (() => void) | null = null
  let stopPlayWindowPoll: (() => void) | null = null
  let dealScheduled = false
  let lastInOwnRound = false
  /** 上一次交还“离开/非可靠托管”的时间，冷却内不重复点。 */
  let lastTrusteeRecoveryAt = 0
  let lastRebelExitAt = 0
  let lastHallAt = 0
  let lastTableAt = 0
  let lastProgressAt = 0
  let lastExtraWindowsAt = 0
  let lastTavernRequestAt = 0
  let lastStatusAt = 0
  let lastStatusKey = ''
  let settlementSeen = false
  let settlementAt = 0
  /** 目标已达成，但还在对局中；结算后再真正关开关。 */
  let stopPending = false
  let randomWinTask: AutoBotWinTaskStatus | null = null
  let lastTaskSelection = ''
  let gameDay = autoBotDay(Date.now())
  let gameWinBaseline = 0
  /** 任务数据日期；空串表示还没收到今天的任务回包，不能读缓存的旧进度。 */
  let taskDataDay = ''
  function trusteeOnly(): boolean {
    return isTrusteeOnlyMode(configStore)
  }

  const uiHooks = createAutoBotUiHooks({
    locator,
    globalObject,
    onEvaluate: () => scheduleDeal(),
    // 已执行过推荐点击的代次不清标记，避免覆盖正在推进的多步选择；新代次才允许清理残留。
    shouldClearSelfOperated: () => !play.decision?.lastOfficialActionAt,
  })

  /** 北京时间跨日后不沿用昨天的计数；账号隔离和持久化交给配置仓库。 */
  function dailyProgress() {
    const day = autoBotDay(Date.now())
    const saved = configStore.get(AUTO_BOT_DAILY_PROGRESS_KEY)
    return saved?.day === day ? saved : { day, winSeconds: 0 }
  }

  /** 当前是否在牌局场景；兼容 locator 和全局场景缓存两套定位方式。 */
  function gameSceneRecord(): UnknownRecord | null {
    return (
      asRecord(locator.gameScene()) ??
      asRecord(locateGameScene(globalObject)) ??
      asRecord(asRecord(globalObject)?.gamescene)
    )
  }

  function currentPhase(): AutoBotPhase {
    if (!enabled || disposed) return 'off'
    if (gameSceneRecord()) return settlementSeen ? 'settlement' : 'game'
    if (locateTableScene(globalObject)) return 'table'
    return 'lobby'
  }

  function phaseTextOf(phase: AutoBotPhase): string {
    switch (phase) {
      case 'settlement':
        return '等待结算'
      case 'game':
        if (trusteeOnly()) {
          const status = watchdog.status()
          if (status === 'confirmed') return '游戏托管中'
          return status === 'degraded' ? '托管未确认' : '等待游戏托管'
        }
        if (
          play.modeFlag === AUTO_BOT_MODE_FLAG_HUANG_GAI ||
          play.mode === 'huangGai'
        )
          return '盖主速苦'
        if (configStore.get(AUTO_BOT_MODE_KEY) === 'wins') return '刷胜场'
        if (
          watchdog.status() === 'confirmed' ||
          watchdog.status() === 'requested'
        )
          return '托管中'
        if ((play.decision?.fallbackLevel ?? 0) >= 1 || play.mode === 'local')
          return '本地安全兜底'
        if (play.decision?.status === 'waiting-official') return '等待小杀推荐'
        if (play.decision?.status === 'executing-official')
          return '执行小杀推荐'
        return '对局小杀优先'
      case 'table':
        return session.tableMessage || '牌桌准备中'
      case 'lobby':
        return (
          session.recoveryMessage ||
          (configStore.get(AUTO_BOT_MODE_KEY) === 'huangGai'
            ? '请进入大号创建的房间'
            : '大厅等待可挂机场景')
        )
      default:
        return '已停止'
    }
  }

  function buildStatus(): AutoBotStatus {
    const phase = currentPhase()
    const progress = dailyProgress()
    return {
      tavernText: `今日胜利时长：${formatTavernSeconds(progress.winSeconds)}`,
      managedRoom: session.managedRoom,
      kind: session.kind,
      phase,
      phaseText: phaseTextOf(phase),
      enabled,
      winSeconds: progress.winSeconds,
      targetMinutes: configStore.get(AUTO_BOT_TARGET_MINUTES_KEY),
      stopPending,
      winTask:
        configStore.get(AUTO_BOT_MODE_KEY) === 'wins'
          ? configStore.get('autoBot.winMode') === 'random'
            ? randomWinTask
            : configStore.get('autoBot.winMode') === 'officer'
              ? winTask.officerStatus
              : winTask.status
          : null,
    }
  }

  function publishStatus(force = false): void {
    const status = buildStatus()
    const key = [
      status.phase,
      status.phaseText,
      status.enabled ? 1 : 0,
      status.managedRoom ? 1 : 0,
      status.kind,
      status.winSeconds,
      status.targetMinutes ?? '',
      status.stopPending ? 1 : 0,
      JSON.stringify(status.winTask),
    ].join('|')
    if (!force && key === lastStatusKey) return
    lastStatusKey = key
    for (const listener of statusListeners) {
      try {
        listener(status)
      } catch {
        /* 面板异常不影响挂机。 */
      }
    }
  }

  function publishStatusIfDue(now: number): void {
    if (now - lastStatusAt < AUTO_BOT_STATUS_PUBLISH_MS) return
    lastStatusAt = now
    publishStatus(false)
  }

  /** 酒馆进度只补齐已知下限，封顶后不能覆盖自行累计的结算时长。 */
  function refreshProgress(request: boolean): void {
    if (
      configStore.get(AUTO_BOT_MODE_KEY) === 'wins' &&
      configStore.get('autoBot.winMode') === 'officer'
    )
      return
    const now = Date.now()
    const progress = dailyProgress()
    if (request || taskDataDay !== progress.day) {
      if (
        request ||
        now - lastTavernRequestAt >= AUTO_BOT_PROGRESS_REQUEST_MS
      ) {
        lastTavernRequestAt = now
        requestTavernProgress(locator)
      }
    }
    // 跨日后任务管理器可能仍缓存昨天的完成状态，等新的酒馆任务回包再用它补齐进度。
    const tavern =
      taskDataDay === progress.day
        ? readTavernProgress(locator, 'dailyWin')
        : null
    const winSeconds = Math.max(
      progress.winSeconds,
      tavern?.available ? tavern.current : 0,
    )
    const saved = configStore.get(AUTO_BOT_DAILY_PROGRESS_KEY)
    if (saved?.day !== progress.day || saved.winSeconds !== winSeconds) {
      configStore.set(AUTO_BOT_DAILY_PROGRESS_KEY, {
        day: progress.day,
        winSeconds,
      })
    }
  }

  function targetReached(): boolean {
    if (configStore.get(AUTO_BOT_MODE_KEY) !== 'normal') return false
    const minutes = configStore.get(AUTO_BOT_TARGET_MINUTES_KEY)
    return (
      minutes !== null &&
      dailyProgress().winSeconds >= minutes * AUTO_BOT_SECONDS_PER_MINUTE
    )
  }

  function stopAutoBot(): void {
    if (configStore.get(AUTO_BOT_ENABLED_KEY))
      configStore.set(AUTO_BOT_ENABLED_KEY, false)
  }

  /**
   * 达标后先别在对局中途丢下当前局：标记 stopPending，等本局结算再关。
   * 返回 true 表示这次真的关闭了开关；返回 false 可能只是延后停止。
   */
  function stopIfTargetDone(): boolean {
    if (!targetReached()) {
      // 跨日或账号切换后目标可能不再成立，顺手清掉上一轮留下的待停止标记。
      stopPending = false
      return false
    }
    if (!settlementSeen && gameSceneRecord()) {
      stopPending = true
      return false
    }
    stopPending = false
    stopAutoBot()
    return true
  }

  /** 实际清掉轮询和延时句柄，防止快速开关后旧选将、补人机动作复活。 */
  function cancelRun(): void {
    watchdog.forgetOwnership()
    runId += 1
    generalScanPending = false
    nextIdleCheck = nextGeneralCheck = waitingSince = 0
    waitingFor = ''
    dealScheduled = false
    lastInOwnRound = false
    lastTrusteeRecoveryAt = 0
    stopWatchdog?.()
    stopWatchdog = null
    stopPlayWindowPoll?.()
    stopPlayWindowPoll = null
    resetAutoBotWindowHooks()
    uiHooks.unbind()
    for (const timer of timers) globalObject.clearTimeout(timer)
    timers.clear()
    if (pollTimer !== null) globalObject.clearInterval(pollTimer)
    pollTimer = null
    // 新局或重开都要恢复当前模式标记，不能让 beginGame 把盖主速苦重置成普通。
    play = {
      ...createAutoBotPlayContext(),
      modeFlag:
        configStore.get(AUTO_BOT_MODE_KEY) === 'huangGai'
          ? AUTO_BOT_MODE_FLAG_HUANG_GAI
          : AUTO_BOT_MODE_FLAG_NORMAL,
      huangGaiWaitSeconds: huangGaiWaitSeconds(),
    }
  }

  /** 延时动作绑定本轮账号和编号，配置切换后即使回调已排队也不能再操作。 */
  function later(callback: () => void, delay: number): void {
    const expectedRun = runId
    const expectedAccount = account
    const timer = globalObject.setTimeout(() => {
      timers.delete(timer)
      if (
        disposed ||
        !enabled ||
        runId !== expectedRun ||
        configStore.account() !== expectedAccount
      )
        return
      callback()
    }, delay)
    timers.add(timer)
  }

  /** 游戏事件与已发出动作后补一拍，合并调度；有反馈立即继续，无反馈仍由状态机限制重试。 */
  function scheduleDeal(delay = 0): void {
    if (dealScheduled || disposed || !enabled || trusteeOnly()) return
    dealScheduled = true
    const expectedRun = runId
    const expectedAccount = account
    const timer = globalObject.setTimeout(() => {
      timers.delete(timer)
      dealScheduled = false
      if (
        disposed ||
        !enabled ||
        runId !== expectedRun ||
        configStore.account() !== expectedAccount
      )
        return
      deal()
    }, delay)
    timers.add(timer)
  }

  function ensureGameTrustee(): void {
    if (
      disposed ||
      !enabled ||
      !trusteeOnly() ||
      configStore.account() !== account ||
      sceneSwitchPending(globalObject)
    )
      return
    const scene = gameSceneRecord()
    const now = Date.now()
    if (!scene || (settlementSeen && !recoverSettlement(now))) return
    if (
      findGeneralWindows(locator).some(
        (win) => !win.destroyed && win.visible !== false,
      )
    )
      return
    const failure = watchdog.ensureTrustee(now, scene)
    if (failure) {
      stopAutoBot()
      showToast(failure + '，已停止挂机')
    }
  }

  function startTimers(): void {
    if (pollTimer === null) {
      pollTimer = globalObject.setInterval(
        tick,
        options.pollIntervalMs ?? AUTO_BOT_POLL_MS,
      )
    }
    if (trusteeOnly()) {
      stopWatchdog ??= everyInterval(
        '大号游戏托管',
        AUTO_BOT_WATCHDOG_MS,
        ensureGameTrustee,
        {},
        globalObject,
      )
      ensureGameTrustee()
      return
    }
    if (stopWatchdog === null) {
      stopWatchdog = everyInterval(
        '自动挂机对局看门狗',
        AUTO_BOT_WATCHDOG_MS,
        () => {
          if (
            disposed ||
            !enabled ||
            configStore.account() !== account ||
            !gameSceneRecord()
          )
            return
          if (trusteeOnly()) return
          const now = Date.now()
          if (
            !play.decision &&
            now < nextIdleCheck &&
            !locator.gameContext()?.LastProtocolAskTargetIsMe
          )
            return
          nextIdleCheck = now + AUTO_BOT_IDLE_DEAL_CHECK_MS
          uiHooks.bind()
          deal()
        },
        {},
        globalObject,
      )
    }
    if (stopPlayWindowPoll === null) {
      // 窗口扫描只处理局内弹窗；出牌本身由对局看门狗和游戏事件驱动，避免同一推荐被高频重复点击。
      stopPlayWindowPoll = everyInterval(
        '自动挂机出牌窗口',
        AUTO_BOT_WINDOW_SCAN_MS,
        () => {
          if (disposed || !enabled || configStore.account() !== account) return
          if (
            settlementSeen ||
            trusteeOnly() ||
            !gameSceneRecord() ||
            sceneSwitchPending(globalObject)
          )
            return
          const context = locator.gameContext()
          const scene = gameSceneRecord()
          const self =
            asRecord(scene?.SelfSeatUi) ?? asRecord(scene?.selfSeatUi)
          const seat = asRecord(self?.seat) ?? asRecord(context?.SelfSeat)
          if (
            watchdog.status() === 'requested' ||
            isConfirmedServerTrustee(seat)
          )
            return
          if (
            !self?.RemainValue &&
            !self?.remainValue &&
            !context?.LastProtocolAskTargetIsMe &&
            !seat?.InOwnRound
          )
            return
          if (play.decision?.status === 'waiting-official')
            return scheduleDeal()
          if (playWindow()) watchdog.tick(Date.now())
        },
        {},
        globalObject,
      )
    }
    uiHooks.bind()
  }

  /** 开局/重连：撤销旧局动作，重新建立本局进度基线。 */
  function resetSettlementForNewGame(): void {
    officerSettled = false
    settlementSeen = false
    settlementAt = 0
    stopPending = false
    gameDay = autoBotDay(Date.now())
    gameWinBaseline = dailyProgress().winSeconds
  }

  function usesTaskRoom(): boolean {
    const mode = configStore.get(AUTO_BOT_MODE_KEY)
    return (
      mode === 'huangGai' ||
      (mode === 'wins' && configStore.get('autoBot.winMode') === 'officer')
    )
  }

  function beginGame(): void {
    cancelRun()
    resetSettlementForNewGame()
    if (enabled && usesTaskRoom()) {
      session.recovery = undefined
      session.recoveryMessage = ''
      rememberTaskRoom(locator, session)
    }
    refreshProgress(false)
    if (enabled && !stopIfTargetDone()) {
      startTimers()
      scanOpeningGenerals()
      scheduleDeal()
    }
    publishStatus(true)
  }

  /** 先停旧任务，再读取模式；新账号的同值开关也要重新建立账号边界。 */
  function syncEnabled(): void {
    const wasEnabled = enabled
    const accountChanged = account !== configStore.account()
    if (accountChanged) winTask.cancelReport()
    cancelRun()
    randomBaiSheng.reset()
    stopPending = false
    if (account !== configStore.account()) {
      account = configStore.account()
      metrics = createBotMetrics(account)
      settlementSeen = false
      settlementAt = 0
      gameWinBaseline = dailyProgress().winSeconds
      gameDay = autoBotDay(Date.now())
      // 换号后旧账号的任务缓存不再可信，等新账号任务回包再补进度。
      taskDataDay = ''
    }
    const mode = configStore.get(AUTO_BOT_MODE_KEY)
    const supported =
      mode === 'normal' || mode === 'huangGai' || mode === 'wins'
    if (!disposed && !supported && configStore.get(AUTO_BOT_ENABLED_KEY)) {
      configStore.set(AUTO_BOT_ENABLED_KEY, false)
      aiHelpSettings.restore()
      return
    }
    enabled = !disposed && configStore.get(AUTO_BOT_ENABLED_KEY) && supported
    if (!enabled || mode !== 'normal') metrics.clear()
    const taskSelection = JSON.stringify([
      mode,
      configStore.get('autoBot.winMode'),
    ])
    const preserveTaskStatus =
      !enabled && !accountChanged && taskSelection === lastTaskSelection
    winTask.reset(preserveTaskStatus)
    const enteringOfficer =
      enabled &&
      mode === 'wins' &&
      configStore.get('autoBot.winMode') === 'officer' &&
      (!wasEnabled || accountChanged || taskSelection !== lastTaskSelection)
    if (officerAccount !== account || enteringOfficer) {
      officerAccount = account
      officerSettled = false
      if (
        account &&
        account !== NO_CONFIG_ACCOUNT &&
        options.cardConfigSource?.getAutoBotTaskData
      )
        winTask.refreshOfficer(enteringOfficer)
      else winTask.clearOfficer()
    }
    if (!preserveTaskStatus) randomWinTask = null
    lastTaskSelection = taskSelection
    play = {
      ...play,
      modeFlag:
        mode === 'huangGai'
          ? AUTO_BOT_MODE_FLAG_HUANG_GAI
          : AUTO_BOT_MODE_FLAG_NORMAL,
      huangGaiWaitSeconds: huangGaiWaitSeconds(),
      huangGaiBurn: false,
    }
    if (enabled && !trusteeOnly()) aiHelpSettings.apply()
    else aiHelpSettings.restore()
    // 重新开启时不沿用上一轮的结算等待；牌局中途开启还要清掉上一局留下的结算标记。
    if (enabled && !wasEnabled) {
      if (mode === 'normal' && gameSceneRecord()) metrics.start(false)
      settlementSeen = false
      settlementAt = 0
    }
    session = emptyRoomSession()
    lastHallAt = lastTableAt = lastProgressAt = lastExtraWindowsAt = 0
    if (!enabled) {
      publishStatus(true)
      return
    }
    refreshProgress(true)
    if (!stopIfTargetDone() && enabled) {
      startTimers()
      scheduleDeal()
    }
    publishStatus(true)
  }

  /** 原始结算与业务事件可能同时到达，一局只安排一次恢复，先等结算窗口处理完成。 */
  function finishGame(): void {
    if (settlementSeen) return
    winTask.settled()
    if (
      !officerSettled &&
      account &&
      account !== NO_CONFIG_ACCOUNT &&
      options.cardConfigSource?.getAutoBotTaskData
    ) {
      officerSettled = true
      winTask.refreshOfficer(
        enabled &&
          configStore.get(AUTO_BOT_MODE_KEY) === 'wins' &&
          configStore.get('autoBot.winMode') === 'officer',
      )
    }
    settlementSeen = true
    settlementAt = Date.now()
    session.lastReadyAt = session.lastStartAt = session.robotChainUntil = 0
    if (enabled && usesTaskRoom() && session.originalRoom) {
      session.recovery = { settledAt: settlementAt, attempts: 0 }
    }
    if (
      configStore.get(AUTO_BOT_MODE_KEY) === 'wins' &&
      configStore.get('autoBot.winMode') === 'random'
    ) {
      randomBaiSheng.reset()
    }
    cancelRun()
    lastExtraWindowsAt = lastHallAt = lastTableAt = 0
    refreshProgress(true)
    stopPending = false
    if (enabled && !stopIfTargetDone()) {
      startTimers()
      later(tick, 0)
    }
    publishStatus(true)
  }

  /** 新局已经出现操作窗但没收到 game-started 时，清掉卡住的结算标记并重新计基线。 */
  function recoverSettlement(now: number): boolean {
    if (!settlementSeen || now - settlementAt < AUTO_BOT_SETTLEMENT_STUCK_MS)
      return false
    const scene = gameSceneRecord()
    const self = asRecord(scene?.SelfSeatUi) ?? asRecord(scene?.selfSeatUi)
    if (!self) return false
    const context = locator.gameContext()
    const seat = asRecord(self.seat) ?? asRecord(context?.SelfSeat)
    const active = isSelfOperationWindow({
      remainValue: self.RemainValue ?? self.remainValue,
      inOwnRound: seat?.InOwnRound ?? seat?.inOwnRound,
      lastProtocolAskTargetIsMe:
        context?.LastProtocolAskTargetIsMe ??
        context?.lastProtocolAskTargetIsMe,
    })
    if (!active) return false
    resetSettlementForNewGame()
    publishStatus(true)
    return true
  }

  function scanOpeningGenerals(): void {
    if (generalScanPending || !enabled) return
    generalScanPending = true
    const deadline = Date.now() + 8000
    function scan(): void {
      if (
        Date.now() < deadline &&
        (sceneSwitchPending(globalObject) || !selectGenerals())
      ) {
        later(scan, AUTO_BOT_GENERAL_SCAN_MS)
        return
      }
      generalScanPending = false
    }
    later(scan, AUTO_BOT_GENERAL_SCAN_MS)
  }

  function selectGenerals(): boolean {
    const mode = configStore.get(AUTO_BOT_MODE_KEY)
    const huangGai = mode === 'huangGai'
    const wins = mode === 'wins'
    const randomWins = wins && configStore.get('autoBot.winMode') === 'random'
    if (wins && !randomWins && !winTask.generalId) return false
    let selectedAny = false
    const windows = findGeneralWindows(locator)
    generalVisible = windows.some(
      (win) => !win.destroyed && win.visible !== false,
    )
    if (mode === 'normal') metrics.select(generalVisible)
    for (const win of windows) {
      if (
        !win.destroyed &&
        win.visible !== false &&
        Array.isArray(win.generalUis) &&
        win.generalUis.length
      ) {
        let result: 'picked' | 'skipped' | 'missing'
        if (huangGai)
          result = clickPreferredGeneral(
            win,
            AUTO_BOT_HUANGGAI_GENERAL_ID,
            later,
            () => !sceneSwitchPending(globalObject),
          )
        else if (randomWins) {
          result = clickRandomIncompleteGeneral(
            win,
            randomBaiSheng.completedIds,
            later,
            () => !sceneSwitchPending(globalObject),
          )
          const selected = asRecord(win.__xcAutoBotRandomGeneralUi)
          const info =
            asRecord(selected?.generalInfo) ??
            asRecord(selected?.GeneralInfo) ??
            asRecord(selected?.vo)
          const id = Number(
            asRecord(selected?.Card)?.CardId ??
              info?.itemId ??
              info?.ItemID ??
              info?.generalId ??
              info?.GeneralID ??
              selected?.CardID ??
              selected?.generalId ??
              selected?.GeneralID,
          )
          if (Number.isSafeInteger(id) && id > 0)
            randomWinTask = {
              message: randomBaiSheng.winCounts
                ? '随机百胜：身份场胜场'
                : '战绩未读全，使用普通选将',
              generalId: id,
              generalName:
                options.cardConfigSource?.getGeneralName(id) || `武将 ${id}`,
              current: randomBaiSheng.winCounts?.get(id) ?? null,
              target: 100,
            }
        } else if (wins && winTask.generalId)
          result = clickPreferredGeneral(
            win,
            winTask.generalId,
            later,
            () => !sceneSwitchPending(globalObject),
            true,
          )
        else
          result = clickBestGeneral(
            win,
            later,
            () => !sceneSwitchPending(globalObject),
            metrics.score,
          )
        if (result === 'picked') selectedAny = true
      }
    }
    return selectedAny
  }

  /** 大厅和房间独立节流；场景加载和结算等待都不做建房、开局和选将动作。 */
  function tick(): void {
    if (disposed || !enabled || configStore.account() !== account) return
    const now = Date.now()
    const mode = configStore.get(AUTO_BOT_MODE_KEY)
    const huangGai = mode === 'huangGai'
    const wins = mode === 'wins'
    const randomWins = wins && configStore.get('autoBot.winMode') === 'random'
    if (randomWins) {
      randomBaiSheng.tick()
      if (!randomWinTask?.generalId)
        randomWinTask = {
          message: randomBaiSheng.completedIds
            ? '战绩已读取，等待本局选将'
            : '正在读取身份场武将战绩',
          generalId: null,
          generalName: '',
          current: null,
          target: 100,
        }
    }
    if (wins && !randomWins) winTask.tick()
    if (now - lastProgressAt >= AUTO_BOT_PROGRESS_MS) {
      lastProgressAt = now
      refreshProgress(false)
      if (stopIfTargetDone()) {
        publishStatus(true)
        return
      }
    }
    // 目标已达成但还在对局中时等这局结束；已经离开牌局就立即停。
    if (stopPending && !gameSceneRecord() && stopIfTargetDone()) {
      publishStatus(true)
      return
    }
    publishStatusIfDue(now)
    if (sceneSwitchPending(globalObject)) return
    if (
      (!trusteeOnly() || settlementSeen || !gameSceneRecord()) &&
      now - lastExtraWindowsAt >= AUTO_BOT_EXTRA_WINDOWS_MS
    ) {
      lastExtraWindowsAt = now
      handleExtraBotWindows(locator, globalObject, session.kind, {
        skipSettlementMvp: true,
      })
    }
    const active = gameSceneRecord()
    // 普通挂机：4 名反贼全部确认阵亡（不含濒死）时直接退出本局，回房开下一把。
    if (
      mode === 'normal' &&
      active &&
      !settlementSeen &&
      !stopPending &&
      now - lastRebelExitAt >= AUTO_BOT_LEAVE_RETRY_MS &&
      areAllRebelsDead(active) &&
      exitDeadRebelsMatch(locator, globalObject)
    ) {
      lastRebelExitAt = now
      return
    }
    if (!active || now >= nextGeneralCheck) {
      nextGeneralCheck = now + (active ? 800 : AUTO_BOT_GENERAL_SCAN_MS)
      selectGenerals()
    }
    if (mode === 'normal') {
      const stage = generalVisible
        ? '选将'
        : active
          ? settlementSeen
            ? '结算'
            : ''
          : locateTableScene(globalObject)
            ? '等待开局'
            : '进入房间'
      if (stage !== waitingFor || !waitingSince) {
        waitingFor = stage
        waitingSince = now
      } else if (
        stage &&
        now - waitingSince > (stage === '结算' ? 30000 : 90000)
      ) {
        metrics.count('timeouts')
        if (stage === '结算') {
          // 结算阶段卡住不停机：补关残留的结算/MVP窗口，并尝试让原生托管接管，继续推进回房和下一局。
          handleResultWindows(locator)
          if (active) watchdog.ensureTrustee(now, active)
          waitingSince = now
          return
        }
        stopAutoBot()
        showToast(stage + '超时，已停止挂机，请检查当前窗口')
        return
      }
    }
    if (active && !settlementSeen) return
    // 建房窗口通常在点开后的几百毫秒内出现；等窗口期间用短间隔补查，尽快点“确定”。
    const waitingCreateWindow =
      (session.createWindowAt > 0 &&
        now - session.createWindowAt < AUTO_BOT_CREATE_WINDOW_WAIT_MS) ||
      (session.countryCreateAt > 0 &&
        now - session.countryCreateAt < AUTO_BOT_CREATE_WINDOW_WAIT_MS)
    if (
      now - lastHallAt >=
      (waitingCreateWindow ? AUTO_BOT_CREATE_WINDOW_POLL_MS : AUTO_BOT_HALL_MS)
    ) {
      lastHallAt = now
      session = runAutoBotHall(locator, globalObject, session, now, {
        huangGai,
        wins,
        taskRoom: usesTaskRoom(),
      })
    }
    if (now - lastTableAt >= AUTO_BOT_TABLE_MS) {
      lastTableAt = now
      const previousStart = session.lastStartAt
      session = runAutoBotTable(locator, globalObject, session, {
        baiSheng: false,
        huangGai,
        wins,
        taskRoom: usesTaskRoom(),
        schedule: later,
        prepareWin:
          wins && !randomWins
            ? () => {
                const scene = locateTableScene(globalObject)
                return !!scene && winTask.prepare(scene)
              }
            : undefined,
      })
      if (session.lastStartAt !== previousStart) scanOpeningGenerals()
    }
  }

  /** 结算后的旧牌桌还可能残留按钮，明确收到新局事件才恢复出牌。 */
  function playWindow(): boolean {
    const acted = handlePlayWindows(locator, globalObject, () =>
      scheduleDeal(),
    )
    metrics.popup(acted)
    return acted
  }

  function deal(): void {
    try {
      dealOnce()
    } finally {
      metrics.decision(play.turnCount, Boolean(play.decision))
    }
  }

  function dealOnce(): void {
    if (disposed || !enabled || configStore.account() !== account) return
    if (sceneSwitchPending(globalObject)) return
    const scene = gameSceneRecord()
    if (!scene) return
    const now = Date.now()
    if (settlementSeen && !recoverSettlement(now)) return
    if (trusteeOnly()) return
    aiHelpSettings.apply()

    // 部分包体的回合协议缺少座位号；用本人 InOwnRound 上升沿补足新回合识别和托管交还。
    const self = asRecord(scene.SelfSeatUi) ?? asRecord(scene.selfSeatUi)
    const seat =
      asRecord(self?.seat) ?? asRecord(locator.gameContext()?.SelfSeat)
    const inOwnRound = (seat?.InOwnRound ?? seat?.inOwnRound) === true
    if (inOwnRound && !lastInOwnRound) {
      watchdog.releaseOnSelfTurn()
      watchdog.reset()
      play = { ...play, decision: null, phase: 0, proactiveSkillTurn: -1 }
    }
    lastInOwnRound = inOwnRound

    // 离开/非可靠托管时服务端接管不可靠。热更新或刷新后新实例不认识上一轮点的托管，
    // 会一直按降级托管处理而不出牌；本人操作窗出现时先交还一次，冷却内不重复点。
    const slowHuangGai =
      play.modeFlag === AUTO_BOT_MODE_FLAG_HUANG_GAI &&
      play.huangGaiWaitSeconds > 0
    if (
      now - lastTrusteeRecoveryAt >= AUTO_BOT_TRUSTEE_COOLDOWN_MS &&
      ((slowHuangGai && isConfirmedServerTrustee(seat)) ||
        isSelfOperationWindow({
          remainValue: self?.RemainValue ?? self?.remainValue,
          inOwnRound,
          lastProtocolAskTargetIsMe:
            locator.gameContext()?.LastProtocolAskTargetIsMe ??
            locator.gameContext()?.lastProtocolAskTargetIsMe,
        }))
    ) {
      if (watchdog.releaseUnreliableTrustee(slowHuangGai)) {
        lastTrusteeRecoveryAt = now
        play = { ...play, decision: null, phase: 0, proactiveSkillTurn: -1 }
        publishStatus(true)
        return
      }
    }

    // 服务端已可靠接管时先让看门狗观察；不能在它处理技能窗口时抢点同一个窗口。
    if (isConfirmedServerTrustee(seat)) {
      watchdog.tick(now)
      return
    }
    // 脚本刚请求托管时参考 deal 会停在托管状态，不再继续点牌或窗口。
    if (watchdog.status() === 'requested') {
      watchdog.tick(now)
      return
    }
    // 参考普通模式循环：座位处于离开/降级托管时先推进一次舞台状态，再尝试出牌。
    if (
      Number(seat?.OnlineState) >= AUTO_BOT_DEGRADED_TRUSTEE_STATE &&
      typeof self?.stageMoveHandler === 'function'
    ) {
      try {
        ;(self.stageMoveHandler as () => void).call(self)
      } catch {
        /* 原生推进失败时继续走 deal。 */
      }
    }
    if (playWindow()) {
      watchdog.tick(now)
      return
    }
    const before = play.decision
    play = runAutoBotDeal(locator, globalObject, play, {
      isRedCard: options.isRedCard,
    })
    if (play.huangGaiBurn) {
      // 慢刷烧条是故意等倒计时，不能按卡住请求托管；否则游戏 AI 接管会把回合打掉。
      watchdog.reset()
    } else {
      // 只有新询问、官方步骤或真实操作推进才重置卡住计时；重复推荐和点击发出都不算推进。
      if (
        play.decision &&
        (before?.key !== play.decision.key ||
          before?.lastProgressAt !== play.decision.lastProgressAt)
      )
        watchdog.reset()
      watchdog.tick(now)
    }
  }

  if (options.cardConfigSource?.onAutoBotTaskReady) {
    cleanups.push(
      options.cardConfigSource.onAutoBotTaskReady(winTask.configReady),
    )
  }
  cleanups.push(configStore.subscribe(AUTO_BOT_ENABLED_KEY, syncEnabled))
  // 模式切换统一走 syncEnabled；未接入的刷胜场会关闭执行开关。
  cleanups.push(configStore.subscribe(AUTO_BOT_MODE_KEY, syncEnabled))
  cleanups.push(configStore.subscribe('autoBot.winMode', syncEnabled))
  function huangGaiWaitSeconds() {
    return configStore.get(AUTO_BOT_HUANG_GAI_SPEED_KEY) === 'slow'
      ? configStore.get('autoBot.huangGaiEndMinutes') *
          AUTO_BOT_SECONDS_PER_MINUTE -
          5
      : 0
  }
  function syncHuangGaiWait() {
    play = { ...play, huangGaiWaitSeconds: huangGaiWaitSeconds() }
  }
  cleanups.push(
    configStore.subscribe(AUTO_BOT_HUANG_GAI_SPEED_KEY, syncHuangGaiWait),
  )
  cleanups.push(
    configStore.subscribe('autoBot.huangGaiEndMinutes', syncHuangGaiWait),
  )
  cleanups.push(
    configStore.subscribe(AUTO_BOT_TARGET_MINUTES_KEY, () => {
      if (enabled) {
        stopIfTargetDone()
        publishStatus(true)
      }
    }),
  )
  globalObject.addEventListener?.(CONFIG_ACCOUNT_SYNC_EVENT, syncEnabled)
  cleanups.push(() =>
    globalObject.removeEventListener?.(CONFIG_ACCOUNT_SYNC_EVENT, syncEnabled),
  )
  if (options.gameEvents)
    cleanups.push(
      options.gameEvents.subscribe((event) => {
        if (disposed || configStore.account() !== account) return
        if (
          event.type === 'game-started' ||
          event.type === 'game-reconnected'
        ) {
          if (enabled && configStore.get(AUTO_BOT_MODE_KEY) === 'normal')
            metrics.start(event.type === 'game-reconnected')
          beginGame()
          return
        }
        if (event.type === 'game-ended' && event.settled) {
          if (!settlementSeen)
            later(() => {
              if (!settlementSeen) finishGame()
            }, 0)
          return
        }

        if (trusteeOnly()) {
          if (
            event.type === 'seat-state-changed' ||
            event.type === 'player-flag-changed' ||
            event.type === 'turn-started'
          )
            later(ensureGameTrustee, 0)
          return
        }
        const selfId = readSelfSeatId(locator, globalObject)
        let resetStall = false
        let shouldSchedule = false
        if (event.type === 'turn-started') {
          // 回合代次无论座位号是否齐全都更新；上一回合的锦囊触发不能带到新回合。
          play = {
            ...play,
            turnCount: event.turnCount,
            phase: 0,
            decision: null,
            proactiveSkillTurn: -1,
            playSkillTurn: -1,
            playSkillAttempts: 0,
            lastSpellTrigger: null,
          }
          if (event.seatIdKnown !== false && event.seatId === selfId) {
            watchdog.releaseOnSelfTurn()
            resetStall = true
          }
          shouldSchedule = true
        } else if (event.type === 'phase-changed') {
          if (event.seatId === selfId) {
            if (event.phase === 0) {
              watchdog.releaseOnSelfTurn()
              resetStall = true
              play = {
                ...play,
                phase: event.phase,
                decision: null,
                proactiveSkillTurn: -1,
              }
            } else {
              play = { ...play, phase: event.phase, decision: null }
            }
          }
          shouldSchedule = true
        } else if (event.type === 'ai-help-received') {
          // 推荐回包只触发重读；重复推荐不代表选牌、目标或服务端结算已经推进。
          uiHooks.bind()
          shouldSchedule = true
        } else if (event.type === 'player-flag-changed') {
          if (event.seatId === selfId) shouldSchedule = true
        } else if (event.type === 'seat-state-changed') {
          if (
            event.seatId === selfId &&
            event.stateId === AUTO_BOT_ONLINE_STATUS_STATE_ID
          )
            shouldSchedule = true
        } else if (event.type === 'cards-used') {
          // 只有本人真实用牌才重置卡死计时；其他玩家行动不能推迟本人的托管兜底。
          if (event.seatId === selfId && !event.isSend) resetStall = true
          shouldSchedule = true
        } else if (event.type === 'cards-moved') {
          if (event.srcSeatId === selfId) resetStall = true
          shouldSchedule = true
        } else if (event.type === 'spell-triggered') {
          if (event.triggerContext) {
            play = {
              ...play,
              lastSpellTrigger: {
                ...event.triggerContext,
                receivedAt: Date.now(),
                turnCount: play.turnCount,
              },
            }
          }
          if (event.seatId === selfId) resetStall = true
          shouldSchedule = true
        } else if (
          event.type === 'spell-opt-rep' ||
          event.type === 'opt-target'
        ) {
          if (event.seatId === selfId) resetStall = true
          shouldSchedule = true
        } else if (event.type === 'player-died') {
          if (event.seatId === selfId) resetStall = true
          shouldSchedule = true
        } else if (
          event.type === 'spell-damage-resolved' ||
          event.type === 'hand-cards-revealed'
        ) {
          shouldSchedule = true
        }
        if (resetStall) watchdog.reset()
        if (shouldSchedule) {
          nextIdleCheck = 0
          scheduleDeal()
        }
        // 本人阵亡也必须留在牌桌等整局结算，提前退出不计游戏的胜利时长。
      }),
    )
  refreshProgress(false)
  gameWinBaseline = dailyProgress().winSeconds
  syncEnabled()

  return {
    /** 两种结算协议都读取本人结果；胜利累加，失败和旁观不加，重复回包直接跳过。 */
    filterMessage(payload, className) {
      if (disposed || configStore.account() !== account) return
      winTask.filterMessage(payload, className)
      if (isTaskDataMessage(className)) {
        if (
          configStore.get(AUTO_BOT_MODE_KEY) === 'wins' &&
          configStore.get('autoBot.winMode') === 'officer'
        )
          return
        // 只有携带每日胜利任务编号的回包才能证明今天要用的任务数据已刷新。
        const tavernData = isTavernTaskMessage(payload, className, [
          AUTO_BOT_TAVERN_OPTIONS.dailyWin.taskId,
        ])
        if (enabled)
          later(() => {
            if (tavernData) taskDataDay = autoBotDay(Date.now())
            refreshProgress(false)
            stopIfTargetDone()
            publishStatus(false)
          }, 0)
        return
      }
      if (className === 'MsgGameStart' || className === 'decodeMsgGameStart') {
        // 事件总线漏发 game-started 时，至少让出牌流程恢复。
        resetSettlementForNewGame()
        scanOpeningGenerals()
        publishStatus(false)
        return
      }
      if (settlementSeen) return
      if (className !== 'MsgGameOver' && className !== 'decodeMsgGameOver')
        return
      const userId =
        Number(configStore.account()) || readSelfUserId(locator, globalObject)
      let outcome: 'win' | 'loss' | 'unknown' = 'unknown'
      const winSeconds = readAutoBotWinSeconds(
        payload,
        userId,
        readSelfSeatId(locator, globalObject),
        (won) => {
          outcome = won ? 'win' : 'loss'
        },
      )
      const context = locator.gameContext()
      const scene = gameSceneRecord()
      const seat =
        asRecord(context?.SelfSeat) ??
        asRecord(asRecord(scene?.SelfSeatUi)?.seat)
      const seats = asRecord(scene?.seatContainer)?.seatUIs
      metrics.finish(
        {
          general: Number(seat?.GeneralId ?? seat?.generalID) || 0,
          role: String(seat?.Role ?? seat?.Identity ?? '未知身份'),
          mode: String(
            context?.ModeID ??
              context?.GameMode ??
              scene?.modeName ??
              session.modeLabel ??
              session.kind,
          ),
          difficulty: String(
            context?.AiLevel ??
              scene?.aiLevel ??
              session.difficulty ??
              '未知难度',
          ),
          players: Array.isArray(seats) ? seats.length : 0,
        },
        outcome,
      )
      const progress = dailyProgress()
      // 结算跨日归入新一天；任务推送可能先到，max 避免该局被累计两次。
      const baseline = gameDay === progress.day ? gameWinBaseline : 0
      if (winSeconds > 0)
        configStore.set(AUTO_BOT_DAILY_PROGRESS_KEY, {
          day: progress.day,
          winSeconds: Math.max(progress.winSeconds, baseline + winSeconds),
        })
      finishGame()
    },
    readAchievements: winTask.readAchievements,
    getStatus() {
      return buildStatus()
    },
    subscribe(listener) {
      statusListeners.add(listener)
      try {
        listener(buildStatus())
      } catch {
        /* 首次回调失败不影响后续。 */
      }
      return () => statusListeners.delete(listener)
    },
    dispose() {
      winTask.cancelReport()
      winTask.clearOfficer()
      winTask.reset()
      randomBaiSheng.reset()
      disposed = true
      enabled = false
      cancelRun()
      aiHelpSettings.restore()
      uiHooks.dispose()
      statusListeners.clear()
      for (const cleanup of cleanups.splice(0)) cleanup()
    },
  }
}
