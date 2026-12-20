/**
 * 皮肤/背景渲染：应用本地皮肤与壁纸资源到游戏显示对象。
 */

import type { LayaObjectLocator, LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import type { MethodPatcher } from '../../runtime/method-patch.ts';
import { BACKGROUND_DIM_MATRIX } from '../../const/background-dim.ts';
import {
  BACKGROUND_RESOURCE_TYPE_IMAGE,
  BACKGROUND_RESOURCE_TYPE_SK_EFFECT,
  BACKGROUND_RESOURCE_TYPE_SPINE,
  BACKGROUND_RESOURCE_TYPE_VIDEO
} from '../../const/background-resource-type.ts';
import {
  BACKGROUND_VIDEO_KEEPALIVE_EDGE_PX,
  BACKGROUND_VIDEO_KEEPALIVE_OPACITY,
  BACKGROUND_VIDEO_MIN_FRAME_INTERVAL_MS,
  BACKGROUND_VIDEO_RESUME_INTERVAL_MS
} from '../../const/background-video.ts';
import { HALL_BACKDROP_REAPPLY_MS } from '../../const/paper-hall-cover.ts';
import { setNativeWallpaperCover, setNativeWallpaperCovered, setPresentedWallpaperUrl } from './skin-background-native-cover.ts';
import { isUploadedBackgroundUrl } from '../../const/uploaded-background.ts';
import { XIAOCHAO_BACKGROUND_Z_ORDER, DEFAULT_STAGE_HEIGHT, DEFAULT_STAGE_WIDTH } from '../../const/stage.ts';
import { isBackgroundDisplayReady } from './background-display-ready.ts';
import { resolveBackgroundSourceSize, uniformCoverScale } from './background-fit.ts';
import { BACKGROUND_MEDIA_PROBE_TIMEOUT_MS } from './background-media-file.ts';
import type { BackgroundResource, SkinBackgroundStore } from './skin-background-store.ts';
import { asRecord, callMethod, type TaskScope, type UnknownRecord } from './skin-runtime.ts';

const ACTIONS = ['ChuChang', 'GongJi', 'HuDong'];
const SPRITE_MARKER = '__xcSkinBackgroundSprite';

export type EffectClassKind = 'BaseEffect' | 'BaseSpineEffect';
type EffectConstructor = new () => UnknownRecord;

export interface SkinBackgroundRenderer {
  readonly resource: Partial<BackgroundResource>;
  hasBackground(): boolean;
  /**
   * persistedUrl 对静态图和上传项有用：画的是临时地址，存和对外报的是原图地址或上传编号，
   * 这样重启后还能重新加载，收藏项也能认出当前背景。
   */
  setBackground(resource?: Partial<BackgroundResource>, persist?: boolean, persistedUrl?: string): Promise<boolean>;
  setEnabled(enabled: boolean): Promise<boolean>;
  /** 清除当前背景；forget 为 true 时同时删除本地记录（改用官方背景时）。 */
  clearBackground(forget?: boolean): void;
  /** 新版 Spine 背景播放出场、攻击、互动动作。 */
  playAction(name: string): boolean;
  rememberEffectClass(kind: EffectClassKind, constructor: unknown): void;
  /** 按全局背景开关与是否显示，同步官方底图遮挡与精灵挂载。 */
  syncSceneVisibility(shouldShow: boolean, allPaper: boolean): Promise<void>;
  /** 从当前账号的本地存储重新加载背景资源。 */
  reloadStoredResource(): Partial<BackgroundResource>;
  /** 小抄背景是否已挂到 Laya 层上。 */
  isMounted(): boolean;
  /** 背景精灵是否挂在当前 BackgroundLayer 上。 */
  isLayerAttached(): boolean;
  dispose(): void;
}

export interface SkinBackgroundRendererOptions {
  globalObject: LayaRuntimeWindow;
  locator: LayaObjectLocator;
  store: SkinBackgroundStore;
  tasks: TaskScope;
  patcher?: MethodPatcher;
  /** 上传项存的是本机文件编号，画之前换成能加载的地址。 */
  resolveUploaded?: (resource: Partial<BackgroundResource>) => Promise<Partial<BackgroundResource>>;
  /** 新背景已经换上、旧视频不再用这个地址之后，才丢掉之前的临时地址。 */
  releaseRetiredBlobs?: (playingUrl: string) => void;
}

/** 在 BackgroundLayer 上绘制静态图或骨骼动画背景。 */
export function createSkinBackgroundRenderer(options: SkinBackgroundRendererOptions): SkinBackgroundRenderer {
  const { globalObject, locator, store, tasks, patcher } = options;
  const effectClasses = new Map<EffectClassKind, EffectConstructor>();
  const resizeOwner = {};
  let resource: Partial<BackgroundResource> = store.loadResource();
  let sprite: UnknownRecord | undefined;
  let tableClip: UnknownRecord | null = null;
  let spriteUrl = '';
  /** 精灵里当前画的内容类型。资源记录在画完之后才更新，判断是否画好要看这个。 */
  let spriteType = Number(resource.type) || BACKGROUND_RESOURCE_TYPE_IMAGE;
  /** 当前画的是临时地址时，它对应的原图地址。 */
  let spriteSourceUrl = '';
  let spriteSize = { width: 0, height: 0 };
  let idleEffects: Record<string, UnknownRecord> = {};
  const actionEffects: UnknownRecord[] = [];
  let actionToken = 0;
  let resizeBound = false;
  let videoElement: HTMLVideoElement | null = null;
  let videoBitmap: UnknownRecord | null = null;
  let videoDisplaySprite: UnknownRecord | null = null;
  let videoTexture: UnknownRecord | null = null;
  let videoDrawSize = { width: 0, height: 0 };
  let videoFrameLoop = false;
  let videoFrameRaf = 0;
  let lastVideoFrameTime = -1;
  let lastVideoUploadAt = Number.NEGATIVE_INFINITY;
  let videoUsesCanvas = false;
  let videoCanvas: HTMLCanvasElement | null = null;
  let videoCanvasCtx: CanvasRenderingContext2D | null = null;
  type NativeBackgroundState = {
    blocked: boolean;
    layer: UnknownRecord;
    image: UnknownRecord | null;
    visible?: unknown;
    layerBgVisible?: unknown;
  };
  let nativeBackground: NativeBackgroundState | null = null;
  let sceneBackdropWatching = false;
  let sceneBackgroundSnapshot: { node: UnknownRecord; visible: unknown } | null = null;
  let nativeBgSnapshot:
    | {
        bgSprite?: UnknownRecord;
        bgSpriteVisible?: unknown;
        bgEffect?: UnknownRecord;
        bgEffectVisible?: unknown;
      }
    | null = null;
  let stageBgSnapshot: unknown;
  let onLayoutResize: (() => void) | null = null;
  let videoFirstFrameDrawn = false;
  /**
   * 当前页面能不能显示小抄背景，收起时置否。
   * 加载要等一会儿，等完时可能已经切到不该显示的页面，这时只画好藏着，不亮出来，也不去藏游戏的底图。
   */
  let displayAllowed = false;
  // 这张图已经成功铺过。之后游戏再换默认图，不能先把官方底图放回来。
  let wallpaperPresented = false;
  let globalLayerActive = false;
  let globalLayerPresented = false;
  let globalLayerSourceUrl = '';
  let globalLayerSnapshot:
    | {
        layer: UnknownRecord;
        image: UnknownRecord;
        skin: unknown;
        texture: unknown;
        visible: unknown;
        x: unknown;
        y: unknown;
        scaleX: unknown;
        scaleY: unknown;
        width: unknown;
        height: unknown;
        bgSpriteVisible: unknown;
      }
    | null = null;

  const laya = () => asRecord(globalObject.Laya);
  const layaEvent = () => asRecord(laya()?.Event);
  const layaTimer = () => asRecord(laya()?.timer);

  function gameSize(): { width: number; height: number } {
    const context = asRecord((globalObject as unknown as { SystemContext?: unknown }).SystemContext);
    const stage = asRecord(laya()?.stage);
    // 新版游戏移除了 window.SystemContext，牌局逻辑尺寸保留在场景层裁剪框上。
    // stage 的尺寸可能包含缩放和留白，不能直接用来缩放牌局背景。
    const sceneRect = asRecord(locator.layer('SceneLayer')?.scrollRect);
    const width = Number(context?.gameWidth) || Number(sceneRect?.width) || Number(stage?.width) || DEFAULT_STAGE_WIDTH;
    const height = Number(context?.gameHeight) || Number(sceneRect?.height) || Number(stage?.height) || DEFAULT_STAGE_HEIGHT;
    return { width, height };
  }

  function ownPictureReady(): boolean {
    const flat = asRecord(sprite?.bg);
    const bitmap = bitmapSize(flat);
    const typeNum = spriteType;
    const video = videoElement;
    const mainEffect = idleEffects[typeNum === BACKGROUND_RESOURCE_TYPE_SPINE ? 'daiji' : 'xingxiang'];
    return isBackgroundDisplayReady({
      type: typeNum,
      bitmapWidth: bitmap.width,
      bitmapHeight: bitmap.height,
      videoFrameReady: Boolean(video && video.readyState >= 2 && videoFirstFrameDrawn),
      videoDrawWidth: videoDrawSize.width,
      videoDrawHeight: videoDrawSize.height,
      effectDrawn: mainEffect?.__xcBackgroundReady === true && mainEffect.destroyed !== true
    });
  }

  function globalNativeLayerReady(): boolean {
    const flat = globalLayerSnapshot?.image;
    const bitmap = bitmapSize(flat ?? null);
    return bitmap.width > 0 && bitmap.height > 0;
  }

  /** 自己的图还没画出来时，留下游戏原来的底图，避免整屏变黑。已经在显示时不要先换回默认图。 */
  function revealOwnBackground(): void {
    // 精灵不在背景层上时是收起了，或改成直接换游戏底图，迟到的加载回调不能再动画面。
    if (!ownSpriteAttached()) return;
    if (!displayAllowed || !ownPictureReady()) {
      // 这张图已经铺过，结算时贴图抖动不能把官方底图放回来。
      if (wallpaperPresented) {
        if (sprite && wallpaperPresented) sprite.visible = true;
        suppressNativeGameBackground();
        startNativeWallpaperHold();
        return;
      }
      if (sprite) sprite.visible = false;
      restoreNativeGameBackground();
      return;
    }
    wallpaperPresented = true;
    if (sprite) sprite.visible = true;
    layout();
    raiseSpriteAboveWallpaper();
    // 场景自带的背景特效可能晚建出来，也可能被游戏重建，显示期间持续压着，不然会盖住自己的图。
    suppressNativeGameBackground();
    keepSceneBackdropHidden();
    startNativeWallpaperHold();
    applyStageBackdrop(true);
  }

  function applyStageBackdrop(active: boolean): void {
    const stage = asRecord(laya()?.stage);
    if (!stage) return;
    if (active) {
      if (stageBgSnapshot === undefined) stageBgSnapshot = stage.bgColor;
      stage.bgColor = null;
      return;
    }
    if (stageBgSnapshot !== undefined) {
      stage.bgColor = stageBgSnapshot;
      stageBgSnapshot = undefined;
    }
  }

  function bitmapSize(node: UnknownRecord | null): { width: number; height: number } {
    const texture = asRecord(node?.texture);
    // 视频贴图自己的宽高永远是 1，真实尺寸只能用视频的画面尺寸。
    if (texture && texture === videoTexture && videoDrawSize.width > 0 && videoDrawSize.height > 0) {
      return { width: videoDrawSize.width, height: videoDrawSize.height };
    }
    return {
      width: Number(texture?.sourceWidth) || Number(texture?.width) || 0,
      height: Number(texture?.sourceHeight) || Number(texture?.height) || 0
    };
  }

  /** 按原图像素铺满。宽高用同一个倍数，不用皮肤窗口那一格的宽高去拉图片。 */
  function layoutNativeLayerBg(flat: UnknownRecord, imageWidth: number, imageHeight: number): void {
    const { width, height } = gameSize();
    const bitmap = bitmapSize(flat);
    const source = resolveBackgroundSourceSize(bitmap.width, bitmap.height, imageWidth, imageHeight);
    const sourceWidth = source.width;
    const sourceHeight = source.height;
    const scale = uniformCoverScale(width, height, sourceWidth, sourceHeight);
    flat.visible = true;
    if (typeof flat.scale === 'function') callMethod(flat, 'scale', scale, scale);
    else {
      flat.scaleX = scale;
      flat.scaleY = scale;
    }
    if (typeof flat.pos === 'function') callMethod(flat, 'pos', width / 2, height / 2);
    else {
      flat.x = width / 2;
      flat.y = height / 2;
    }
    if (sourceWidth > 0 && sourceHeight > 0) callMethod(flat, 'size', sourceWidth, sourceHeight);
  }

  function restoreGlobalLayerBackground(): void {
    globalLayerActive = false;
    globalLayerPresented = false;
    globalLayerSourceUrl = '';
    const snap = globalLayerSnapshot;
    globalLayerSnapshot = null;
    if (!snap?.image || snap.image.destroyed === true) return;
    // 离开牌局时目标页已经写上自己的地址。这时再写回进牌局前的图，会在两张正图中间多闪一张。
    const gameReplacedSkin = snap.image.skin != null && snap.image.skin !== '' && snap.image.skin !== snap.skin;
    if (!gameReplacedSkin) {
      // 换图时用的是 loadImage，只改了贴图没改 skin；skin 值没变时游戏不会重新加载，得先清空再写回。
      if (snap.skin) {
        snap.image.skin = null;
        snap.image.skin = snap.skin;
      } else {
        snap.image.texture = snap.texture;
      }
      snap.image.visible = snap.visible;
      snap.image.x = snap.x;
      snap.image.y = snap.y;
      snap.image.scaleX = snap.scaleX;
      snap.image.scaleY = snap.scaleY;
      const width = Number(snap.width);
      const height = Number(snap.height);
      if (width > 0 && height > 0) callMethod(snap.image, 'size', width, height);
    } else if (snap.image.visible === false) {
      snap.image.visible = true;
    }
    const bgSprite = asRecord(snap.layer.bgSprite);
    if (bgSprite && snap.bgSpriteVisible !== undefined) bgSprite.visible = gameReplacedSkin ? true : snap.bgSpriteVisible;
  }

  function rememberGlobalLayerSnapshot(
    layer: UnknownRecord,
    layerBg: UnknownRecord,
    bgSprite: UnknownRecord | null
  ): void {
    if (globalLayerSnapshot?.image === layerBg) return;
    restoreGlobalLayerBackground();
    globalLayerSnapshot = {
      layer,
      image: layerBg,
      skin: layerBg.skin,
      texture: layerBg.texture,
      visible: layerBg.visible,
      x: layerBg.x,
      y: layerBg.y,
      scaleX: layerBg.scaleX,
      scaleY: layerBg.scaleY,
      width: layerBg.width,
      height: layerBg.height,
      bgSpriteVisible: bgSprite?.visible
    };
  }

  /** 全局背景：直接替换 BackgroundLayer.bg 官方壁纸平面。失败时不改 sprite 状态。 */
  function applyGlobalBackgroundToLayer(next: Partial<BackgroundResource>): boolean {
    try {
      const url = String(next.url || '').trim();
      if (!url) return false;
      const layer = backgroundLayer();
      const layerBg = asRecord(layer?.bg);
      const bgSprite = asRecord(layer?.bgSprite);
      if (!layer || !layerBg) return false;

      rememberGlobalLayerSnapshot(layer, layerBg, bgSprite);
      globalLayerActive = true;
      if (globalLayerSourceUrl !== url) globalLayerPresented = false;
      globalLayerSourceUrl = url;
      if (nativeBackground?.image === layerBg) nativeBackground.blocked = false;

      if (bgSprite) bgSprite.visible = false;
      layerBg.visible = true;

      const imageWidth = Number(next.width) || 0;
      const imageHeight = Number(next.height) || 0;
      if (typeof layerBg.loadImage === 'function') callMethod(layerBg, 'loadImage', url);
      else layerBg.skin = url;
      layoutNativeLayerBg(layerBg, imageWidth, imageHeight);

      const event = layaEvent()?.COMPLETE;
      if (event) {
        callMethod(layerBg, 'off', event, resizeOwner, onNativeLayerBgLoaded);
        callMethod(layerBg, 'once', event, resizeOwner, onNativeLayerBgLoaded);
      }

      detachOwnSprite();
      if (sprite) sprite.visible = false;
      spriteUrl = url;
      spriteSourceUrl = '';
      persistResourceRecord({
        url,
        type: Number(next.type) || 0,
        width: imageWidth,
        height: imageHeight
      });
      return true;
    } catch (error) {
      console.warn('[皮肤做背景] 全局壁纸层替换失败:', error);
      restoreGlobalLayerBackground();
      return false;
    }
  }

  function persistResourceRecord(next: Partial<BackgroundResource>): void {
    const url = String(next.url || '').trim();
    if (!url) return;
    let width = Number(next.width) || 0;
    let height = Number(next.height) || 0;
    if (!(width > 0 && height > 0)) {
      const size = gameSize();
      width = size.width || DEFAULT_STAGE_WIDTH;
      height = size.height || DEFAULT_STAGE_HEIGHT;
    }
    const record: BackgroundResource = {
      url,
      type: Number(next.type) || 0,
      width,
      height
    };
    resource = record;
    store.saveResource(record);
  }

  function onNativeLayerBgLoaded(this: UnknownRecord): void {
    if (!globalLayerActive) return;
    globalLayerPresented = true;
    const texture = asRecord(this.texture);
    const width = Number(texture?.width) || Number(resource.width) || 0;
    const height = Number(texture?.height) || Number(resource.height) || 0;
    layoutNativeLayerBg(this, width, height);
    if (resource.url) persistResourceRecord({ ...resource, width, height });
    if (globalNativeLayerReady()) applyStageBackdrop(true);
  }

  function relayoutGlobalNativeLayer(): void {
    if (!globalLayerActive) return;
    const flat = globalLayerSnapshot?.image;
    if (!flat || flat.destroyed === true) return;
    const texture = asRecord(flat.texture);
    layoutNativeLayerBg(
      flat,
      Number(texture?.width) || Number(resource.width) || 0,
      Number(texture?.height) || Number(resource.height) || 0
    );
  }

  function placeFlatAtSpriteCenter(flat: UnknownRecord, sourceWidth: number, sourceHeight: number): void {
    // 缩放统一由父精灵处理，不能叠加平面图自己的舞台适配比例。
    callMethod(flat, 'scale', 1, 1);
    flat.scaleX = 1;
    flat.scaleY = 1;
    callMethod(flat, 'size', sourceWidth, sourceHeight);
    const offsetX = -sourceWidth / 2;
    const offsetY = -sourceHeight / 2;
    if (typeof flat.posInteger === 'function') callMethod(flat, 'posInteger', offsetX, offsetY);
    else if (typeof flat.pos === 'function') callMethod(flat, 'pos', offsetX, offsetY);
    else {
      flat.x = offsetX;
      flat.y = offsetY;
    }
  }

  function applySpriteLayoutFromStage(): void {
    if (!sprite) return;
    const { width, height } = gameSize();
    // cover 超出的部分必须裁在牌桌内，不能画到上下留白和容器边缘。
    if (tableClip) {
      const Rectangle = laya()?.Rectangle as (new (x: number, y: number, width: number, height: number) => unknown) | undefined;
      tableClip.scrollRect = Rectangle ? new Rectangle(0, 0, width, height) : { x: 0, y: 0, width, height };
      callMethod(tableClip, 'size', width, height);
    }
    const flat = asRecord(sprite.bg);
    const bitmap = bitmapSize(flat);
    const source = resolveBackgroundSourceSize(
      bitmap.width,
      bitmap.height,
      spriteSize.width || Number(sprite.width) || 0,
      spriteSize.height || Number(sprite.height) || 0
    );
    if (source.width > 0 && source.height > 0) spriteSize = source;
    const scale = uniformCoverScale(width, height, source.width, source.height);
    callMethod(sprite, 'scale', scale, scale);
    callMethod(sprite, 'pos', width / 2, height / 2);
    if (flat && source.width > 0 && source.height > 0) placeFlatAtSpriteCenter(flat, source.width, source.height);
  }

  function layout(): void {
    applySpriteLayoutFromStage();
  }

  function bindSpriteStageResize(): void {
    if (!sprite || sprite.__xcPaperStageResizeBound === true) return;
    sprite.__xcPaperStageResizeBound = true;
    const original = sprite.OnStageResize;
    if (typeof original === 'function') sprite.__xcOnStageResizeOrig = original;
    sprite.OnStageResize = function (this: UnknownRecord) {
      const orig = this.__xcOnStageResizeOrig;
      const wrapped = this.OnStageResize;
      if (typeof orig === 'function') {
        this.OnStageResize = orig;
        try {
          orig.apply(this);
        } finally {
          this.OnStageResize = wrapped;
        }
      }
      applySpriteLayoutFromStage();
    };
    applySpriteLayoutFromStage();
  }

  function bindResize(): void {
    if (resizeBound) return;
    const stage = asRecord(laya()?.stage);
    const eventName = layaEvent()?.RESIZE;
    if (!stage || !eventName) return;
    onLayoutResize = () => {
      if (globalLayerActive) relayoutGlobalNativeLayer();
      else layout();
    };
    callMethod(stage, 'on', eventName, resizeOwner, onLayoutResize);
    globalObject.addEventListener?.('resize', onLayoutResize);
    resizeBound = true;
  }

  /**
   * 游戏更新后类表里不再有 SgsFlatImage 这个名字。
   * 背景层自己的 bg 只是个不能挂到画面上的辅助对象，不能当图用。
   * 这里改用 Laya 自带的 Image，它是正常的显示节点，也有 skin、texture 和 loadImage。
   */
  function createLayaImage(): UnknownRecord | null {
    // 直接承载 Texture；UI Image 另有 skin/AutoBitmap 的尺寸与绘制状态。
    const ImageClass = (laya()?.Sprite ?? laya()?.Image) as (new () => UnknownRecord) | undefined;
    if (typeof ImageClass !== 'function') return null;
    try {
      return new ImageClass();
    } catch {
      return null;
    }
  }

  function ensureFlatBackgroundImage(): UnknownRecord | null {
    if (!sprite) return null;
    const existing = asRecord(sprite.bg);
    if (existing) return existing;
    // 原生 SgsFlatImage 会自行适配舞台；自建背景由父精灵统一缩放。
    const flat = createLayaImage() ?? locator.createInstance('SgsFlatImage')
      ?? (() => {
        const classUtils = asRecord(laya()?.ClassUtils);
        const ctor = classUtils?.getClass?.('SgsFlatImage') as (new () => UnknownRecord) | undefined;
        return typeof ctor === 'function' ? new ctor() : null;
      })()
      ?? createLayaImage();
    if (!flat) return null;
    sprite.bg = flat;
    callMethod(sprite, 'addChild', flat);
    return flat;
  }

  function backgroundLayer(): UnknownRecord | null {
    return locator.layer('BackgroundLayer');
  }

  /** 小抄背景的 zOrder：紧贴官方壁纸 sibling 之上，不压过背景层其它玩法节点。 */
  function wallpaperStackZOrder(layer: UnknownRecord | null): number {
    if (!layer) return XIAOCHAO_BACKGROUND_Z_ORDER;
    const layerBg = asRecord(layer.bg);
    const bgSprite = asRecord(layer.bgSprite);
    const base = Math.max(Number(layerBg?.zOrder) || 0, Number(bgSprite?.zOrder) || 0);
    return base + 1;
  }

  function raiseSpriteAboveWallpaper(): void {
    if (!sprite) return;
    const layer = backgroundLayer();
    const next = wallpaperStackZOrder(layer);
    const display = tableClip ?? sprite;
    if (Number(display.zOrder) === next) return;
    display.zOrder = next;
    if (layer && typeof layer.updateZOrder === 'function') callMethod(layer, 'updateZOrder');
  }

  function isLayerAttached(): boolean {
    const layer = backgroundLayer();
    if (!sprite || sprite.destroyed === true || !layer || layer.destroyed === true) return false;
    let node: UnknownRecord | null = sprite;
    while (node) {
      if (node === layer) return true;
      node = asRecord(node._parent ?? node.parent);
    }
    return false;
  }

  function needsBackgroundReapply(): boolean {
    if (!sprite || sprite.destroyed === true) return true;
    if (!isLayerAttached()) return true;
    if (Number(resource.type) === BACKGROUND_RESOURCE_TYPE_IMAGE || !resource.type) {
      const flat = asRecord(sprite.bg);
      const texture = asRecord(flat?.texture);
      const skin = String(flat?.skin ?? sprite.url ?? '').trim();
      if (!texture?.width && !skin) return true;
    }
    return false;
  }

  function init(): boolean {
    if (sprite?.destroyed === true) sprite = undefined;
    if (sprite?._parent && needsBackgroundReapply()) detachOwnSprite();
    if (sprite?._parent && !needsBackgroundReapply()) return true;
    const layer = backgroundLayer();
    if (!layer) return false;

    const officialBackground = asRecord(layer.myBg);
    const marked = asRecord(layer[SPRITE_MARKER]);
    if (!sprite || sprite === officialBackground) {
      sprite = marked && marked !== officialBackground ? marked : undefined;
    }
    if (!sprite || sprite === officialBackground) sprite = locator.createInstance('SgsSprite') ?? undefined;
    if (!sprite || sprite === officialBackground) {
      const SpriteClass = laya()?.Sprite as (new () => UnknownRecord) | undefined;
      if (!SpriteClass) return false;
      sprite = new SpriteClass();
    }

    tableClip = asRecord(sprite.__xcTableClip);
    if (!tableClip || tableClip.destroyed === true) {
      // 裁剪层不继承 SgsSprite 的舞台缩放，尺寸始终是牌桌逻辑尺寸。
      const SpriteClass = laya()?.Sprite as (new () => UnknownRecord) | undefined;
      if (!SpriteClass) return false;
      tableClip = new SpriteClass();
      tableClip.mouseEnabled = false;
      tableClip.mouseThrough = true;
      sprite.__xcTableClip = tableClip;
    }

    layer[SPRITE_MARKER] = sprite;
    sprite.alpha = 1;
    // 背景只铺在底图层，不接点击，避免挡住结算窗点空白关闭。
    sprite.mouseEnabled = false;
    sprite.mouseThrough = true;
    const resourceWidth = Number(resource.width) || spriteSize.width || 0;
    const resourceHeight = Number(resource.height) || spriteSize.height || 0;
    if (resourceWidth > 0 && resourceHeight > 0) {
      sprite.width = resourceWidth;
      sprite.height = resourceHeight;
      if (!spriteSize.width) spriteSize = { width: resourceWidth, height: resourceHeight };
    }
    ensureFlatBackgroundImage();
    bindSpriteStageResize();

    if (sprite._parent !== tableClip) {
      callMethod(sprite, 'removeSelf');
      callMethod(tableClip, 'addChild', sprite);
    }
    if (!tableClip._parent) {
      if (!displayAllowed) sprite.visible = false;
      callMethod(layer, 'addChild', tableClip);
      tableClip.zOrder = wallpaperStackZOrder(layer);
      if (typeof layer.updateZOrder === 'function') callMethod(layer, 'updateZOrder');
    } else {
      raiseSpriteAboveWallpaper();
    }
    bindResize();
    return true;
  }

  /** 只摘掉自己盖上去的图。游戏原来的底图还要继续加载，摘掉的话开局会一直等。 */
  function detachOwnSprite(): void {
    if (!sprite) return;
    if (sprite === asRecord(backgroundLayer()?.myBg)) return;
    callMethod(tableClip ?? sprite, 'removeSelf');
  }

  function setFlatBackgroundVisible(visible: boolean): void {
    const flat = asRecord(sprite?.bg);
    if (flat) flat.visible = visible;
  }

  function restoreSceneBackground(): void {
    const snap = sceneBackgroundSnapshot;
    sceneBackgroundSnapshot = null;
    if (!snap?.node || snap.node.destroyed === true) return;
    snap.node.visible = snap.visible;
  }

  function restoreNativeBackground(): void {
    const state = nativeBackground;
    nativeBackground = null;
    if (!state?.blocked) return;
    state.blocked = false;
    if (state.layer.destroyed === true) return;
    const bgSprite = asRecord(state.layer.bgSprite);
    if (bgSprite && state.visible !== undefined) bgSprite.visible = state.visible;
    const image = state.image;
    if (!image || image.destroyed === true) return;
    // 只藏过底图，没换过它；藏着时游戏可能已换了图，不能写回旧图。
    if (state.layerBgVisible !== undefined) image.visible = state.layerBgVisible;
  }

  function restoreNativeGameBackground(): void {
    sceneBackdropWatching = false;
    applyStageBackdrop(false);
    restoreGlobalLayerBackground();
    restoreSceneBackground();
    restoreNativeBackground();
    const snap = nativeBgSnapshot;
    nativeBgSnapshot = null;
    if (!snap) return;
    if (snap.bgSprite && snap.bgSpriteVisible !== undefined) snap.bgSprite.visible = snap.bgSpriteVisible;
    if (snap.bgEffect && snap.bgEffectVisible !== undefined) snap.bgEffect.visible = snap.bgEffectVisible;
  }

  /** 挡住 BackgroundLayer 官方壁纸 flat。 */
  function suppressNativeBackground(): void {
    // 大厅直接换掉的是 layer.bg，那张就是自己的图，不能藏。牌局里精灵已经盖住时，bgSprite 上仍是游戏默认图。
    if (globalLayerActive && !ownSpriteAttached()) return;
    const layer = backgroundLayer();
    const layerBg = asRecord(layer?.bg);
    const bgSprite = asRecord(layer?.bgSprite);
    if (!layer) return;
    if (!bgSprite && !layerBg) return;
    if (!bgSprite && layerBg) {
      const state = nativeBackground;
      if (state?.image === layerBg) {
        state.blocked = true;
        return;
      }
      if (state?.layer === layer && state.image !== layerBg) restoreNativeBackground();
      const nextState: NativeBackgroundState = {
        blocked: true,
        layer,
        image: layerBg,
        visible: undefined,
        layerBgVisible: layerBg.visible
      };
      nativeBackground = nextState;
      layerBg.visible = false;
      return;
    }
    if (!bgSprite) return;

    let state = nativeBackground;
    if (!layerBg) {
      if (state?.layer === layer) restoreNativeBackground();
      if (!state || state.layer !== layer) {
        state = {
          blocked: true,
          layer,
          image: null,
          visible: bgSprite.visible
        };
        nativeBackground = state;
      }
      state.blocked = true;
      bgSprite.visible = false;
      return;
    }

    if (state?.image === layerBg) {
      state.blocked = true;
      // 游戏加载完成会把底图重新设为可见。只藏显示，不擦掉已经画好的图，离开牌局才能再看见。
      layerBg.visible = false;
      bgSprite.visible = false;
      return;
    }

    if (state?.layer === layer && state.image !== layerBg) restoreNativeBackground();

    const bgSpriteVisible = state?.layer === layer ? state.visible : bgSprite.visible;
    const nextState: NativeBackgroundState = {
      blocked: true,
      layer,
      image: layerBg,
      visible: bgSpriteVisible,
      layerBgVisible: layerBg.visible
    };
    nativeBackground = nextState;
    nextState.blocked = true;
    layerBg.visible = false;
    bgSprite.visible = false;
  }

  function syncSceneBackground(): void {
    restoreSceneBackground();
  }

  /** 返回 false 表示场景自带的背景特效还没建出来，没有可压的。 */
  function suppressNativeGameBackground(): boolean {
    suppressNativeBackground();
    const scene = locator.scene();
    const layerEffect = asRecord(backgroundLayer()?.bgEffect);
    const bgEffect = asRecord(locator.gameScene()?.bgEffect) ?? asRecord(scene?.bgEffect) ?? layerEffect;
    if (layerEffect && layerEffect !== bgEffect) layerEffect.visible = false;
    if (!bgEffect) return false;
    const previous = nativeBgSnapshot;
    if (previous?.bgEffect === bgEffect) {
      // 同一个特效再次压制时保留最初的显示状态，恢复时才能还原成真正的原状。
      bgEffect.visible = false;
      return true;
    }
    // 还在显示自己的背景时，旧特效不要放回来。结算会新建特效，放回来就会闪出默认图。
    if (previous?.bgEffect && previous.bgEffect !== bgEffect) {
      if (displayAllowed) previous.bgEffect.visible = false;
      else if (previous.bgEffectVisible !== undefined) previous.bgEffect.visible = previous.bgEffectVisible;
    }
    nativeBgSnapshot = { bgEffect, bgEffectVisible: bgEffect.visible };
    bgEffect.visible = false;
    return true;
  }

  /**
   * 旁观退出、切场景时游戏会把背景层上的精灵摘掉，再铺一张默认图。
   * 精灵还在的话同一轮就挂回去，不要等下一帧，也不要改去换官方壁纸层，否则会闪出默认图。
   */
  function reattachPresentedSprite(): boolean {
    if (!displayAllowed || !wallpaperPresented) return false;
    if (!sprite || sprite.destroyed === true) return false;
    const layer = backgroundLayer();
    if (!layer || layer.destroyed === true) return false;
    if (!isLayerAttached()) {
      callMethod(tableClip ?? sprite, 'removeSelf');
      sprite.visible = true;
      sprite.mouseEnabled = false;
      sprite.mouseThrough = true;
      callMethod(layer, 'addChild', tableClip ?? sprite);
      layer[SPRITE_MARKER] = sprite;
      (tableClip ?? sprite).zOrder = wallpaperStackZOrder(layer);
      if (typeof layer.updateZOrder === 'function') callMethod(layer, 'updateZOrder');
    }
    sprite.visible = true;
    layout();
    raiseSpriteAboveWallpaper();
    suppressNativeGameBackground();
    startNativeWallpaperHold();
    return isLayerAttached();
  }

  /** 游戏刚把默认底图打开时马上盖住，不等下一轮检查。 */
  function coverNativeWallpaperNow(): void {
    if (!displayAllowed) return;
    const url = String(resource.url || '').trim();
    if (!url) return;
    if (reattachPresentedSprite()) return;
    if (ownSpriteAttached() && ownPictureReady()) {
      raiseSpriteAboveWallpaper();
      suppressNativeGameBackground();
      startNativeWallpaperHold();
      return;
    }
    // 自己的图已经显示过、但这会儿精灵还没挂上时，不要把游戏底图藏掉。
    // 藏掉之后画布是透的，会露出页面后面的默认图。
    if (wallpaperPresented) return;
    applyGlobalBackgroundToLayer(resource);
  }

  /** 自己的图已经在画面上。游戏随后加载完的默认图不能再盖上来。 */
  function nativeWallpaperCoveredNow(): boolean {
    return displayAllowed && wallpaperPresented && ownSpriteAttached() && sprite?.visible !== false;
  }

  let nativeWallpaperHoldLoop = false;

  /**
   * 结算时游戏会把默认底图重新设为可见，而且不一定走铺图方法。
   * 自己的图还在时每帧只藏显示，不擦绘制内容，房间列表才不会变黑。
   */
  function presentedWallpaperUrlNow(): string {
    // 精灵或全局壁纸平面至少有一处完成加载，才替换游戏随后重铺的静态底图。
    if (!displayAllowed || (!wallpaperPresented && !globalLayerPresented)) return '';
    // 上传背景的 resource.url 是持久化地址；游戏铺图要用已经解析、正在显示的 blob 地址。
    if (Number(resource.type) !== BACKGROUND_RESOURCE_TYPE_IMAGE && Number(resource.type) !== 0) return '';
    return String(spriteUrl || '').trim();
  }

  function tickNativeWallpaperHold(): void {
    // 切场景时精灵会短暂离开背景层。这时把游戏底图放回来，就会闪出默认图。
    if (!displayAllowed || !wallpaperPresented) {
      stopNativeWallpaperHold(true);
      return;
    }
    if (!ownSpriteAttached() && !reattachPresentedSprite()) return;
    const layer = backgroundLayer();
    const layerBg = asRecord(layer?.bg);
    const bgSprite = asRecord(layer?.bgSprite);
    if (layerBg) layerBg.visible = false;
    if (bgSprite) bgSprite.visible = false;
    const effect = asRecord(layer?.bgEffect);
    const liveEffect = asRecord(layer?.bgLiveEffect);
    if (effect) effect.visible = false;
    if (liveEffect) liveEffect.visible = false;
    if (ownSpriteAttached()) raiseSpriteAboveWallpaper();
  }

  function stopNativeWallpaperHold(restoreWhenSpriteGone = false): void {
    const wasRunning = nativeWallpaperHoldLoop;
    nativeWallpaperHoldLoop = false;
    const timer = layaTimer();
    const clear = timer?.clear;
    if (typeof clear === 'function') clear.call(timer, resizeOwner, tickNativeWallpaperHold);
    // 自己的图已经不在这层上时，把游戏底图的显示还回去。图还在，所以不是黑屏。
    if (restoreWhenSpriteGone && wasRunning && !globalLayerActive && !ownSpriteAttached()) {
      restoreNativeGameBackground();
    }
  }

  function startNativeWallpaperHold(): void {
    if (nativeWallpaperHoldLoop || !nativeWallpaperCoveredNow()) return;
    nativeWallpaperHoldLoop = true;
    const timer = layaTimer();
    const frameLoop = timer?.frameLoop;
    const loop = timer?.loop;
    if (typeof frameLoop === 'function') {
      frameLoop.call(timer, 1, resizeOwner, tickNativeWallpaperHold);
      return;
    }
    if (typeof loop === 'function') loop.call(timer, 1, resizeOwner, tickNativeWallpaperHold);
  }

  function reloadStoredResource(): Partial<BackgroundResource> {
    const saved = store.loadResource();
    const url = String(saved.url || '').trim();
    if (url) {
      resource = {
        url,
        type: Number(saved.type) || 0,
        width: Number(saved.width) || 0,
        height: Number(saved.height) || 0
      };
      if (spriteUrl !== url && spriteSourceUrl !== url) {
        spriteUrl = '';
        spriteSourceUrl = '';
      }
    } else {
      resource = {};
      spriteUrl = '';
      spriteSourceUrl = '';
      if (globalLayerActive) restoreGlobalLayerBackground();
    }
    return resource;
  }

  function ownBackgroundMounted(): boolean {
    if (!isLayerAttached() || !sprite || sprite.destroyed === true) return false;
    if (sprite.visible === false) return false;
    return true;
  }

  /** 自己的精灵已挂在背景层上，图可能还在加载。 */
  function ownSpriteAttached(): boolean {
    return isLayerAttached() && Boolean(sprite) && sprite?.destroyed !== true;
  }

  async function syncSceneVisibility(shouldShow: boolean, allPaper: boolean): Promise<void> {
    if (!shouldShow) {
      displayAllowed = false;
      wallpaperPresented = false;
      sceneBackdropWatching = false;
      stopNativeWallpaperHold(false);
      globalObject.removeEventListener?.('resize', relayoutGlobalNativeLayer);
      // 视频只暂停不销毁：精灵摘下后画面已经看不到，再进牌局接着放，不用重新解码。
      pauseVideoPlayback();
      if (sprite) sprite.visible = false;
      detachOwnSprite();
      restoreGlobalLayerBackground();
      restoreNativeGameBackground();
      return;
    }
    displayAllowed = true;
    if (!resource.url) reloadStoredResource();
    const url = String(resource.url || '').trim();
    if (!url) return;

    const inTable = Boolean(locator.gameScene());
    // 自己的图还挂着时，不能把快照里的官方壁纸写回去，否则结算同步会闪出默认图。
    if (globalLayerActive && inTable && !ownSpriteAttached() && !wallpaperPresented) restoreGlobalLayerBackground();

    if (!ownSpriteAttached() && url) {
      // 旁观退出会先摘掉精灵再铺默认图。图已经显示过就立刻挂回去，不能先等加载。
      if (!(wallpaperPresented && reattachPresentedSprite())) {
        await setBackground(resource, false);
        if (!displayAllowed) return;
      }
    }
    // 图还在加载时精灵是藏着的，加载好会自己显示，这时不能改走官方壁纸层，否则精灵被摘掉就再也出不来。
    if (!ownSpriteAttached() && allPaper && !inTable && !isUploadedBackgroundUrl(url)) {
      if (applyGlobalBackgroundToLayer(resource)) {
        globalObject.addEventListener?.('resize', relayoutGlobalNativeLayer);
        if (globalNativeLayerReady()) applyStageBackdrop(true);
        return;
      }
    }
    if (!ownSpriteAttached()) {
      if (wallpaperPresented && reattachPresentedSprite()) {
        revealOwnBackground();
        return;
      }
      restoreNativeGameBackground();
      return;
    }
    revealOwnBackground();
    if (ownPictureReady()) syncSceneBackground();
    if (Number(resource.type) === BACKGROUND_RESOURCE_TYPE_VIDEO) await resumeVideoPlayback();
  }

  /**
   * 新场景的背景特效常常比场景切换回调晚一步才建出来，游戏也可能中途重建它。
   * 自己的背景显示期间隔一会儿压一次，选模式首页才不会被它盖住自己的图。
   * 恢复官方背景时停止。
   */
  function keepSceneBackdropHidden(): void {
    if (sceneBackdropWatching) return;
    sceneBackdropWatching = true;
    const step = (): void => {
      if (!sceneBackdropWatching) return;
      if (ownBackgroundMounted() && ownPictureReady()) suppressNativeGameBackground();
      tasks.later(step, HALL_BACKDROP_REAPPLY_MS);
    };
    tasks.later(step, HALL_BACKDROP_REAPPLY_MS);
  }

  function applyPresentationFilter(typeNum: number): void {
    if (!sprite) return;
    const ColorFilter = laya()?.ColorFilter as (new (matrix: number[]) => unknown) | undefined;
    if (!ColorFilter) return;
    sprite.filters = typeNum === BACKGROUND_RESOURCE_TYPE_VIDEO ? null : [new ColorFilter(BACKGROUND_DIM_MATRIX)];
  }

  function resolveEffectClass(kind: EffectClassKind): EffectConstructor | null {
    const cached = effectClasses.get(kind);
    if (cached) return cached;
    const selfSeatUi = asRecord(locator.gameScene()?.SelfSeatUi);
    try {
      const effect = asRecord(callMethod(selfSeatUi, 'getEffectType', kind === 'BaseEffect' ? 2 : 4));
      if (typeof effect?.constructor === 'function') {
        effectClasses.set(kind, effect.constructor as EffectConstructor);
        return effectClasses.get(kind)!;
      }
    } catch {
      // 回退到皮肤详情窗口。
    }
    if (kind === 'BaseEffect') {
      const prototype = locator.baseEffectPrototype();
      if (typeof prototype?.constructor === 'function') {
        effectClasses.set(kind, prototype.constructor as EffectConstructor);
        return effectClasses.get(kind)!;
      }
    }
    captureClassesFromSkinInfoWindow();
    return effectClasses.get(kind) ?? null;
  }

  /** 大厅没有座位时，临时建一个皮肤详情窗口读取特效类。 */
  function captureClassesFromSkinInfoWindow(): void {
    const win = locator.createInstance('SkinInfoWindow');
    const bigSprites = asRecord(win?.skinBigSps);
    if (!win || !bigSprites) return;
    try {
      Object.assign(win, { skinData: { skinBaseVo: {} }, generalinfo: { ItemID: 1 } });
      callMethod(win, 'showRightInfo');
      callMethod(bigSprites, 'CreateBgEffect');
      callMethod(bigSprites, 'CreateSpineEffect');
      rememberEffectClass('BaseEffect', asRecord(bigSprites.bgEffect)?.constructor);
      rememberEffectClass('BaseSpineEffect', asRecord(bigSprites.spineBg)?.constructor);
    } catch {
      // 取不到时该类型背景无法显示。
    } finally {
      try {
        callMethod(win, 'destroy', true);
      } catch {
        // 忽略临时窗口销毁失败。
      }
    }
  }

  function rememberEffectClass(kind: EffectClassKind, constructor: unknown): void {
    if (typeof constructor === 'function') effectClasses.set(kind, constructor as EffectConstructor);
  }

  function clearAction(): void {
    actionToken += 1;
    actionEffects.splice(0).forEach((effect) => callMethod(effect, 'destroy'));
    Object.values(idleEffects).forEach((effect) => {
      effect.visible = true;
    });
  }

  function createVideoElement(): HTMLVideoElement {
    return globalObject.document!.createElement('video');
  }

  function mountVideoToDom(video: HTMLVideoElement): void {
    const body = globalObject.document?.body;
    if (!body || video.isConnected) return;
    const edge = BACKGROUND_VIDEO_KEEPALIVE_EDGE_PX;
    // 必须留在画面内，浏览器才持续解码。放到画面外时，过一会儿视频会被停掉，背景就卡住。
    video.style.cssText = [
      'position:fixed',
      'left:0',
      'top:0',
      `width:${edge}px`,
      `height:${edge}px`,
      `opacity:${BACKGROUND_VIDEO_KEEPALIVE_OPACITY}`,
      'pointer-events:none',
      'z-index:-1'
    ].join(';');
    body.appendChild(video);
  }

  function clearVideoFrameLoop(): void {
    videoFrameLoop = false;
    if (videoFrameRaf) {
      const cancel = globalObject.cancelAnimationFrame?.bind(globalObject) ?? globalThis.cancelAnimationFrame;
      cancel(videoFrameRaf);
      videoFrameRaf = 0;
    }
    const timer = layaTimer();
    const clear = timer?.clear;
    if (typeof clear === 'function') clear.call(timer, resizeOwner, drawVideoFrameOnTick);
  }

  function startVideoFrameLoop(): void {
    clearVideoFrameLoop();
    videoFrameLoop = true;
    const timer = layaTimer();
    const frameLoop = timer?.frameLoop;
    const loop = timer?.loop;
    if (typeof frameLoop === 'function') {
      frameLoop.call(timer, 1, resizeOwner, drawVideoFrameOnTick);
      return;
    }
    if (typeof loop === 'function') {
      loop.call(timer, 1, resizeOwner, drawVideoFrameOnTick);
      return;
    }
    const raf = globalObject.requestAnimationFrame?.bind(globalObject) ?? globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') return;
    const tick = (): void => {
      if (!videoFrameLoop || !videoElement) {
        videoFrameRaf = 0;
        return;
      }
      drawVideoFrameOnTick();
      videoFrameRaf = raf(tick);
    };
    videoFrameRaf = raf(tick);
  }

  function pauseVideoPlayback(): void {
    clearVideoFrameLoop();
    try {
      videoElement?.pause();
    } catch {
      // 忽略暂停失败。
    }
  }

  function stopVideoPlayback(): void {
    clearVideoFrameLoop();
    lastVideoFrameTime = -1;
    lastVideoUploadAt = Number.NEGATIVE_INFINITY;
    videoFirstFrameDrawn = false;
    videoUsesCanvas = false;
    videoCanvas = null;
    videoCanvasCtx = null;
    videoDisplaySprite = null;
    videoTexture = null;
    videoDrawSize = { width: 0, height: 0 };
    if (videoElement) {
      try {
        videoElement.pause();
        videoElement.removeAttribute('src');
        videoElement.load();
        videoElement.remove();
      } catch {
        // 忽略销毁失败。
      }
      videoElement = null;
    }
    if (videoBitmap) {
      try {
        callMethod(videoBitmap, 'destroy', false);
      } catch {
        // 忽略纹理销毁失败。
      }
      videoBitmap = null;
    }
  }

  function layoutFlatBackground(width: number, height: number): void {
    const flat = asRecord(sprite?.bg);
    if (!flat) return;
    if (typeof flat.posInteger === 'function') callMethod(flat, 'posInteger', -width / 2, -height / 2);
    else if (typeof flat.pos === 'function') callMethod(flat, 'pos', -width / 2, -height / 2);
    else {
      flat.x = -width / 2;
      flat.y = -height / 2;
    }
    if (typeof flat.size === 'function') callMethod(flat, 'size', width, height);
  }

  /** 视频帧贴到 SgsFlatImage；子 Sprite 的 graphics 在局内不显示。 */
  function redrawVideoTexture(): void {
    const texture = videoTexture;
    const flat = asRecord(sprite?.bg);
    if (!texture || !flat) return;
    const { width, height } = videoDrawSize;
    setFlatBackgroundVisible(true);
    flat.texture = texture;
    flat.skin = null;
    layoutFlatBackground(width, height);
    if (typeof flat.repaint === 'function') callMethod(flat, 'repaint');
  }

  /** 视频贴图只有在「开始播放」之后才会把画面传给显卡，不调用的话整张图是黑的。 */
  function enableVideoBitmapUpload(bitmap: UnknownRecord): void {
    if (typeof bitmap.videoPlay === 'function') {
      try {
        callMethod(bitmap, 'videoPlay');
      } catch {
        // 视频已经在播，忽略重复播放失败。
      }
    }
    bitmap.updatable = true;
  }

  function updateVideoBitmapData(bitmap: UnknownRecord): void {
    if (typeof bitmap._updateVideoData === 'function') callMethod(bitmap, '_updateVideoData');
    else if (typeof bitmap.onVideoMetaLoaded === 'function') callMethod(bitmap, 'onVideoMetaLoaded');
  }

  function refreshCanvasVideoTexture(): void {
    const video = videoElement;
    const canvas = videoCanvas;
    const ctx = videoCanvasCtx;
    const texture = videoTexture;
    if (!video || !canvas || !ctx || !texture || video.readyState < 2) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const bitmap = asRecord(texture.bitmap ?? texture);
    if (bitmap) bitmap.lock = false;
  }

  function drawVideoFrame(): void {
    const video = videoElement;
    if (!video || video.readyState < 2) return;
    if (video.currentTime === lastVideoFrameTime) return;
    lastVideoFrameTime = video.currentTime;
    lastVideoUploadAt = performance.now();
    videoFirstFrameDrawn = true;
    if (videoUsesCanvas) refreshCanvasVideoTexture();
    else {
      const bitmap = videoBitmap;
      if (!bitmap) return;
      updateVideoBitmapData(bitmap);
    }
    redrawVideoTexture();
    callMethod(sprite, 'repaint');
    if (ownPictureReady()) revealOwnBackground();
  }

  let videoResumeAt = 0;

  /** 浏览器会把正在播的视频停掉。背景还该显示时，隔一会儿再让它继续播。 */
  function keepVisibleVideoPlaying(): void {
    const video = videoElement;
    if (!video || !displayAllowed || !videoFrameLoop) return;
    if (!video.paused && !video.ended && !video.error) return;
    const now = performance.now();
    if (now - videoResumeAt < BACKGROUND_VIDEO_RESUME_INTERVAL_MS) return;
    videoResumeAt = now;
    const source = video.currentSrc || video.src;
    void (async () => {
      try {
        if (video.error && source) {
          video.removeAttribute('src');
          video.load();
          video.src = source;
          video.load();
        }
        await video.play();
      } catch {
        // 这一轮没播起来，下一轮间隔过了再试。
      }
    })();
  }

  /** 播放中视频的当前时间每帧都在变，帧循环不限次数的话，屏幕刷新多快就要往显卡传多少次。 */
  function drawVideoFrameOnTick(): void {
    keepVisibleVideoPlaying();
    if (performance.now() - lastVideoUploadAt < BACKGROUND_VIDEO_MIN_FRAME_INTERVAL_MS) return;
    drawVideoFrame();
  }

  async function resumeVideoPlayback(): Promise<void> {
    if (Number(resource.type) !== BACKGROUND_RESOURCE_TYPE_VIDEO || !videoElement) return;
    if (!videoUsesCanvas && !videoBitmap) return;
    // 挂回背景层只由显示流程做；这里自己挂的话，收起之后迟到的一次续播会把背景挂回大厅。
    if (!displayAllowed || !ownSpriteAttached()) return;
    layout();
    await startVideoElementPlayback(videoElement);
    if (!displayAllowed || !ownSpriteAttached()) {
      pauseVideoPlayback();
      return;
    }
    if (videoBitmap) enableVideoBitmapUpload(videoBitmap);
    lastVideoFrameTime = -1;
    if (videoUsesCanvas) refreshCanvasVideoTexture();
    else if (videoBitmap) updateVideoBitmapData(videoBitmap);
    redrawVideoTexture();
    drawVideoFrame();
    startVideoFrameLoop();
  }

  function clearContent(): void {
    // 换资源后旧图已被清空；新图未加载完成时不能沿用“已经显示”的状态藏掉官方底图。
    wallpaperPresented = false;
    if (sprite) sprite.visible = false;
    restoreNativeGameBackground();
    stopVideoPlayback();
    clearAction();
    idleEffects = {};
    const flat = asRecord(sprite?.bg);
    const destroyTargets: UnknownRecord[] = [];
    const count = Number(sprite?.numChildren ?? 0);
    for (let index = 0; index < count; index += 1) {
      const child = asRecord(callMethod(sprite, 'getChildAt', index));
      if (child && child !== flat) destroyTargets.push(child);
    }
    for (const child of destroyTargets) {
      callMethod(child, 'removeSelf');
      callMethod(child, 'destroy');
    }
    if (flat) {
      flat.__xcStaticLoadToken = Number(flat.__xcStaticLoadToken || 0) + 1;
      flat.skin = null;
      flat.texture = null;
      flat.visible = true;
    }
    spriteUrl = '';
    spriteSourceUrl = '';
    spriteType = BACKGROUND_RESOURCE_TYPE_IMAGE;
  }

  function relayoutFromFlatTexture(this: UnknownRecord): void {
    const flat = asRecord(this);
    if (!flat) return;
    const texture = asRecord(flat.texture);
    const textureWidth = Number(texture?.width ?? flat.width);
    const textureHeight = Number(texture?.height ?? flat.height);
    if (!(textureWidth > 0 && textureHeight > 0)) return;
    spriteSize = { width: textureWidth, height: textureHeight };
    revealOwnBackground();
  }

  function armStaticLayout(flat: UnknownRecord): void {
    const event = layaEvent()?.COMPLETE;
    if (!event) return;
    callMethod(flat, 'off', event, resizeOwner, relayoutFromFlatTexture);
    callMethod(flat, 'once', event, resizeOwner, relayoutFromFlatTexture);
  }

  /**
   * Laya 自带的 Image 加载完图后不会发完成事件，只有贴图自己会发就绪事件。
   * 不监听的话，图加载好了也没人去显示，精灵一直是隐藏的。
   */
  function armTextureReadyLayout(flat: UnknownRecord): void {
    const texture = asRecord(flat.texture);
    const event = layaEvent()?.READY;
    if (!texture || !event) return;
    const onReady = () => {
      if (asRecord(sprite?.bg) !== flat) return;
      relayoutFromFlatTexture.call(flat);
    };
    if (typeof texture.getIsReady === 'function' && callMethod(texture, 'getIsReady') === true) {
      onReady();
      return;
    }
    callMethod(texture, 'once', event, flat, onReady);
  }

  /** 返回 false 表示建不出平面图，没有画上任何东西。 */
  function drawStatic(url: string, width: number, height: number): boolean {
    if (!sprite) return false;
    const flat = ensureFlatBackgroundImage();
    if (!flat) return false;
    setFlatBackgroundVisible(true);
    const measured = resolveBackgroundSourceSize(0, 0, Number(width), Number(height));
    if (measured.width > 0 && measured.height > 0) spriteSize = measured;
    const loader = asRecord(laya()?.loader);
    const Handler = asRecord(laya()?.Handler);
    if (typeof loader?.load !== 'function' || typeof Handler?.create !== 'function') return false;
    const token = Number(flat.__xcStaticLoadToken || 0) + 1;
    flat.__xcStaticLoadToken = token;
    let finished = false;
    const current = () => flat.__xcStaticLoadToken === token && asRecord(sprite?.bg) === flat && flat.destroyed !== true;
    const complete = callMethod(Handler, 'create', flat, (loaded: unknown) => {
      if (finished || !current()) return;
      const texture = asRecord(loaded);
      if (!(Number(texture?.width) > 0 && Number(texture?.height) > 0)) return;
      finished = true;
      flat.texture = texture;
      relayoutFromFlatTexture.call(flat);
    });
    try {
      // 不再走 Image/SgsFlatImage/Sprite 各版本不同的 loadImage 签名。
      // blob 地址没有扩展名，必须明确指定 IMAGE，回调后直接绑定完整 Texture。
      const pending = callMethod(loader, 'load', url, complete, null, asRecord(laya()?.Loader)?.IMAGE ?? 'image');
      if (typeof asRecord(pending)?.then === 'function') {
        void Promise.resolve(pending).then((texture: unknown) => callMethod(complete, 'runWith', texture)).catch((error: unknown) => {
          if (current() && !finished) console.warn('[小抄背景] 静态贴图加载失败:', error);
        });
      }
    } catch (error) {
      console.warn('[小抄背景] 静态贴图加载失败:', error);
      return false;
    }
    tasks.later(() => {
      if (!current() || finished) return;
      flat.__xcStaticLoadToken = token + 1;
      restoreNativeGameBackground();
      console.warn('[小抄背景] 静态贴图未就绪，已保留官方背景');
    }, BACKGROUND_MEDIA_PROBE_TIMEOUT_MS);
    placeFlatAtSpriteCenter(flat, measured.width, measured.height);
    layout();
    return true;
  }

  async function waitVideoFrameReady(video: HTMLVideoElement): Promise<void> {
    if (video.readyState >= 2) return;
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        cleanup();
        reject(new Error('视频加载超时，已恢复官方底图'));
      }, BACKGROUND_MEDIA_PROBE_TIMEOUT_MS);
      const onReady = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('视频解码失败，已恢复官方底图'));
      };
      const cleanup = () => {
        window.clearTimeout(timeout);
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('canplay', onReady);
        video.removeEventListener('error', onError);
      };
      video.addEventListener('loadeddata', onReady);
      video.addEventListener('canplay', onReady);
      video.addEventListener('error', onError);
    });
  }

  async function startVideoElementPlayback(video: HTMLVideoElement): Promise<void> {
    const tryPlay = async (): Promise<boolean> => {
      try {
        await video.play();
        return !video.paused;
      } catch {
        return false;
      }
    };
    if (await tryPlay()) return;
    await new Promise<void>((resolve) => {
      const onCanPlay = () => {
        video.removeEventListener('canplay', onCanPlay);
        void tryPlay().finally(resolve);
      };
      video.addEventListener('canplay', onCanPlay);
      window.setTimeout(() => {
        video.removeEventListener('canplay', onCanPlay);
        void tryPlay().finally(resolve);
      }, 500);
    });
  }

  function configureBackgroundVideo(video: HTMLVideoElement): void {
    video.muted = true;
    video.defaultMuted = true;
    video.loop = true;
    video.autoplay = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.setAttribute('playsinline', 'true');
    video.setAttribute('webkit-playsinline', 'true');
    video.setAttribute('muted', 'true');
  }

  async function prepareBackgroundVideo(url: string, width: number, height: number): Promise<{
    video: HTMLVideoElement;
    drawWidth: number;
    drawHeight: number;
  } | null> {
    stopVideoPlayback();
    const video = createVideoElement();
    configureBackgroundVideo(video);
    videoElement = video;
    mountVideoToDom(video);
    video.src = url;
    video.load();
    try {
      await waitVideoFrameReady(video);
    } catch (error) {
      console.warn('[皮肤背景]', error instanceof Error ? error.message : error);
      stopVideoPlayback();
      restoreNativeGameBackground();
      return null;
    }
    if (videoElement !== video || video.error) {
      stopVideoPlayback();
      return null;
    }
    const drawWidth = video.videoWidth > 0 ? video.videoWidth : width;
    const drawHeight = video.videoHeight > 0 ? video.videoHeight : height;
    if (!drawWidth || !drawHeight) {
      stopVideoPlayback();
      return null;
    }
    spriteSize = { width: drawWidth, height: drawHeight };
    videoDrawSize = { width: drawWidth, height: drawHeight };
    return { video, drawWidth, drawHeight };
  }

  async function finalizeBackgroundVideo(video: HTMLVideoElement): Promise<boolean> {
    await startVideoElementPlayback(video);
    // 等播放期间被收起时视频会被暂停，这不算放不了。
    if (videoElement !== video || video.error || (video.paused && displayAllowed)) {
      stopVideoPlayback();
      return false;
    }
    lastVideoFrameTime = -1;
    drawVideoFrame();
    // 这一页不显示时画上第一帧就停住，等能显示时再接着放。
    if (displayAllowed) startVideoFrameLoop();
    else pauseVideoPlayback();
    return true;
  }

  function createCanvasVideoTexture(
    TextureClass: new (source: unknown) => UnknownRecord,
    canvas: HTMLCanvasElement,
    drawWidth: number,
    drawHeight: number
  ): UnknownRecord {
    const fromStatic = callMethod(TextureClass, 'create', canvas, 0, 0, drawWidth, drawHeight);
    if (fromStatic) return fromStatic as UnknownRecord;
    return new TextureClass(canvas);
  }

  async function attachVideoTexturePanel(
    video: HTMLVideoElement,
    width: number,
    height: number
  ): Promise<boolean> {
    const VideoTextureClass = laya()?.VideoTexture as (new () => UnknownRecord) | undefined;
    const TextureClass = laya()?.Texture as (new (source: unknown) => UnknownRecord) | undefined;
    if (!VideoTextureClass || !TextureClass || !sprite || !ensureFlatBackgroundImage()) return false;
    if (video.readyState < 2 || video.error) return false;

    const drawWidth = video.videoWidth > 0 ? video.videoWidth : width;
    const drawHeight = video.videoHeight > 0 ? video.videoHeight : height;
    if (!drawWidth || !drawHeight) return false;
    spriteSize = { width: drawWidth, height: drawHeight };
    videoDrawSize = { width: drawWidth, height: drawHeight };

    const bitmap = new VideoTextureClass();
    bitmap.video = video;
    videoBitmap = bitmap;
    videoTexture = new TextureClass(bitmap);
    videoDisplaySprite = null;
    enableVideoBitmapUpload(bitmap);
    updateVideoBitmapData(bitmap);
    redrawVideoTexture();
    return finalizeBackgroundVideo(video);
  }

  async function drawVideoFromCanvas(url: string, width: number, height: number): Promise<boolean> {
    const documentObject = globalObject.document;
    const TextureClass = laya()?.Texture as
      | (new (source: unknown) => UnknownRecord)
      | undefined;
    if (!documentObject || !TextureClass || !sprite || !ensureFlatBackgroundImage()) return false;

    try {
      const prepared = await prepareBackgroundVideo(url, width, height);
      if (!prepared) return false;
      const { video, drawWidth, drawHeight } = prepared;
      mountVideoToDom(video);

      const canvas = documentObject.createElement('canvas');
      canvas.width = drawWidth;
      canvas.height = drawHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        stopVideoPlayback();
        return false;
      }

      videoUsesCanvas = true;
      videoCanvas = canvas;
      videoCanvasCtx = ctx;
      videoTexture = createCanvasVideoTexture(TextureClass, canvas, drawWidth, drawHeight);
      videoDisplaySprite = null;
      refreshCanvasVideoTexture();
      redrawVideoTexture();
      return finalizeBackgroundVideo(video);
    } catch (error) {
      console.warn('[皮肤背景] canvas 视频背景失败:', error);
      stopVideoPlayback();
      return false;
    }
  }

  async function drawVideoFromVideoTexture(url: string, width: number, height: number): Promise<boolean> {
    const VideoTextureClass = laya()?.VideoTexture as (new () => UnknownRecord) | undefined;
    const TextureClass = laya()?.Texture as (new (source: unknown) => UnknownRecord) | undefined;
    const SpriteClass = laya()?.Sprite as (new () => UnknownRecord) | undefined;
    if (!VideoTextureClass || !TextureClass || !SpriteClass || !sprite) {
      console.warn('[皮肤背景] 当前环境不支持 VideoTexture，无法播放视频背景');
      return false;
    }

    try {
      const prepared = await prepareBackgroundVideo(url, width, height);
      if (!prepared) return false;
      return attachVideoTexturePanel(prepared.video, width, height);
    } catch (error) {
      console.warn('[皮肤背景] VideoTexture 视频背景失败:', error);
      stopVideoPlayback();
      return false;
    }
  }

  async function drawVideo(url: string, width: number, height: number): Promise<boolean> {
    if (await drawVideoFromVideoTexture(url, width, height)) return true;
    if (url.startsWith('blob:')) {
      console.warn('[皮肤背景] VideoTexture 不可用，尝试 canvas 回退');
      return drawVideoFromCanvas(url, width, height);
    }
    console.warn('[皮肤背景] VideoTexture 不可用，尝试 canvas 回退');
    return drawVideoFromCanvas(url, width, height);
  }

  /** 返回 false 表示找不到特效类，没有画上任何东西。 */
  function drawEffects(url: string, type: number, width: number, height: number): boolean {
    const EffectClass = resolveEffectClass(type === BACKGROUND_RESOURCE_TYPE_SK_EFFECT ? 'BaseEffect' : 'BaseSpineEffect');
    if (!EffectClass || !sprite) return false;
    const group = idleEffects;
    const extension = type === BACKGROUND_RESOURCE_TYPE_SK_EFFECT ? 'sk' : 'json';
    const [parts, action] = type === BACKGROUND_RESOURCE_TYPE_SPINE
      ? [['beijing', 'daiji', 'qianjing'], 'DaiJi']
      : [['beijing', 'xingxiang'], 'play'];
    for (const part of parts) {
      const effect = new EffectClass();
      callMethod(sprite, 'addChild', effect);
      effect.AutoReleaseRes = true;
      idleEffects[part] = effect;
      const loadedEvent = asRecord(EffectClass)?.[
        type === BACKGROUND_RESOURCE_TYPE_SK_EFFECT ? 'ANIMATION_LOAD_COMPLETE' : 'SPINE_EFFECT_LOAD_COMPLETE'
      ];
      const ready = () => {
        if (idleEffects[part] !== effect || effect.destroyed === true) return;
        effect.__xcBackgroundReady = true;
        layout();
        revealOwnBackground();
      };
      if (loadedEvent) callMethod(effect, 'once', loadedEvent, resizeOwner, ready);
      // 新版背景层的动作名来自各皮肤配置，不一定叫 DaiJi；索引 0 可播放其实际动作。
      const partAction = type === BACKGROUND_RESOURCE_TYPE_SPINE && part === 'beijing' ? 0 : action;
      callMethod(effect, 'InitEffect', `${url}/${part}.${extension}`, partAction, true, false);
      callMethod(effect, 'playEffect');
      if (effect.inited === true) ready();
      if (type === BACKGROUND_RESOURCE_TYPE_SK_EFFECT && width > 0 && height > 0) {
        callMethod(effect, 'size', width, height);
      }
    }
    tasks.later(() => {
      if (idleEffects !== group) return;
      if (!ownPictureReady()) {
        wallpaperPresented = false;
        if (sprite) sprite.visible = false;
        restoreNativeGameBackground();
        console.warn('[小抄背景] 动态皮肤未就绪，已保留官方背景:', url);
      }
    }, BACKGROUND_MEDIA_PROBE_TIMEOUT_MS);
    return true;
  }

  function commitNativeSuppressionOrRestore(): boolean {
    // 画好了，只是这一页不显示：算设置成功，等能显示时再盖住游戏底图。
    if (!displayAllowed) return true;
    if (!ownPictureReady() && !wallpaperPresented) {
      if (sprite) sprite.visible = false;
      restoreNativeGameBackground();
      return false;
    }
    if (!ownBackgroundMounted()) {
      // 图还挂在背景层上时，结算重建默认底图不能先把官方图放出来。
      if (ownSpriteAttached() || wallpaperPresented) {
        if (sprite && wallpaperPresented) sprite.visible = true;
        suppressNativeGameBackground();
        startNativeWallpaperHold();
        return true;
      }
      restoreNativeGameBackground();
      return false;
    }
    if (!ownPictureReady()) {
      if (wallpaperPresented) {
        if (sprite && wallpaperPresented) sprite.visible = true;
        suppressNativeGameBackground();
        startNativeWallpaperHold();
        return true;
      }
      if (sprite) sprite.visible = false;
      restoreNativeGameBackground();
      return false;
    }
    wallpaperPresented = true;
    raiseSpriteAboveWallpaper();
    suppressNativeGameBackground();
    startNativeWallpaperHold();
    applyStageBackdrop(true);
    return true;
  }

  async function setBackground(
    next: Partial<BackgroundResource> = resource,
    persist = true,
    persistedUrl = ''
  ): Promise<boolean> {
    const { url, type = 0, width = 0, height = 0 } = next;
    if (!url) return false;
    if (isUploadedBackgroundUrl(url)) {
      const playable = await options.resolveUploaded?.(next);
      if (!playable?.url || isUploadedBackgroundUrl(playable.url)) return false;
      return setBackground(playable, persist, url);
    }
    const initPromise = tasks.poll(() => backgroundLayer() && init(), 160, 500);
    if (!(await initPromise)) {
      options.releaseRetiredBlobs?.(spriteUrl);
      return false;
    }
    const typeNum = Number(type);
    const drawnFromSameSource = Boolean(spriteSourceUrl) && spriteSourceUrl === url;
    const reapply = needsBackgroundReapply() || (spriteUrl !== url && !drawnFromSameSource);
    if (reapply) {
      clearContent();
      spriteType = typeNum || BACKGROUND_RESOURCE_TYPE_IMAGE;
      spriteSize = { width: Number(width), height: Number(height) };
      let applied = false;
      if (typeNum === BACKGROUND_RESOURCE_TYPE_IMAGE) {
        applied = drawStatic(url, Number(width), Number(height));
      } else if (typeNum === BACKGROUND_RESOURCE_TYPE_VIDEO) {
        applied = await drawVideo(url, Number(width), Number(height));
        if (!applied) restoreNativeGameBackground();
      } else {
        applied = drawEffects(url, typeNum, Number(width), Number(height));
      }
      if (!applied) {
        restoreNativeGameBackground();
        options.releaseRetiredBlobs?.(spriteUrl);
        return false;
      }
      applyPresentationFilter(typeNum);
      revealOwnBackground();
      if (ownPictureReady() && !commitNativeSuppressionOrRestore()) {
        options.releaseRetiredBlobs?.(spriteUrl);
        return false;
      }
      const keptUrl = persistedUrl && (typeNum === BACKGROUND_RESOURCE_TYPE_IMAGE || isUploadedBackgroundUrl(persistedUrl))
        ? persistedUrl
        : url;
      spriteUrl = url;
      spriteSourceUrl = keptUrl === url ? '' : keptUrl;
      resource = { url: keptUrl, type: typeNum, width: Number(width), height: Number(height) };
      if (persist) store.saveResource(resource as BackgroundResource);
      options.releaseRetiredBlobs?.(spriteUrl);
    } else if (typeNum === BACKGROUND_RESOURCE_TYPE_VIDEO) {
      applyPresentationFilter(typeNum);
      revealOwnBackground();
      if (ownPictureReady() && !commitNativeSuppressionOrRestore()) {
        options.releaseRetiredBlobs?.(spriteUrl);
        return false;
      }
      await resumeVideoPlayback();
    } else {
      applyPresentationFilter(typeNum);
      revealOwnBackground();
      if (ownPictureReady() && !commitNativeSuppressionOrRestore()) {
        options.releaseRetiredBlobs?.(spriteUrl);
        return false;
      }
    }
    options.releaseRetiredBlobs?.(spriteUrl);
    return true;
  }

  function removeActionEffect(effect: UnknownRecord, idleKey: string, token: number): void {
    if (token !== actionToken) return;
    const index = actionEffects.indexOf(effect);
    if (index >= 0) actionEffects.splice(index, 1);
    callMethod(effect, 'destroy');
    if (idleEffects[idleKey]) idleEffects[idleKey].visible = true;
  }

  function playAction(name: string): boolean {
    if (!sprite?._parent || Number(resource.type) !== BACKGROUND_RESOURCE_TYPE_SPINE || !ACTIONS.includes(name)) {
      return false;
    }
    const SpineClass = resolveEffectClass('BaseSpineEffect');
    if (!SpineClass || actionEffects.length) return false;
    clearAction();
    const token = actionToken;
    const parts = name === 'ChuChang' ? ['daiji', 'qianjing'] : ['xingxiang', 'qianjing'];
    const [first] = parts;
    for (const part of parts) {
      if (token !== actionToken) break;
      const idleKey = part === 'xingxiang' ? 'daiji' : part;
      if (idleEffects[idleKey]) idleEffects[idleKey].visible = false;
      const effect = new SpineClass();
      actionEffects.push(effect);
      callMethod(sprite, 'addChild', effect);
      effect.AutoReleaseRes = true;
      const done = () => {
        if (token !== actionToken) return;
        if (part === first) clearAction();
        else removeActionEffect(effect, idleKey, token);
      };
      callMethod(effect, 'once', layaEvent()?.STOPPED, resizeOwner, done);
      const loseEvent = (SpineClass as unknown as UnknownRecord).PLAY_NAME_LOSE;
      if (loseEvent) callMethod(effect, 'once', loseEvent, resizeOwner, done);
      callMethod(effect, 'InitEffect', `${resource.url}/${part}.json`, name, false);
      if (token !== actionToken) break;
      callMethod(effect, 'playEffect');
    }
    return true;
  }

  function clearBackground(forget = false): void {
    wallpaperPresented = false;
    stopNativeWallpaperHold(false);
    restoreNativeGameBackground();
    clearContent();
    resource = {};
    if (!forget) return;
    store.clearResource();
    const layer = locator.layer('BackgroundLayer');
    detachOwnSprite();
    if (layer && layer[SPRITE_MARKER] === sprite) delete layer[SPRITE_MARKER];
    sprite = undefined;
  }

  setNativeWallpaperCover(coverNativeWallpaperNow);
  setNativeWallpaperCovered(nativeWallpaperCoveredNow);
  setPresentedWallpaperUrl(presentedWallpaperUrlNow);

  return {
    get resource() {
      return resource;
    },
    hasBackground: () => Boolean(resource.url || sprite || store.loadResource().url),
    setBackground,
    isMounted() {
      return isLayerAttached();
    },
    isLayerAttached() {
      return isLayerAttached();
    },
    async setEnabled(enabled) {
      displayAllowed = enabled;
      if (!enabled) {
        wallpaperPresented = false;
        stopNativeWallpaperHold(false);
      }
      if (enabled) {
        reloadStoredResource();
        if (!resource.url) return false;
        return setBackground();
      }
      if (sprite) sprite.visible = false;
      pauseVideoPlayback();
      clearAction();
      detachOwnSprite();
      restoreNativeGameBackground();
      return true;
    },
    syncSceneVisibility,
    reloadStoredResource,
    clearBackground,
    playAction,
    rememberEffectClass,
    dispose() {
      setNativeWallpaperCover(null);
      setNativeWallpaperCovered(null);
      setPresentedWallpaperUrl(null);
      stopNativeWallpaperHold(false);
      restoreNativeGameBackground();
      clearContent();
      detachOwnSprite();
      const stage = asRecord(laya()?.stage);
      if (resizeBound && onLayoutResize) {
        callMethod(stage, 'off', layaEvent()?.RESIZE, resizeOwner, onLayoutResize);
        globalObject.removeEventListener?.('resize', onLayoutResize);
      }
      onLayoutResize = null;
      resizeBound = false;
    }
  };
}
