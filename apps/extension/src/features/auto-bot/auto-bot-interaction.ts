/**
 * 出牌执行器：按参考 xiaochao 1.7.07 的 R0/R1 顺序逐项执行。
 *
 * R0 官方步骤只按 CurStepHelpData 里的 target、技能、牌、目标、按钮、选项、确认顺序点击；
 * R1 本地兜底按已选牌、牌名、座位顺序和按钮栏下标执行，不额外判断敌我或收益。
 */
import type { AutoBotHelpRequest } from './auto-bot-actions.ts';
import type { AutoBotRelation } from './auto-bot-strategy.ts';
import {
  AUTO_BOT_CARD_NAMES_FALL_WELL,
  AUTO_BOT_CARD_NAMES_IRON_CHAIN,
  AUTO_BOT_CARD_NAMES_RESCUE,
  AUTO_BOT_COLOR_OPTION_BLACK,
  AUTO_BOT_DEFAULT_BUTTON_ORDER,
  AUTO_BOT_COLOR_OPTION_RED,
  AUTO_BOT_COLOR_SELECTOR_SKILL_ID,
  AUTO_BOT_DELAYED_TRICK_SPELL_IDS,
  AUTO_BOT_DISCARD_KEEP_SPELL_IDS,
  AUTO_BOT_DISCARD_MAX_ATTEMPTS,
  AUTO_BOT_FAST_MODE_BUTTON_ORDER,
  AUTO_BOT_MODE_FLAG_HUANG_GAI,
  AUTO_BOT_RESCUE_BUTTON_ORDER,
  AUTO_BOT_SINGLE_SELECT_SKILL_ID,
  AUTO_BOT_VIRTUAL_CARD_FIRST_SKILL_ID,
  AUTO_BOT_VIRTUAL_SHOW_SKILL_ID,
  SKIP_SELECT_SKILL_ID
} from '../../const/auto-bot.ts';
import {
  cardIdOf,
  cardNameOf,
  clickCardUiNative,
  clickFirstSelectorOption,
  clickReferenceButton,
  clickReferenceButtonByIndex,
  clickReferenceSelectorOption,
  clickSeatViaEvent,
  clickSkillItem,
  findReferenceButton,
  isActivated,
  isReferenceButtonEnabled,
  isSelected,
  readCardUis,
  readPlayCardUis,
  readSelectedCardIds,
  seatAiOf,
  seatIdOf,
  seatRecord,
  selectFirstActivatedCard,
  skillIdOf,
  selectedSeatIds,
  selectedSkillIds,
  spellIdOf,
  uiId
} from './auto-bot-ui.ts';

type NativeRecord = Record<string, unknown>;

export interface AutoBotInteraction {
  self: NativeRecord;
  bar?: NativeRecord | null;
  buttons: unknown[];
  skills: unknown[];
  seats: unknown[];
  container: NativeRecord | null;
  selectContext: NativeRecord | null;
  selector: NativeRecord | null;
  help: AutoBotHelpRequest;
  /** 参考 bindSeatUIs 的座位顺序，本地兜底和按钮下标共用这份顺序。 */
  seatOrder?: number[];
  /** 本地兜底判断救援目标时用的阵营关系；未知关系不能当成敌人。 */
  relationOf?: (seat: unknown) => AutoBotRelation;
}

/** 参考 R0 的三种结果；null 表示该步骤没有可执行内容，继续看下一步。 */
export type OfficialStepStatus = 'acted' | 'waiting' | 'invalid' | 'absent' | null;

/** 同一份 CurStepHelpData 里同一个 target 只点一次；推荐对象重建后允许重新尝试。 */
const targetAttempts = new WeakMap<object, WeakSet<object>>();
/** 同一弃牌上下文最多点击 10 次，防止界面不推进时无限重复。 */
const discardAttempts = new WeakMap<object, number>();
/** 虚拟牌展示和单牌确认只提交一次，选择上下文复用时不重复点确认。 */
const virtualShowSubmitted = new WeakSet<object>();
const singleSelectSubmitted = new WeakSet<object>();

function record(value: unknown): NativeRecord | null {
  return value && (typeof value === 'object' || typeof value === 'function')
    ? value as NativeRecord
    : null;
}

function sameId(left: unknown, right: unknown): boolean {
  return String(left) === String(right);
}

