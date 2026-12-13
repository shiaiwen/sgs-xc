/**
 * 自动挂机的对局界面钩子：只包装当前 SelfSeatUi、按钮栏和选项组实例。
 * 推荐或操作栏变化后只调度一次评估，不在游戏方法调用栈内同步点击。
 */

import type { LayaObjectLocator, LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import { locateGameScene } from '../seat-display/game-scene-locator.ts';
import { createMethodPatcher, type MethodPatcher } from '../../runtime/method-patch.ts';

type UnknownRecord = Record<string, unknown>;

export interface AutoBotUiHooks {
  bind(): void;
  unbind(): void;
  dispose(): void;
}

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' ? value as UnknownRecord : null;
}

/** 与出牌执行共用按钮栏特征，兼容网页、微端和旧字段名。 */
function buttonBarOf(self: UnknownRecord | null): UnknownRecord | null {
  if (!self) return null;
  for (const key of ['Pt', 'buttonBar', 'ButtonBar', 'Ai', 'gameBar', 'GameBar']) {
    const bar = asRecord(self[key]);
    if (bar && looksLikeButtonBar(bar)) return bar;
  }
  let keys: string[] = [];
  try { keys = Object.keys(self); } catch { return null; }
  for (const key of keys) {
    if (key === 'cardContainer' || key === 'spellSelector' || key === 'seat') continue;
    try {
      const bar = asRecord(self[key]);
      if (bar && looksLikeButtonBar(bar)) return bar;
    } catch {
      // 惰性字段读取失败时跳过，不影响其它定位方式。
    }
  }
  return null;
}

function looksLikeButtonBar(record: UnknownRecord): boolean {
  if (!Array.isArray(record.btns) || !record.btns.length) return false;
  return record.btns.some((item) => {
    const name = String(asRecord(item)?.name ?? '');
    return name === 'btnOK' || name === 'btnCancel';
  });
}

function selectorOf(self: UnknownRecord | null): UnknownRecord | null {
  return asRecord(self?.spellSelector) ?? asRecord(self?.SpellSelector)
    ?? asRecord(self?.selectView) ?? asRecord(self?.SelectView);
}

export function createAutoBotUiHooks(options: {
  locator: LayaObjectLocator;
  globalObject: LayaRuntimeWindow;
  onEvaluate: (reason: string) => void;
  shouldClearSelfOperated?: () => boolean;
}): AutoBotUiHooks {
  let patcher: MethodPatcher = createMethodPatcher();
  let currentSelf: UnknownRecord | null = null;
  let currentBar: UnknownRecord | null = null;
  let currentSelector: UnknownRecord | null = null;
  let disposed = false;

  function unbind(): void {
    patcher.restoreAll();
    patcher = createMethodPatcher();
    currentSelf = currentBar = currentSelector = null;
  }

  function wrapAfter(target: UnknownRecord | null, method: string, reason: string, before?: (self: UnknownRecord) => void): void {
    if (!target) return;
    patcher.wrap(target, method, (original) => function (this: UnknownRecord, ...args: unknown[]) {
      before?.(this);
      const result = original.apply(this, args);
      // 原方法已完成界面写入，这里只合并调度，下一事件循环再读取推荐。
      options.onEvaluate(reason);
      return result;
    });
  }

  function bind(): void {
    if (disposed) return;
    const scene = asRecord(options.locator.gameScene()) ?? asRecord(locateGameScene(options.globalObject));
    const self = asRecord(scene?.SelfSeatUi) ?? asRecord(scene?.selfSeatUi);
    const bar = buttonBarOf(self);
    const selector = selectorOf(self);
    if (self === currentSelf && bar === currentBar && selector === currentSelector) return;
    unbind();
    currentSelf = self;
    currentBar = bar;
    currentSelector = selector;
    if (!self) return;

    wrapAfter(self, 'outputAiHelp', 'ai-help');
    wrapAfter(self, 'onAiHelp', 'ai-help', (instance) => {
      // 之前传入事件对象或手动选牌可能留下这些标记，游戏随后会丢弃服务端推荐。
      // 只有调用方确认本代次没有脚本手动选择时才清理，避免覆盖用户正在进行的操作。
      if (!options.shouldClearSelfOperated?.()) return;
      // SelfOperated 是游戏只读 getter，只清底层标记；写 getter 会让整个推荐回调抛错。
      for (const key of ['selfCardOperated', 'selfTargetOperated', 'selfSkillOperated']) {
        if (instance[key] === true) instance[key] = false;
      }
    });
    wrapAfter(self, 'EndSelector', 'selector-end');
    wrapAfter(self, 'StartSelectSkillItem', 'skill-start');
    wrapAfter(self, 'ApplyActivateSpell', 'skill-apply');
    for (const method of ['Show', 'Update', 'Reset']) wrapAfter(bar, method, 'button-bar');
    for (const method of ['Show', 'Hide', 'UpdateBtnState']) wrapAfter(selector, method, 'spell-selector');
  }

  return {
    bind,
    unbind,
    dispose() {
      disposed = true;
      unbind();
    }
  };
}
