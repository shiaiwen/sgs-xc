/**
 * 小抄核心启动器（Electron / 油猴共用）。
 *
 * 组装：配置仓库、游戏事件总线、卡牌目录、明牌引擎、各功能控制器，
 * 以及 Vue 面板挂载与 `__XIAOCHAO_ENGINEERING__` 运行时桥。
 * 平台差异只通过 PlatformAdapter 注入；协议改写过滤器在消息源上串联。
 */

import { createLifecycle } from '../runtime/lifecycle.js'
import { ACCOUNT_SESSION_SYNC_MS } from '../const/poll-intervals'
import { AUTO_BOT_ENABLED_KEY } from '../const/auto-bot.ts'
import {
  getMissingGameRuntimeDependencies,
  installRuntimeBridge,
  waitForGameRuntime,
} from '../runtime/wait-for-game-runtime.js'
import {
  describeHallStartupProbe,
  isXiaochaoGameplayUiReady,
  shouldForcePanelMountOnFirstPage,
} from '../features/skin-background/skin-runtime'
import { canReplaceRunningScript } from '../features/skin-background/skin-background-session'
import {
  createLayaObjectLocator,
  type LayaRuntimeWindow,
} from '../adapters/laya-object-locator'
import { readUserDataSelf } from '../runtime/game-account-session'
import type { PlatformAdapter } from '../adapters/platform'
import {
  mountXiaochaoApp,
  type XiaochaoPanelLayout,
} from '../ui/mount-xiaochao-app'
import { createConfigStore } from '../config/config-store'
import {
  createPlatformConfigStorage,
  NO_CONFIG_ACCOUNT,
} from '../config/config-storage'
import { startAccountConfigSync } from '../config/account-config-sync'
import {
  ACCOUNT_ID_WAIT_MS,
  PANEL_STARTUP_CHECK_MS,
} from '../const/panel-startup'
import { installSeatDisplayVisibility } from '../features/seat-display/seat-display-visibility'
import { createSeatStateStore } from '../features/seat-display/seat-state-store'
import { isNationWarMode } from '../features/seat-display/seat-state'
import { installSeatStateController } from '../features/seat-display/seat-state-controller'
import { createGameEventBus } from '../runtime/game-event-bus'
import { createRecentCardStore } from '../features/recent-cards/recent-card-store'
import { installGameLifecycleEvents } from '../runtime/game-lifecycle-events'
import { installNativeHudPostGameGuard } from '../runtime/native-hud-post-game-guard'
import { installGameNativePopupProtector } from '../runtime/game-native-dialog'
import { disposeOrphanTipStayHooks } from '../runtime/dispose-orphan-game-ui-hooks'
import { installMicroClientMessageSource } from '../adapters/micro-client-message-source'
import { installMicroClientFocusBridge } from '../runtime/micro-client-focus'
import { createGameCardCatalog } from '../features/cards/game-card-catalog'
import { locateGameScene } from '../features/seat-display/game-scene-locator'
import {
  bindTurnStatusStoreToGameEvents,
  createTurnStatusStore,
} from '../features/turn-status/turn-status-store'
import { installWishProgress } from '../features/wish-pool.ts'
import { createDeckRecordStore } from '../features/deck-record/deck-record-store'
import { createDeckDistribution } from '../features/deck-record/deck-distribution'
import { createDeckRecordInteraction } from '../features/deck-record/deck-record-interaction'
import { installNativeDeckRecordController } from '../features/deck-record/native-deck-record-controller'
import { installCountdownSecondsController } from '../features/countdown/countdown-seconds-controller'
import { installCardLabelController } from '../features/cards/card-label-controller'
import { installAiPlayerTipController } from '../features/ai-player/ai-player-tip-controller'
import { installChooseFigureController } from '../features/identity-drill/choose-figure-controller'
import { installCardConfigSource } from '../adapters/card-config-source'
import { installNativeRecentCardController } from '../features/recent-cards/native-recent-card-controller'
import {
  createMingpaiEngine,
  installMingpaiController,
} from '../features/mingpai'
import { installNativeMingpaiPreviewController } from '../features/mingpai/native-mingpai-preview-controller'
import { mingpaiPerf } from '../features/mingpai/mingpai-perf.ts'
import { createSkillAssistStore } from '../features/skill-assist/skill-assist-store'
import { assignYanjiaoCards } from '../features/skill-assist/yanjiao-assign'
import { SKILL_ASSIST_DEFINITIONS } from '../features/skill-assist/skill-definitions'
import { installSkillAssistController } from '../features/skill-assist/skill-assist-controller'
import { registerSpellNameLookup } from '../features/skill-assist/skill-visibility'
import { installBlockEffectsController } from '../features/block-effects/block-effects-controller'
import {
  installOfficialBackgroundController,
  type OfficialBackgroundController,
} from '../features/skin-background/official-background-controller'
import { installSkinChangeController } from '../features/skin-background/skin-change-controller'
import { installSkinPaperController } from '../features/skin-background/skin-paper-controller'
import { installAutoTaskController } from '../features/auto-task'
import { installAnniversaryAssistController } from '../features/anniversary-assist'
import {
  registerAnniversaryAssistBootstrap,
  setAnniversaryAssistController,
} from '../features/anniversary-assist/anniversary-assist-registry'
import { installDdzShopAutoExchange } from '../features/ddz-shop/ddz-shop-auto-exchange'
import { installSilverShopAutoBuy } from '../features/silver-shop/silver-shop-auto-buy'
import { installBlessRateController } from '../features/bless/bless-rate-controller'
import { installCancelWuxieController } from '../features/play-assist'
import { installShanhetuController } from '../features/shanhetu'
import {
  createPeixiuRouteStore,
  installExtraAssistController,
} from '../features/extra-assist'
import { installAutoHgController } from '../features/auto-hg'
import {
  installAutoBotController,
  setAutoBotBootstrapState,
  setAutoBotController,
  setAutoBotInstallError,
} from '../features/auto-bot'
import { installUpdateNoticeController } from '../features/update-notice'
import { installRemoteNoticeController } from '../features/remote-notice'
import { installGiftCodeController } from '../features/gift-code'
import { installCustomRechargeController } from '../features/discount-recharge/custom-recharge-controller'
import { installSecKillController } from '../features/sec-kill/sec-kill-controller'
import { installRuntimeSearchController } from '../features/runtime-search'
import { installHandSortController } from '../features/cards/hand-sort-controller'
import { installTiesuoRecastController } from '../features/cards/tiesuo-recast-controller'
import { installClassicRoomFilterController } from '../features/room-filter/classic-room-filter-controller'
import { installRoomSeatIpGuard } from '../features/room-filter/room-seat-ip-guard.ts'
import { installCampChatRightPanelController } from '../features/in-game-chat/camp-chat-right-panel'
import { installMuteRoomTipController } from '../features/in-game-chat/mute-room-tip-controller'
import {
  ensureSkinTraceDiagnostics,
  installSkinTraceConsoleBridge,
  skinTrace,
} from '../features/skin-background/skin-runtime.ts'

