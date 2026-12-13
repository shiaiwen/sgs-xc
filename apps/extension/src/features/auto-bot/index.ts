/**
 * 自动托管（AutoBot）导出：普通模式控制器、状态订阅与注册表。
 */
export {
  installAutoBotController,
  type AutoBotController,
  type AutoBotControllerOptions,
  type AutoBotPhase,
  type AutoBotStatus
} from './auto-bot-controller.ts';
export {
  getAutoBotBootstrapState,
  getAutoBotController,
  getAutoBotInstallError,
  setAutoBotBootstrapState,
  setAutoBotController,
  setAutoBotInstallError,
  subscribeAutoBotController
} from './auto-bot-registry.ts';
