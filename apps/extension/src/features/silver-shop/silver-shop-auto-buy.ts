/**
 * 商城“银两”页签的银两商城：只为指定限购商品提供按账号自动购买。
 * 勾选写进账号配置随账号同步；勾选后自动用银两买到限购上限。
 */

import type { LayaObjectLocator, LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import { createLayaObjectLocator } from '../../adapters/laya-object-locator.ts';
import {
  CONFIG_ACCOUNT_SYNC_EVENT,
  type XiaochaoConfigStore
} from '../../config/config-store.ts';
import {
  SILVER_SHOP_AUTO_BUY_CONFIG_KEY,
  SILVER_SHOP_VIEW_CLASS
} from '../../const/silver-shop.ts';
import { readUserDataSelf, resolveGameAccountId } from '../../runtime/game-account-session.ts';
import type { GameEventBus } from '../../runtime/game-event-bus.ts';
import { createMethodPatcher } from '../../runtime/method-patch.ts';
import { everyInterval } from '../../runtime/shared-ticker.ts';
import {
  drawGameCheckbox,
  GAME_CHECKBOX_BOX_OFFSET,
  GAME_CHECKBOX_VISUAL_SIZE,
  GAME_SHOP_CHECKBOX_PALETTE
} from '../../ui/game-checkbox.ts';

type RecordLike = Record<string, unknown>;

interface PendingBuy {
  id: number;
  bought: number;
  count: number;
  silverBefore: number;
  success: boolean;
  balanceUpdated: boolean;
  sentAt: number;
}

interface ViewOverlay {
  hint: RecordLike | null;
  sprites: Map<RecordLike, RecordLike>;
}

const TARGET_GOOD_NAMES = ['欢乐豆', '菜篮子', '三国秀锦囊', '将魂'] as const;
const TARGET_GOOD_NAME_SET = new Set<string>(TARGET_GOOD_NAMES);
const SHOP_VIEW_UPDATE_METHOD = 'UpdateList';
const SHOP_WINDOW_NAME = 'ShopWindow';
const PREVIEW_WINDOW_NAME = 'SgxFPreviewWindow';
const GOODS_HAVE_BUY_COUNT_EVENT = 'GOODS_HAVE_BUY_COUNT';
const SHOP_BUY_ITEM_EVENT = 'SHOP_BUY_ITEM';
const SHOP_BUY_ITEM_ERROR_EVENT = 'SHOP_BUY_ITEM_ERROR';
const BUY_REPLY_EVENT = 'DbsCBuyShopogoodsRep';
const CURRENCY_CHANGE_EVENT = 'CURRENCY_CHANGE';
const BUY_RESULT_SUCCESS = 1;
const BUY_RESULT_NOT_ENOUGH_TONGQIAN = 5;
const BUY_PRICE_TYPE_YINLIANG = 1;
const BUY_DISCOUNT_FULL = 100;
const MAX_BUY_PER_REQUEST = 999;
const POLL_MS = 5_000;
const COUNT_REQUEST_COOLDOWN_MS = 10_000;
const PENDING_REFRESH_RETRY_MS = 5_000;
const PENDING_FINISH_TIMEOUT_MS = 10_000;
const PENDING_RESPONSE_TIMEOUT_MS = 30_000;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1_000;

const CHECKBOX_NAME = 'xcSilverShopAutoBuyCheck';
const HINT_NAME = 'xcSilverShopAutoBuyHint';
const HINT_TEXT = '勾选后自动购买至限购上限';
const CHECKBOX_SIZE = 20;
const CHECKBOX_GAP = 6;
const HINT_X = 74;
const HINT_Y = 10;
const HINT_FONT_SIZE = 13;
const HINT_COLOR = '#E4D5A0';
const CARD_TEXT_LEFT_MIN = 73;
const PRICE_CENTER_X = 140;
const PRICE_BASE_Y = 56;
const PRICE_LIMIT_BASE_Y = 53;

export interface SilverShopAutoBuyOptions {
  globalObject?: LayaRuntimeWindow;
  locator?: LayaObjectLocator;
  configStore: XiaochaoConfigStore;
  gameEvents?: GameEventBus;
}

function asRecord(value: unknown): RecordLike | null {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
    ? value as RecordLike
    : null;
}

function number(value: unknown): number {
  return Number(value);
}

function call(target: RecordLike | null, name: string, ...args: unknown[]): unknown {
  const method = target?.[name];
  return typeof method === 'function' ? method.apply(target, args) : undefined;
}

/** 商品名去掉空白和末尾的数量括号，如“欢乐豆(500)”按“欢乐豆”匹配。 */
export function normalizeSilverShopGoodName(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, '')
    .replace(/[（(][^()（）]*[)）]$/, '');
}

