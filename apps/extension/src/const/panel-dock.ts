/** 折叠成胶囊时的宽度。停靠后折叠不再让出这块宽度，胶囊盖在画面上。 */
export const DOCK_COLLAPSED_PANEL_WIDTH = 72;

/** 折叠成胶囊时的高度，悬浮和停靠都用这个。 */
export const DOCK_COLLAPSED_PANEL_HEIGHT = 26;

/** 展开时保留两列设置所需的空间。 */
export const EXPANDED_PANEL_MIN_WIDTH = 220;
export const EXPANDED_PANEL_MAX_WIDTH = 340;

/** 贴边展开的侧栏至少这么宽，才拿来让出游戏区域。更窄的是折叠过渡帧。 */
export const DOCK_EXPANDED_RESERVE_MIN_WIDTH = 160;

/** 展开宽度都读不到时，按默认侧栏宽度让出。 */
export const DOCK_RESERVE_FALLBACK_WIDTH = EXPANDED_PANEL_MAX_WIDTH;

/** 停靠且已折叠时不让出宽度。展开宽度只在贴边展开时使用。 */
export function resolveDockedReserveWidth(input: {
  collapsed: boolean;
  ownedWidth: number;
  expandedWidth: number;
  rectWidth: number;
}): number {
  // 贴右后点最小化，游戏铺满整屏，胶囊不再把右边空出一条。
  if (input.collapsed) return 0;
  const solid = [input.ownedWidth, input.expandedWidth].filter(
    (width) => Number.isFinite(width) && width >= DOCK_EXPANDED_RESERVE_MIN_WIDTH
  );
  if (solid.length) return Math.round(Math.max(...solid));
  if (Number.isFinite(input.rectWidth) && input.rectWidth >= DOCK_EXPANDED_RESERVE_MIN_WIDTH) {
    return Math.round(input.rectWidth);
  }
  return Math.round(Math.max(
    input.ownedWidth || 0,
    input.expandedWidth || 0,
    input.rectWidth || 0,
    DOCK_RESERVE_FALLBACK_WIDTH
  ));
}
