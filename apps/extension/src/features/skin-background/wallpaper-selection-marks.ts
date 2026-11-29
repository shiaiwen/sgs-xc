/**
 * 背景面板里三个官方列表（主题、静态皮肤、动态皮肤）共用同一种勾，
 * 这里负责按本地选择的背景编号统一画勾。
 */

import {
  WALLPAPER_CHOICE_LIST_KEYS,
  WALLPAPER_DUPLICATE_FACTION_THEME_NAME,
  WALLPAPER_THEME_GRID,
  WALLPAPER_SELECTED_MARK_Z_ORDER
} from '../../const/wallpaper-menu.ts';
import { asRecord, callMethod, type UnknownRecord } from './skin-runtime.ts';

/** 主题格子文案常见节点名，新客户端可能换字段，按序尝试。 */
const WALLPAPER_THEME_LABEL_NODES = ['itemName', 'lbName', 'nameTf', 'titleTf', 'nameLab'] as const;

/** 背景格子的编号。主题格子是 id，皮肤和动态皮肤格子是 data.ID。 */
export function wallpaperItemId(item: UnknownRecord): number {
  return Number(item.ID ?? item.Id ?? item.id ?? asRecord(item.data)?.ID ?? 0);
}

/** 主题背景格子上的展示名，用于同一主题被重复追加时的去重。 */
export function wallpaperThemeItemLabel(item: UnknownRecord): string {
  for (const key of WALLPAPER_THEME_LABEL_NODES) {
    const node = asRecord(item[key]);
    const text = node?.text;
    if (typeof text === 'string' && text.trim()) return text.trim();
  }
  const data = asRecord(item.data);
  for (const key of ['Name', 'name', 'BGName', 'BgName']) {
    const text = data?.[key];
    if (typeof text === 'string' && text.trim()) return text.trim();
  }
  return '';
}

/**
 * 仅隐藏同名、同预览资源的群势力背景副本，优先保留本地选中的编号。
 * wallPaperItems 与游戏配置按下标对应，禁止删除、销毁或重排数组；只调整本次可见格子的位置。
 */
export function dedupeWallPaperThemeItems(menu: UnknownRecord, chosenId = 0): boolean {
  const raw = menu.wallPaperItems;
  if (!Array.isArray(raw)) return false;
  const visible = raw.map(asRecord).filter((item): item is UnknownRecord => (
    item !== null && item.destroyed !== true && item.visible === true
  ));
  // 原生 showItems 已按选择和 Sort 排好，沿用屏幕上的顺序，避免改变其它背景的次序。
  visible.sort((left, right) => Number(left.y) - Number(right.y) || Number(left.x) - Number(right.x));
  const groups = new Map<string, UnknownRecord[]>();
  for (const item of visible) {
    if (wallpaperThemeItemLabel(item) !== WALLPAPER_DUPLICATE_FACTION_THEME_NAME) continue;
    const background = asRecord(item.bg);
    const preview = typeof background?.skin === 'string' ? background.skin.trim() : '';
    // 图片地址不明确时保留原样，不能只凭同名隐藏可能不同的背景。
    if (!preview) continue;
    const bucket = groups.get(preview) ?? [];
    bucket.push(item);
    groups.set(preview, bucket);
  }
  let changed = false;
  for (const bucket of groups.values()) {
    if (bucket.length < 2) continue;
    const keep = (chosenId > 0 ? bucket.find(item => wallpaperItemId(item) === chosenId) : undefined)
      ?? bucket.find(item => asRecord(item.selectedImg)?.visible === true)
      ?? bucket[0];
    for (const item of bucket) {
      if (item === keep) continue;
      item.visible = false;
      changed = true;
    }
  }
  if (!changed) return false;
  const shown = visible.filter(item => item.visible === true);
  shown.forEach((item, index) => {
    item.x = WALLPAPER_THEME_GRID.left + index % WALLPAPER_THEME_GRID.columns * WALLPAPER_THEME_GRID.columnStep;
    item.y = WALLPAPER_THEME_GRID.top + Math.floor(index / WALLPAPER_THEME_GRID.columns) * WALLPAPER_THEME_GRID.rowStep;
  });
  return true;
}

/**
 * 把勾放到格子的最上层。
 * 游戏的 setChildIndex 只收 0 到 子节点数减一，传子节点数会抛错，
 * 抛错会打断整个列表刷新，让别的格子的旧勾留着不清。
 */
export function raiseWallpaperSelectedMark(item: UnknownRecord, mark: UnknownRecord): void {
  const lastIndex = (Number(item.numChildren) || 0) - 1;
  if (lastIndex < 0) return;
  try {
    callMethod(item, 'setChildIndex', mark, lastIndex);
  } catch {
    // 勾不是这个格子的直接子节点时保持原层级，不能因此中断列表刷新。
  }
}

/** 显示或隐藏单个格子的勾，显示时放到最上层。 */
export function showWallpaperSelectedMark(item: UnknownRecord, selected: boolean): void {
  const mark = asRecord(item.selectedImg);
  if (!mark) return;
  mark.visible = selected;
  mark.zOrder = WALLPAPER_SELECTED_MARK_Z_ORDER;
  if (selected) raiseWallpaperSelectedMark(item, mark);
}

/** 背景面板上三个官方列表里还没销毁的格子。 */
export function wallpaperChoiceItems(menu: UnknownRecord): UnknownRecord[] {
  const items: UnknownRecord[] = [];
  for (const key of WALLPAPER_CHOICE_LIST_KEYS) {
    const list = menu[key];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const item = asRecord(entry);
      if (item && item.destroyed !== true) items.push(item);
    }
  }
  return items;
}

/** 三个列表里只有编号等于 chosenId 的格子有勾；chosenId 不是正数时全部清掉。 */
export function paintWallpaperSelectionMarks(menu: UnknownRecord, chosenId: number): void {
  for (const item of wallpaperChoiceItems(menu)) {
    showWallpaperSelectedMark(item, chosenId > 0 && wallpaperItemId(item) === chosenId);
  }
}