/** 只有这四个限购商品提供自动购买勾选框。 */
export function isSilverShopAutoBuyTarget(name: unknown): boolean {
  return TARGET_GOOD_NAME_SET.has(normalizeSilverShopGoodName(name));
}

function beijingDayKey(now = Date.now()): string {
  return new Date(now + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

export function installSilverShopAutoBuy(options: SilverShopAutoBuyOptions): () => void {
  const globalObject = options.globalObject ?? (window as LayaRuntimeWindow);
  const locator = options.locator ?? createLayaObjectLocator(globalObject);
  const configStore = options.configStore;
  const patcher = createMethodPatcher();
  const overlays = new WeakMap<RecordLike, ViewOverlay>();
  const trackedViews = new Set<RecordLike>();
  /** 打开过银两商城时记下商品配置，取配置失败时兜底。 */
  const knownGoods = new Map<number, RecordLike>();

  let owner = '';
  let shop: RecordLike | null = null;
  let proxy: RecordLike | null = null;
  let selfUser: RecordLike | null = null;
  let selected = new Set<number>();
  let countSynced = new Set<number>();
  let failed = new Set<number>();
  let insufficientAtSilver = new Map<number, number>();
  let lastCountRequestAt = 0;
  let pending: PendingBuy | null = null;
  let listeners: Array<() => void> = [];
  let hookedProto: RecordLike | null = null;
  let goodsConfigLookup: ((id: unknown) => unknown) | null = null;
  let lastDayKey = beijingDayKey();
  let disposed = false;

  function readSelectedIds(): Set<number> {
    const value = configStore.get(SILVER_SHOP_AUTO_BUY_CONFIG_KEY);
    return new Set(Array.isArray(value) ? value : []);
  }

  function saveSelectedIds(ids: ReadonlySet<number>): void {
    try {
      configStore.set(
        SILVER_SHOP_AUTO_BUY_CONFIG_KEY,
        [...ids].sort((left, right) => left - right)
      );
    } catch (error) {
      console.warn('[银两商城自动购买] 保存勾选失败:', error);
    }
  }

  function bind(target: RecordLike | null, event: string, handler: (payload: unknown) => void): void {
    const on = target?.on;
    const off = target?.off;
    if (typeof on !== 'function' || typeof off !== 'function') return;
    on.call(target, event, target, handler);
    listeners.push(() => off.call(target, event, target, handler));
  }

  function readSelf(): RecordLike | null {
    const fromUserData = asRecord(readUserDataSelf(globalObject));
    if (fromUserData) return fromUserData;
    const manager = locator.manager('UserInfoManger') ?? locator.manager('UserInfoManager');
    return asRecord(manager?.Self) ?? asRecord(manager?.self);
  }

  function readSilver(): number {
    const self = selfUser ?? readSelf();
    const nested = asRecord(self?.Self) ?? asRecord(self?.self);
    for (const value of [self?.GameMoney, self?.gameMoney, nested?.GameMoney, nested?.gameMoney]) {
      const silver = number(value);
      if (Number.isSafeInteger(silver) && silver >= 0) return silver;
    }
    const shopWindow = asRecord(locator.window(SHOP_WINDOW_NAME));
    const balanceItem = asRecord(shopWindow?.yinliangItem);
    for (const value of [balanceItem?.value, balanceItem?.figure]) {
      const silver = number(value);
      if (Number.isSafeInteger(silver) && silver >= 0) return silver;
    }
    return NaN;
  }

  function readBuyGoods(id: number): RecordLike | null {
    const candidates = [readGoodsConfig(id), knownGoods.get(id) ?? null];
    let fallback: RecordLike | null = null;
    for (const candidate of candidates) {
      if (!candidate || !isSilverShopAutoBuyTarget(candidate.name)) continue;
      if (number(candidate.tongqian) > 0 && number(candidate.LimitNums) > 0) return candidate;
      fallback ??= candidate;
    }
    return fallback;
  }

  function ensureGoodsConfigLookup(): ((id: unknown) => unknown) | null {
    if (goodsConfigLookup) return goodsConfigLookup;
    const existing = asRecord(locator.window(PREVIEW_WINDOW_NAME));
    let preview = existing;
    let created = false;
    if (!preview) {
      const classUtils = asRecord(globalObject.Laya?.ClassUtils);
      const getInstance = classUtils?.getInstance;
      if (typeof getInstance === 'function') {
        try {
          preview = asRecord(getInstance.call(classUtils, PREVIEW_WINDOW_NAME, null));
          created = preview !== null;
        } catch {
          preview = null;
        }
      }
    }
    const lookup = preview?.getGoodConfig;
    if (typeof lookup === 'function') goodsConfigLookup = lookup as (id: unknown) => unknown;
    if (created && preview && !preview.parent) {
      try {
        if (typeof preview.Close === 'function') preview.Close.call(preview);
        else if (typeof preview.destroy === 'function') preview.destroy.call(preview);
      } catch {
        // 离屏预览窗只是用来取配置，关闭失败不影响使用。
      }
    }
    return goodsConfigLookup;
  }

  function readGoodsConfig(id: number): RecordLike | null {
    const lookup = ensureGoodsConfigLookup();
    if (!lookup) return null;
    try {
      return asRecord(lookup(id));
    } catch {
      return null;
    }
  }

  function isGoodsInSellTime(goods: RecordLike): boolean {
    try {
      const value = goods.IsInSellTime;
      if (typeof value === 'function') return value.call(goods) !== false;
      return value !== false;
    } catch {
      return true;
    }
  }

  function requestCounts(ids: readonly number[], force = false): void {
    if (!owner || !shop || typeof shop.SendCcGoodsHaveBuyCountReqV2 !== 'function') return;
    const requested = ids.filter((id) => Number.isSafeInteger(id) && id > 0
      && (force || !countSynced.has(id)));
    if (!requested.length) return;
    const now = Date.now();
    if (!force && now - lastCountRequestAt < COUNT_REQUEST_COOLDOWN_MS) return;
    lastCountRequestAt = now;
    try {
      call(shop, 'SendCcGoodsHaveBuyCountReqV2', requested);
    } catch (error) {
      console.warn('[银两商城自动购买] 同步限购次数失败:', error);
    }
  }

  function finishPendingIfReady(): boolean {
    if (!pending || !pending.success || !shop) return false;
    const elapsed = Date.now() - pending.sentAt;
    const boughtNow = number(call(shop, 'GetLimitGoodsBuyCount', pending.id));
    const silverNow = readSilver();
    if (Number.isSafeInteger(silverNow) && silverNow !== pending.silverBefore) {
      pending.balanceUpdated = true;
    }
    const countUpdated = Number.isSafeInteger(boughtNow)
      && boughtNow >= pending.bought + pending.count;
    if (countUpdated && (pending.balanceUpdated || elapsed >= PENDING_FINISH_TIMEOUT_MS)) {
      pending = null;
      return true;
    }
    if (elapsed >= PENDING_FINISH_TIMEOUT_MS) {
      const id = pending.id;
      pending = null;
      countSynced.delete(id);
      requestCounts([id], true);
    }
    return false;
  }

  function onGoodsHaveBuyCount(data: unknown): void {
    if (disposed) return;
    const record = asRecord(data);
    const ids = Array.isArray(record?.baseid) ? record.baseid : [];
    for (const rawId of ids) {
      const id = number(rawId);
      if (Number.isSafeInteger(id) && id > 0) countSynced.add(id);
    }
    finishPendingIfReady();
    runBuy();
  }

  function completeBuySuccess(): void {
    if (disposed || !pending) return;
    pending.success = true;
    requestCounts([pending.id], true);
    finishPendingIfReady();
    runBuy();
  }

  function completeBuyFailure(result: number): void {
    if (disposed || !pending) return;
    const failedId = pending.id;
    pending = null;
    if (result === BUY_RESULT_NOT_ENOUGH_TONGQIAN) {
      const silver = readSilver();
      if (Number.isSafeInteger(silver)) insufficientAtSilver.set(failedId, silver);
      else failed.add(failedId);
    } else {
      failed.add(failedId);
    }
    requestCounts([failedId], true);
    runBuy();
  }

  function onBuyReply(payload: unknown): void {
    if (disposed || !pending) return;
    const protocol = asRecord(asRecord(payload)?.Protocol) ?? asRecord(payload);
    const replyId = number(protocol?.GoodsBaseID ?? protocol?.GoodsBaseId);
    if (Number.isSafeInteger(replyId) && replyId > 0 && replyId !== pending.id) return;
    const result = number(protocol?.Result ?? protocol?.result);
    if (result === BUY_RESULT_SUCCESS) completeBuySuccess();
    else completeBuyFailure(result);
  }

  function onShopBuyItem(goodsId: unknown): void {
    if (disposed || !pending) return;
    const id = number(goodsId);
    if (Number.isSafeInteger(id) && id > 0 && id !== pending.id) return;
    completeBuySuccess();
  }

  function onShopBuyError(result: unknown): void {
    if (disposed || !pending) return;
    completeBuyFailure(number(result));
  }

  function onCurrencyChange(): void {
    if (disposed) return;
    finishPendingIfReady();
    runBuy();
  }

  function buyViaNormalShopWindow(id: number, count: number): boolean {
    const classUtils = asRecord(globalObject.Laya?.ClassUtils);
    const getInstance = classUtils?.getInstance;
    if (typeof getInstance !== 'function') return false;
    let buyWindow: RecordLike | null = null;
    try {
      buyWindow = asRecord(getInstance.call(classUtils, 'NormalShopBuyWindow'));
    } catch (error) {
      console.warn('[银两商城自动购买] 创建购买窗口失败:', error);
      return false;
    }
    if (!buyWindow) return false;
    try {
      if (typeof buyWindow.Init === 'function') buyWindow.Init.call(buyWindow);
      call(
        buyWindow,
        'enterWindow',
        id,
        BUY_PRICE_TYPE_YINLIANG,
        null,
        null,
        0,
        { itemCtn: count }
      );
      call(buyWindow, 'confirmBuy');
      return true;
    } catch (error) {
      console.warn('[银两商城自动购买] 通过购买窗口下单失败:', error);
      return false;
    } finally {
      if (!buyWindow.parent && !buyWindow.destroyed && buyWindow.goodsBaseInfo) {
        try {
          if (typeof buyWindow.Close === 'function') buyWindow.Close.call(buyWindow);
          else if (typeof buyWindow.destroy === 'function') buyWindow.destroy.call(buyWindow, true);
        } catch {
          // 离屏购买窗只用于发送一次请求，关闭失败不影响结果。
        }
      }
    }
  }

  function sendBuy(
    id: number,
    price: number,
    count: number,
    bought: number,
    silverBefore: number
  ): void {
    pending = {
      id,
      bought,
      count,
      silverBefore,
      success: false,
      balanceUpdated: false,
      sentAt: Date.now()
    };
    let sent = buyViaNormalShopWindow(id, count);
    if (!sent && shop && proxy && typeof shop.GetBuyMsg === 'function' && typeof proxy.L === 'function') {
      try {
        const message = call(
          shop,
          'GetBuyMsg',
          id,
          count,
          BUY_DISCOUNT_FULL,
          BUY_PRICE_TYPE_YINLIANG,
          price,
          0,
          0,
          '',
          0
        );
        if (message) {
          call(proxy, 'L', message);
          sent = true;
        }
      } catch (error) {
        console.warn('[银两商城自动购买] 发送购买请求失败:', error);
      }
    }
    if (!sent) {
      pending = null;
      failed.add(id);
      console.warn('[银两商城自动购买] 无法发送购买请求:', id);
    }
  }

  function targetPriority(goods: RecordLike | null): number {
    if (!goods) return TARGET_GOOD_NAMES.length;
    const index = (TARGET_GOOD_NAMES as readonly string[])
      .indexOf(normalizeSilverShopGoodName(goods.name));
    return index >= 0 ? index : TARGET_GOOD_NAMES.length;
  }

  function runBuy(): void {
    if (disposed || !selected.size) return;
    const account = resolveGameAccountId(globalObject, locator);
    if (!account) return;
    if (owner && owner !== account) return;
    if (!owner) owner = account;
    if (pending) {
      finishPendingIfReady();
      return;
    }
    const items = [...selected]
      .map((id) => ({ id, goods: readBuyGoods(id) }))
      .sort((left, right) => (
        targetPriority(left.goods) - targetPriority(right.goods) || left.id - right.id
      ));
    for (const item of items) {
      const { id, goods } = item;
      if (failed.has(id)) continue;
      if (!goods) continue;
      if (!isGoodsInSellTime(goods)) continue;
      const price = number(goods.tongqian);
      const limit = number(goods.LimitNums);
      if (!Number.isSafeInteger(price) || price <= 0) continue;
      if (!Number.isSafeInteger(limit) || limit <= 0) continue;
      let bought = 0;
      if (shop && typeof shop.GetLimitGoodsBuyCount === 'function') {
        const current = number(call(shop, 'GetLimitGoodsBuyCount', id));
        if (Number.isSafeInteger(current) && current >= 0) bought = current;
      }
      if (!countSynced.has(id)) requestCounts([id]);
      const remaining = limit - bought;
      if (remaining <= 0) continue;
      const silver = readSilver();
      const hasSilver = Number.isSafeInteger(silver) && silver >= 0;
      if (hasSilver) {
        const blockedAtSilver = insufficientAtSilver.get(id);
        if (blockedAtSilver !== undefined) {
          if (silver <= blockedAtSilver) continue;
          insufficientAtSilver.delete(id);
        }
      }
      const affordable = hasSilver ? Math.floor(silver / price) : remaining;
      const count = Math.min(remaining, affordable, MAX_BUY_PER_REQUEST);
      if (count <= 0) {
        if (hasSilver) insufficientAtSilver.set(id, silver);
        continue;
      }
      sendBuy(id, price, count, bought, hasSilver ? silver : -1);
      return;
    }
  }

  function bindRuntime(
    account: string,
    nextShop: RecordLike | null,
    nextProxy: RecordLike | null,
    nextSelf: RecordLike | null
  ): void {
    const selfBindable = (value: RecordLike | null): boolean =>
      typeof value?.on === 'function' && typeof value?.off === 'function';
    const selfChanged = selfUser !== nextSelf
      && (selfBindable(nextSelf) || selfBindable(selfUser));
    if (owner === account && shop === nextShop && proxy === nextProxy && !selfChanged) {
      if (nextSelf) selfUser = nextSelf;
      return;
    }
    listeners.forEach((stop) => stop());
    listeners = [];
    owner = account;
    shop = nextShop;
    proxy = nextProxy;
    selfUser = nextSelf;
    selected = account ? readSelectedIds() : new Set();
    countSynced = new Set();
    failed = new Set();
    insufficientAtSilver = new Map();
    lastCountRequestAt = 0;
    pending = null;
    if (!account) return;
    if (shop) {
      bind(shop, GOODS_HAVE_BUY_COUNT_EVENT, onGoodsHaveBuyCount);
      bind(shop, SHOP_BUY_ITEM_EVENT, onShopBuyItem);
      bind(shop, SHOP_BUY_ITEM_ERROR_EVENT, onShopBuyError);
    }
    if (proxy) bind(proxy, BUY_REPLY_EVENT, onBuyReply);
    if (selfUser && selfBindable(selfUser)) bind(selfUser, CURRENCY_CHANGE_EVENT, onCurrencyChange);
    requestCounts([...selected]);
    runBuy();
  }

  function syncRuntime(): void {
    if (disposed) return;
    const account = resolveGameAccountId(globalObject, locator);
    bindRuntime(
      account,
      locator.manager('GameShopManager'),
      locator.manager('ServerProxy'),
      readSelf()
    );
  }

  function checkDayRollover(): void {
    const day = beijingDayKey();
    if (day === lastDayKey) return;
    lastDayKey = day;
    pending = null;
    failed.clear();
    insufficientAtSilver.clear();
    countSynced.clear();
    if (selected.size) requestCounts([...selected], true);
  }

  function isEligibleCard(item: RecordLike | null, goods: RecordLike | null): boolean {
    if (!item || !goods || !isSilverShopAutoBuyTarget(goods.name)) return false;
    const limit = number(goods.LimitNums);
    return Number.isSafeInteger(limit) && limit > 0;
  }

  function ensureHint(view: RecordLike, overlay: ViewOverlay): void {
    let hint = overlay.hint;
    if (hint?.destroyed) hint = null;
    if (!hint) {
      const Text = asRecord(globalObject.Laya)?.Text;
      if (typeof Text !== 'function') return;
      hint = asRecord(new (Text as new () => unknown)());
      if (!hint) return;
      hint.name = HINT_NAME;
      hint.mouseEnabled = false;
      hint.mouseThrough = true;
      hint.fontSize = HINT_FONT_SIZE;
      hint.color = HINT_COLOR;
      hint.text = HINT_TEXT;
      hint.align = 'left';
      hint.valign = 'middle';
      call(hint, 'pos', HINT_X, HINT_Y);
      overlay.hint = hint;
    }
    if (hint.parent !== view) call(view, 'addChild', hint);
    hint.visible = true;
  }

  function drawCheckbox(sprite: RecordLike, checked: boolean): void {
    drawGameCheckbox(
      sprite.graphics,
      checked,
      {
        x: GAME_CHECKBOX_BOX_OFFSET,
        y: GAME_CHECKBOX_BOX_OFFSET,
        width: GAME_CHECKBOX_VISUAL_SIZE,
        height: GAME_CHECKBOX_VISUAL_SIZE
      },
      GAME_SHOP_CHECKBOX_PALETTE
    );
  }

  function positionCheckbox(sprite: RecordLike, card: RecordLike): void {
    const price = asRecord(card.lbGoodsPrice);
    const origin = asRecord(card.lbOriginPrice);
    const limitPrefix = asRecord(card.lbBuyLimitPref);
    const priceWidth = number(price?.textWidth) || number(price?.width);
    const priceHeight = number(price?.textHeight) || number(price?.height) || 12;
    const originVisible = origin?.visible === true;
    const originWidth = originVisible
      ? (number(origin?.textWidth) || number(origin?.width))
      : 0;
    const priceLeft = originVisible
      ? Math.round(PRICE_CENTER_X - (originWidth + CHECKBOX_GAP + priceWidth) / 2 + originWidth + CHECKBOX_GAP)
      : Math.round(PRICE_CENTER_X - priceWidth / 2);
    const priceTop = Math.round(
      limitPrefix?.visible === true
        ? PRICE_LIMIT_BASE_Y - priceHeight
        : PRICE_BASE_Y - priceHeight / 2
    );
    const localX = Math.max(CARD_TEXT_LEFT_MIN, priceLeft - CHECKBOX_SIZE - CHECKBOX_GAP);
    const localY = Math.round(priceTop + (priceHeight - CHECKBOX_SIZE) / 2);
    call(sprite, 'pos', number(card.x) + localX, number(card.y) + localY);
  }

  function createCheckbox(view: RecordLike, card: RecordLike): RecordLike | null {
    if (typeof view.addChild !== 'function') return null;
    const laya = asRecord(globalObject.Laya);
    const classUtils = asRecord(laya?.ClassUtils);
    let sprite: RecordLike | null = null;
    try {
      sprite = asRecord(call(classUtils, 'getInstance', 'SgsSprite'));
    } catch (error) {
      console.warn('[银两商城自动购买] 创建游戏勾选框失败:', error);
    }
    if (!sprite && typeof laya?.Sprite === 'function') {
      sprite = asRecord(new (laya.Sprite as new () => unknown)());
    }
    if (!sprite) return null;
    sprite.name = CHECKBOX_NAME;
    call(sprite, 'size', CHECKBOX_SIZE, CHECKBOX_SIZE);
    sprite.mouseEnabled = true;
    sprite.needStopPropagation = true;
    const eventRecord = asRecord(laya?.Event);
    const eventName = eventRecord?.CLICK ?? 'click';
    const stopEvent = (event: unknown) => call(asRecord(event), 'stopPropagation');
    for (const name of [
      eventRecord?.MOUSE_OVER,
      eventRecord?.MOUSE_DOWN,
      eventRecord?.MOUSE_MOVE
    ]) {
      if (typeof name === 'string') call(sprite, 'on', name, sprite, stopEvent);
    }
    call(sprite, 'on', eventName, sprite, (event: unknown) => {
      stopEvent(event);
      if (disposed) return;
      const item = asRecord(card.ItemData) ?? asRecord(card.itemData);
      const goods = asRecord(item?.goodsinfo);
      if (!isEligibleCard(item, goods)) return;
      const id = number(item?.item_id ?? goods?.ID);
      if (!Number.isSafeInteger(id) || id <= 0) return;
      if (!resolveGameAccountId(globalObject, locator)) return;
      const next = readSelectedIds();
      if (next.has(id)) next.delete(id);
      else next.add(id);
      saveSelectedIds(next);
    });
    view.addChild(sprite);
    return sprite;
  }

  function isSilverShopView(view: RecordLike | null): boolean {
    if (!view || view.destroyed) return false;
    const proto = hookedProto ?? locator.classPrototype(SILVER_SHOP_VIEW_CLASS);
    if (!proto) return false;
    try {
      let cursor = Object.getPrototypeOf(view);
      while (cursor && cursor !== Object.prototype) {
        if (cursor === proto) return true;
        cursor = Object.getPrototypeOf(cursor);
      }
    } catch {
      return false;
    }
    return false;
  }

  function renderView(view: RecordLike | null): void {
    if (!view || view.destroyed || !isSilverShopView(view)) return;
    const itemUIs = Array.isArray(view.itemUIs) ? view.itemUIs : [];
    if (!itemUIs.length) return;
    trackedViews.add(view);
    let overlay = overlays.get(view);
    if (!overlay) {
      overlay = { hint: null, sprites: new Map() };
      overlays.set(view, overlay);
    }
    ensureHint(view, overlay);
    const liveCards = new Set<RecordLike>();
    for (const rawCard of itemUIs) {
      const card = asRecord(rawCard);
      if (!card) continue;
      liveCards.add(card);
      const item = asRecord(card.ItemData) ?? asRecord(card.itemData);
      const goods = asRecord(item?.goodsinfo);
      const id = number(item?.item_id ?? goods?.ID);
      let sprite = overlay.sprites.get(card);
      if (sprite?.destroyed) {
        overlay.sprites.delete(card);
        sprite = undefined;
      }
      if (!isEligibleCard(item, goods) || card.visible === false
        || !Number.isSafeInteger(id) || id <= 0) {
        if (sprite) sprite.visible = false;
        continue;
      }
      if (goods) knownGoods.set(id, goods);
      if (!sprite) {
        sprite = createCheckbox(view, card);
        if (!sprite) continue;
        overlay.sprites.set(card, sprite);
      }
      sprite.visible = true;
      sprite.ToolTip = '自动购买：勾选后自动用银两购买至限购上限\n仅对当前账号生效';
      positionCheckbox(sprite, card);
      drawCheckbox(sprite, selected.has(id));
    }
    for (const [card, sprite] of overlay.sprites) {
      if (liveCards.has(card)) continue;
      if (sprite.parent === view) call(view, 'removeChild', sprite);
      if (!sprite.destroyed) call(sprite, 'destroy', true);
      overlay.sprites.delete(card);
    }
  }

  function renderOpenViews(): void {
    for (const view of trackedViews) {
      if (view.destroyed) {
        trackedViews.delete(view);
        continue;
      }
      renderView(view);
    }
  }

  function renderCurrentShopViews(): void {
    const stack = asRecord(locator.window(SHOP_WINDOW_NAME)?.viewStack);
    const children = Array.isArray(stack?._childUIList)
      ? stack._childUIList
      : Array.isArray(stack?.childUIList) ? stack.childUIList : [];
    for (const child of children) renderView(asRecord(child));
    renderView(asRecord(stack?.selectedChild));
  }

  function ensureViewHooked(): void {
    if (disposed) return;
    const proto = locator.classPrototype(SILVER_SHOP_VIEW_CLASS);
    if (!proto) return;
    if (hookedProto === proto && patcher.isWrapped(proto, SHOP_VIEW_UPDATE_METHOD)) return;
    const wrapped = patcher.wrap(proto, SHOP_VIEW_UPDATE_METHOD, (original) => function (this: RecordLike, ...args) {
      const result = original.apply(this, args);
      if (!disposed) {
        try {
          renderView(this);
        } catch (error) {
          console.warn('[银两商城自动购买] 渲染勾选框失败:', error);
        }
      }
      return result;
    });
    if (wrapped) {
      hookedProto = proto;
      renderCurrentShopViews();
    }
  }

  function tick(): void {
    if (disposed) return;
    ensureViewHooked();
    syncRuntime();
    checkDayRollover();
    if (pending) {
      const elapsed = Date.now() - pending.sentAt;
      if (!pending.success && elapsed >= PENDING_RESPONSE_TIMEOUT_MS) {
        const timedOutId = pending.id;
        pending = null;
        countSynced.delete(timedOutId);
        requestCounts([timedOutId], true);
      } else {
        finishPendingIfReady();
        if (pending?.success && Date.now() - pending.sentAt >= PENDING_REFRESH_RETRY_MS) {
          requestCounts([pending.id], true);
        }
      }
    }
    if (selected.size && owner) {
      const missing = [...selected].filter((id) => !countSynced.has(id));
      if (missing.length) requestCounts(missing);
    }
    runBuy();
  }

  const stopConfigWatch = configStore.subscribe(SILVER_SHOP_AUTO_BUY_CONFIG_KEY, (detail) => {
    if (disposed) return;
    const next = new Set(Array.isArray(detail.value) ? detail.value : []);
    for (const id of next) {
      if (selected.has(id)) continue;
      failed.delete(id);
      insufficientAtSilver.delete(id);
    }
    selected = next;
    renderOpenViews();
    if (!selected.size) return;
    const missing = [...selected].filter((id) => !countSynced.has(id));
    if (missing.length) requestCounts(missing, true);
    runBuy();
  });

  const onAccountSync = (): void => {
    if (disposed) return;
    syncRuntime();
    renderOpenViews();
  };
  globalObject.addEventListener?.(CONFIG_ACCOUNT_SYNC_EVENT, onAccountSync);

  const stopGameEvents = options.gameEvents?.subscribe((event) => {
    if (disposed) return;
    if (event.type === 'heart-alive') {
      checkDayRollover();
      return;
    }
    if (event.type === 'game-reconnected') {
      syncRuntime();
      pending = null;
      countSynced.clear();
      requestCounts([...selected], true);
      return;
    }
    if (event.type === 'game-started' || event.type === 'game-ended') {
      syncRuntime();
      runBuy();
    }
  }) ?? (() => {});

  const stopPolling = everyInterval('银两商城自动购买', POLL_MS, tick, {}, globalObject);
  tick();

  return () => {
    disposed = true;
    stopPolling();
    stopConfigWatch();
    stopGameEvents();
    globalObject.removeEventListener?.(CONFIG_ACCOUNT_SYNC_EVENT, onAccountSync);
    listeners.forEach((stop) => stop());
    listeners = [];
    patcher.restoreAll();
    for (const view of trackedViews) {
      const overlay = overlays.get(view);
      if (!overlay) continue;
      if (overlay.hint) {
        const hint = overlay.hint;
        if (hint.parent === view) call(view, 'removeChild', hint);
        if (!hint.destroyed) call(hint, 'destroy', true);
      }
      for (const sprite of overlay.sprites.values()) {
        if (sprite.parent === view) call(view, 'removeChild', sprite);
        if (!sprite.destroyed) call(sprite, 'destroy', true);
      }
      overlay.sprites.clear();
      overlay.hint = null;
    }
    trackedViews.clear();
    owner = '';
    shop = null;
    proxy = null;
    selfUser = null;
    selected = new Set();
    countSynced = new Set();
    failed = new Set();
    insufficientAtSilver = new Map();
    pending = null;
    knownGoods.clear();
    hookedProto = null;
    goodsConfigLookup = null;
    lastCountRequestAt = 0;
  };
}
