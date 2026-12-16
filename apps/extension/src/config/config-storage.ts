/**
 * 配置持久化适配：读写 XC::config::<游戏账号编号> 文档，损坏回退默认值。
 *
 * 每个账号只读写自己的那份。读不到账号编号时用默认值，也不写盘。
 * rogue.* → shanhetu.* 在文档内就地改名。
 */

import type { PlatformAdapter } from '../adapters/platform';
import { DDZ_AUTO_EXCHANGE_STORAGE_KEY } from '../const/ddz-shop.ts';
import { currentGameAccountId, safeAccountKeyPart, storageKeyForAccount } from '../features/skin-background/skin-runtime.ts';
import {
  CONFIG_DOCUMENT_VERSION,
  CONFIG_SCHEMA,
  CONFIG_STORAGE_KEY,
  getDefaultConfig,
  type XiaochaoConfig,
  type XiaochaoConfigKey
} from './config-schema.ts';

/** 落盘形态：version + 部分键值；缺键读时补默认。 */
interface StoredConfigDocument {
  version: number;
  values: Partial<XiaochaoConfig>;
}

/** 平台无关的配置读写面；createPlatformConfigStorage 是默认实现。 */
export interface ConfigStorage {
  /** accountId 不传时回退到当前登录账号；配置仓库会传自己已确定的账号，避免瞬时读不到账号时写错/丢弃。 */
  read(accountId?: string): XiaochaoConfig;
  write(config: XiaochaoConfig, accountId?: string): void;
  clear(accountId?: string): void;
}

/** 还没读到游戏账号时的占位。这时只用默认值，不写盘。 */
export const NO_CONFIG_ACCOUNT = 'default';

/** 当前游戏账号编号。还没读到时用 default，读到后再换到这个账号自己的配置。 */
export function currentConfigAccount(): string {
  return currentGameAccountId() || NO_CONFIG_ACCOUNT;
}

/**
 * 按游戏账号分开的配置键。面板位置、功能开关、皮肤等都在各自账号下。
 * 版本更新提示的「稍后 / 已打开更新页」不在此文件，见 update-device-state 整机一份。
 */
export function accountConfigStorageKey(accountId: string): string {
  // 裁剪非法字符并限长，避免设置后端对 key 长度/字符集敏感
  const safe = safeAccountKeyPart(accountId) || NO_CONFIG_ACCOUNT;
  return `${CONFIG_STORAGE_KEY}::${safe}`;
}

/** 使用平台设置 API 持久化，并负责损坏数据回退。 */
export function createPlatformConfigStorage(platform: PlatformAdapter): ConfigStorage {
  return {
    read(accountId = currentConfigAccount()) {
      const defaults = getDefaultConfig();
      if (accountId === NO_CONFIG_ACCOUNT) return defaults;
      const raw = platform.getSetting(accountConfigStorageKey(accountId));
      const document = parseStoredDocument(raw);
      const source: Record<string, unknown> = { ...(document?.values || {}) };
      delete source['autoBot.enabled'];
      let shouldPersist = Boolean(document) && document?.version !== CONFIG_DOCUMENT_VERSION;
      // 三国秀从登场动画拆出：仅在新键缺失时继承旧值，以后两项独立保存。
      if (source['block.avatarShow'] === undefined && typeof source['block.entranceEffect'] === 'boolean') {
        source['block.avatarShow'] = source['block.entranceEffect'];
        shouldPersist = true;
      }
      // 文档内键改名：rogue → shanhetu（只在新键缺失时拷贝）
      if (source['rogue.mapEnabled'] !== undefined && source['shanhetu.mapEnabled'] === undefined) {
        source['shanhetu.mapEnabled'] = source['rogue.mapEnabled'];
        shouldPersist = true;
      }
      // 取消无懈从山河图设置拆到出牌辅助：旧键只在新的取消无懈键缺失时继承。
      if (source['shanhetu.autoCancelWuxie'] !== undefined && source['playAssist.cancelWuxie'] === undefined) {
        source['playAssist.cancelWuxie'] = source['shanhetu.autoCancelWuxie'];
        shouldPersist = true;
      }

      const legacyAssist = source['assist.extraEnabled'];
      if (typeof legacyAssist === 'boolean') {
        for (const key of ['assist.sunquanEnabled', 'assist.peixiuEnabled', 'assist.xushaoEnabled']) {
          source[key] = legacyAssist && source[key] !== false;
        }
        shouldPersist = true;
      }

      // 商店勾选以前只写在本页，账号配置里还没有这项时搬进来，随后由同步上传。
      let legacyExchangeKey = '';
      if (!Object.prototype.hasOwnProperty.call(source, 'ddzShop.autoExchangeIds')) {
        const legacy = readLegacyDdzAutoExchangeIds(accountId);
        if (legacy) {
          source['ddzShop.autoExchangeIds'] = legacy.ids;
          legacyExchangeKey = legacy.key;
          shouldPersist = true;
        }
      }

      for (const key of Object.keys(CONFIG_SCHEMA) as XiaochaoConfigKey[]) {
        const candidate: unknown = source[key as string];
        const parsed = CONFIG_SCHEMA[key].parse(candidate);
        if (parsed !== undefined) (defaults as any)[key] = parsed;
        // 有原始值但 parse 失败：丢掉脏值并回写干净默认
        else if (candidate !== undefined) shouldPersist = true;
      }

      if (shouldPersist) {
        // 仍写回读取时的账号，不能用瞬时读到的当前账号。
        platform.setSetting(
          accountConfigStorageKey(accountId),
          JSON.stringify({
            version: CONFIG_DOCUMENT_VERSION,
            values: { ...defaults, 'autoBot.enabled': false }
          })
        );
        // 已经写进账号配置后删掉旧键，避免以后空配置又被旧勾选填回来。
        if (legacyExchangeKey) {
          try {
            localStorage.removeItem(legacyExchangeKey);
          } catch {
            // 页面禁掉存储时，下次读到旧键还会再搬一次。
          }
        }
      }
      return defaults;
    },
    write(config, accountId = currentConfigAccount()) {
      if (accountId === NO_CONFIG_ACCOUNT) return;
      const document: StoredConfigDocument = {
        version: CONFIG_DOCUMENT_VERSION,
        values: { ...config, 'autoBot.enabled': false }
      };
      platform.setSetting(accountConfigStorageKey(accountId), JSON.stringify(document));
    },
    clear(accountId = currentConfigAccount()) {
      if (accountId === NO_CONFIG_ACCOUNT) return;
      platform.removeSetting(accountConfigStorageKey(accountId));
    }
  };
}

/** 读本页里这个账号以前勾过的商店商品。没有或不是列表时返回空。 */
function readLegacyDdzAutoExchangeIds(accountId: string): { key: string; ids: number[] } | null {
  const key = storageKeyForAccount(DDZ_AUTO_EXCHANGE_STORAGE_KEY, accountId);
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const ids = CONFIG_SCHEMA['ddzShop.autoExchangeIds'].parse(JSON.parse(raw));
    return ids?.length ? { key, ids } : null;
  } catch {
    return null;
  }
}

/** 解析整份配置文档；JSON/结构损坏时返回 undefined，由上层回退默认。 */
function parseStoredDocument(rawValue: string | null): StoredConfigDocument | undefined {
  if (!rawValue) return undefined;
  try {
    const parsed = JSON.parse(rawValue);
    if (!parsed || typeof parsed !== 'object' || !parsed.values || typeof parsed.values !== 'object') {
      return undefined;
    }
    return {
      version: Number(parsed.version) || 0,
      values: parsed.values
    };
  } catch {
    return undefined;
  }
}
