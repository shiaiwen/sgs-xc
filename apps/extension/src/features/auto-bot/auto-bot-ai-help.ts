/**
 * 挂机期间的官方小杀开关。
 *
 * 参考 xiaochao 1.7.07：挂机激活时把 SettingManager.SkillSets 的
 * IsCanShowXiaoSha 固定为 true、IsSetAiHelp 固定为 true。
 * 游戏只在 IsOpenAiHelp 为真时，点击技能才会推进 CurStepHelpData；
 * 否则会 resetAiHelpData() 把推荐链清空，王昶【开济】这类先推荐技能的
 * 回合就会断在第一步。停止挂机后恢复原设置，不影响玩家自己的界面开关。
 */
import type { LayaObjectLocator, LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import { readUserDataSelf } from '../../runtime/game-account-session.ts';

type UnknownRecord = Record<string, unknown>;

/** 找不到设置对象时的重试间隔；避免每拍都去扫事件监听者。 */
const SETTINGS_RETRY_MS = 2000;

export interface AiHelpSettingsPatch {
  /** 找到 SkillSets 并强制打开；返回 false 表示当前还没拿到设置对象。 */
  apply(): boolean;
  /** 恢复挂机前的原始属性。 */
  restore(): void;
}

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
    ? value as UnknownRecord
    : null;
}

/** 从账号数据对象的 LEVEL_CHANGE 监听者里找回 SettingManager。 */
function findSkillSets(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow
): UnknownRecord | null {
  const user = asRecord(readUserDataSelf(globalObject))
    ?? asRecord(locator.manager('UserInfoManger'))
    ?? asRecord(locator.manager('UserInfoManager'));
  const candidates = [
    user,
    asRecord(user?.Self),
    asRecord(user?.self)
  ].filter((item): item is UnknownRecord => item !== null);
  for (const candidate of candidates) {
    const events = asRecord(candidate._events);
    const bucket = events?.LEVEL_CHANGE;
    const listeners = Array.isArray(bucket) ? bucket : bucket ? [bucket] : [];
    for (const listener of listeners) {
      const caller = asRecord(asRecord(listener)?.caller);
      const skillSets = asRecord(caller?.SkillSets);
      if (skillSets) return skillSets;
    }
  }
  return null;
}

/** 用实例自有属性覆盖同名的原型方法/getter；返回恢复函数。 */
function shadow(
  target: UnknownRecord,
  name: string,
  descriptor: PropertyDescriptor
): (() => void) | null {
  const original = Object.getOwnPropertyDescriptor(target, name);
  try {
    Object.defineProperty(target, name, {
      configurable: true,
      enumerable: original?.enumerable ?? false,
      ...descriptor
    });
  } catch {
    return null;
  }
  return () => {
    try {
      if (original) Object.defineProperty(target, name, original);
      else delete target[name];
    } catch {
      // 属性被游戏重新定义时保持现状，避免破坏设置对象。
    }
  };
}

export function createAiHelpSettingsPatch(
  locator: LayaObjectLocator,
  globalObject: LayaRuntimeWindow
): AiHelpSettingsPatch {
  let restoreFns: Array<() => void> = [];
  let lastApplyAttemptAt = Number.NEGATIVE_INFINITY;

  return {
    apply() {
      if (restoreFns.length) return true;
      const now = Date.now();
      if (now - lastApplyAttemptAt < SETTINGS_RETRY_MS) return false;
      lastApplyAttemptAt = now;
      let skillSets: UnknownRecord | null = null;
      try {
        skillSets = findSkillSets(locator, globalObject);
      } catch {
        return false;
      }
      if (!skillSets) return false;
      const restores = [
        shadow(skillSets, 'IsCanShowXiaoSha', { value: () => true }),
        shadow(skillSets, 'IsSetAiHelp', { get: () => true })
      ].filter((restore): restore is () => void => restore !== null);
      if (!restores.length) return false;
      restoreFns = restores;
      return true;
    },
    restore() {
      for (const restore of restoreFns.splice(0)) restore();
      lastApplyAttemptAt = Number.NEGATIVE_INFINITY;
    }
  };
}