function cardOf(ui: unknown): NativeRecord | null {
  return record(record(ui)?.Card) ?? record(ui);
}

function seatHp(ui: unknown): number {
  const seat = seatRecord(ui);
  return Number(seat?.currentHp ?? seat?.CurrentHp ?? NaN);
}

function seatDead(ui: unknown): boolean {
  return seatRecord(ui)?.isDead === true || seatRecord(ui)?.IsDead === true;
}

/** 参考 bindSeatUIs 的 figure：是否与第一个座位同阵营。 */
function sameFigureAsFirst(ui: unknown, seats: unknown[]): boolean {
  const first = seatRecord(seats[0]);
  const seat = seatRecord(ui);
  if (!first || !seat) return false;
  return sameId(first.figure ?? first.Figure ?? 0, seat.figure ?? seat.Figure ?? 0);
}

/** 座位阵营值；包体大小写字段都认。 */
function seatFigure(ui: unknown): number {
  const seat = seatRecord(ui);
  return Number(seat?.figure ?? seat?.Figure ?? 0) || 0;
}

/** 参考 aZ：优先读 general.CardName，其次武将字典；这里只覆盖界面能读到的来源。 */
function generalNameOf(ui: unknown): string {
  const seat = seatRecord(ui);
  const direct = record(seat?.general)?.CardName;
  if (direct !== undefined && direct !== null && String(direct).trim()) return String(direct).trim();
  return String(record(ui)?.generalName ?? '').trim();
}

/** 参考 xu.seatUIs：本地兜底和阵营判断只看未隐藏座位。 */
function visibleSeats(ui: AutoBotInteraction): unknown[] {
  return ui.seats.filter((seatUi) => {
    const seat = seatRecord(seatUi);
    return seat?.isHide !== true && seat?.IsHide !== true;
  });
}

/** 按参考 Z8：字符串相等就视为同一张牌或同一个座位。 */
function findCardUi(ui: AutoBotInteraction, cardId: number): unknown {
  return readPlayCardUis(ui.container).find((card) => sameId(cardIdOf(card), cardId));
}

/** 参考 dE：用已选牌号反查牌名；界面没有牌对象时返回空串。 */
function cardNameById(ui: AutoBotInteraction, cardId: number | undefined): string {
  if (cardId === undefined) return '';
  const found = findCardUi(ui, cardId);
  return found ? cardNameOf(found) : '';
}

/** 参考 R0 的 target 分支：target 是选项、按钮、牌或座位时，按原生入口点一次。 */
export function executeOfficialTarget(ui: AutoBotInteraction): OfficialStepStatus {
  const target = record(ui.help.target);
  const data = record(ui.help.data);
  if (!target || !data) return null;
  const attempts = targetAttempts.get(data);
  if (attempts?.has(target)) return null;
  const markAttempted = (): void => {
    if (attempts) {
      attempts.add(target);
      return;
    }
    const created = new WeakSet<object>();
    created.add(target);
    targetAttempts.set(data, created);
  };
  // 选项按钮必须由 selector.btnClick 提交，直接派发 mousedown 不会进入游戏回包。
  if (ui.selector?.visible && Array.isArray(ui.selector.btnList) && ui.selector.btnList.includes(target)) {
    if (!isReferenceButtonEnabled(target) || typeof ui.selector.btnClick !== 'function') return 'waiting';
    try {
      (ui.selector.btnClick as (item: unknown) => void)(target);
      markAttempted();
      return 'acted';
    } catch {
      return 'waiting';
    }
  }
  if (ui.buttons.includes(target)) {
    if (!isReferenceButtonEnabled(target) || typeof target.onClick !== 'function') return 'waiting';
    try {
      (target.onClick as () => void).call(target);
      markAttempted();
      return 'acted';
    } catch {
      return 'waiting';
    }
  }
  // target 只是推荐里的牌或座位数据时，交给后面的 cardIds/seatIds 映射，不重复点击。
  const targetCardId = cardIdOf(target);
  const targetCardMatched = (targetCardId !== undefined
    && ui.help.cardIds.some((id) => sameId(id, targetCardId)))
    || ui.help.cardUis.includes(target);
  if (targetCardMatched) return null;
  const targetSeatId = seatIdOf(target);
  if (targetSeatId !== undefined && ui.help.seatIds.some((id) => sameId(id, targetSeatId))) return null;
  if (isActivated(target) === false) return 'waiting';
  if (!clickCardUiNative(target)) return null;
  markAttempted();
  return 'acted';
}

