/**
 * 小抄 DOM 浮层与游戏 Laya 层的边界：挂载点与 z-index。
 * Laya 扩展节点 zOrder 上限见 runtime/game-tip-layer.ts 的 EXTENSION_Z_BELOW_GAME_TIP。
 * 游戏原生弹窗保护见 runtime/game-native-dialog.ts。
 */

export const XIAOCHAO_APP_ROOT_ID = 'xiaochao-app';
export const XIAOCHAO_DIALOG_HOST_ID = 'xiaochao-dialog-host';
export const XIAOCHAO_PANEL_ID = 'createIframe';

/** 与 panel-shell-styles、BaseDialog、TooltipLayer 一致。 */
export const DOM_OVERLAY_Z = {
  panel: 2147483600,
  dialogBackdrop: 2147483601,
  dialog: 2147483602,
  tooltip: 2147483647,
  toast: 2147483647,
} as const;

