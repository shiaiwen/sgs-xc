/**
 * 皮肤收藏 Tab：在游戏皮肤相关界面扩展收藏列表交互。
 */

import type { LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import {
  FAVORITE_DELETE_FILL,
  FAVORITE_DELETE_FONT_SIZE,
  FAVORITE_DELETE_MARGIN,
  FAVORITE_DELETE_TEXT_COLOR,
  FAVORITE_DELETE_Z_ORDER,
  SKIN_FAVORITES_DELETE_SIZE,
  SKIN_FAVORITES_GRID_COLUMNS,
  SKIN_FAVORITES_ITEM_BOX_HEIGHT,
  SKIN_FAVORITES_ITEM_HEIGHT,
  SKIN_FAVORITES_ITEM_NAME_HEIGHT,
  SKIN_FAVORITES_ITEM_NAME_TOP,
  SKIN_FAVORITES_ITEM_WIDTH,
  fitSkinFavoriteName,
  skinFavoritesGridPosition
} from '../../const/skin-favorites-grid.ts';
import {
  UPLOADED_BACKGROUND_FILE_ACCEPT,
  UPLOADED_PREVIEW_RETRY_INTERVAL_MS,
  UPLOAD_TILE_BORDER,
  UPLOAD_TILE_FILL,
  UPLOAD_TILE_LABEL,
  UPLOAD_TILE_LABEL_FONT_SIZE,
  UPLOAD_TILE_PLUS_FONT_SIZE,
  UPLOAD_TILE_TEXT_COLOR
} from '../../const/uploaded-background.ts';
import {
  WALLPAPER_BACKGROUND_TAB_LAYOUT_KEY,
  WALLPAPER_FAVORITES_TAB_DEFAULT_HEIGHT,
  WALLPAPER_TAB_TEXTURE_SHADOW_WIDTH
} from '../../const/wallpaper-favorites-tab-layout.ts';
import {
  WALLPAPER_LIVE_PANEL_KEY,
  WALLPAPER_MENU_TAB_SKIN,
  isWallpaperMenuLiveTabValue,
  rememberWallpaperItemVisible,
  restoreWallpaperItemVisible
} from '../../const/wallpaper-menu.ts';
import type { MethodPatcher, PatchableFunction } from '../../runtime/method-patch.ts';
import type { BackgroundFavorite, BackgroundResource, SkinBackgroundStore } from './skin-background-store.ts';
import { raiseWallpaperSelectedMark } from './wallpaper-selection-marks.ts';
import { ensureWallPaperMainTabsVisible } from './wallpaper-theme-tag-tabs.ts';
import {
  patchFavoriteBgLoadImageForDataUrl,
  peekFavoriteListThumbDataUrl,
  resolveFavoriteListThumbDataUrl,
} from './favorite-list-thumb.ts';
import { uniformCoverScale } from './background-fit.ts';
import {
  asRecord,
  callMethod,
  resolveWallPaperTabGroup,
  skinTrace,
  wallPaperTabButtons,
  type UnknownRecord
} from './skin-runtime.ts';

const TAB_VALUE = 'xcSkinBackgroundFavorites';
const TAB_MARKER = '__xcSkinBackgroundFavoritesTab';
const TAB_FLEX_LOOP_KEY = '__xcTabFlexLoop';
const TAB_KEEP_KEY = '__xcFavoritesTabButton';
const TAB_DETACHED_KEY = '__xcFavoritesTabDetached';
const TAB_NATIVE_WIDTH_KEY = '__xcTabNativeWidth';
const DELETE_BUTTON_KEY = '__xcFavoriteDeleteButton';
const PREVIEW_WIDTH = 95;
const PREVIEW_HEIGHT = 40;

export interface FavoritesTabOptions {
  globalObject: LayaRuntimeWindow;
  store: SkinBackgroundStore;
  patcher: MethodPatcher;
  enabled(): boolean;
  /** 点击收藏项时设为背景。 */
  applyFavorite(resource: BackgroundResource): Promise<boolean>;
  /** 收藏项是否为当前背景。 */
  isCurrent(favorite: BackgroundFavorite): boolean;
  /** 是不是上传的图片或视频。上传项可以删除。 */
  isUploaded(favorite: BackgroundFavorite): boolean;
  /** 上传项的预览图地址，读不出来时为空。 */
  uploadPreview(favorite: BackgroundFavorite): Promise<string>;
  /** 存下上传的文件，加进列表并设为背景。 */
  upload(file: File): Promise<boolean>;
  /** 从列表删掉一项，上传项连服务器文件一起删。 */
  removeFavorite(favorite: BackgroundFavorite): Promise<void>;
}

export interface FavoritesTab {
  attach(menu: UnknownRecord): void;
  detach(menu: UnknownRecord): void;
  /** 当前背景变化后刷新选中态。 */
  refreshSelection(): void;
  /** 收藏列表在别处改过时，按存的列表重画再刷新选中态。 */
  refreshList(): void;
  dispose(): void;
}

interface MenuState {
  panel?: UnknownRecord;
  items: UnknownRecord[];
  renderedFavorites?: BackgroundFavorite[];
  renderedPanel?: UnknownRecord;
  empty?: UnknownRecord;
  uploadTile?: UnknownRecord;
  loadMoreVisibility?: { text: unknown; background: unknown };
  /** 显示小抄列表时被藏起来的动态皮肤列表，回到动态皮肤页时还回去。 */
  hiddenLivePanel?: UnknownRecord;
  /** 小抄列表盖住官方列表前，静态皮肤面板是否本来就显示着。 */
  nativePanelWasVisible?: boolean;
  noSkinWasVisible?: boolean;
  /** 主题格子已被小抄列表藏起，收起小抄页时要按藏之前的显隐还回去。 */
  officialListsHidden?: boolean;
  tabEvent?: string;
  tabBound?: boolean;
}

/** 背景面板中的「小抄背景」页签。 */
export function createFavoritesTab(options: FavoritesTabOptions): FavoritesTab {
  const { globalObject, store, patcher } = options;
  const states = new WeakMap<object, MenuState>();
  const menus = new Set<UnknownRecord>();
  const previewTextures = new WeakMap<object, UnknownRecord>();
  const nativeTabClick = new WeakMap<object, PatchableFunction>();
  let itemConstructor: (new () => UnknownRecord) | null = null;
  let panelConstructor: (new () => UnknownRecord) | null = null;

  const laya = () => asRecord(globalObject.Laya);
  const layaEvent = () => asRecord(laya()?.Event);

  // 打开面板之前就把收藏图缩好。用户点进小抄背景时直接用缓存，不用对着空格子等下载。
  for (const favorite of store.favorites()) {
    const sourceUrl = favorite.previewUrl || favorite.resource.url;
    if (!sourceUrl || options.isUploaded(favorite)) continue;
    void resolveFavoriteListThumbDataUrl(sourceUrl).catch(() => {});
  }

  function stateOf(menu: UnknownRecord): MenuState {
    let state = states.get(menu);
    if (!state) {
      state = { items: [] };
      states.set(menu, state);
    }
    return state;
  }

  function isSelected(menu: UnknownRecord): boolean {
    const group = resolveWallPaperTabGroup(menu);
    return group?.SelectedValue === TAB_VALUE;
  }

  function mutableTabButtons(group: UnknownRecord): UnknownRecord[] | null {
    if (Array.isArray(group.BtnList)) return group.BtnList as UnknownRecord[];
    const normalized = wallPaperTabButtons(group);
    if (!normalized.length) return null;
    group.BtnList = normalized;
    return normalized;
  }

  function favoritesTabIndex(group: UnknownRecord): number {
    const buttons = mutableTabButtons(group);
    if (!buttons) return -1;
    return buttons.findIndex((button) => button.value === TAB_VALUE || button[TAB_MARKER]);
  }

  function isCurrentFromFavorites(): boolean {
    return store.favorites().some((favorite) => options.isCurrent(favorite));
  }

  /** 选中「小抄背景」页签并展示收藏列表面板。 */
  function activateFavoritesTab(menu: UnknownRecord): void {
    if (!options.enabled()) return;
    bindTabSwitch(menu);
    if (!ensureTab(menu)) return;
    const group = resolveWallPaperTabGroup(menu);
    callMethod(group, 'LayoutBtn');
    const index = group ? favoritesTabIndex(group) : -1;
    if (index >= 0) callMethod(group, 'SelectTab', index);
    const prototype = Object.getPrototypeOf(menu) as UnknownRecord | null;
    const onTabClick = prototype?.onTabClick;
    if (typeof onTabClick === 'function') {
      callMethod(menu, 'onTabClick', TAB_VALUE);
      return;
    }
    showPanel(menu, true);
  }

  function rememberConstructors(menu: UnknownRecord): void {
    const skinItems = Array.isArray(menu.wallPaperSkinItems) ? menu.wallPaperSkinItems as unknown[] : [];
    const item = skinItems.map(asRecord).find((entry) => typeof entry?.constructor === 'function');
    if (item) itemConstructor = item.constructor as new () => UnknownRecord;
    const panel = asRecord(menu.panel);
    if (typeof panel?.constructor === 'function') panelConstructor = panel.constructor as new () => UnknownRecord;
  }

  // ---------- 列表项 ----------

  function clearItems(menu: UnknownRecord): void {
    const state = stateOf(menu);
    state.renderedFavorites = undefined;
    state.renderedPanel = undefined;
    state.items.splice(0).forEach((item) => callMethod(item, 'destroy', true));
    callMethod(state.empty, 'destroy', true);
    state.empty = undefined;
    callMethod(state.uploadTile, 'destroy', true);
    state.uploadTile = undefined;
  }

  function ensurePanel(menu: UnknownRecord): UnknownRecord | null {
    const state = stateOf(menu);
    if (state.panel && state.panel !== menu.panel && !state.panel.destroyed) {
      // 游戏移除面板但未销毁时，缓存仍有效，重新挂回菜单后才能显示。
      if (asRecord(state.panel.parent) !== menu) callMethod(menu, 'addChild', state.panel);
      return state.panel;
    }
    const nativePanel = asRecord(menu.panel);
    if (typeof nativePanel?.constructor === 'function') panelConstructor = nativePanel.constructor as new () => UnknownRecord;
    const PanelClass = panelConstructor;
    if (!PanelClass) return null;
    let panel: UnknownRecord;
    try {
      panel = new PanelClass();
    } catch {
      return null;
    }
    panel.name = 'WallSkinPanel';
    callMethod(panel, 'size',
      Number(nativePanel?.width) || 311,
      Number(nativePanel?.height) || Math.max(200, Number(menu.panelHeight) - 20 || 400));
    callMethod(panel, 'pos', Number(nativePanel?.x) || 0, Number(nativePanel?.y) || 10);
    panel.visible = false;
    panel.mouseEnabled = true;
    const tabIndex = Number(callMethod(menu, 'getChildIndex', menu.tabGroup));
    if (Number.isInteger(tabIndex) && tabIndex >= 0 && typeof menu.addChildAt === 'function') callMethod(menu, 'addChildAt', panel, tabIndex);
    else callMethod(menu, 'addChild', panel);
    state.panel = panel;
    return panel;
  }

  function previewUrl(favorite: BackgroundFavorite): string {
    if (options.isUploaded(favorite)) return '';
    return favorite.previewUrl || favorite.resource.url;
  }

  /** 列表格子的 Laya 预览：缩略 data URL + 加载补丁，避免大图地址或 CORS 导致图标空白。 */
  function favoriteThumbLayaLike(): {
    loader?: { load?: (...args: unknown[]) => unknown };
    Handler?: { create?: (caller: unknown, method: (...args: unknown[]) => unknown) => unknown };
    Loader?: { IMAGE?: unknown };
  } | null {
    const runtime = laya();
    if (!runtime) return null;
    return {
      loader: asRecord(runtime.loader) as { load?: (...args: unknown[]) => unknown } | undefined,
      Handler: runtime.Handler as { create?: (caller: unknown, method: (...args: unknown[]) => unknown) => unknown } | undefined,
      Loader: asRecord(runtime.Loader) as { IMAGE?: unknown } | undefined,
    };
  }

  function applyFavoritePreviewThumb(item: UnknownRecord, favorite: BackgroundFavorite): void {
    const sourceUrl = previewUrl(favorite);
    if (!sourceUrl) return;
    const applyDataUrl = (dataUrl: string) => {
      if (!dataUrl || item.destroyed === true) return;
      const data = asRecord(item.data);
      if (!data) return;
      data.IconURL = dataUrl;
      // 图往往比格子第一次绘制更晚到。节点已经在了就直接贴；还没有就先画一次把节点建出来。
      if (!asRecord(item.bg) && typeof item.Draw === 'function') callMethod(item, 'Draw');
      callMethod(item, 'updateUI');
    };

    const cached = peekFavoriteListThumbDataUrl(sourceUrl);
    if (cached) {
      applyDataUrl(cached);
      return;
    }
    void resolveFavoriteListThumbDataUrl(sourceUrl)
      .then(applyDataUrl)
      .catch((error) => {
        // 原图地址交给游戏也会因跨域或体积卡住，失败就留名字，不要再塞整张大图。
        skinTrace('favorite-thumb-failed', { url: sourceUrl, error: String(error) });
      });
  }

  function textureAlive(texture: unknown): boolean {
    const bitmap = asRecord(asRecord(texture)?.bitmap);
    return Boolean(bitmap) && bitmap!.destroyed !== true && bitmap!._destroyed !== true && bitmap!.released !== true;
  }

  function lockPreviewBitmap(texture: UnknownRecord | null | undefined): void {
    const bitmap = asRecord(texture?.bitmap);
    if (bitmap) bitmap.lock = true;
  }

  function unlockPreviewBitmap(texture: UnknownRecord | null | undefined): void {
    const bitmap = asRecord(texture?.bitmap);
    if (bitmap) bitmap.lock = false;
  }

  function releasePreview(item: UnknownRecord, background = asRecord(item.bg)): void {
    const tracked = background ? previewTextures.get(background) : undefined;
    if (!background || !tracked) return;
    previewTextures.delete(background);
    // 裁切图和原图共用同一张位图。只解锁，不能销毁，否则游戏里的原图也会没。
    unlockPreviewBitmap(tracked);
    const cropped = asRecord(background.__xcPreviewCrop);
    if (cropped && cropped !== tracked) cropped.bitmap = null;
    delete background.__xcPreviewCrop;
    delete background.__xcPreviewSource;
  }

  /** 记下格子左上角。游戏随后会把图按原比例挪到中间，不能把挪过的位置当成格子原点。 */
  function rememberPreviewSlot(background: UnknownRecord): void {
    if (background.__xcPreviewSlotX !== undefined) return;
    background.__xcPreviewSlotX = Number(background.x) || 0;
    background.__xcPreviewSlotY = Number(background.y) || 0;
  }

  /**
   * 从原图中心裁出和格子同比例的一块。
   * 不能先缩放再套裁剪框，两步叠在一起会把比例拉坏。
   */
  function cropCoverTexture(source: UnknownRecord, textureWidth: number, textureHeight: number): UnknownRecord | null {
    const scale = uniformCoverScale(PREVIEW_WIDTH, PREVIEW_HEIGHT, textureWidth, textureHeight);
    let cropWidth = Math.max(1, Math.round(PREVIEW_WIDTH / scale));
    let cropHeight = Math.max(1, Math.round(PREVIEW_HEIGHT / scale));
    if (cropWidth > textureWidth) cropWidth = Math.round(textureWidth);
    if (cropHeight > textureHeight) cropHeight = Math.round(textureHeight);
    let cropX = Math.max(0, Math.round((textureWidth - cropWidth) / 2));
    let cropY = Math.max(0, Math.round((textureHeight - cropHeight) / 2));
    if (cropX + cropWidth > textureWidth) cropX = Math.round(textureWidth) - cropWidth;
    if (cropY + cropHeight > textureHeight) cropY = Math.round(textureHeight) - cropHeight;
    const Texture = laya()?.Texture as { createFromTexture?: (...args: unknown[]) => UnknownRecord } | undefined;
    const cropped = asRecord(Texture?.createFromTexture?.(source, cropX, cropY, cropWidth, cropHeight));
    if (!cropped) return null;
    // 裁切结果和格子同比例。清掉原图留白，铺进格子时才不会再被拉变形。
    cropped.offsetX = 0;
    cropped.offsetY = 0;
    cropped.sourceWidth = cropWidth;
    cropped.sourceHeight = cropHeight;
    cropped.width = cropWidth;
    cropped.height = cropHeight;
    return cropped;
  }

  /**
   * 铺满 95×40，多出来的边裁掉，原图不拉变形。
   * 人像切左右，横图切上下，中间一块留得最全。
   * 贴图加载完游戏会把缩放改回原比例，所以裁好的图要按格子大小再写回去。
   */
  function fitPreview(item: UnknownRecord): boolean {
    const background = asRecord(item.bg);
    if (!background) return false;
    const displayed = asRecord(background.texture);
    const source = displayed && displayed !== background.__xcPreviewCrop
      ? displayed
      : asRecord(background.__xcPreviewSource);
    if (!source || (background.skin && source.url && source.url !== background.skin)) return false;
    if (!textureAlive(source)) return reloadPreview(item);
    const textureWidth = Number(source.width) || Number(source.sourceWidth);
    const textureHeight = Number(source.height) || Number(source.sourceHeight);
    if (!(textureWidth > 0 && textureHeight > 0)) return false;
    rememberPreviewSlot(background);
    background.x = Number(background.__xcPreviewSlotX) || 0;
    background.y = Number(background.__xcPreviewSlotY) || 0;
    background.scrollRect = null;
    background.scaleX = 1;
    background.scaleY = 1;
    if (background.__xcPreviewSource !== source || background.texture !== background.__xcPreviewCrop) {
      const cropped = cropCoverTexture(source, textureWidth, textureHeight);
      if (!cropped) return false;
      const previous = asRecord(background.__xcPreviewCrop);
      if (previous && previous !== source) previous.bitmap = null;
      background.__xcPreviewSource = source;
      background.__xcPreviewCrop = cropped;
      background.texture = cropped;
    }
    background.width = PREVIEW_WIDTH;
    background.height = PREVIEW_HEIGHT;
    if (source !== previewTextures.get(background)) {
      lockPreviewBitmap(source);
      previewTextures.set(background, source);
    }
    return true;
  }

  /** 游戏在加载回调里改完尺寸后再铺一次，避免这一拍又变回原比例。 */
  function hookPreviewLoadComplete(item: UnknownRecord, background: UnknownRecord): void {
    if (background.__xcFavoriteFitHooked === true) return;
    const native = background.loadComplete;
    if (typeof native !== 'function') return;
    background.loadComplete = function (this: UnknownRecord, ...args: unknown[]) {
      const result = (native as PatchableFunction).apply(this, args);
      fitPreview(item);
      return result;
    };
    background.__xcFavoriteFitHooked = true;
  }

  /** 同一轮里游戏还可能稍后再改缩放，下一拍再铺一次。 */
  function scheduleFitPreview(item: UnknownRecord): void {
    const token = (Number(item.__xcPreviewFitToken) || 0) + 1;
    item.__xcPreviewFitToken = token;
    options.globalObject.setTimeout(() => {
      if (item.__xcPreviewFitToken !== token || item.destroyed === true) return;
      fitPreview(item);
    }, 0);
  }

  function armPreview(item: UnknownRecord): void {
    const background = asRecord(item.bg);
    const complete = layaEvent()?.COMPLETE;
    if (!background || !complete) return;
    callMethod(background, 'off', complete, item, onPreviewLoaded);
    callMethod(background, 'once', complete, item, onPreviewLoaded);
  }

  function onPreviewLoaded(this: UnknownRecord): void {
    fitPreview(this);
  }

  /** 纹理被回收后重新加载。 */
  function reloadPreview(item: UnknownRecord): boolean {
    const background = asRecord(item.bg);
    const skin = String(background?.skin || '');
    if (!background || !skin) return false;
    try {
      callMethod(asRecord(laya()?.loader), 'clearRes', skin, true);
    } catch {
      // 清缓存失败时仍尝试重新赋值。
    }
    background.skin = '';
    background.skin = skin;
    armPreview(item);
    return true;
  }

  function createItem(menu: UnknownRecord, favorite: BackgroundFavorite, index: number, panel: UnknownRecord): UnknownRecord | null {
    const ItemClass = itemConstructor;
    if (!ItemClass) return null;
    let item: UnknownRecord;
    try {
      item = new ItemClass();
    } catch {
      return null;
    }
    const clickEvent = layaEvent()?.CLICK;
    const selectButton = asRecord(item.selectedBtn);
    if (selectButton && typeof item.onSelectedClicked === 'function') {
      callMethod(selectButton, 'off', clickEvent, item, item.onSelectedClicked);
    }
    const choose = async (event?: unknown) => {
      callMethod(event, 'stopPropagation');
      if (!options.enabled()) return false;
      const applied = await options.applyFavorite(favorite.resource);
      if (applied) refreshSelection();
      return applied;
    };
    item.onSelectedClicked = choose;
    item.useWall = choose;
    item.UpdateSelectedUI = function (this: UnknownRecord) {
      const selected = asRecord(this.selectedImg);
      if (selected) selected.visible = options.isCurrent(favorite);
      syncDeleteButton(this, favorite);
      const background = asRecord(this.bg);
      if (background) background.visible = true;
      const texture = background?.texture;
      if (options.isUploaded(favorite)) {
        const current = asRecord(texture);
        if (!current || !textureAlive(current)) requestUploadedPreview(this, favorite);
      } else if (background && texture && texture === previewTextures.get(background) && !textureAlive(texture)) {
        reloadPreview(this);
      }
    };
    const nativeUpdate = item.updateUI;
    if (typeof nativeUpdate === 'function') {
      item.updateUI = function (this: UnknownRecord, ...args: unknown[]) {
        const background = asRecord(this.bg);
        // 节点还没建出来时不能调原生更新，空节点会把后面的格子整批打断。
        // 绘制标记后来会被清掉，但图片节点还在，这时仍然要贴图，不能因为没在绘制就丢掉。
        if (this.destroyed === true || !this.data || !background) {
          this.__xcFavoriteUiPending = true;
          return;
        }
        this.__xcFavoriteUiPending = false;
        rememberPreviewSlot(background);
        patchFavoriteBgLoadImageForDataUrl(background, favoriteThumbLayaLike());
        hookPreviewLoadComplete(this, background);
        // 先清掉游戏原来的裁剪。铺满后的中心裁剪在这次更新结束时再写上。
        background.scrollRect = null;
        let result: unknown;
        try {
          result = (nativeUpdate as PatchableFunction).apply(this, args);
        } catch (error) {
          // 单格贴图失败不能中断整张列表，下一轮绘制还会再试。
          this.__xcFavoriteUiPending = true;
          skinTrace('favorite-thumb-failed', { error: String(error) });
          return;
        }
        // 原生更新会把自己的加载回调注册在后面，所以要等它注册完再听，才能后执行。
        armPreview(this);
        background.visible = true;
        fitPreview(this);
        scheduleFitPreview(this);
        raiseDeleteButton(this);
        return result;
      };
    }
    const nativeDraw = item.Draw;
    if (typeof nativeDraw === 'function' && typeof item.updateUI === 'function') {
      let drawing = false;
      let flushing = false;
      item.Draw = function (this: UnknownRecord, ...args: unknown[]) {
        if (drawing) return (nativeDraw as PatchableFunction).apply(this, args);
        drawing = true;
        try {
          return (nativeDraw as PatchableFunction).apply(this, args);
        } finally {
          drawing = false;
          // 绘制过程中节点才建好。之前被推迟的贴图在这一拍补上，不用再等下一轮缩略图。
          // 补图时如果游戏又来绘制，不能再进一次，否则会来回调用。
          if (!flushing && this.__xcFavoriteUiPending === true) {
            flushing = true;
            try {
              callMethod(this, 'updateUI');
            } finally {
              flushing = false;
            }
          }
        }
      };
    }
    const nativeDestroy = item.destroy;
    if (typeof nativeDestroy === 'function') {
      item.destroy = function (this: UnknownRecord, ...args: unknown[]) {
        // 先保留 bg 引用；原生 destroy 清空节点后，仍能找到并释放对应的裁切纹理。
        const background = asRecord(this.bg);
        try {
          return (nativeDestroy as PatchableFunction).apply(this, args);
        } finally {
          releasePreview(this, background);
        }
      };
    }
    callMethod(selectButton, 'on', clickEvent, item, choose);
    callMethod(panel, 'addChild', item);
    callMethod(item, 'UpdateData', {
      ID: -(index + 1),
      SkinID: Number(favorite.skinId) || 0,
      Name: options.isUploaded(favorite) ? fitSkinFavoriteName(favorite.name) : favorite.name,
      // 缩略图没准备好时先画文字，异步完成后再补图；不让游戏先加载整张原图。
      IconURL: peekFavoriteListThumbDataUrl(previewUrl(favorite)),
      IsUsual: options.isCurrent(favorite),
      canUsed: true
    });
    if (!options.isUploaded(favorite)) applyFavoritePreviewThumb(item, favorite);
    callMethod(item, 'UpdateSelectedUI');
    const mark = asRecord(item.selectedImg);
    if (mark) {
      mark.visible = options.isCurrent(favorite);
      mark.zOrder = 999;
      raiseWallpaperSelectedMark(item, mark);
    }
    addDeleteButton(item, favorite);
    if (options.isUploaded(favorite)) requestUploadedPreview(item, favorite);
    const { offsetX, offsetY } = skinFavoritesGridPosition(index);
    callMethod(item, 'pos', offsetX, offsetY);
    item.visible = true;
    item.mouseEnabled = true;
    return item;
  }

  // ---------- 上传 ----------

  let filePicker: HTMLInputElement | null = null;
  let uploading = false;

  function pickFile(): void {
    if (uploading || typeof document === 'undefined') return;
    if (!filePicker) {
      filePicker = document.createElement('input');
      filePicker.type = 'file';
      filePicker.accept = UPLOADED_BACKGROUND_FILE_ACCEPT;
      filePicker.style.display = 'none';
      filePicker.addEventListener('change', () => {
        const file = filePicker?.files?.[0];
        if (filePicker) filePicker.value = '';
        if (!file) return;
        uploading = true;
        void options.upload(file).finally(() => {
          uploading = false;
        });
      });
      document.body.appendChild(filePicker);
    }
    filePicker.click();
  }

  function stopEvent(event: unknown): void {
    callMethod(event, 'stopPropagation');
  }

  /** 列表画到哪才建格子内容，没画到的格子先空着，所以给面板用的东西都要有 Draw 和 ClearDraw。 */
  function makeDrawable(sprite: UnknownRecord): void {
    sprite.Drawed = false;
    sprite.Draw = function (this: UnknownRecord) {
      this.Drawed = true;
      this.visible = true;
    };
    sprite.ClearDraw = function (this: UnknownRecord) {
      this.Drawed = false;
      this.visible = false;
    };
  }

  function createLabel(text: string, fontSize: number, color: string, width: number, height: number): UnknownRecord | null {
    const TextClass = laya()?.Text as (new () => UnknownRecord) | undefined;
    if (!TextClass) return null;
    const label = new TextClass();
    Object.assign(label, { text, font: 'SimSun', fontSize, color, align: 'center', valign: 'middle', mouseEnabled: false });
    callMethod(label, 'size', width, height);
    return label;
  }

  /** 列表最后一格：点一下选文件上传。 */
  function createUploadTile(panel: UnknownRecord, index: number): UnknownRecord | null {
    const SpriteClass = laya()?.Sprite as (new () => UnknownRecord) | undefined;
    if (!SpriteClass) return null;
    const tile = new SpriteClass();
    const width = SKIN_FAVORITES_ITEM_WIDTH;
    const boxHeight = SKIN_FAVORITES_ITEM_BOX_HEIGHT;
    callMethod(tile, 'size', width, SKIN_FAVORITES_ITEM_HEIGHT);
    callMethod(asRecord(tile.graphics), 'drawRect', 1, 1, width - 2, boxHeight - 2, UPLOAD_TILE_FILL, UPLOAD_TILE_BORDER, 1);
    const plus = createLabel('+', UPLOAD_TILE_PLUS_FONT_SIZE, UPLOAD_TILE_TEXT_COLOR, width, boxHeight);
    if (plus) callMethod(tile, 'addChild', plus);
    const label = createLabel(UPLOAD_TILE_LABEL, UPLOAD_TILE_LABEL_FONT_SIZE, UPLOAD_TILE_TEXT_COLOR, width, SKIN_FAVORITES_ITEM_NAME_HEIGHT);
    if (label) {
      label.y = SKIN_FAVORITES_ITEM_NAME_TOP;
      callMethod(tile, 'addChild', label);
    }
    makeDrawable(tile);
    tile.mouseEnabled = true;
    tile.buttonMode = true;
    callMethod(tile, 'on', layaEvent()?.CLICK, null, (event: unknown) => {
      stopEvent(event);
      if (options.enabled()) pickFile();
    });
    const { offsetX, offsetY } = skinFavoritesGridPosition(index);
    callMethod(tile, 'pos', offsetX, offsetY);
    callMethod(panel, 'addChild', tile);
    return tile;
  }

  /** 每一项右上角的删除按钮。正在用的那项不显示，要删先换别的背景。 */
  function addDeleteButton(item: UnknownRecord, favorite: BackgroundFavorite): void {
    const SpriteClass = laya()?.Sprite as (new () => UnknownRecord) | undefined;
    if (!SpriteClass) return;
    const button = new SpriteClass();
    const size = SKIN_FAVORITES_DELETE_SIZE;
    const radius = size / 2;
    callMethod(button, 'size', size, size);
    callMethod(asRecord(button.graphics), 'drawCircle', radius, radius, radius, FAVORITE_DELETE_FILL);
    const mark = createLabel('×', FAVORITE_DELETE_FONT_SIZE, FAVORITE_DELETE_TEXT_COLOR, size, size);
    if (mark) callMethod(button, 'addChild', mark);
    const itemWidth = Number(item.width) || SKIN_FAVORITES_ITEM_WIDTH;
    callMethod(button, 'pos', itemWidth - size - FAVORITE_DELETE_MARGIN, FAVORITE_DELETE_MARGIN);
    button.zOrder = FAVORITE_DELETE_Z_ORDER;
    button.mouseEnabled = true;
    button.buttonMode = true;
    let removing = false;
    callMethod(button, 'on', layaEvent()?.CLICK, null, (event: unknown) => {
      stopEvent(event);
      if (removing || options.isCurrent(favorite)) return;
      removing = true;
      void options.removeFavorite(favorite).finally(() => {
        removing = false;
      });
    });
    button.visible = !options.isCurrent(favorite);
    item[DELETE_BUTTON_KEY] = button;
    callMethod(item, 'addChild', button);
  }

  function syncDeleteButton(item: UnknownRecord, favorite: BackgroundFavorite): void {
    const button = asRecord(item[DELETE_BUTTON_KEY]);
    if (button && button.destroyed !== true) button.visible = !options.isCurrent(favorite);
  }

  /** 格子里的内容是画到时才补上的，补完要把删除按钮放回最上面，不然点不到。 */
  function raiseDeleteButton(item: UnknownRecord): void {
    const button = asRecord(item[DELETE_BUTTON_KEY]);
    if (button && button.destroyed !== true) raiseWallpaperSelectedMark(item, button);
  }

  function showUploadPreview(item: UnknownRecord, url: string): void {
    if (!url || item.destroyed === true) return;
    // 上传图片和视频截图都是 blob 地址；原生壁纸格子无法按扩展名识别它们。
    // 和普通收藏一样转成缩略 data URL，由已有的 IMAGE 加载补丁处理。
    void resolveFavoriteListThumbDataUrl(url).then((dataUrl) => {
      if (!dataUrl || item.destroyed === true) return;
      const data = asRecord(item.data);
      if (!data) return;
      data.IconURL = dataUrl;
      callMethod(item, 'updateUI');
    }).catch((error) => {
      skinTrace('upload-preview-failed', { error: String(error) });
      console.warn('[小抄背景] 上传背景预览加载失败:', error);
    });
  }

  /** 更新选中态也会请求预览；合并并发请求，失败后留出重试间隔。 */
  const uploadedPreviewRequests = new WeakMap<object, { pending: boolean; retryAt: number }>();

  function requestUploadedPreview(item: UnknownRecord, favorite: BackgroundFavorite): void {
    if (item.destroyed === true) return;
    const previous = uploadedPreviewRequests.get(item);
    if (previous?.pending || Date.now() < (previous?.retryAt ?? 0)) return;
    const request = { pending: true, retryAt: Date.now() + UPLOADED_PREVIEW_RETRY_INTERVAL_MS };
    uploadedPreviewRequests.set(item, request);
    void options.uploadPreview(favorite)
      .then((url) => showUploadPreview(item, url))
      .catch((error) => skinTrace('upload-preview-failed', { error: String(error) }))
      .finally(() => { request.pending = false; });
  }

  /** 提示文字放在上传格子下面那一行开始的空白里。 */
  function createEmptyHint(panel: UnknownRecord, hasFavorites: boolean): UnknownRecord | null {
    const SpriteClass = laya()?.Sprite as (new () => UnknownRecord) | undefined;
    const TextClass = laya()?.Text as (new () => UnknownRecord) | undefined;
    if (!SpriteClass || !TextClass) return null;
    const hint = new SpriteClass();
    const text = new TextClass();
    const top = skinFavoritesGridPosition(SKIN_FAVORITES_GRID_COLUMNS).offsetY;
    const width = Number(panel.width) || 311;
    const height = Math.max(100, (Number(panel.height) || 400) - top);
    hint.y = top;
    Object.assign(text, {
      text: hasFavorites
        ? '皮肤背景列表尚未就绪'
        : '还没有收藏背景\n在皮肤详情中点击“收藏背景”\n或点上面的格子上传图片、视频',
      font: 'SimSun',
      fontSize: 12,
      color: '#DDCF98',
      align: 'center',
      valign: 'middle',
      leading: 8,
      mouseEnabled: false
    });
    callMethod(text, 'size', width, height);
    callMethod(hint, 'size', width, height);
    hint.mouseEnabled = false;
    makeDrawable(hint);
    callMethod(hint, 'addChild', text);
    callMethod(panel, 'addChild', hint);
    return hint;
  }

  /** 收藏没变时保留格子和滚动位置；变化后再重建并更新可见区。 */
  function renderList(menu: UnknownRecord): boolean {
    rememberConstructors(menu);
    const panel = ensurePanel(menu);
    if (!panel) return false;
    const state = stateOf(menu);
    const favorites = store.favorites();
    if (state.renderedFavorites === favorites && state.renderedPanel === panel
      && state.uploadTile && state.uploadTile.destroyed !== true
      && state.items.length === (favorites.length > 0 && itemConstructor ? favorites.length : 0)
      && state.items.every((item) => item.destroyed !== true)) {
      state.items.forEach((item) => callMethod(item, 'UpdateSelectedUI'));
      return true;
    }
    const scrollBar = asRecord(panel.vScrollBar);
    callMethod(scrollBar, 'stopScroll');
    if (scrollBar) scrollBar.value = 0;
    clearItems(menu);
    const listReady = favorites.length > 0 && Boolean(itemConstructor);
    if (listReady) {
      favorites.forEach((favorite, index) => {
        const item = createItem(menu, favorite, index, panel);
        if (item) state.items.push(item);
      });
    } else {
      state.empty = createEmptyHint(panel, favorites.length > 0) ?? undefined;
    }
    state.uploadTile = createUploadTile(panel, listReady ? favorites.length : 0) ?? undefined;
    state.renderedFavorites = favorites;
    state.renderedPanel = panel;
    callMethod(panel, 'refresh');
    callMethod(panel, 'UpdateDrawContent');
    return true;
  }

  function toggleLoadMore(menu: UnknownRecord, hide: boolean): void {
    const state = stateOf(menu);
    const text = asRecord(menu.loadMoreTxt);
    const background = asRecord(menu.loadMoreBg);
    if (hide) {
      state.loadMoreVisibility ??= { text: text?.visible, background: background?.visible };
      if (text) text.visible = false;
      if (background) background.visible = false;
      return;
    }
    const saved = state.loadMoreVisibility;
    if (!saved) return;
    if (text) text.visible = saved.text;
    if (background) background.visible = saved.background;
    state.loadMoreVisibility = undefined;
  }

  /** 动态皮肤页的列表面板没人收时会盖在小抄列表上，显示小抄列表前先藏起来。 */
  function hideLiveList(menu: UnknownRecord): void {
    const live = asRecord(menu[WALLPAPER_LIVE_PANEL_KEY]);
    if (!live || live.destroyed === true || live.visible !== true) return;
    stateOf(menu).hiddenLivePanel = live;
    live.visible = false;
  }

  /** 回到动态皮肤页时，把被藏起来的列表还给游戏。 */
  function restoreLiveList(menu: UnknownRecord): void {
    const state = stateOf(menu);
    state.hiddenLivePanel = undefined;
    // 不能只恢复旧面板的 visible：游戏清过格子或重建菜单后，旧引用可能已失效。
    // 让原生方法创建/复用当前面板，再通知虚拟列表重画可见范围。
    callMethod(menu, 'onShowLiveitems');
    const live = asRecord(menu[WALLPAPER_LIVE_PANEL_KEY]);
    if (!live || live.destroyed === true) return;
    live.visible = true;
    callMethod(live, 'refresh');
    callMethod(live, 'UpdateDrawContent');
  }

  /** 从页签点击参数里取出被点页签的值，参数可能是值、数组或带 target 的事件。 */
  function clickedTabValue(argument: unknown): unknown {
    const first = Array.isArray(argument) ? argument[0] : argument;
    const event = asRecord(first);
    const button = asRecord(event?.target) ?? asRecord(event?.currentTarget);
    return button && 'value' in button ? button.value : first;
  }

  /**
   * 让游戏按静态皮肤页排一次版：建出皮肤列表面板，面板高度、勾选框和页签位置都跟静态皮肤页一样。
   * 游戏只认自己的三个页签值，选中小抄背景时会按主题页排版，所以排版这一下临时把选中值当成静态皮肤。
   */
  function layoutAsSkinTab(menu: UnknownRecord): void {
    const group = resolveWallPaperTabGroup(menu);
    if (!group || typeof menu.loadMore !== 'function') return;
    const selectedDescriptor = Object.getOwnPropertyDescriptor(group, 'SelectedValue');
    Object.defineProperty(group, 'SelectedValue', { configurable: true, value: WALLPAPER_MENU_TAB_SKIN });
    try {
      callMethod(menu, 'loadMore');
    } finally {
      if (selectedDescriptor) Object.defineProperty(group, 'SelectedValue', selectedDescriptor);
      else delete group.SelectedValue;
    }
  }

  function themeWallpaperItems(menu: UnknownRecord): UnknownRecord[] {
    return (Array.isArray(menu.wallPaperItems) ? menu.wallPaperItems as unknown[] : [])
      .map(asRecord)
      .filter((item): item is UnknownRecord => item !== null);
  }

  /** 小抄列表盖上来之前先记下官方格子和静态皮肤面板的显隐，关掉小抄页才能点回去设背景。 */
  function hideOfficialListsForFavorites(menu: UnknownRecord): void {
    const state = stateOf(menu);
    for (const item of themeWallpaperItems(menu)) {
      rememberWallpaperItemVisible(item);
      item.visible = false;
    }
    const nativePanel = asRecord(menu.panel);
    if (nativePanel && nativePanel !== state.panel) {
      state.nativePanelWasVisible = nativePanel.visible !== false;
      nativePanel.visible = false;
    }
    const noSkin = asRecord(menu.noSkinWallSpr);
    if (noSkin) {
      state.noSkinWasVisible = noSkin.visible !== false;
      noSkin.visible = false;
    }
    state.officialListsHidden = true;
  }

  /** 收起小抄列表时把官方格子还成盖住之前的样子。折叠着的「查看更多」格子继续藏着。 */
  function restoreOfficialListsAfterFavorites(menu: UnknownRecord): void {
    const state = stateOf(menu);
    if (!state.officialListsHidden) return;
    for (const item of themeWallpaperItems(menu)) {
      if (item.destroyed === true) continue;
      restoreWallpaperItemVisible(item);
    }
    const nativePanel = asRecord(menu.panel);
    if (state.nativePanelWasVisible && nativePanel && nativePanel !== state.panel) nativePanel.visible = true;
    state.nativePanelWasVisible = false;
    const noSkin = asRecord(menu.noSkinWallSpr);
    if (state.noSkinWasVisible && noSkin) noSkin.visible = true;
    state.noSkinWasVisible = false;
    // 动态列表先保持藏起。切回动态页时由页签处理或 restoreLiveList 再打开，避免盖住主题格子。
    state.hiddenLivePanel = undefined;
    state.officialListsHidden = false;
  }

  /** 显示或隐藏收藏面板。 */
  function showPanel(menu: UnknownRecord, show: boolean, restoreLoadMore = true): boolean {
    const state = stateOf(menu);
    if (!show) {
      if (restoreLoadMore) toggleLoadMore(menu, false);
      if (state.panel && state.panel !== menu.panel) state.panel.visible = false;
      restoreOfficialListsAfterFavorites(menu);
      return true;
    }
    hideLiveList(menu);
    toggleLoadMore(menu, true);
    layoutAsSkinTab(menu);
    hideOfficialListsForFavorites(menu);
    rememberConstructors(menu);
    const panel = ensurePanel(menu);
    if (!panel) return false;
    panel.visible = true;
    return renderList(menu);
  }

  // ---------- 页签 ----------

  /** 复制第一个原生页签按钮的样式，建立「小抄背景」页签。 */
  function ensureTab(menu: UnknownRecord): UnknownRecord | null {
    const group = resolveWallPaperTabGroup(menu);
    if (!group) return null;
    const buttons = mutableTabButtons(group);
    if (!buttons?.length) return null;
    const existing = buttons.find((button) => button.value === TAB_VALUE || button[TAB_MARKER]);
    if (existing && existing.destroyed !== true && existing._destroyed !== true) {
      placeFavoritesTabLast(menu, group, buttons, existing);
      return existing;
    }
    if (existing) {
      const staleIndex = buttons.indexOf(existing);
      if (staleIndex >= 0) buttons.splice(staleIndex, 1);
    }
    const template = buttons[0];
    let tab: UnknownRecord | null = null;
    try {
      tab = typeof template?.constructor === 'function' ? new (template.constructor as new () => UnknownRecord)() : null;
    } catch {
      tab = null;
    }
    if (!tab) tab = asRecord(callMethod(template, 'clone'));
    if (!tab) return null;
    const skins = Array.isArray(template?.skins) ? Array.from(template!.skins as unknown[]) : [];
    if (skins.some(Boolean) && typeof tab.InitSkin === 'function') callMethod(tab, 'InitSkin', ...skins);
    else callMethod(tab, 'init');
    if (template) {
      callMethod(tab, 'size', Number(template.width) || Number(tab.width) || 0, Number(template.height) || Number(tab.height) || 0);
      const field = asRecord(template.textField);
      if (field?.font) tab.labelFont = field.font;
      if (Number(field?.fontSize) > 0) tab.labelSize = Number(field!.fontSize);
      if (typeof field?.bold === 'boolean') tab.labelBold = field.bold;
      if (Number(field?.stroke) > 0) tab.labelStroke = Number(field!.stroke);
      if (Array.isArray(template._labelColors)) tab.labelColors = (template._labelColors as unknown[]).join(',');
      if (Array.isArray(template._strokeColors)) tab.strokeColors = (template._strokeColors as unknown[]).join(',');
      if (Array.isArray(template._labelPadding)) tab.labelPadding = (template._labelPadding as unknown[]).join(',');
      if (template._soundRes) tab.soundRes = template._soundRes;
    }
    Object.assign(tab, {
      label: '小抄背景',
      value: TAB_VALUE,
      name: 'ChangeBgSkinBtn',
      [TAB_MARKER]: true,
      visible: true,
      enabled: true,
      mouseEnabled: true
    });
    group[TAB_KEEP_KEY] = tab;
    if (typeof tab.AfterInitUiByGroup === 'function') {
      callMethod(tab, 'AfterInitUiByGroup', { label: tab.label, value: tab.value });
    }
    placeFavoritesTabLast(menu, group, buttons, tab);
    tab.visible = true;
    return tab;
  }

  function restoreNativeTabWidths(menu: UnknownRecord, group: UnknownRecord, buttons: UnknownRecord[]): void {
    const rowWidth = nativeTabRowWidth(menu, group, buttons);
    const nativeButtons = buttons.filter((button) => !isFavoritesTabButton(button));
    shareTabRow(group, nativeButtons, rowWidth);
    bindEqualTabLayout(menu, group, buttons, rowWidth);
    ensureTabFlexLoop(menu, group, buttons, rowWidth);
  }

  function isFavoritesTabButton(button: UnknownRecord): boolean {
    return button.value === TAB_VALUE || button[TAB_MARKER] === true;
  }

  /** 页签这一行占满整个面板宽度。读不到面板宽时退回页签组和按钮占的宽。 */
  function nativeTabRowWidth(menu: UnknownRecord, group: UnknownRecord, buttons: UnknownRecord[]): number {
    const saved = asRecord(group[WALLPAPER_BACKGROUND_TAB_LAYOUT_KEY]);
    const savedWidth = Number(saved?.rowWidth) || 0;
    if (savedWidth > 0) return savedWidth;
    const menuWidth = Number(menu.width) || 0;
    if (menuWidth > 0) {
      group[WALLPAPER_BACKGROUND_TAB_LAYOUT_KEY] = { rowWidth: menuWidth, fromMenu: true };
      return menuWidth;
    }
    const groupWidth = Number(group.width) || Number(group.displayWidth) || 0;
    let right = 0;
    for (const button of buttons) {
      if (isFavoritesTabButton(button)) continue;
      const left = Number(button.x) || 0;
      const width = Number(button.width) || Number(button.displayWidth) || Number(button._width) || 0;
      right = Math.max(right, left + width);
    }
    const rowWidth = Math.max(groupWidth, right);
    if (rowWidth > 0) group[WALLPAPER_BACKGROUND_TAB_LAYOUT_KEY] = { rowWidth };
    return rowWidth;
  }

  function keptFavoritesTab(group: UnknownRecord): UnknownRecord | null {
    const kept = asRecord(group[TAB_KEEP_KEY]);
    if (!kept || kept.destroyed === true || kept._destroyed === true) return null;
    return kept;
  }

  /** 游戏排版会把多出来的页签拿掉，这里再放回列表末尾。 */
  /** 卸载后即使开关还开着也不再补回小抄页签，等下次挂载。 */
  function wantsFavoritesTab(group: UnknownRecord): boolean {
    return options.enabled() && group[TAB_DETACHED_KEY] !== true;
  }

  function holdFavoritesTab(group: UnknownRecord, buttons: UnknownRecord[]): void {
    if (!wantsFavoritesTab(group)) {
      for (let index = buttons.length - 1; index >= 0; index -= 1) {
        if (isFavoritesTabButton(buttons[index]!)) buttons.splice(index, 1);
      }
      return;
    }
    const tab = keptFavoritesTab(group);
    if (!tab) return;
    const currentIndex = buttons.indexOf(tab);
    if (currentIndex >= 0 && currentIndex !== buttons.length - 1) buttons.splice(currentIndex, 1);
    if (!buttons.includes(tab)) buttons.push(tab);
    const parent = asRecord(tab.parent) ?? asRecord(tab._parent);
    if (parent !== group) callMethod(group, 'addChild', tab);
    if (tab.visible !== true) tab.visible = true;
    if (tab.label !== '小抄背景') tab.label = '小抄背景';
  }

  function ensureTabFlexLoop(menu: UnknownRecord, group: UnknownRecord, buttons: UnknownRecord[], rowWidth: number): void {
    if (group[TAB_FLEX_LOOP_KEY] === true || rowWidth <= 0) return;
    group[TAB_FLEX_LOOP_KEY] = true;
    const timer = asRecord(laya()?.timer);
    const tick = () => {
      if (group.destroyed === true) {
        callMethod(timer, 'clear', group, tick);
        group[TAB_FLEX_LOOP_KEY] = false;
        return;
      }
      if (wantsFavoritesTab(group) && !keptFavoritesTab(group)) ensureTab(menu);
      else holdFavoritesTab(group, buttons);
      shareTabRow(group, buttons, rowWidth);
    };
    if (typeof timer?.frameLoop === 'function') callMethod(timer, 'frameLoop', 1, group, tick);
    else tick();
  }

  /** 按钮底图按原尺寸画死，改宽度不会拉伸，第一次排版前记下原宽。 */
  function nativeButtonWidth(button: UnknownRecord): number {
    const stored = Number(button[TAB_NATIVE_WIDTH_KEY]) || 0;
    if (stored > 0) return stored;
    const width = Number(button.width) || Number(button.displayWidth) || 0;
    if (width > 0) button[TAB_NATIVE_WIDTH_KEY] = width;
    return width;
  }

  function setIfChanged(record: UnknownRecord, key: string, value: number): void {
    if (Number(record[key]) !== value) record[key] = value;
  }

  /**
   * 按钮保持原宽，横向缩放让底图的实心部分正好盖满格子，两侧阴影压到相邻页签下面。
   * 文字反向缩放，字形不变形。
   */
  function stretchTabButton(button: UnknownRecord, slotX: number, width: number, height: number): void {
    if ('anchorX' in button) setIfChanged(button, 'anchorX', 0);
    if ('pivotX' in button) setIfChanged(button, 'pivotX', 0);
    const offsetY = Number(button.y) || 0;
    const nativeWidth = nativeButtonWidth(button);
    const solidWidth = nativeWidth - WALLPAPER_TAB_TEXTURE_SHADOW_WIDTH * 2;
    if (solidWidth > 0) {
      if (Number(button.width) !== nativeWidth) callMethod(button, 'size', nativeWidth, height);
      const scale = width / solidWidth;
      setIfChanged(button, 'scaleX', scale);
      setIfChanged(button, 'x', slotX - WALLPAPER_TAB_TEXTURE_SHADOW_WIDTH * scale);
      setIfChanged(button, 'y', offsetY);
      const label = asRecord(button.textField);
      if (label) {
        setIfChanged(label, 'x', 0);
        setIfChanged(label, 'scaleX', 1 / scale);
        setIfChanged(label, 'width', nativeWidth * scale);
      }
      return;
    }
    button.x = slotX;
    button.width = width;
    button.height = height;
    callMethod(button, 'size', width, height);
    for (const key of ['bg', 'back', 'background', 'skinSp', 'image'] as const) {
      const record = asRecord(button[key]);
      if (!record) continue;
      record.x = 0;
      record.width = width;
      record.height = height;
      callMethod(record, 'size', width, height);
    }
    const children = Array.isArray(button._children) ? button._children : [];
    for (const child of children) {
      const record = asRecord(child);
      if (!record || record.text != null || record.textField != null) continue;
      record.x = 0;
      record.width = width;
      record.height = height;
      callMethod(record, 'size', width, height);
    }
  }

  function clearTabGap(group: UnknownRecord): void {
    for (const key of ['space', 'spaceX', '_space', 'itemSpace', 'gap'] as const) {
      if (key in group) setIfChanged(group, key, 0);
    }
  }

  /** 当前还在的页签均分整行，首尾相接，加起来正好是这一行。 */
  function shareTabRow(group: UnknownRecord, buttons: UnknownRecord[], rowWidth: number): void {
    const live = buttons.filter((button) => button.destroyed !== true && button._destroyed !== true);
    if (rowWidth <= 0 || live.length === 0) return;
    clearTabGap(group);
    const eachWidth = Math.floor(rowWidth / live.length);
    if (eachWidth <= 0) return;
    let offsetX = 0;
    live.forEach((button, index) => {
      const width = index === live.length - 1 ? rowWidth - offsetX : eachWidth;
      const height = Number(button.height) || WALLPAPER_FAVORITES_TAB_DEFAULT_HEIGHT;
      stretchTabButton(button, offsetX, width, height);
      if (button.visible !== true) button.visible = true;
      offsetX += width;
    });
    if ('btnWidth' in group) setIfChanged(group, 'btnWidth', eachWidth);
    setIfChanged(group, 'width', rowWidth);
    if (asRecord(group[WALLPAPER_BACKGROUND_TAB_LAYOUT_KEY])?.fromMenu === true) setIfChanged(group, 'x', 0);
  }

  /** 游戏自己排完页签后，再把四个页签拉回同一行均分。 */
  function bindEqualTabLayout(menu: UnknownRecord, group: UnknownRecord, buttons: UnknownRecord[], rowWidth: number): void {
    let resettingTabs = false;
    for (const methodName of ['layout', 'LayoutBtn'] as const) {
      if (typeof group[methodName] !== 'function' || patcher.isWrapped(group, methodName)) continue;
      patcher.wrap(group, methodName, (original) => function (this: UnknownRecord, ...args: unknown[]) {
        if (resettingTabs) return original.apply(this, args);
        const live = buttons.filter((button) => button.destroyed !== true && button._destroyed !== true);
        clearTabGap(this);
        if (rowWidth > 0 && live.length > 0 && 'btnWidth' in this) {
          this.btnWidth = Math.floor(rowWidth / live.length);
        }
        const result = original.apply(this, args);
        if (this !== group) return result;
        if (wantsFavoritesTab(group) && !keptFavoritesTab(group)) ensureTab(menu);
        else holdFavoritesTab(group, buttons);
        shareTabRow(group, buttons, rowWidth);
        // 小抄页摘掉之后，游戏这次排版会把剩下三页挤出面板，排完按原位置收回来。
        if (!wantsFavoritesTab(group) && typeof menu.onResetTabPos === 'function') {
          resettingTabs = true;
          try {
            callMethod(menu, 'onResetTabPos');
          } finally {
            resettingTabs = false;
          }
        }
        return result;
      });
    }
  }

  /** 小抄页签放在最后，四个页签均分游戏页签原来的那一行。 */
  function placeFavoritesTabLast(menu: UnknownRecord, group: UnknownRecord, buttons: UnknownRecord[], tab: UnknownRecord): void {
    const rowWidth = nativeTabRowWidth(menu, group, buttons);
    const currentIndex = buttons.indexOf(tab);
    if (currentIndex >= 0 && currentIndex !== buttons.length - 1) buttons.splice(currentIndex, 1);
    if (!buttons.includes(tab)) buttons.push(tab);
    const parent = asRecord(tab.parent) ?? asRecord(tab._parent);
    if (parent !== group) callMethod(group, 'addChild', tab);
    if (tab.visible !== true) tab.visible = true;
    bindEqualTabLayout(menu, group, buttons, rowWidth);
    ensureTabFlexLoop(menu, group, buttons, rowWidth);
    shareTabRow(group, buttons, rowWidth);
  }

  function bindTabGroupSelectTab(menu: UnknownRecord, group: UnknownRecord): boolean {
    const inherited = typeof group.SelectTab === 'function'
      || typeof (Object.getPrototypeOf(group) as UnknownRecord | null)?.SelectTab === 'function';
    if (!inherited) return false;
    if (patcher.isWrapped(group, 'SelectTab')) return true;
    return patcher.wrap(group, 'SelectTab', (original) => function (this: UnknownRecord, ...args: unknown[]) {
      const result = original.apply(this, args);
      if (this !== group) return result;
      const index = Number(args[0]);
      const buttons = mutableTabButtons(group);
      const button = buttons?.[index];
      if (button && (button.value === TAB_VALUE || button[TAB_MARKER]) && options.enabled()) {
        showPanel(menu, true);
      } else if (options.enabled()) {
        showPanel(menu, false, false);
        if (isWallpaperMenuLiveTabValue(button?.value)) restoreLiveList(menu);
      }
      return result;
    });
  }

  function patchMenuRefresh(menu: UnknownRecord): void {
    const hasRefresh = typeof menu.RefreList === 'function'
      || typeof (Object.getPrototypeOf(menu) as UnknownRecord | null)?.RefreList === 'function';
    if (!hasRefresh || patcher.isWrapped(menu, 'RefreList')) return;
    patcher.wrap(menu, 'RefreList', (original) => function (this: UnknownRecord, ...args: unknown[]) {
      const result = original.apply(this, args);
      if (this !== menu) return result;
      const group = resolveWallPaperTabGroup(menu);
      if (group && wantsFavoritesTab(group)) ensureTab(menu);
      if (isSelected(menu) && options.enabled()) return showPanel(menu, true);
      if (options.enabled() && isWallpaperMenuLiveTabValue(group?.SelectedValue)) restoreLiveList(menu);
      return result;
    });
  }

  function tabClickHandler(menu: UnknownRecord): PatchableFunction | null {
    if (typeof menu.onTabClick === 'function') return menu.onTabClick as PatchableFunction;
    const prototype = Object.getPrototypeOf(menu) as UnknownRecord | null;
    if (prototype && typeof prototype.onTabClick === 'function') return prototype.onTabClick as PatchableFunction;
    return null;
  }

  function tabClickWrapTarget(menu: UnknownRecord): UnknownRecord | null {
    if (typeof menu.onTabClick === 'function') return menu;
    const prototype = Object.getPrototypeOf(menu) as UnknownRecord | null;
    if (prototype && typeof prototype.onTabClick === 'function') return menu;
    return null;
  }

  /** 接管页签切换与列表刷新。 */
  function bindTabSwitch(menu: UnknownRecord): boolean {
    const group = resolveWallPaperTabGroup(menu);
    if (!group) return false;
    const wrapTarget = tabClickWrapTarget(menu);
    let clickBound = false;
    if (wrapTarget) {
      if (!patcher.isWrapped(wrapTarget, 'onTabClick')) {
        patcher.wrap(wrapTarget, 'onTabClick', (original) => {
          nativeTabClick.set(wrapTarget, original);
          return function (this: UnknownRecord, ...args: unknown[]) {
            const value = clickedTabValue(args[0]);
            if (value === TAB_VALUE && options.enabled()) return showPanel(this, true);
            showPanel(this, false, false);
            try {
              const result = original.apply(this, args);
              if (options.enabled() && isWallpaperMenuLiveTabValue(value)) restoreLiveList(this);
              return result;
            } finally {
              stateOf(this).loadMoreVisibility = undefined;
            }
          };
        });
      }
      clickBound = true;
    }
    if (!clickBound) clickBound = bindTabGroupSelectTab(menu, group);
    if (!clickBound) return false;
    patchMenuRefresh(menu);
    const state = stateOf(menu);
    if (!state.tabBound && wrapTarget) {
      const eventName = String(asRecord(group.constructor)?.TAP_CLICKED || 'TAP_CLICKED');
      const handler = tabClickHandler(menu);
      const native = nativeTabClick.get(wrapTarget);
      if (native && handler) callMethod(group, 'off', eventName, menu, native);
      if (handler) {
        callMethod(group, 'off', eventName, menu, handler);
        callMethod(group, 'on', eventName, menu, handler);
      }
      state.tabEvent = eventName;
      state.tabBound = true;
    }
    return true;
  }

  function attach(menu: UnknownRecord): void {
    if (!options.enabled()) {
      detach(menu);
      return;
    }
    const attachedGroup = resolveWallPaperTabGroup(menu);
    if (attachedGroup) delete attachedGroup[TAB_DETACHED_KEY];
    if (!bindTabSwitch(menu)) {
      skinTrace('wallpaper-tab-bind-failed', {
        hasTabGroup: Boolean(menu.tabGroup ?? menu.TabGroup),
        hasOnTabClick: typeof menu.onTabClick === 'function'
      });
    }
    if (!ensureTab(menu)) {
      skinTrace('wallpaper-tab-create-failed', {
        tabCount: wallPaperTabButtons(asRecord(menu.tabGroup) ?? asRecord(menu.TabGroup)).length
      });
      return;
    }
    if (menus.has(menu)) return;
    menus.add(menu);
    const group = resolveWallPaperTabGroup(menu);
    callMethod(group, 'layout');
    callMethod(group, 'LayoutBtn');
  }

  function detach(menu: UnknownRecord): void {
    // 没挂过小抄页签的菜单没有被改过，不能在这里重排游戏原生页签或清列表。
    if (!menus.has(menu)) return;
    const group = resolveWallPaperTabGroup(menu);
    const leavingFavorites = isSelected(menu);
    if (leavingFavorites) callMethod(group, 'SelectTab', 0);
    showPanel(menu, false);
    // 关掉小抄页签时选中值已经回到主题页，静态皮肤和动态皮肤面板不能跟着一起露出来。
    if (leavingFavorites) {
      const nativePanel = asRecord(menu.panel);
      if (nativePanel) nativePanel.visible = false;
      const live = asRecord(menu[WALLPAPER_LIVE_PANEL_KEY]);
      if (live) live.visible = false;
      const noSkin = asRecord(menu.noSkinWallSpr);
      if (noSkin) noSkin.visible = false;
    }
    const state = stateOf(menu);
    if (state.tabBound) {
      const eventName = state.tabEvent || String(asRecord(group?.constructor)?.TAP_CLICKED || 'TAP_CLICKED');
      const native = nativeTabClick.get(menu);
      callMethod(group, 'off', eventName, menu, tabClickHandler(menu));
      if (native) {
        callMethod(group, 'off', eventName, menu, native);
        callMethod(group, 'on', eventName, menu, native);
      }
    }
    clearItems(menu);
    const buttons = Array.isArray(group?.BtnList) ? group.BtnList as UnknownRecord[] : null;
    if (group && buttons) {
      group[TAB_DETACHED_KEY] = true;
      delete group[TAB_KEEP_KEY];
      for (let index = buttons.length - 1; index >= 0; index -= 1) {
        if (!asRecord(buttons[index])?.[TAB_MARKER]) continue;
        callMethod(buttons.splice(index, 1)[0], 'destroy', true);
      }
      // 先摘掉小抄页再均分剩下三页。这里不能调 layout：loadMore 之后再排版会把页签挤出面板。
      restoreNativeTabWidths(menu, group, buttons);
      ensureWallPaperMainTabsVisible(menu);
    }
    if (state.panel && state.panel !== menu.panel) callMethod(state.panel, 'destroy', true);
    states.delete(menu);
    menus.delete(menu);
  }

  function liveMenus(): UnknownRecord[] {
    for (const menu of menus) {
      if (menu.destroyed) menus.delete(menu);
    }
    return [...menus];
  }

  function refreshSelection(): void {
    liveMenus().forEach((menu) => {
      stateOf(menu).items.forEach((item) => callMethod(item, 'UpdateSelectedUI'));
      if (options.enabled() && isCurrentFromFavorites() && !isSelected(menu)) activateFavoritesTab(menu);
    });
  }

  function rerenderOpenLists(): void {
    liveMenus().forEach((menu) => {
      if (isSelected(menu)) renderList(menu);
    });
  }

  const unsubscribe = store.onFavoritesChange(rerenderOpenLists);

  return {
    attach,
    detach,
    refreshSelection,
    refreshList() {
      rerenderOpenLists();
      refreshSelection();
    },
    dispose() {
      unsubscribe();
      liveMenus().forEach(detach);
      filePicker?.remove();
      filePicker = null;
    }
  };
}