/** 参考 R0 的技能步骤：推荐技能存在且未选中时点击，未激活则等待。 */
function executeOfficialSkill(ui: AutoBotInteraction): OfficialStepStatus {
  if (!ui.help.skillId) return null;
  const skill = ui.skills.find((item) => sameId(skillIdOf(item), ui.help.skillId));
  if (!skill || isSelected(skill)) return null;
  if (isActivated(skill) !== true) return 'waiting';
  clickSkillItem(skill);
  return 'acted';
}

/** 参考 R0 的选牌步骤：按推荐牌号映射到 UI，逐张点击；没有剩余步骤时顺手点确认。 */
function executeOfficialCards(ui: AutoBotInteraction): OfficialStepStatus {
  const help = ui.help;
  if (!help.cardIds.length && !help.cardUis.length) return null;
  const container = ui.container;
  const pool = readPlayCardUis(container);
  const cards = help.cardIds.length
    ? help.cardIds.map((id, index) => {
      const official = help.cardUis.find((card) => sameId(cardIdOf(card), id));
      if (official) return official;
      if (help.skillId && help.cardUis[index]) return help.cardUis[index];
      const fromPool = pool.find((card) => sameId(cardIdOf(card), id));
      if (fromPool) return fromPool;
      const getCardUiBy = record(container)?.getCardUiBy;
      if (typeof getCardUiBy !== 'function') return undefined;
      try {
        return (getCardUiBy as (...args: unknown[]) => unknown).call(container, id, false, pool);
      } catch {
        return undefined;
      }
    })
    : help.cardUis.slice();
  if (cards.some((card) => !card)) return 'waiting';
  const next = cards.find((card) => !isSelected(card) && typeof record(card)?.CardUI_Click === 'function');
  if (next) {
    if (isActivated(next) === false) return 'waiting';
    try {
      (record(next)!.CardUI_Click as (value: unknown) => void)(null);
    } catch {
      return 'waiting';
    }
    // 只选一张且没有目标/选项时，参考会直接点确定，避免多等一拍。
    if (!help.seatIds.length && !help.buttonName && help.optionIndex === undefined && !ui.selector?.visible) {
      const ok = findReferenceButton(ui.buttons, 'btnOK');
      if (ok) clickReferenceButton(ok);
    }
    return 'acted';
  }
  const selectedIds = readSelectedCardIds(ui.self);
  const allSelected = cards.every(isSelected)
    || (help.cardIds.length > 0 && help.cardIds.every((id) => selectedIds.some((selected) => sameId(selected, id))));
  return allSelected ? null : 'waiting';
}

/** 参考 R0 的目标座位步骤：逐个点未选中的座位，单选时设置 AutoSelectProtect。 */
function executeOfficialSeats(ui: AutoBotInteraction): OfficialStepStatus {
  const help = ui.help;
  if (!help.seatIds.length) return null;
  const seats = help.seatIds.map((id) => ui.seats.find((seat) => sameId(seatIdOf(seat), id)));
  if (seats.some((seat) => !seat)) return 'waiting';
  const next = seats.find((seat) => !isSelected(seat));
  if (next && isActivated(next) !== false) {
    const handler = record(next)?.seatClickHandler;
    try {
      if (typeof handler === 'function') (handler as () => void).call(next);
      else if (!clickSeatViaEvent(next)) return 'waiting';
    } catch {
      return 'waiting';
    }
    if (help.seatIds.length === 1) (record(next) as NativeRecord).AutoSelectProtect = true;
    return 'acted';
  }
  if (help.seatIdsRequireSelection && seats.some((seat) => !isSelected(seat))) return 'waiting';
  return null;
}

