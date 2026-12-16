/**
 * 游戏内 Laya 自绘勾选框统一样式：1px 实线边框 + 3px 圆角。
 * 规范见 `.cursor/rules/ui-controls.mdc`。
 */

interface GraphicsLike {
  clear?: () => void;
  drawRoundRect?: (
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number,
    fill: string,
    stroke: string,
    lineWidth: number
  ) => void;
  drawRect?: (
    x: number,
    y: number,
    width: number,
    height: number,
    fill: string,
    stroke: string,
    lineWidth: number
  ) => void;
  drawLines?: (
    x: number,
    y: number,
    points: readonly number[],
    color: string,
    lineWidth: number
  ) => void;
}

export interface GameCheckboxPalette {
  fill: string;
  checkedFill: string;
  border: string;
  checkedBorder?: string;
  check: string;
}

export interface GameCheckboxBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  radius?: number;
}

/** 所有自绘勾选框统一圆角。 */
export const GAME_CHECKBOX_RADIUS = 3;
export const GAME_CHECKBOX_BORDER_WIDTH = 1;
export const GAME_CHECKBOX_CHECK_LINE_WIDTH = 2;
/** 常规商品卡片勾选框视觉尺寸与在 20×20 点击区里的偏移。 */
export const GAME_CHECKBOX_VISUAL_SIZE = 18;
export const GAME_CHECKBOX_BOX_OFFSET = 1;
export const GAME_CHECKBOX_CHECK_POINTS: readonly number[] = [5, 10, 9, 14, 15, 6];

/** 游戏内深色商店勾选框配色。 */
export const GAME_SHOP_CHECKBOX_PALETTE: GameCheckboxPalette = {
  fill: '#201e1a',
  checkedFill: '#6b501b',
  border: '#e4d5a0',
  check: '#ffe3a0'
};

/** 绘制带圆角边框与对勾的勾选框。 */
export function drawGameCheckbox(
  graphics: unknown,
  checked: boolean,
  bounds: GameCheckboxBounds,
  palette: GameCheckboxPalette,
  checkPoints: readonly number[] = GAME_CHECKBOX_CHECK_POINTS
): void {
  const target = graphics as GraphicsLike | null;
  if (!target) return;
  target.clear?.();
  const fill = checked ? palette.checkedFill : palette.fill;
  const border = checked ? (palette.checkedBorder ?? palette.border) : palette.border;
  const radius = bounds.radius ?? GAME_CHECKBOX_RADIUS;
  if (typeof target.drawRoundRect === 'function') {
    target.drawRoundRect(
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      radius,
      fill,
      border,
      GAME_CHECKBOX_BORDER_WIDTH
    );
  } else {
    target.drawRect?.(
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      fill,
      border,
      GAME_CHECKBOX_BORDER_WIDTH
    );
  }
  if (checked) {
    target.drawLines?.(0, 0, checkPoints, palette.check, GAME_CHECKBOX_CHECK_LINE_WIDTH);
  }
}
