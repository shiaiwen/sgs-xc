/**
 * 配置仓库：Schema 校验后读写平台存储，并通知键级订阅者与 DOM 自定义事件。
 */

import {
  CONFIG_SCHEMA,
  getDefaultConfig,
  type XiaochaoConfig,
  type XiaochaoConfigKey
} from './config-schema.ts';
import { currentConfigAccount, NO_CONFIG_ACCOUNT, type ConfigStorage } from './config-storage.ts';

/** DOM 自定义事件名；detail 为 ConfigChangeDetail，供非模块订阅方监听。 */
export const CONFIG_CHANGE_EVENT = 'xc:config-change';

/** 登录账号桶切换时派发；开关值未变也会派发，供背景等资源按账号重载。 */
export const CONFIG_ACCOUNT_SYNC_EVENT = 'xc:account-sync';

export interface ConfigAccountSyncDetail {
  previousAccount: string;
  account: string;
}

export interface ConfigChangeDetail<Key extends XiaochaoConfigKey = XiaochaoConfigKey> {
  key: Key;
  value: XiaochaoConfig[Key];
  previousValue: XiaochaoConfig[Key];
}

type ConfigSubscriber<Key extends XiaochaoConfigKey> = (
  detail: ConfigChangeDetail<Key>
) => void;

export interface XiaochaoConfigStore {
  get<Key extends XiaochaoConfigKey>(key: Key): XiaochaoConfig[Key];
  set<Key extends XiaochaoConfigKey>(key: Key, value: XiaochaoConfig[Key]): void;
  /** 一次改多项，只写一次盘；校验不过的项跳过，变了的项照常通知。 */
  setMany(changes: Partial<XiaochaoConfig>): void;
  /** 现在读的是哪个账号的配置，还没读到账号时是 default。 */
  account(): string;
  reset<Key extends XiaochaoConfigKey>(key: Key): void;
  /** 按键订阅；返回取消函数。 */
  subscribe<Key extends XiaochaoConfigKey>(
    key: Key,
    subscriber: ConfigSubscriber<Key>
  ): () => void;
  snapshot(): XiaochaoConfig;
  resetAll(): void;
  /** 游戏账号变化时切换到该账号自己的配置。 */
  syncAccount(): void;
}