/** 参考 R0 的按钮步骤：优先按选项 sendData/名字匹配，其次点按钮栏。 */
function executeOfficialButton(ui: AutoBotInteraction): OfficialStepStatus {
  const name = ui.help.buttonName;
  if (!name) return null;
  if (ui.selector?.visible && Array.isArray(ui.selector.btnList)) {
    const option = (ui.selector.btnList as unknown[]).find((item) => {
      const optionRecord = record(item);
      if (!optionRecord) return false;
      const sendData = record(optionRecord.data)?.sendData;
      return sameId(optionRecord.name, name) || sameId(sendData, name);
    });
    if (option) {
      if (!isReferenceButtonEnabled(option) || typeof ui.selector.btnClick !== 'function') return 'waiting';
      try {
        (ui.selector.btnClick as (item: unknown) => void)(option);
        return 'acted';
      } catch {
        return 'waiting';
      }
    }
  }
  const button = findReferenceButton(ui.buttons, name);
  if (!button) return 'waiting';
  return clickReferenceButton(button) ? 'acted' : 'waiting';
}

/** 参考 R0 的选项步骤：optionIndex 指向的按钮必须启用且 selector 支持 btnClick。 */
function executeOfficialOption(ui: AutoBotInteraction): OfficialStepStatus {
  const index = ui.help.optionIndex;
  if (!ui.selector?.visible || index === undefined) return null;
  return clickReferenceSelectorOption(ui.selector, index) ? 'acted' : 'waiting';
}

/**
 * 参考 R0：官方推荐按 target、技能、牌、目标、按钮、选项、确认的顺序执行。
 * 每个分支返回 acted/waiting 后会立即结束本拍，避免同一步重复执行。
 */
export function executeOfficialStep(ui: AutoBotInteraction): OfficialStepStatus {
  if (!ui.help.actionable) return 'absent';
  const target = executeOfficialTarget(ui);
  if (target) return target;
  const skill = executeOfficialSkill(ui);
  if (skill) return skill;
  const cards = executeOfficialCards(ui);
  if (cards) return cards;
  const seats = executeOfficialSeats(ui);
  if (seats) return seats;
  const button = executeOfficialButton(ui);
  if (button) return button;
  const option = executeOfficialOption(ui);
  if (option) return option;
  return clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK')) ? 'acted' : 'waiting';
}

/** 参考 R1 的按钮顺序：座位号同时被当作按钮栏下标使用。 */
function clickButtonInOrder(ui: AutoBotInteraction, order: readonly number[]): boolean {
  for (const index of order) {
    if (clickReferenceButtonByIndex(ui.buttons, index)) return true;
  }
  return false;
}

/** 参考 this.seat(...order)：全部能按座位号匹配时转成下标，否则直接把参数当下标。 */
function clickSeatInOrder(ui: AutoBotInteraction, order: readonly number[]): boolean {
  const mapped = order.map((id) => ui.seats.findIndex((seat) => sameId(seatIdOf(seat), id)));
  const indices = mapped.every((index) => index >= 0) ? mapped : order;
  for (const index of indices) {
    const uiAt = ui.seats[index as number];
    if (!uiAt || !isActivated(uiAt)) continue;
    clickSeatViaEvent(uiAt);
    return true;
  }
  return false;
}

/** 桃/粽/生死是救援牌，本地选择目标时只允许给自己或已知友方。 */
function isRescueCardExact(name: string): boolean {
  return (AUTO_BOT_CARD_NAMES_RESCUE as readonly string[]).includes(name);
}

/** 桃/粽/生死在非敌人濒死时切换救人按钮顺序；落井仍按参考的 AI/同阵营条件。 */
function isRescueCardName(ui: AutoBotInteraction, name: string): boolean {
  const seats = visibleSeats(ui);
  const relationOf = ui.relationOf ?? (() => 'unknown');
  const rescue = isRescueCardExact(name)
    && seats.some((seat) => relationOf(seat) !== 'enemy' && !seatDead(seat) && seatHp(seat) <= 0);
  const fallWell = (AUTO_BOT_CARD_NAMES_FALL_WELL as readonly string[]).includes(name)
    && seats.some((seat) => {
      const ai = seatAiOf(seat);
      return (ai <= 1 || sameFigureAsFirst(seat, seats)) && !seatDead(seat) && seatHp(seat) <= 0;
    });
  return rescue || fallWell;
}

/**
 * 救援牌的座位顺序：先已知友方，再未知关系，明确敌方一律不选。
 * 这样即使参考脚本的默认座位顺序是敌方优先，也不会把桃或生死交给敌人。
 */
