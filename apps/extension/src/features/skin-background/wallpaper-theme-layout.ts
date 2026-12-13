/**
 * 主题页保留自己的展开状态；展开时复用游戏滚动面板，底部页签不随格子数量下移。
 * 主题格子属于扁平绘制对象，移动时必须从原绘制容器解绑，不能直接当 Sprite 换父节点。
 */
import { asRecord, callMethod, prototypeOf, resolveWallPaperTabGroup, type UnknownRecord } from './skin-runtime.ts';
import type { MethodPatcher } from '../../runtime/method-patch.ts';
import {
  isWallpaperMenuThemeTabValue,
  WALLPAPER_THEME_LAYOUT
} from '../../const/wallpaper-menu.ts';

export function preserveWallPaperThemeExpansion(
  menu: UnknownRecord,
  patcher: MethodPatcher,
  enabled: () => boolean,
  afterLayout: (menu: UnknownRecord) => void,
  runtime: UnknownRecord | null
): (() => void) | undefined {
  if (patcher.isWrapped(menu, 'checkShowMore') || typeof menu.checkShowMore !== 'function') return;
  const isThemeTab = () => isWallpaperMenuThemeTabValue(resolveWallPaperTabGroup(menu)?.SelectedValue ?? 0);
  // 只接受本面板的手动展开，不从当前使用的背景或旧提示显隐推断展开状态。
  let expanded = false;
  let scrollPanel: UnknownRecord | null = null;
  let drawContent: UnknownRecord | null = null;
  const movedItems = new Set<UnknownRecord>();
  const nativeLoadMore = menu.loadMore;
  const boundPrompts = new Set<UnknownRecord>();

  /** 原生 showItems 按菜单坐标排版，切页前先把格子还回原绘制容器。 */
  const restoreThemeItems = () => {
    for (const item of movedItems) {
      if (item.destroyed === true) continue;
      const visible = item.visible;
      callMethod(drawContent, 'removeDrawChild', item, false);
      item.y = Number(item.y) + WALLPAPER_THEME_LAYOUT.contentTop;
      if (menu.destroyed !== true) callMethod(menu, 'addDrawChild', item);
      item.visible = visible;
    }
    movedItems.clear();
    if (scrollPanel) scrollPanel.visible = false;
  };

  /** showItems 只显示符合条件的格子，直接收起时也要先藏掉原先展开的其余格子。 */
  const prepareThemeLayout = () => {
    restoreThemeItems();
    if (!enabled() || !isThemeTab()) return;
    for (const entry of Array.isArray(menu.wallPaperItems) ? menu.wallPaperItems : []) {
      const item = asRecord(entry);
      if (item) item.visible = false;
    }
  };

  /** 复用皮肤页的滚动容器；内部另建扁平绘制层，保留主题格子的原生点击和图片加载。 */
  const ensureThemePanel = (): boolean => {
    if (scrollPanel && drawContent) return true;
    const nativePanel = asRecord(menu.panel) ?? asRecord(menu.livePanel);
    const PanelClass = nativePanel?.constructor ?? runtime?.Panel;
    let renderPrototype = prototypeOf(menu);
    while (renderPrototype && !Object.prototype.hasOwnProperty.call(renderPrototype, 'addDrawChild')) {
      renderPrototype = prototypeOf(renderPrototype);
    }
    const RenderClass = renderPrototype?.constructor;
    if (typeof PanelClass !== 'function' || typeof RenderClass !== 'function') return false;
    try {
      scrollPanel = new (PanelClass as new () => UnknownRecord)();
      drawContent = new (RenderClass as new () => UnknownRecord)();
    } catch {
      callMethod(scrollPanel, 'destroy', true);
      scrollPanel = null;
      drawContent = null;
      return false;
    }
    scrollPanel.name = 'WallThemePanel';
    if (!scrollPanel.vScrollBar) scrollPanel.vScrollBarSkin = '';
    drawContent.name = 'WallThemeContent';
    scrollPanel.mouseEnabled = true;
    drawContent.mouseEnabled = true;
    // 主题格子的扁平按钮通过绘制层转发鼠标事件，换到滚动层后仍需安装同一套入口。
    callMethod(drawContent, 'addMouseMoveEvent');
    callMethod(drawContent, 'addClick');
    // 游戏的面板按可见区调用 Draw/ClearDraw，绘制层只切显隐，不销毁主题格子。
    drawContent.Drawed = true;
    drawContent.Draw = function (this: UnknownRecord) { this.Drawed = true; this.visible = true; };
    drawContent.ClearDraw = function (this: UnknownRecord) { this.Drawed = false; this.visible = false; };
    callMethod(scrollPanel, 'addChild', drawContent);
    callMethod(menu, 'addChild', scrollPanel);
    return true;
  };

  /** 全部主题仍按游戏的顺序排列，只把超出皮肤页高度的部分交给滚动容器。 */
  const layoutExpandedThemes = () => {
    if (!ensureThemePanel()) return;
    const width = Number(menu.width) || WALLPAPER_THEME_LAYOUT.width;
    const panelHeight = Number(menu.panelHeight) || WALLPAPER_THEME_LAYOUT.panelHeight;
    const viewportHeight = panelHeight - WALLPAPER_THEME_LAYOUT.contentTop * 2;
    callMethod(scrollPanel, 'size', width, viewportHeight);
    callMethod(scrollPanel, 'pos', 0, WALLPAPER_THEME_LAYOUT.contentTop);
    let contentHeight = viewportHeight;
    const items = Array.isArray(menu.wallPaperItems) ? menu.wallPaperItems : [];
    for (const entry of items) {
      const item = asRecord(entry);
      if (!item || item.destroyed === true) continue;
      const visible = item.visible;
      callMethod(menu, 'removeDrawChild', item, false);
      item.y = Number(item.y) - WALLPAPER_THEME_LAYOUT.contentTop;
      callMethod(drawContent, 'addDrawChild', item);
      item.visible = visible;
      movedItems.add(item);
      if (visible !== false) contentHeight = Math.max(contentHeight, Number(item.y) + Number(item.height));
    }
    callMethod(drawContent, 'size', width, contentHeight);
    scrollPanel!.visible = true;
    callMethod(scrollPanel, 'refresh');
    callMethod(scrollPanel, 'UpdateDrawContent');
    menu.height = panelHeight + WALLPAPER_THEME_LAYOUT.expandedFooterHeight;
    const background = asRecord(menu.bg);
    if (background) background.height = menu.height;
    const checkbox = asRecord(menu.allmodeSelectBox);
    const label = asRecord(menu.modeSelectTxt);
    if (checkbox && label) {
      callMethod(checkbox, 'pos',
        Number(background?.x ?? 0) + width - Number(checkbox.width) - Number(label.width) - WALLPAPER_THEME_LAYOUT.footerRightGap,
        Number(background?.y ?? 0) + Number(menu.height) - Number(checkbox.height) - WALLPAPER_THEME_LAYOUT.footerBottomGap);
      callMethod(label, 'posInteger', Number(checkbox.x) + Number(checkbox.width) + WALLPAPER_THEME_LAYOUT.footerLabelGap, checkbox.y);
    }
    callMethod(menu, 'onResetTabPos');
  };

  /** loadBase 不会更新已创建提示的位置，这里每次按本次列表高度重新定位并显示。 */
  const layoutLoadMorePrompt = () => {
    const background = asRecord(menu.loadMoreBg);
    const text = asRecord(menu.loadMoreTxt);
    if (!background || !text) return;
    const width = Number(menu.width) || WALLPAPER_THEME_LAYOUT.width;
    const contentHeight = Number(menu.height) - Number(background.height) - WALLPAPER_THEME_LAYOUT.collapsedFooterHeight;
    callMethod(background, 'pos', Math.floor((width - Number(background.width)) / 2), contentHeight + WALLPAPER_THEME_LAYOUT.promptTopGap);
    callMethod(text, 'pos', Math.floor((width - Number(text.width)) / 2), background.y);
    background.visible = true;
    text.visible = true;
  };

  /** 已创建的按钮还持有包装前的方法引用，同步更换后才能执行展开布局。 */
  const bindLoadMoreClick = () => {
    const background = asRecord(menu.loadMoreBg);
    if (!background || boundPrompts.has(background) || typeof menu.loadMore !== 'function') return;
    boundPrompts.add(background);
    callMethod(background, 'off', 'click', menu, nativeLoadMore);
    callMethod(background, 'off', 'click', menu, menu.loadMore);
    callMethod(background, 'on', 'click', menu, menu.loadMore);
  };

  patcher.wrap(menu, 'checkShowMore', original => function (this: UnknownRecord, ...args: unknown[]) {
    const result = original.apply(this, args);
    return this === menu && enabled() && isThemeTab() ? expanded : result;
  });
  patcher.wrap(menu, 'loadMore', original => function (this: UnknownRecord, ...args: unknown[]) {
    if (this === menu) prepareThemeLayout();
    const result = original.apply(this, args);
    if (this === menu && enabled()) {
      if (isThemeTab()) { expanded = true; layoutExpandedThemes(); }
      afterLayout(menu);
    }
    return result;
  });
  patcher.wrap(menu, 'loadBase', original => function (this: UnknownRecord, ...args: unknown[]) {
    if (this === menu) prepareThemeLayout();
    const result = original.apply(this, args);
    if (this === menu) {
      if (enabled() && isThemeTab()) {
        expanded = false;
        layoutLoadMorePrompt();
        afterLayout(menu);
      }
      bindLoadMoreClick();
    }
    return result;
  });
  bindLoadMoreClick();
  if (enabled() && isThemeTab()) callMethod(menu, 'loadBase');
  return () => {
    restoreThemeItems();
    callMethod(scrollPanel, 'destroy', true);
    scrollPanel = null;
    drawContent = null;
    for (const background of boundPrompts) {
      callMethod(background, 'off', 'click', menu, menu.loadMore);
      callMethod(background, 'on', 'click', menu, nativeLoadMore);
    }
    boundPrompts.clear();
  };
}