/** 挂到 window.__XIAOCHAO_STARTUP__，方便控制台看 waiting/ready。 */
const panelStartupStatus: Record<string, unknown> = {}

/** preboot 会先写入 __XIAOCHAO_STARTUP__，bootstrap 必须合并到同一对象再更新 state。 */
function bindPanelStartupStatus(
  globalObject: Record<string, unknown>,
): Record<string, unknown> {
  const existing = globalObject.__XIAOCHAO_STARTUP__
  if (
    existing &&
    typeof existing === 'object' &&
    existing !== panelStartupStatus
  ) {
    Object.assign(panelStartupStatus, existing as Record<string, unknown>)
  }
  globalObject.__XIAOCHAO_STARTUP__ = panelStartupStatus
  ensureSkinTraceDiagnostics(globalObject)
  return panelStartupStatus
}

function pageStorage(): Storage | undefined {
  try {
    return window.localStorage
  } catch {
    return undefined
  }
}

type ProbeRecord = Record<string, unknown>
function probeRecord(value: unknown): ProbeRecord | null {
  return value && typeof value === 'object' ? (value as ProbeRecord) : null
}

/** 账号读不到时，把各来源的可用性挂到 __XIAOCHAO_STARTUP__，方便在控制台直接定位。 */
function describeAccountProbe(
  globalObject: LayaRuntimeWindow,
): Record<string, unknown> {
  const locator = createLayaObjectLocator(globalObject)
  const probe: Record<string, unknown> = {}
  try {
    const manager = locator.manager('UserInfoManger')
    const self = probeRecord(manager?.Self) ?? probeRecord(manager?.self)
    probe.userInfo = Boolean(manager)
    probe.userInfoSelf = Boolean(self)
    probe.userInfoMyId = Boolean(
      manager?.myID ?? manager?.MyID ?? manager?.userID ?? manager?.UserID,
    )
  } catch {
    probe.userInfo = 'throw'
  }
  try {
    probe.loginManager = Boolean(locator.manager('LoginManager'))
  } catch {
    probe.loginManager = 'throw'
  }
  try {
    const context = locator.gameContext()
    probe.gameContext = Boolean(context)
    probe.gameContextId = Boolean(
      context?.myID ?? context?.MyID ?? context?.userID ?? context?.UserID,
    )
  } catch {
    probe.gameContext = 'throw'
  }
  try {
    const self = readUserDataSelf(globalObject)
    probe.userDataSelf = Boolean(self)
    probe.userDataClient = Boolean(
      self?.clientId ?? self?.ClientId ?? self?.ClientID,
    )
  } catch {
    probe.userDataSelf = 'throw'
  }
  try {
    const scene = probeRecord(locator.scene())
    probe.sceneName = String(scene?.SceneName ?? '')
    const seats =
      probeRecord(scene?.seatListView)?.seatList ??
      probeRecord(scene?.seatContainer)?.seatUIs ??
      scene?.seatList
    probe.seatCount = Array.isArray(seats) ? seats.length : 0
    let selfSeats = 0
    const idFields = new Set<string>()
    if (Array.isArray(seats)) {
      for (const raw of seats) {
        const seat = probeRecord(raw)
        const info =
          probeRecord(seat?.WaitInfo) ??
          probeRecord(seat?.waitInfo) ??
          probeRecord(seat?.PlayerInfo) ??
          probeRecord(seat?.playerInfo)
        if (
          seat?.isSelf === true ||
          seat?.IsSelf === true ||
          info?.isSelf === true ||
          info?.IsSelf === true
        )
          selfSeats += 1
        for (const key of [
          'clientId',
          'ClientId',
          'playerid',
          'playerID',
          'playerId',
          'PlayerId',
          'userID',
          'UserID',
          'userId',
          'UserId',
        ]) {
          if (info?.[key] != null) {
            idFields.add(key)
            break
          }
        }
      }
    }
    probe.selfSeats = selfSeats
    probe.seatIdFields = [...idFields]
  } catch {
    probe.sceneName = 'throw'
  }
  return probe
}