function rescueSeatOrder(ui: AutoBotInteraction, order: readonly number[]): number[] {
  const relationOf = ui.relationOf ?? (() => 'unknown');
  const allies: number[] = [];
  const unknowns: number[] = [];
  for (const id of order) {
    const seat = ui.seats.find((item) => sameId(seatIdOf(item), id));
    if (!seat) continue;
    const relation = relationOf(seat);
    if (relation === 'enemy') continue;
    const seatId = seatIdOf(seat);
    if (seatId === undefined) continue;
    if (relation === 'ally') allies.push(seatId);
    else unknowns.push(seatId);
  }
  return [...allies, ...unknowns];
}

/**
 * 参考 R1：本地兜底按已选牌、牌名、座位顺序和按钮下标执行。
 * 普通目标不判断敌我收益；桃、粽、生死只选自己和已知友方，明确敌人不选。
 * 选择器、跳过选牌、已选牌确认和普通出牌都按参考顺序尝试。
 */
export function executeLocalFallback(
  ui: AutoBotInteraction,
  modeFlag: number,
  options: { allowPassButtons?: boolean } = {}
): boolean {
  const allowPassButtons = options.allowPassButtons !== false;
  if (ui.selector?.visible) {
    clickFirstSelectorOption(ui.selector);
    return true;
  }
  const context = ui.selectContext;
  const minimum = Number(context?.SelectCountMin) || 0;
  const maximum = Number(context?.SelectCountMax) || 0;
  if (Number(context?.SpecifySkillId) === SKIP_SELECT_SKILL_ID && minimum === 0 && maximum === 0) {
    const cancel = findReferenceButton(ui.buttons, 'btnCancel');
    if (cancel) clickReferenceButton(cancel);
    return true;
  }
  // 参考先记录已选牌，再调用 card()；card() 可能顺手选中第一张激活牌。
  const selectedBefore = readSelectedCardIds(ui.self);
  const picked = selectFirstActivatedCard(ui.container);
  const pickedSomething = picked !== null;
  if (selectedBefore.length) {
    const selectedName = cardNameById(ui, selectedBefore[0]);
    let selectedSeatOrder = [...(ui.seatOrder ?? [])];
    if (isRescueCardExact(selectedName)) {
      selectedSeatOrder = rescueSeatOrder(ui, selectedSeatOrder);
      // 桃/生死还需要选目标时先点友方，不能直接点确定交给默认的敌方目标。
      const seatContext = record(ui.self.SelectSeatContext) ?? record(ui.self.selectSeatContext);
      if (seatContext && selectedSeatIds(ui.seats).length === 0
        && clickSeatInOrder(ui, selectedSeatOrder)) return true;
    }
    if (clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK'))) return true;
    clickSeatInOrder(ui, selectedSeatOrder);
    clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK'));
    return true;
  }
  const firstName = cardNameById(ui, picked?.[0]);
  // 参考 R1 的座位顺序和按钮下标是两套：铁索只影响座位，救人类牌只影响按钮顺序。
  let seatOrder = [...(ui.seatOrder ?? [])];
  if ((AUTO_BOT_CARD_NAMES_IRON_CHAIN as readonly string[]).includes(firstName)) seatOrder = [];
  if (isRescueCardExact(firstName)) seatOrder = rescueSeatOrder(ui, seatOrder);
  let buttonOrder: readonly number[] = AUTO_BOT_DEFAULT_BUTTON_ORDER;
  if (isRescueCardName(ui, firstName)) buttonOrder = AUTO_BOT_RESCUE_BUTTON_ORDER;
  if (modeFlag === AUTO_BOT_MODE_FLAG_HUANG_GAI) buttonOrder = AUTO_BOT_FAST_MODE_BUTTON_ORDER;
  if (allowPassButtons && clickReferenceButtonByIndex(ui.buttons, buttonOrder[0]!)) return true;
  const seatClicked = clickSeatInOrder(ui, seatOrder);
  const hasSelection = pickedSomething || readSelectedCardIds(ui.self).length > 0;
  // 烧条出牌时没选中东西不能点确定，避免把按钮栏里的结束出牌当成确认。
  if ((allowPassButtons || hasSelection) && clickReferenceButton(findReferenceButton(ui.buttons, 'btnOK'))) return true;
  if (readSelectedCardIds(ui.self).length) return true;
  const buttonClicked = allowPassButtons ? clickButtonInOrder(ui, buttonOrder) : false;
  return pickedSomething || seatClicked || buttonClicked;
}

/** 参考 R5：只有选择上下文明确写“需要弃置 N 张卡牌”时才接管弃牌。 */
export interface DiscardPlan {
  selectContext: NativeRecord;
  discardTargets: unknown[];
}

export function readDiscardPlan(ui: AutoBotInteraction): DiscardPlan | null {
  const context = ui.selectContext;
  if (!context) return null;
  const matched = String(context.message ?? '').match(/需要弃置\s*(\d+)\s*张卡牌/);
  if (!matched) return null;
  const maximum = Number(context.SelectCountMax);
  const count = maximum > 0 ? maximum : Number(matched[1]);
  const activated = ui.container?.activatedCardtems;
  const cards = (Array.isArray(activated) && activated.length ? activated : readCardUis(ui.container))
    .filter((card) => cardIdOf(card) !== undefined);
  if (!cards.length || !(count > 0)) return null;
  // 参考按保留优先级从低到高排：未知牌和杀/酒先弃，桃/闪/无懈后弃。
  const keepIndex = (card: unknown): number => {
    const index = AUTO_BOT_DISCARD_KEEP_SPELL_IDS.indexOf(spellIdOf(card) as never);
    return index < 0 ? AUTO_BOT_DISCARD_KEEP_SPELL_IDS.length : index;
  };
  const sorted = cards.slice().sort((left, right) => keepIndex(right) - keepIndex(left));
  const selectedIds = readSelectedCardIds(ui.self);
  const selected = (card: unknown): boolean => isSelected(card)
    || selectedIds.some((id) => sameId(id, cardIdOf(card)));
  const already = cards.filter(selected);
  const needed = Math.max(0, Math.min(count, cards.length) - already.length);
  return {
    selectContext: context,
    discardTargets: [...already, ...sorted.filter((card) => !selected(card)).slice(0, needed)]
  };
}

/** 参考 R6：逐张点未选中牌，全部选中后点确定；同一上下文最多尝试 10 次。 */
export function executeDiscardPlan(ui: AutoBotInteraction, plan: DiscardPlan): boolean {
  const attempts = discardAttempts.get(plan.selectContext) ?? 0;
  if (attempts >= AUTO_BOT_DISCARD_MAX_ATTEMPTS) return false;
  discardAttempts.set(plan.selectContext, attempts + 1);
  const selectedIds = readSelectedCardIds(ui.self);
  const targetSelected = (card: unknown): boolean => isSelected(card)
    || selectedIds.some((id) => sameId(id, cardIdOf(card)));
  const clickable = plan.discardTargets.filter((card) => !targetSelected(card)
    && typeof record(card)?.CardUI_Click === 'function');
  if (clickable.length) {
    const enabled = clickable.filter((card) => isActivated(card) !== false);
    if (!enabled.length) return true;
    for (const card of enabled) {
      try { (record(card)!.CardUI_Click as (value: unknown) => void)(null); } catch { /* 下一拍重试。 */ }
    }
  }
  if (plan.discardTargets.every(targetSelected)) {
    const ok = findReferenceButton(ui.buttons, 'btnOK');
    if (ok) clickReferenceButton(ok);
  }
  return true;
}

/** 参考 aM：无懈只在延时锦囊落自己、他人单目标指向自己、或自己单目标锦囊被无懈时才需要。 */
export function isWuxieNeeded(
  context: { sourceSpellId: number; sourceSeatId: number; targets: number[]; nullificationCount: number; singleTarget: boolean } | null,
  selfId: number
): boolean {
  if (!context) return false;
  if (!Number.isInteger(selfId) || !Number.isInteger(context.sourceSeatId)
    || !Number.isInteger(context.nullificationCount) || context.nullificationCount < 0
    || context.targets.length !== 1) return false;
  const target = context.targets[0];
  const even = context.nullificationCount % 2 === 0;
  const delayedOnSelf = even && target === selfId
    && AUTO_BOT_DELAYED_TRICK_SPELL_IDS.some((id) => id === context.sourceSpellId);
  const otherTargetsSelf = even && context.singleTarget
    && context.sourceSeatId !== selfId && target === selfId;
  const restoreOwn = !even && context.singleTarget && context.sourceSeatId === selfId;
  return delayedOnSelf || otherTargetsSelf || restoreOwn;
}

/** 参考 Zl：技能 3824 展示虚拟牌时，只选 FirstSkillId=7 的虚拟牌并点确定。 */
export function executeVirtualShow(ui: AutoBotInteraction): boolean {
  const context = ui.selectContext;
  const container = ui.container;
  if (Number(record(record(context)?.Skill)?.SkillId) !== AUTO_BOT_VIRTUAL_SHOW_SKILL_ID
    || !container?.IsShowedVirtual || ui.bar?.visible === false) return false;
  if (!context) return true;
  if (virtualShowSubmitted.has(context)) return true;
  const virtualCards = Array.isArray(container.virtualCardUis) ? container.virtualCardUis : [];
  const chosen = virtualCards.find((card) => {
    const cardData = cardOf(card);
    return cardData?.IsVirtualCard === true
      && Number(cardData.FirstSkillId) === AUTO_BOT_VIRTUAL_CARD_FIRST_SKILL_ID
      && record(card)?.destroyed !== true
      && record(card)?.visible !== false;
  });
  if (!chosen) return true;
  if (!isSelected(chosen)) {
    if (isActivated(chosen) !== true) return true;
    virtualCards.filter((card) => card !== chosen && isSelected(card))
      .forEach((card) => setSelected(card, false));
    setSelected(chosen, true);
  }
  const ok = findReferenceButton(ui.buttons, 'btnOK');
  if (ui.selectContext === context && isSelected(chosen) && ok) {
    virtualShowSubmitted.add(context);
    clickReferenceButton(ok);
  }
  return true;
}

/** 参考 ZN：技能 3572 只能选一张牌时，从装备和手牌列表里选一张并点确定。 */
export function executeSingleSelect(ui: AutoBotInteraction): boolean {
  const context = ui.selectContext;
  const container = ui.container;
  if (Number(record(record(context)?.Skill)?.SkillId) !== AUTO_BOT_SINGLE_SELECT_SKILL_ID
    || Number(context?.SelectCountMin) !== 1 || Number(context?.SelectCountMax) !== 1
    || ui.bar?.visible === false) return false;
  if (!context) return true;
  if (singleSelectSubmitted.has(context)) return true;
  const cards = [
    ...(Array.isArray(container?.equipCardUis) ? container!.equipCardUis as unknown[] : []),
    ...readCardUis(container)
  ];
  const selectedIds = Array.isArray(context.SelectedCardIds) ? context.SelectedCardIds : [];
  const chosenSelected = (card: unknown): boolean => isSelected(card)
    || selectedIds.some((id) => sameId(id, cardIdOf(card)));
  const chosen = cards.find((card) => record(card) && record(card)?.destroyed !== true
    && (chosenSelected(card) || isActivated(card) === true));
  if (!chosen) return true;
  cards.filter((card) => card !== chosen && chosenSelected(card)).forEach((card) => setSelected(card, false));
  if (!chosenSelected(chosen)) setSelected(chosen, true);
  const ok = findReferenceButton(ui.buttons, 'btnOK');
  if (ui.selectContext === context && chosenSelected(chosen) && ok) {
    singleSelectSubmitted.add(context);
    clickReferenceButton(ok);
  }
  return true;
}

function setSelected(ui: unknown, value: boolean): void {
  const target = record(ui);
  if (!target || typeof target.setSelected !== 'function') return;
  try { (target.setSelected as (selected: boolean) => void)(value); } catch { /* 下一拍重试。 */ }
}

/**
 * 参考 dl：技能 3571 的颜色选项按自己的判定牌颜色自动选。
 * 黑色判定牌多于红色时选黑色，否则选红色；没有记录时选红色。
 */
export function executeColorSelector(
  ui: AutoBotInteraction,
  selfId: number,
  judgeCardIds: (seatId: number) => number[],
  isRedCard: (cardId: number) => boolean | null
): boolean {
  const selector = ui.selector;
  if (!selector?.visible || Number(record(selector.spell)?.SkillId) !== AUTO_BOT_COLOR_SELECTOR_SKILL_ID) return false;
  let red = 0;
  let black = 0;
  for (const cardId of judgeCardIds(selfId)) {
    const isRed = isRedCard(cardId);
    if (isRed === true) red += 1;
    else if (isRed === false) black += 1;
  }
  const choice = black > red ? AUTO_BOT_COLOR_OPTION_BLACK : AUTO_BOT_COLOR_OPTION_RED;
  const options = Array.isArray(selector.btnList) ? selector.btnList as unknown[] : [];
  const option = options.find((item) => {
    const optionRecord = record(item);
    if (!optionRecord || !isReferenceButtonEnabled(optionRecord) || optionRecord.visible === false) return false;
    const params = record(optionRecord.data)?.callBackParams;
    return Array.isArray(params) && Number(params[0]) === choice;
  });
  if (option && typeof selector.btnClick === 'function') {
    try { (selector.btnClick as (item: unknown) => void)(option); } catch { /* 下一拍重试。 */ }
  }
  return true;
}

/**
 * 参考 R8：桌面上只有两名真人、自己是主公且另一人是黄盖时，
 * 优先取消当前选择，避免速苦流程被卡住。普通挂机里通常不会命中。
 */
export function executeTwoHumanCancel(ui: AutoBotInteraction, selfId: number): boolean {
  const humans = visibleSeats(ui).filter((seat) => seatAiOf(seat) === 0);
  if (humans.length !== 2) return false;
  const self = humans.find((seat) => sameId(seatIdOf(seat), selfId));
  const other = humans.find((seat) => seatFigure(seat) === 1);
  if (!self || !other || sameId(seatIdOf(self), seatIdOf(other))
    || seatFigure(self) !== 3 || generalNameOf(other) !== '黄盖') return false;
  if (ui.selector?.visible && Array.isArray(ui.selector.btnList)) {
    const options = (ui.selector.btnList as unknown[]).filter(isReferenceButtonEnabled);
    if (options.length && typeof ui.selector.btnClick === 'function') {
      const cancel = options.find((option) => {
        const optionRecord = record(option);
        return String(optionRecord?.name ?? '') === 'btnCancel'
          || Number(record(optionRecord?.data)?.sendData) === 0;
      });
      try {
        (ui.selector.btnClick as (item: unknown) => void)(cancel ?? options[0]);
        return true;
      } catch {
        return false;
      }
    }
  }
  const cancel = findReferenceButton(ui.buttons, 'btnCancel');
  return cancel ? clickReferenceButton(cancel) : false;
}

/**
 * 参考 dP：同一份选择上下文、回合、阶段和当前座位沿用同一代次。
 * 第二个参数为 false 时去掉对象身份，补充选中牌和协议类名，供本地兜底节流使用；
 * 游戏重建同内容的 SelectContext 时，节流键保持不变。
 */
export function buildDecisionKey(input: {
  context: NativeRecord | null;
  turnCount: number;
  phase: number;
  currentId: unknown;
  selector: NativeRecord | null;
  buttons: unknown[];
  extra?: string;
}, includeContextIdentity = true): string {
  const context = input.context;
  const contextId = includeContextIdentity ? uiId(context) : 0;
  const specifySkill = context?.SpecifySkillId
    ?? record(context?.Skill)?.SkillId
    ?? record(context?.Skill)?.ID
    ?? '';
  const selectorSkill = input.selector?.visible
    ? (record(input.selector.spell)?.SkillId ?? 'selector')
    : '';
  const enabledNames = contextId
    ? ''
    : input.buttons.filter(isReferenceButtonEnabled)
      .map((button) => String(record(button)?.name ?? ''))
      .join(',');
  const base = [
    contextId,
    input.turnCount,
    input.phase,
    input.currentId,
    specifySkill,
    context?.message || '',
    context?.SelectCountMin ?? '',
    context?.SelectCountMax ?? '',
    selectorSkill,
    enabledNames
  ];
  if (!includeContextIdentity) base.push(input.extra ?? '');
  return base.join('|');
}

/** 参考 dQ：官方步骤签名；重复推荐不能算推进，签名变化才立即执行下一步。 */
export function officialStepSignature(ui: AutoBotInteraction): string {
  const target = record(ui.help.target);
  return JSON.stringify([
    ui.help.skillId || 0,
    ui.help.cardIds,
    ui.help.seatIds,
    ui.help.buttonName || '',
    ui.help.optionIndex ?? '',
    cardIdOf(target),
    seatIdOf(target),
    target?.name || '',
    record(target?.data)?.sendData ?? '',
    ui.help.cardUis.map((card) => [cardIdOf(card), isSelected(card), isActivated(card)]),
    readSelectedCardIds(ui.self),
    selectedSeatIds(ui.seats),
    selectedSkillIds(ui.skills)
  ]);
}