/** 配置仓库是业务层唯一读写入口，同时通知模块订阅者和 DOM 事件消费者。 */
export function createConfigStore(
  storage: ConfigStorage,
  eventTarget: EventTarget | undefined = typeof window === 'undefined' ? undefined : window
): XiaochaoConfigStore {
  let accountId = currentConfigAccount();
  let values = storage.read(accountId);
  // 还没识别到游戏账号时改的配置先记下来，账号识别后合并到这个账号自己的配置再落盘。
  const pendingDefaultEdits = new Map<XiaochaoConfigKey, unknown>();
  let pendingDefaultReset = false;
  const subscribers = new Map<XiaochaoConfigKey, Set<ConfigSubscriber<any>>>();

  /** 只对实际变化的键通知订阅者并派发 DOM 事件（批量重置/换账号时用）。 */
  function publish(
    previousValues: XiaochaoConfig,
    nextValues: XiaochaoConfig,
    source?: 'account'
  ): void {
    for (const key of Object.keys(CONFIG_SCHEMA) as XiaochaoConfigKey[]) {
      if (isSameValue(previousValues[key], nextValues[key])) continue;
      const detail = {
        key,
        value: nextValues[key],
        previousValue: previousValues[key],
        ...(source ? { source } : {})
      } as ConfigChangeDetail;
      subscribers.get(key)?.forEach((subscriber) => subscriber(detail));
      if (eventTarget && typeof CustomEvent !== 'undefined') {
        eventTarget.dispatchEvent(new CustomEvent(CONFIG_CHANGE_EVENT, { detail }));
      }
    }
  }

  function syncAccount(): void {
    const nextAccount = currentConfigAccount();
    if (nextAccount === accountId) return;
    const previousAccount = accountId;
    // 场景切换或接口瞬态读不到账号时会返回 default，不能把已登录账号的配置切回默认值。
    if (nextAccount === NO_CONFIG_ACCOUNT && previousAccount !== NO_CONFIG_ACCOUNT) return;
    const previousValues = values;
    const movingFromDefault = previousAccount === NO_CONFIG_ACCOUNT;
    const appliedPendingKeys = movingFromDefault ? [...pendingDefaultEdits.keys()] : [];
    values = movingFromDefault && pendingDefaultReset
      ? getDefaultConfig()
      : storage.read(nextAccount);
    if (movingFromDefault && pendingDefaultEdits.size > 0) {
      const nextValues: Record<string, unknown> = { ...values };
      for (const [key, value] of pendingDefaultEdits) nextValues[key] = value;
      values = nextValues as unknown as XiaochaoConfig;
    }
    const hasPendingDefaultEdits = movingFromDefault && (pendingDefaultEdits.size > 0 || pendingDefaultReset);
    pendingDefaultEdits.clear();
    pendingDefaultReset = false;
    accountId = nextAccount;
    // 登录前改的项落到这个账号名下，后续云同步按正常改动上传。
    if (hasPendingDefaultEdits && nextAccount !== NO_CONFIG_ACCOUNT) {
      storage.write(values, nextAccount);
    }
    publish(previousValues, values, 'account');
    if (nextAccount !== NO_CONFIG_ACCOUNT) {
      // 登录前改的值可能和新账号存档值相同，publish 不会通知；补发一次让云同步记下改动时间。
      for (const key of appliedPendingKeys) {
        if (!isSameValue(previousValues[key], values[key])) continue;
        const detail = { key, value: values[key], previousValue: previousValues[key] } as ConfigChangeDetail;
        subscribers.get(key)?.forEach((subscriber) => subscriber(detail));
        if (eventTarget && typeof CustomEvent !== 'undefined') {
          eventTarget.dispatchEvent(new CustomEvent(CONFIG_CHANGE_EVENT, { detail }));
        }
      }
    }
    if (eventTarget && typeof CustomEvent !== 'undefined') {
      const detail: ConfigAccountSyncDetail = { previousAccount, account: nextAccount };
      eventTarget.dispatchEvent(new CustomEvent(CONFIG_ACCOUNT_SYNC_EVENT, { detail }));
    }
  }

  function get<Key extends XiaochaoConfigKey>(key: Key): XiaochaoConfig[Key] {
    return values[key];
  }

  function set<Key extends XiaochaoConfigKey>(key: Key, value: XiaochaoConfig[Key]): void {
    const parsedValue = CONFIG_SCHEMA[key].parse(value) as XiaochaoConfig[Key] | undefined;
    if (parsedValue === undefined) throw new TypeError(`无效的小抄配置：${key}`);
    const previousValue = values[key];
    // 同值短路，避免无意义写盘与事件风暴
    if (isSameValue(previousValue, parsedValue)) return;
    values = { ...values, [key]: parsedValue };
    if (accountId === NO_CONFIG_ACCOUNT) {
      if (isSameValue(parsedValue, CONFIG_SCHEMA[key].defaultValue)) pendingDefaultEdits.delete(key);
      else pendingDefaultEdits.set(key, parsedValue);
    } else {
      storage.write(values, accountId);
    }
    const detail = { key, value: parsedValue, previousValue } as ConfigChangeDetail<Key>;
    subscribers.get(key)?.forEach((subscriber) => subscriber(detail));
    if (eventTarget && typeof CustomEvent !== 'undefined') {
      eventTarget.dispatchEvent(new CustomEvent(CONFIG_CHANGE_EVENT, { detail }));
    }
  }

  function setMany(changes: Partial<XiaochaoConfig>): void {
    const previousValues = values;
    const nextValues: Record<string, unknown> = { ...values };
    let changed = false;
    for (const key of Object.keys(changes) as XiaochaoConfigKey[]) {
      if (!(key in CONFIG_SCHEMA)) continue;
      const parsedValue = CONFIG_SCHEMA[key].parse(changes[key]);
      if (parsedValue === undefined || isSameValue(nextValues[key], parsedValue)) continue;
      nextValues[key] = parsedValue;
      changed = true;
    }
    if (!changed) return;
    values = nextValues as unknown as XiaochaoConfig;
    if (accountId === NO_CONFIG_ACCOUNT) {
      for (const key of Object.keys(changes) as XiaochaoConfigKey[]) {
        if (!(key in CONFIG_SCHEMA)) continue;
        const parsedValue = CONFIG_SCHEMA[key].parse(changes[key]);
        if (parsedValue === undefined) continue;
        if (isSameValue(parsedValue, CONFIG_SCHEMA[key].defaultValue)) pendingDefaultEdits.delete(key);
        else pendingDefaultEdits.set(key, parsedValue);
      }
    } else {
      storage.write(values, accountId);
    }
    publish(previousValues, values);
  }

  function reset<Key extends XiaochaoConfigKey>(key: Key): void {
    set(key, CONFIG_SCHEMA[key].defaultValue as XiaochaoConfig[Key]);
  }

  function resetAll(): void {
    const previousValues = values;
    values = getDefaultConfig();
    pendingDefaultEdits.clear();
    pendingDefaultReset = false;
    if (accountId === NO_CONFIG_ACCOUNT) {
      pendingDefaultReset = true;
    } else {
      storage.clear(accountId);
      storage.write(values, accountId);
    }
    publish(previousValues, values);
  }

  function subscribe<Key extends XiaochaoConfigKey>(
    key: Key,
    subscriber: ConfigSubscriber<Key>
  ): () => void {
    const keySubscribers = subscribers.get(key) || new Set();
    keySubscribers.add(subscriber);
    subscribers.set(key, keySubscribers);
    return () => {
      keySubscribers.delete(subscriber);
      if (!keySubscribers.size) subscribers.delete(key);
    };
  }

  return {
    get,
    set,
    setMany,
    account: () => accountId,
    reset,
    subscribe,
    snapshot: () => cloneConfigValues(values),
    resetAll,
    syncAccount
  };
}

/** 配置值均为 JSON 可序列化；用 stringify 比较对象/数组，避免引用相等误判。 */
function isSameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** 配置均为 JSON 可序列化值；避免依赖 structuredClone，以兼容旧版 Chromium。 */
function cloneConfigValues(source: XiaochaoConfig): XiaochaoConfig {
  if (typeof globalThis.structuredClone === 'function') {
    return globalThis.structuredClone(source);
  }
  return JSON.parse(JSON.stringify(source)) as XiaochaoConfig;
}