/** 核心装好后对外暴露的面板挂载 / 会话同步句柄。 */
interface XiaochaoCoreRuntime {
  mountPanelShell(
    layout?: XiaochaoPanelLayout,
  ): ReturnType<typeof mountXiaochaoApp> | undefined
  teardownPanel(): void
  startAccountActions(): void
  accountActionsStarted(): boolean
}

/** Electron 和油猴共用的启动边界；平台差异只能通过 adapter 注入。 */
export function bootstrapXiaochao(platform: PlatformAdapter): void {
  const bootBag = window as unknown as Record<string, unknown>
  const prevBootDispose = bootBag.__xcXiaochaoBootstrapDispose
  // 入口被重复执行时先拆掉上一轮生命周期，避免 ShowWindow/_ 重复包装栈溢出
  if (typeof prevBootDispose === 'function') {
    try {
      ;(prevBootDispose as () => void)()
    } catch (error) {
      console.error('[xiaochao] previous bootstrap dispose failed', error)
    }
    delete bootBag.__xcXiaochaoBootstrapDispose
  }
  const prevPopupProtector = bootBag.__xcGameNativePopupProtectorDispose
  if (typeof prevPopupProtector === 'function') {
    try {
      ;(prevPopupProtector as () => void)()
    } catch (error) {
      console.error('[xiaochao] previous popup protector dispose failed', error)
    }
    delete bootBag.__xcGameNativePopupProtectorDispose
  }
  disposeOrphanTipStayHooks(window)
  const lifecycle = createLifecycle()
  // popup protector：只卸旧守卫；技能 tip 停驻等进大厅后再挂，避免登录初始化链被打断
  lifecycle.register(installGameNativePopupProtector(window))
  const configStore = createConfigStore(createPlatformConfigStorage(platform))
  bootBag.__xcXiaochaoBootstrapDispose = () => {
    lifecycle.dispose()
  }
  const accountConfigSync = startAccountConfigSync({
    configStore,
    storage: pageStorage(),
    onPullSettled: () => syncAccountSession(),
  })
  function startReadyAccountActions() {
    if (lifecycle.disposed) return
    if (
      core &&
      configStore.account() !== NO_CONFIG_ACCOUNT &&
      !accountConfigSync.awaitingServer()
    ) {
      core.startAccountActions()
    }
  }
  registerAnniversaryAssistBootstrap(startReadyAccountActions)
  lifecycle.register(() => accountConfigSync.dispose())
  const startupStatus = bindPanelStartupStatus(bootBag)
  installSkinTraceConsoleBridge(bootBag)
  startupStatus.state = 'starting'
  startupStatus.panelGate = 'login-transition-only'

  let core: XiaochaoCoreRuntime | null = null
  let tipHooksCleanedAfterRuntime = false
  let runtimeReadyAt: number | null = null
  let engineReadyAt: number | null = null
  let panel: ReturnType<typeof mountXiaochaoApp> | undefined
  let coreStartError: unknown = null
  let startupTimer: number | undefined
  let nextHallDiagnosticAt = 0
  let nextAccountProbeAt = 0

  const probeRuntimeReady = () => {
    const missing = getMissingGameRuntimeDependencies({ globalObject: window })
    if (missing.length > 0) {
      engineReadyAt = null
      return missing
    }
    const globalObject = window as LayaRuntimeWindow
    if (!globalObject.Laya) return ['LayaRuntime']
    const locator = createLayaObjectLocator(globalObject)
    if (locator.gameScene() || isXiaochaoGameplayUiReady(locator, globalObject))
      return []
    if (
      !globalObject.Laya.stage ||
      configStore.account() === NO_CONFIG_ACCOUNT
    ) {
      engineReadyAt = null
      return ['GameHallUi']
    }
    engineReadyAt ??= Date.now()
    return shouldForcePanelMountOnFirstPage(
      locator,
      globalObject,
      engineReadyAt,
    )
      ? []
      : ['GameHallUi']
  }

  /**
   * 启动时尽快检测游戏和账号；挂载后以常驻间隔同步账号。
   * 官网和登录页没有游戏运行时，先不启动功能、也不挂面板。进了游戏再挂。
   */
  const syncAccountSession = () => {
    if (lifecycle.disposed || coreStartError) return
    // 账号编号可能早于大厅组件就绪；先同步账号和云配置，不等场景探测通过。
    configStore.syncAccount()
    startupStatus.account = configStore.account()
    accountConfigSync.checkAccount()
    startReadyAccountActions()
    const missing = probeRuntimeReady()
    startupStatus.missing = missing
    if (missing.includes('GameHallUi') && Date.now() >= nextHallDiagnosticAt) {
      nextHallDiagnosticAt = Date.now() + ACCOUNT_SESSION_SYNC_MS
      const locator = createLayaObjectLocator(window as LayaRuntimeWindow)
      startupStatus.hallProbe = describeHallStartupProbe(
        locator,
        window as LayaRuntimeWindow,
      )
    } else if (!missing.includes('GameHallUi')) {
      delete startupStatus.hallProbe
    }
    const gameReady = Boolean(document.body) && missing.length === 0
    if (configStore.account() === NO_CONFIG_ACCOUNT) {
      if (Date.now() >= nextAccountProbeAt) {
        nextAccountProbeAt = Date.now() + 3000
        startupStatus.accountProbe = describeAccountProbe(
          window as LayaRuntimeWindow,
        )
      }
    } else if (startupStatus.accountProbe) {
      delete startupStatus.accountProbe
    }
    if (!gameReady) {
      if (!core) startupStatus.state = 'waiting'
      return
    }
    if (!core) {
      // 先等读到账号编号，免得功能先按默认配置跑一段再换成这个号自己的配置。
      runtimeReadyAt ??= Date.now()
      const waitingForAccount =
        configStore.account() === NO_CONFIG_ACCOUNT &&
        Date.now() - runtimeReadyAt < ACCOUNT_ID_WAIT_MS
      if (waitingForAccount) {
        startupStatus.state = 'waiting'
        startupStatus.missing = ['GameAccountId']
        return
      }
      try {
        core = startXiaochaoCore(
          platform,
          lifecycle,
          configStore,
          accountConfigSync,
        )
      } catch (error) {
        // 启动到一半失败时，已经装上的功能还在；再试一次会把它们叠装一遍，背景等会反复重画闪屏。
        coreStartError = error
        startupStatus.state = 'failed'
        startupStatus.error = String((error as Error)?.message ?? error)
        setAutoBotInstallError(String(startupStatus.error))
        console.error('[xiaochao] 启动失败', error)
        return
      }
      startReadyAccountActions()
    }
    if (!tipHooksCleanedAfterRuntime) {
      tipHooksCleanedAfterRuntime = true
      disposeOrphanTipStayHooks(window)
    }
    panel = core.mountPanelShell()
    if (!panel?.panelElement.isConnected) return
    panelObserver.disconnect()
    panelObserver.observe(document.documentElement, { childList: true })
    panelObserver.observe(document.body, { childList: true })
    panelObserver.observe(panel.rootElement, { childList: true })
    startupStatus.state = 'ready'
  }

  // 先装瘦桥，供注入早期调试；core 就绪后会再装一次带完整 getter 的桥
  installRuntimeBridge(window, {
    lifecycle,
    platform,
    getMissingGameRuntimeDependencies,
    waitForGameRuntime,
    // core 就绪前不接受热更新替换，避免新构建在 bootstrap 中途再拆一次生命周期。
    allowScriptReplace: () => false,
    mountPanelShell: () => core?.mountPanelShell(),
  })

  function checkStartup(): void {
    startupTimer = undefined
    if (lifecycle.disposed) return
    try {
      syncAccountSession()
    } catch (error) {
      // 场景切换瞬间读 Laya 对象可能抛错；不能让补查循环就此停掉。
      console.warn('[xiaochao] 账号同步失败，稍后重试', error)
    }
    if (coreStartError) return
    // 核心先起来但账号编号还没读到时（登录回包可能早于用户信息就绪），
    // 慢速补查，直到账号动作装好；装好后不再轮询。
    const pending = !core || !core.accountActionsStarted()
    startupStatus.accountActions = !core
      ? 'none'
      : pending
        ? 'pending'
        : 'started'
    setAutoBotBootstrapState(
      configStore.account() === NO_CONFIG_ACCOUNT
        ? '等待读取游戏账号'
        : accountConfigSync.awaitingServer()
          ? '正在同步云配置'
          : pending
            ? '正在启动账号功能'
            : '账号功能已启动',
    )
    if (pending || !panel?.panelElement.isConnected) {
      startupTimer = window.setTimeout(
        checkStartup,
        core ? ACCOUNT_SESSION_SYNC_MS : PANEL_STARTUP_CHECK_MS,
      )
    }
  }

  const panelObserver = new MutationObserver(() => {
    if (
      lifecycle.disposed ||
      panel?.panelElement.isConnected ||
      startupTimer !== undefined
    )
      return
    startupStatus.state = 'waiting'
    startupTimer = window.setTimeout(checkStartup, PANEL_STARTUP_CHECK_MS)
  })
  lifecycle.register(() => {
    panelObserver.disconnect()
    if (startupTimer !== undefined) window.clearTimeout(startupTimer)
  })
  checkStartup()

  // 页面回到前台时补一次账号同步与面板自愈，不再 1s 轮询。
  const onVisibilityChange = () => {
    if (document.visibilityState !== 'visible' || lifecycle.disposed || !core)
      return
    if (startupTimer !== undefined) window.clearTimeout(startupTimer)
    checkStartup()
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  lifecycle.register(() =>
    document.removeEventListener('visibilitychange', onVisibilityChange),
  )
}

/**
 * 一次性装齐各功能控制器与消息过滤器；返回面板挂载句柄。
 * 调用方保证 document.body 已存在；失败项（如自动任务）降级为 no-op，不拖垮面板。
 */
function startXiaochaoCore(
  platform: PlatformAdapter,
  lifecycle: ReturnType<typeof createLifecycle>,
  configStore: ReturnType<typeof createConfigStore>,
  accountConfigSync: ReturnType<typeof startAccountConfigSync>,
): XiaochaoCoreRuntime {
  const seatStateStore = createSeatStateStore()
  const gameEvents = createGameEventBus()
  const cardConfigSource = installCardConfigSource(window)
  const gameCardCatalog = createGameCardCatalog(
    () => locateGameScene(window),
    (cardId) => cardConfigSource.getCard(cardId),
  )
  const recentCardStore = createRecentCardStore(
    gameEvents,
    configStore.get('display.recentCardMode'),
  )
  const mingpaiEngine = createMingpaiEngine()
  const cardLabels = installCardLabelController(
    configStore,
    window,
    gameEvents,
    cardConfigSource,
  )
  const deckRecordInteraction = createDeckRecordInteraction()
  const mingpaiRuntime = installMingpaiController(seatStateStore, gameEvents, {
    engine: mingpaiEngine,
    onCardLabelMovement: cardLabels.recordMovement,
    isRedCard: (cardId) => {
      const card = gameCardCatalog.resolve(cardId)
      return card?.suit ? card.isRed : null
    },
    cardType: (cardId) => gameCardCatalog.resolve(cardId).cardType,
  })
  // 明牌控制器先订阅游戏事件，牌局记录随后读取引擎更新后的弃牌区差异，
  // 以补齐浏览器端移牌协议里偶尔缺失的 CardIDs。
  const distribution = createDeckDistribution(gameEvents, mingpaiEngine)
  lifecycle.register(distribution.dispose)
  lifecycle.register(
    cardConfigSource.onCardsReady(() => {
      gameCardCatalog.clear()
      distribution.ids.value = [...distribution.ids.value]
    }),
  )
  const deckRecordStore = createDeckRecordStore(gameEvents, undefined, {
    getDrawPile: () => mingpaiEngine.getSnapshot().drawPile,
    getKnownDiscardCardIds: () =>
      mingpaiEngine
        .getSnapshot()
        .records.filter((record) => record.location?.zone === 2)
        .map((record) => record.cardId),
    subscribe: (listener) => mingpaiEngine.subscribe(listener),
  })
  registerSpellNameLookup((name) => cardConfigSource.findSpellIdsByName(name))
  const skillAssistStore = createSkillAssistStore(
    mingpaiEngine,
    gameCardCatalog,
    {
      isSelfSeat(seatId) {
        const snapshot = seatStateStore.getSnapshot()
        return (
          seatId === snapshot.selfSeatId ||
          snapshot.controlledSeatIds.includes(seatId)
        )
      },
      getControlledSeatIds() {
        const snapshot = seatStateStore.getSnapshot()
        const seatIds =
          snapshot.selfSeatId === null ? [] : [snapshot.selfSeatId]
        return [...new Set([...seatIds, ...snapshot.controlledSeatIds])]
      },
      getSeatLabel(seatId) {
        return (
          seatStateStore
            .getSnapshot()
            .seats.find((seat) => seat.seatId === seatId)?.playerName ?? ''
        )
      },
      isNationWar() {
        return isNationWarMode(seatStateStore.getSnapshot().mode)
      },
    },
    SKILL_ASSIST_DEFINITIONS,
    {
      assignYanjiao(split, selfSide, rankOfCardId) {
        return assignYanjiaoCards(
          window as LayaRuntimeWindow,
          split,
          selfSide,
          rankOfCardId,
          (seatIndex) => {
            const snapshot = seatStateStore.getSnapshot()
            return (
              seatIndex === snapshot.selfSeatId ||
              snapshot.controlledSeatIds.includes(seatIndex)
            )
          },
        )
      },
    },
  )
  const peixiuRouteStore = createPeixiuRouteStore()
  lifecycle.register(cardConfigSource.dispose)
  lifecycle.register(installSeatDisplayVisibility(configStore))
  const classicRoomFilter = installClassicRoomFilterController(configStore)
  lifecycle.register(classicRoomFilter.dispose)
  const roomSeatIpGuard = installRoomSeatIpGuard(window, gameEvents)
  lifecycle.register(roomSeatIpGuard.dispose)
  lifecycle.register(
    installCampChatRightPanelController(window, gameEvents).dispose,
  )
  lifecycle.register(installMuteRoomTipController(window))
  lifecycle.register(
    installSeatStateController(seatStateStore, window, { gameEvents }),
  )
  lifecycle.register(installGameLifecycleEvents(seatStateStore, gameEvents))
  lifecycle.register(
    gameEvents.subscribe((event) => {
      if (event.type === 'game-started') {
        disposeOrphanTipStayHooks(window)
      }
    }),
  )
  lifecycle.register(installNativeHudPostGameGuard(gameEvents, window))
  // 微端里点进输入框时把系统键盘焦点交回 webview，否则中文输入法打不进去。
  lifecycle.register(installMicroClientFocusBridge(window))
  lifecycle.register(mingpaiRuntime.dispose)
  lifecycle.register(
    installNativeMingpaiPreviewController(
      configStore,
      seatStateStore,
      gameCardCatalog,
      mingpaiEngine,
      gameEvents,
    ),
  )
  lifecycle.register(
    installCountdownSecondsController(configStore, window, gameEvents),
  )
  lifecycle.register(installCancelWuxieController(configStore, { gameEvents }))
  lifecycle.register(cardLabels.dispose)
  lifecycle.register(installAiPlayerTipController(gameEvents, window))
  lifecycle.register(installChooseFigureController(window, gameEvents))
  lifecycle.register(installHandSortController(configStore, window, gameEvents))
  lifecycle.register(installTiesuoRecastController(gameEvents))
  const blockEffects = installBlockEffectsController(configStore, {
    gameEvents,
  })
  lifecycle.register(blockEffects.dispose)
  const skinChange = installSkinChangeController(configStore, { gameEvents })
  lifecycle.register(skinChange.dispose)
  // 两个菜单控制器互相引用，通过回调延迟读取。
  const menus: { officialBackground?: OfficialBackgroundController } = {}
  const skinPaper = installSkinPaperController(configStore, {
    platform: platform.platform,
    selfSeatId: () => seatStateStore.getSnapshot().selfSeatId,
    syncWallpaperMenu: () => menus.officialBackground?.sync(),
    prepareOfficialSkinTab: (menu) =>
      menus.officialBackground?.prepareOfficialSkinTab(menu),
    gameEvents,
  })
  lifecycle.register(skinPaper.dispose)
  const officialBackground = installOfficialBackgroundController(configStore, {
    menuExtension: skinPaper.menuExtension,
  })
  menus.officialBackground = officialBackground
  const startupSnapshot = window.__XIAOCHAO_STARTUP__ as
    | Record<string, unknown>
    | undefined
  if (startupSnapshot) {
    startupSnapshot.wallpaperController = 'installed'
    startupSnapshot.skinPaperEnabled =
      configStore.get('skin.skinPaper') === true
  }
  const globalBoot = window as unknown as Record<string, unknown>
  installSkinTraceConsoleBridge(globalBoot)
  skinTrace('skin-background-installed', {
    skinPaper: configStore.get('skin.skinPaper') === true,
    officialBackground: configStore.get('skin.officialBackground') === true,
  })
  lifecycle.register(officialBackground.dispose)
  lifecycle.register(installRuntimeSearchController({ cardConfigSource }))
  lifecycle.register(installBlessRateController({ cardConfigSource }))
  const secKill = installSecKillController()
  lifecycle.register(secKill.dispose)
  const extraAssist = installExtraAssistController(configStore, {
    getExtraAssistData: () => cardConfigSource.getExtraAssistData(),
    getSpellExtendRaw: () => cardConfigSource.getSpellExtendRaw(),
    getCard: (cardId) => cardConfigSource.getCard(cardId),
    peixiuRouteStore,
    gameEvents,
  })
  lifecycle.register(extraAssist.dispose)
  const updateNotice = installUpdateNoticeController(configStore, platform)
  lifecycle.register(updateNotice.dispose)
  // 远程通知等登录后（核心启动）再装配，未登录不弹服务端通知。
  try {
    const remoteNotice = installRemoteNoticeController()
    if (remoteNotice) lifecycle.register(remoteNotice.dispose)
  } catch (error) {
    console.error('[xiaochao] 远程通知初始化失败', error)
  }
  const shanhetu = installShanhetuController(configStore, {
    cardConfigSource,
    gameEvents,
    selfSeatId: () => seatStateStore.getSnapshot().selfSeatId,
  })
  lifecycle.register(shanhetu.dispose)
  // 入站协议改写链：任一过滤器抛错只打日志，不阻断后续过滤器
  const wishes = installWishProgress(() => configStore.account())
  lifecycle.register(wishes.dispose)
  const messageFilters = [
    wishes.filterMessage,
    blockEffects.filterMessage,
    skinChange.filterMessage,
    skinPaper.filterMessage,
    shanhetu.filterMessage,
    roomSeatIpGuard.filterMessage,
  ]
  try {
    lifecycle.register(
      installCustomRechargeController(window, () => configStore.account()),
    )
  } catch (error) {
    console.error('[xiaochao] 自定义充值入口初始化失败', error)
  }
  let accountActionsStarted = false
  function startAccountActions(): void {
    if (accountActionsStarted) return
    accountActionsStarted = true
    try {
      lifecycle.register(
        installAutoTaskController(configStore, gameEvents, { cardConfigSource })
          .dispose,
      )
    } catch (error) {
      console.error('[xiaochao] 自动领取初始化失败，面板仍可用', error)
    }
    // 互助有自己的默认关闭开关，不跟随自动领取开启；账号就绪后再装配。
    try {
      const anniversaryAssist = installAnniversaryAssistController(
        configStore,
        gameEvents,
        window,
      )
      setAnniversaryAssistController(anniversaryAssist)
      lifecycle.register(() => {
        anniversaryAssist.dispose()
        setAnniversaryAssistController(null)
      })
    } catch (error) {
      console.error('[xiaochao] 周年庆互助初始化失败，面板仍可用', error)
    }
    // 各功能分开装配，某一个初始化失败不能拖垮后面的自动挂机。
    try {
      lifecycle.register(
        installDdzShopAutoExchange({ cardConfigSource, configStore }),
      )
    } catch (error) {
      console.error('[xiaochao] 商店自动兑换初始化失败，其余功能继续', error)
    }
    try {
      lifecycle.register(installSilverShopAutoBuy({ configStore, gameEvents }))
    } catch (error) {
      console.error(
        '[xiaochao] 银两商城自动购买初始化失败，其余功能继续',
        error,
      )
    }
    try {
      lifecycle.register(installGiftCodeController({ configStore }))
    } catch (error) {
      console.error('[xiaochao] 礼包码初始化失败，其余功能继续', error)
    }
    try {
      const autoHg = installAutoHgController(configStore, { gameEvents })
      lifecycle.register(autoHg.dispose)
      messageFilters.push(autoHg.filterMessage)
    } catch (error) {
      console.error('[xiaochao] 盖主速刷初始化失败，其余功能继续', error)
    }
    try {
      const autoBot = installAutoBotController(configStore, {
        gameEvents,
        cardConfigSource,
        isRedCard: (cardId) => {
          const card = gameCardCatalog.resolve(cardId)
          return card?.suit ? card.isRed : null
        },
      })
      setAutoBotController(autoBot)
      lifecycle.register(() => {
        autoBot.dispose()
        setAutoBotController(null)
      })
      messageFilters.push(autoBot.filterMessage)
    } catch (error) {
      console.error('[xiaochao] 账号自动操作初始化失败，面板仍可用', error)
      setAutoBotInstallError(String((error as Error)?.message || error))
    }
  }
  lifecycle.register(
    installMicroClientMessageSource(gameEvents, window, {
      shouldDropProtocolEvent: (_className, payload) =>
        blockEffects.shouldDropMessage(payload),
      mutateMessage: (payload, className) => {
        // 登录协议回包：账号可能已切换，立刻同步账号配置，不再 1s 轮询。
        if (/ClientLoginRep/i.test(className)) {
          try {
            configStore.syncAccount()
            configStore.reset(AUTO_BOT_ENABLED_KEY)
            accountConfigSync.checkAccount()
          } catch (error) {
            console.warn('[xiaochao] 登录后账号同步失败', error)
          }
        }
        for (const filter of messageFilters) {
          try {
            filter(payload, className)
          } catch (error) {
            console.warn('[xiaochao] 协议改写失败', className, error)
          }
        }
      },
    }),
  )
  lifecycle.register(
    installNativeRecentCardController(configStore, recentCardStore, gameEvents),
  )
  lifecycle.register(
    installNativeDeckRecordController(
      configStore,
      deckRecordStore,
      deckRecordInteraction,
      gameCardCatalog,
      gameEvents,
    ),
  )
  lifecycle.register(
    installSkillAssistController(skillAssistStore, gameEvents, () =>
      locateGameScene(window),
    ),
  )
  const turnStatusStore = createTurnStatusStore()
  lifecycle.register(
    bindTurnStatusStoreToGameEvents(turnStatusStore, gameEvents),
  )
  lifecycle.register(turnStatusStore.clear)
  lifecycle.register(recentCardStore.clear)
  lifecycle.register(gameEvents.clear)
  lifecycle.register(gameCardCatalog.clear)
  lifecycle.register(deckRecordStore.clear)
  lifecycle.register(deckRecordInteraction.clear)
  lifecycle.register(skillAssistStore.clear)
  lifecycle.register(peixiuRouteStore.clear)
  lifecycle.register(mingpaiEngine.clear)
  let mountedApp: ReturnType<typeof mountXiaochaoApp> | undefined
  function mountPanelShell(layout: XiaochaoPanelLayout = DEFAULT_PANEL_LAYOUT) {
    // 面板节点被宿主页面移除后允许重新创建。
    if (mountedApp?.panelElement.isConnected) return mountedApp
    mountedApp?.unmount()
    mountedApp = mountXiaochaoApp(
      platform.platform,
      layout,
      configStore,
      recentCardStore,
      deckRecordStore,
      distribution,
      gameCardCatalog,
      skillAssistStore,
      peixiuRouteStore,
      turnStatusStore,
      shanhetu,
      updateNotice,
      secKill,
    )
    lifecycle.register(mountedApp.unmount)
    return mountedApp
  }
  function teardownPanel(): void {
    if (!mountedApp) return
    mountedApp.unmount()
    mountedApp = undefined
  }
  // 用完整调试 getter 覆盖启动早期的瘦桥
  const scriptReplaceLocator = createLayaObjectLocator(
    window as LayaRuntimeWindow,
  )
  // 自动挂机在内存里记着房间会话、开局冷却和出牌代次；热更新换掉脚本会把这些清零，
  // 新实例会在旧请求还在途时重发建房、坐下、补人机和开始，房间会卡在加载中。
  const autoBotRunning = (): boolean =>
    configStore.get(AUTO_BOT_ENABLED_KEY) === true
  // 热更新只看这个结果。房间里座位还在时，真实快照仍是在局里，但这里要让加载器放行。
  const allowScriptReplace = () =>
    !autoBotRunning() &&
    canReplaceRunningScript(
      scriptReplaceLocator,
      seatStateStore.getSnapshot().inGame,
    )
  installRuntimeBridge(window, {
    lifecycle,
    platform,
    getMissingGameRuntimeDependencies,
    waitForGameRuntime,
    mingpaiNativePerf: mingpaiPerf,
    allowScriptReplace,
    // 加载器用它告诉用户为什么现在不换，例如自动挂机运行中。
    scriptReplaceBlockedReason: () =>
      autoBotRunning() ? '自动挂机运行中' : '',
    getSeatState: () => {
      const snapshot = seatStateStore.getSnapshot()
      // 已装上的加载器只读 inGame。房间和大厅必须报成不在局里，否则保存后一直不换脚本。
      if (allowScriptReplace()) return { ...snapshot, inGame: false }
      return snapshot
    },
    getRecentCardState: () => recentCardStore.getSnapshot(),
    getDeckRecordState: () => deckRecordStore.getSnapshot(),
    getMingpaiState: () => mingpaiEngine.getSnapshot(),
    getSkillAssistState: () => skillAssistStore.getSnapshot(),
    resolveGameCard: (cardId: number) => gameCardCatalog.resolve(cardId),
    getCardConfigSize: () => cardConfigSource.size(),
    mountPanelShell,
  })
  return {
    mountPanelShell,
    teardownPanel,
    startAccountActions,
    accountActionsStarted: () => accountActionsStarted,
  }
}

/** 面板初始几何。展开高度跟着账号配置走，挂面板时再读。 */
const DEFAULT_PANEL_LAYOUT: XiaochaoPanelLayout = {
  top: 31,
  right: 155,
  width: '250px',
  fontFamily:
    'system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Hiragino Sans GB","Noto Sans CJK SC","Noto Sans SC",Arial,sans-serif',
}
