/**
 * 新版官方「主题背景」里，除顶部三页外还有一行势力筛选按钮。
 * 小抄 unlock 里不宜无条件 loadMore，否则会藏掉这一行；这里负责把它再找出来并显示。
 */

import { asRecord, callMethod, resolveWallPaperTabGroup, wallPaperTabButtons, type UnknownRecord } from './skin-runtime.ts';
export { preserveWallPaperThemeExpansion } from './wallpaper-theme-layout.ts';

/** 势力筛选按钮上常见的文案前缀。 */
const WALLPAPER_FACTION_TAG_LABEL_PATTERN = /^(全部|魏|蜀|吴|群|晋)/;

/** 菜单对象上可能挂势力筛选组的属性名，按游戏常见命名排列。 */
const WALLPAPER_MENU_TAG_GROUP_KEYS = [
  'tagGroup',
  'tagTabGroup',
  'typeTabGroup',
  'classTabGroup',
  'filterGroup',
  'tabBtnGroup',
  'typeGroup'
] as const;

function buttonLabels(group: UnknownRecord): string[] {
  const buttons = wallPaperTabButtons(group);
  if (buttons.length) {
    return buttons.map((button) => String(button.label ?? button.text ?? '').trim()).filter(Boolean);
  }
  const children = Array.isArray(group._children) ? group._children : [];
  const labels: string[] = [];
  for (const child of children) {
    const record = asRecord(child);
    if (!record) continue;
    const text = String(record.text ?? record.label ?? asRecord(record.textField)?.text ?? '').trim();
    if (text) labels.push(text);
  }
  return labels;
}

/** 判断是否为一行势力筛选：至少两个按钮且文案像魏蜀吴群全部。 */
function looksLikeFactionTagGroup(group: UnknownRecord): boolean {
  const labels = buttonLabels(group);
  if (labels.length < 2) return false;
  return labels.filter((label) => WALLPAPER_FACTION_TAG_LABEL_PATTERN.test(label)).length >= 2;
}

/** 从菜单上找到势力筛选组，找不到时返回 null。 */
export function resolveWallPaperThemeTagGroup(menu: UnknownRecord): UnknownRecord | null {
  for (const key of WALLPAPER_MENU_TAG_GROUP_KEYS) {
    const group = asRecord(menu[key]);
    if (group && looksLikeFactionTagGroup(group)) return group;
  }
  for (const key of Object.keys(menu)) {
    if (!/tag|type|class|filter|nation|country/i.test(key)) continue;
    const group = asRecord(menu[key]);
    if (group && looksLikeFactionTagGroup(group)) return group;
  }
  const mainTab = resolveWallPaperTabGroup(menu);
  const children = Array.isArray(menu._children) ? menu._children : [];
  for (const child of children) {
    const node = asRecord(child);
    if (!node || node === mainTab) continue;
    const ctorName = String(node.constructor?.name ?? '');
    if (looksLikeFactionTagGroup(node)) return node;
    if (/Tag|Type|Class|Filter|Nation/i.test(ctorName) && looksLikeFactionTagGroup(node)) return node;
    const nestedGroup = wallPaperTabButtons(node).length ? node : null;
    if (nestedGroup && looksLikeFactionTagGroup(nestedGroup)) return nestedGroup;
  }
  return null;
}

/**
 * 底部主题/皮肤/动态三页：只做显隐与挂回父节点，不调 layout。
 * loadMore 后再排版会把页签挤出可视区。
 */
export function ensureWallPaperMainTabsVisible(menu: UnknownRecord): void {
  const mainTab = resolveWallPaperTabGroup(menu);
  if (!mainTab) return;
  if (asRecord(mainTab.parent) !== menu) callMethod(menu, 'addChild', mainTab);
  if (mainTab.visible === false) mainTab.visible = true;
  if (typeof mainTab.alpha === 'number' && mainTab.alpha <= 0) mainTab.alpha = 1;
  for (const button of wallPaperTabButtons(mainTab)) {
    if (button.visible === false) button.visible = true;
    if (button.parent !== mainTab) callMethod(mainTab, 'addChild', button);
  }
  if (typeof menu.onResetTabPos === 'function') callMethod(menu, 'onResetTabPos');
  const lastIndex = Number(menu.numChildren) - 1;
  if (lastIndex >= 0) callMethod(menu, 'setChildIndex', mainTab, lastIndex);
}

/** 势力筛选一行：允许走游戏自己的 layout。 */
export function ensureWallPaperFactionTagTabsVisible(menu: UnknownRecord): void {
  const tagGroup = resolveWallPaperThemeTagGroup(menu);
  if (!tagGroup) return;
  if (tagGroup.visible === false) tagGroup.visible = true;
  if (typeof tagGroup.alpha === 'number' && tagGroup.alpha <= 0) tagGroup.alpha = 1;
  for (const button of wallPaperTabButtons(tagGroup)) {
    if (button.visible === false) button.visible = true;
    if (button.parent !== tagGroup) callMethod(tagGroup, 'addChild', button);
  }
  for (const methodName of ['layout', 'LayoutBtn', 'layoutTagUI'] as const) {
    if (typeof tagGroup[methodName] === 'function') callMethod(tagGroup, methodName);
    else if (typeof menu[methodName] === 'function') callMethod(menu, methodName);
  }
}

/** 主底栏页签与势力筛选一并恢复。 */
export function ensureWallPaperThemeTagTabsVisible(menu: UnknownRecord): void {
  ensureWallPaperFactionTagTabsVisible(menu);
  ensureWallPaperMainTabsVisible(menu);
}