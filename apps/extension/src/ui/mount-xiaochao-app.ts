/**
 * 将 Vue 根应用挂到页面：创建 #xiaochao-app，注入各 store/controller props，
 * 并校验面板壳 DOM（#createIframe / #iframe-source）已渲染。
 */

import { createApp, type App as VueApp } from 'vue'
import XiaochaoApp from './App.vue'
import type { XiaochaoPlatform } from '../adapters/platform'
import { installPanelShellStyles } from './panel/panel-shell-styles'
import {
  XIAOCHAO_APP_ROOT_ID,
  XIAOCHAO_DIALOG_HOST_ID,
} from './display-layer.ts'
import type { XiaochaoConfigStore } from '../config/config-store'
import type { RecentCardStore } from '../features/recent-cards/recent-card-store'
import type { GameCardCatalog } from '../features/cards/game-card-catalog'
import type { DeckRecordStore } from '../features/deck-record/deck-record-store'
import type { DeckDistribution } from '../features/deck-record/deck-distribution'
import type { SkillAssistStore } from '../features/skill-assist/skill-assist-store'
import type { PeixiuRouteStore } from '../features/extra-assist/peixiu-route-store'
import type { TurnStatusStore } from '../features/turn-status/turn-status-store'
import type { ShanhetuController } from '../features/shanhetu'
import type { UpdateNoticeController } from '../features/update-notice'
import type { SecKillController } from '../features/sec-kill/sec-kill-controller'

export interface XiaochaoPanelLayout {
  top: number
  right: number
  width: string
  fontFamily: string
}

export interface MountedXiaochaoApp {
  app: VueApp
  rootElement: HTMLElement
  panelElement: HTMLElement
  contentElement: HTMLElement
  unmount(): void
}

/** 创建由 Vue 独立拥有的面板外壳。 */
export function mountXiaochaoApp(
  platform: XiaochaoPlatform,
  layout: XiaochaoPanelLayout,
  configStore: XiaochaoConfigStore,
  recentCardStore: RecentCardStore,
  deckRecordStore: DeckRecordStore,
  distribution: DeckDistribution,
  gameCardCatalog: GameCardCatalog,
  skillAssistStore: SkillAssistStore,
  peixiuRouteStore: PeixiuRouteStore,
  turnStatusStore: TurnStatusStore,
  shanhetuController: ShanhetuController | null = null,
  updateNoticeController: UpdateNoticeController | null = null,
  secKillController: SecKillController | null = null,
): MountedXiaochaoApp {
  const removePanelShellStyles = installPanelShellStyles()
  let dialogHost = document.getElementById(XIAOCHAO_DIALOG_HOST_ID)
  if (!dialogHost) {
    dialogHost = document.createElement('div')
    dialogHost.id = XIAOCHAO_DIALOG_HOST_ID
    document.body.appendChild(dialogHost)
  }
  const rootElement = document.createElement('div')
  rootElement.id = XIAOCHAO_APP_ROOT_ID
  document.body.appendChild(rootElement)
  const app = createApp(XiaochaoApp, {
    platform,
    layout,
    configStore,
    recentCardStore,
    deckRecordStore,
    distribution,
    gameCardCatalog,
    skillAssistStore,
    peixiuRouteStore,
    turnStatusStore,
    shanhetuController,
    updateNoticeController,
    secKillController,
  })
  try {
    app.mount(rootElement)
  } catch (error) {
    rootElement.remove()
    removePanelShellStyles()
    throw error
  }
  const panelElement = rootElement.querySelector<HTMLElement>('#createIframe')
  const contentElement =
    rootElement.querySelector<HTMLElement>('#iframe-source')
  if (!panelElement || !contentElement) {
    app.unmount()
    rootElement.remove()
    removePanelShellStyles()
    throw new Error('Vue 面板外壳创建失败')
  }
  let unmounted = false
  return {
    app,
    rootElement,
    panelElement,
    contentElement,
    unmount() {
      if (unmounted) return
      unmounted = true
      app.unmount()
      rootElement.remove()
      removePanelShellStyles()
    },
  }
}
