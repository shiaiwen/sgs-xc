/**
 * 自动挂机出牌 UI 原语：只读取/点击游戏对象，不保存业务状态。
 *
 * 字段名按游戏包体原样保留（activatedCardtems、_enabled、skillItems 等），
 * 统一在这里做多别名兼容，出牌逻辑不再散落字段判断。
 */

import {
  AUTO_BOT_AI_CLIENT_ID_THRESHOLD,
  AUTO_BOT_BULK_BUTTON_NAMES,
  AUTO_BOT_CANCEL_OPTION_LABELS,
  AUTO_BOT_CANCEL_OPTION_NAMES,
  AUTO_BOT_CANCEL_SEND_DATA,
  AUTO_BOT_CARD_BASE_TYPE_JINNANG,
  AUTO_BOT_CARD_TYPE_TRICK,
  AUTO_BOT_CARD_VALUE_PRIORITY,
  AUTO_BOT_DISCARD_BUTTON_NAME
} from '../../const/auto-bot.ts';

type UiRecord = Record<string, unknown>;

const objectIds = new WeakMap<object, number>();
let nextObjectId = 0;

function asRecord(value: unknown): UiRecord | null {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
    ? value as UiRecord
    : null;
}

/** 当前模块生命周期内的对象身份；重建对象会得到新编号。 */
export function uiId(value: unknown): number {
  const record = asRecord(value);
  if (!record) return 0;
  const existing = objectIds.get(record);
  if (existing !== undefined) return existing;
  nextObjectId += 1;
  objectIds.set(record, nextObjectId);
  return nextObjectId;
}

/** 可见性与鼠标命中分开：flat 牌面的鼠标事件可能在子节点上，仍可通过原生选中接口操作。 */
export function isRecordVisible(value: unknown): boolean {
  const record = asRecord(value);
  if (!record) return false;
  const visited = new Set<object>();
  for (let current: UiRecord | null = record; current && !visited.has(current); current = asRecord(current.parent ?? current._parent)) {
    if (current.destroyed === true || current.visible === false || current.visible === 0
      || current._visible === false || current.alpha === 0) return false;
    visited.add(current);
  }
  return true;
}

export function isEnabled(value: unknown): boolean {
  const record = asRecord(value);
  if (!record) return false;
  return record._enabled !== false && record._enabled !== 0
    && record.enabled !== false && record.enabled !== 0 && record.disabled !== true;
}

function cardRecord(ui: unknown): UiRecord | null {
  const record = asRecord(ui);
  if (!record) return null;
  return asRecord(record.Card) ?? asRecord(record.theCard) ?? record;
}

export function cardIdOf(ui: unknown): number | undefined {
  const card = cardRecord(ui);
  if (!card) return undefined;
  const value = Number(card.CardId ?? card.cardId ?? card.CardID ?? card.ID ?? card.id);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/** 牌名去掉花色/点数后缀，保留“桃/闪/无懈/杀/酒/铁索”这类短名。 */
export function cardNameOf(ui: unknown): string {
  const card = cardRecord(ui);
  if (!card) return '';
  const raw = String(card.CardName ?? card.cardName ?? card.Name ?? card.name ?? '');
  return raw.replace(/[♠♥♣♦0-9AJQK]+$/g, '');
}

/** 牌名对应的收益分；牌名越靠前分越高，未知牌返回 0。 */
export function cardValueScore(ui: unknown): number {
  const name = cardNameOf(ui);
  if (!name) return 0;
  const priority: readonly string[] = AUTO_BOT_CARD_VALUE_PRIORITY;
  const exactIndex = priority.indexOf(name);
  if (exactIndex >= 0) return priority.length - exactIndex;
  if (name.endsWith('杀')) {
    const killIndex = priority.indexOf('杀');
    return killIndex >= 0 ? priority.length - killIndex : 0;
  }
  return 0;
}

/**
 * 从候选牌里按收益分挑一张。
 * preferHigh 为 true 时拿分最高的牌用于拿取或弃置敌方牌，否则拿分最低的牌用于给出或弃置自己的牌；
 * 分数相同时保持候选顺序，避免每次评估来回换牌。
 */
export function pickCardByValue(cards: readonly unknown[], preferHigh: boolean): unknown | null {
  if (!cards.length) return null;
  let best = cards[0];
  let bestScore = cardValueScore(best);
  for (let index = 1; index < cards.length; index += 1) {
    const candidate = cards[index];
    const score = cardValueScore(candidate);
    if (preferHigh ? score > bestScore : score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

/** 选择弹窗的选项是否表示取消或不发动；取消按钮名、取消文案和取消用的 sendData 都算取消。 */
export function isCancelSelectorOption(option: unknown): boolean {
  const record = asRecord(option);
  if (!record) return false;
  const name = String(record.name ?? '');
  if ((AUTO_BOT_CANCEL_OPTION_NAMES as readonly string[]).includes(name)) return true;
  const data = asRecord(record.data) ?? asRecord(record.Data);
  const label = String(data?.label ?? record.label ?? record.text ?? '');
  if (AUTO_BOT_CANCEL_OPTION_LABELS.some((text) => label.includes(text))) return true;
  return Number(data?.sendData) === AUTO_BOT_CANCEL_SEND_DATA;
}

/**
 * 操作栏按钮是否表示取消、结束出牌或放弃。
 * 出牌阶段的 btnDiscard 是结束出牌，不能当作普通操作按钮提前点击，否则会跳过出牌直接进入弃牌。
 */
export function isPassOperationButton(button: unknown): boolean {
  const record = asRecord(button);
  if (!record) return false;
  if (String(record.name ?? '') === AUTO_BOT_DISCARD_BUTTON_NAME) return true;
  if (isCancelSelectorOption(button)) return true;
  const label = String(record.label ?? record.text ?? '').replace(/\s+/g, '');
  return /取消|不出|放弃|结束/.test(label);
}

/** 牌型 ID：优先 Card.SpellId，缺失时按短名回退到常见值。 */
export function spellIdOf(ui: unknown): number {
  const card = cardRecord(ui);
  const raw = Number(card?.SpellId ?? card?.spellId ?? 0);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return CARD_NAME_SPELL_IDS[cardNameOf(ui)] ?? 0;
}

const CARD_NAME_SPELL_IDS: Record<string, number> = {
  '杀': 1,
  '闪': 2,
  '桃': 3,
  '无懈可击': 13,
  '酒': 82
};

/** 读取牌面技能，兼容牌面 UI 和牌数据两种结构。 */
function cardSkillOf(ui: unknown): UiRecord | null {
  const card = cardRecord(ui);
  if (!card) return null;
  return asRecord(card.FirstSkill) ?? asRecord(card.firstSkill);
}

/** 判断牌面是否为锦囊：优先读游戏牌面的锦囊标记，再兼容牌面类型字段。 */
function isTrickCard(ui: unknown): boolean {
  const card = cardRecord(ui);
  if (!card) return false;
  const skill = cardSkillOf(ui);
  return card.IsJinNangCard === true
    || card.isJinNangCard === true
    || skill?.IsJinNang === true
    || Number(card.CardBaseType ?? card.cardBaseType) === AUTO_BOT_CARD_BASE_TYPE_JINNANG
    || Number(card.CardType ?? card.cardType) === AUTO_BOT_CARD_TYPE_TRICK;
}

/**
 * 可用锦囊是否因为没有合法目标而打不出去。
 * 需要选目标的锦囊会亮起，但场上没有可选目标时点下去选不了目标，持续重试会卡住选牌并拖到回合结束。
 * 用牌面技能自己的目标选择器按当前座位检查是否至少有一个合法目标；
 * 读不到目标选择器或检查过程报错时返回 false，按能打处理，不跳过正常出牌。
 */
export function isTargetlessTrick(cardUi: unknown, seats: unknown[]): boolean {
  if (!isTrickCard(cardUi)) return false;
  const skill = cardSkillOf(cardUi);
  if (!skill) return false;
  const minTargets = Number(skill.TargetCountMin ?? skill.targetCountMin ?? 0);
  const maxTargets = Number(skill.TargetCountMax ?? skill.targetCountMax ?? 0);
  if (!(minTargets > 0) || !(maxTargets > 0)) return false;
  const gameSeats = seats
    .map((seat) => asRecord(asRecord(seat)?.seat) ?? asRecord(asRecord(seat)?.Seat))
    .filter((seat): seat is UiRecord => !!seat);
  if (!gameSeats.length) return false;
  try {
    const selector = asRecord(skill.TargetSelector) ?? asRecord(skill.targetSelector);
    if (!selector) return false;
    if (Number(selector.SelectedSeatCount ?? selector.selectedSeatCount ?? 0) > 0) return false;
    const allowSeat = selector.IsAllowSeat;
    if (typeof allowSeat !== 'function') return false;
    const initSelect = selector.InitSelect;
    if (typeof initSelect === 'function') initSelect.call(selector);
    for (const seat of gameSeats) {
      if (allowSeat.call(selector, seat)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function seatRecord(ui: unknown): UiRecord | null {
  const record = asRecord(ui);
  if (!record) return null;
  return asRecord(record.seat) ?? asRecord(record.Seat) ?? record;
}

export function seatIdOf(ui: unknown): number | undefined {
  const seat = seatRecord(ui);
  if (!seat) return undefined;
  // 参考 Z3 用 seat.index 作为目标/排序座位号；SeatID 只作旧包体兜底。
  const value = Number(seat.index ?? seat.Index ?? seat.SeatID ?? seat.seatID
    ?? seat.SeatId ?? seat.seatId);
  return Number.isFinite(value) ? value : undefined;
}

export function skillIdOf(item: unknown): number | undefined {
  const record = asRecord(item);
  if (!record) return undefined;
  const skill = asRecord(record.Skill) ?? asRecord(record.skill) ?? record;
  const value = Number(skill.SkillId ?? skill.SkillID ?? skill.ID ?? skill.Id);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function isSelected(ui: unknown): boolean {
  const record = asRecord(ui);
  if (!record) return false;
  return [record.selected, record.Selected, asRecord(record.Card)?.Selected,
    asRecord(record.Skill)?.Selected, asRecord(record.seat)?.Selected, asRecord(record.Seat)?.Selected]
    .some((value) => value === true || value === 1);
}

/** 返回 undefined 表示当前对象没有该字段，调用方按“未知”处理而不是当成禁用。 */
export function isActivated(ui: unknown): boolean | undefined {
  const record = asRecord(ui);
  if (!record) return undefined;
  const value = record.activated ?? record.Activated
    ?? asRecord(record.Card)?.activated ?? asRecord(record.Card)?.Activated
    ?? asRecord(record.Skill)?.Activated;
  if (value === undefined || value === null) return undefined;
  return value === true || value === 1;
}

export function readButtonBar(self: unknown): UiRecord | null {
  const record = asRecord(self);
  if (!record) return null;
  for (const key of ['buttonBar', 'ButtonBar', 'Pt', 'Ai', 'gameBar', 'GameBar']) {
    const bar = asRecord(record[key]);
    if (bar && Array.isArray(bar.btns)) return bar;
  }
  let keys: string[] = [];
  try { keys = Object.keys(record); } catch { return null; }
  for (const key of keys) {
    if (key === 'cardContainer' || key === 'spellSelector' || key === 'seat') continue;
    try {
      const bar = asRecord(record[key]);
      if (bar && Array.isArray(bar.btns)) return bar;
    } catch {
      // 惰性字段读取失败时继续找下一个。
    }
  }
  return null;
}

export function readButtons(self: unknown): unknown[] {
  const bar = readButtonBar(self);
  const list = bar?.btns ?? bar?.btnList ?? bar?.buttons;
  return Array.isArray(list) ? list : [];
}

export function readSkillItems(self: unknown): unknown[] {
  const record = asRecord(self);
  return Array.isArray(record?.skillItems) ? record.skillItems as unknown[] : [];
}

export function readSpellSelector(self: unknown): UiRecord | null {
  const record = asRecord(self);
  return asRecord(record?.spellSelector) ?? asRecord(record?.SpellSelector)
    ?? asRecord(record?.selectView) ?? asRecord(record?.SelectView);
}

export function readCardContainer(self: unknown): UiRecord | null {
  return asRecord(asRecord(self)?.cardContainer) ?? asRecord(asRecord(self)?.CardContainer);
}

export function readSelectContext(self: unknown): UiRecord | null {
  const container = readCardContainer(self);
  return asRecord(container?.selectCardContext) ?? asRecord(container?.SelectContext);
}

export function readSeatUis(scene: unknown): unknown[] {
  const container = asRecord(asRecord(scene)?.seatContainer);
  const list = container?.seatUIs ?? container?.seatUis;
  return Array.isArray(list) ? list : [];
}

/**
 * 当前已选牌号：与参考 dd 完全一致。
 * 先看 SelectContext.SelectedCardIds；没有时依次看 activatedCardtems、cardUis 的选中态。
 */
export function readSelectedCardIds(self: unknown): number[] {
  const context = readSelectContext(self);
  const direct = context?.SelectedCardIds;
  if (Array.isArray(direct) && direct.length) {
    return direct.map(Number).filter((id) => id !== undefined && !Number.isNaN(id));
  }
  const container = readCardContainer(self);
  const fromItems = (items: unknown): number[] => (Array.isArray(items) ? items : [])
    .filter(isSelected)
    .map(cardIdOf)
    .filter((id): id is number => id !== undefined);
  const activated = fromItems(container?.activatedCardtems);
  if (activated.length) return activated;
  return fromItems(container?.cardUis);
}

export function selectedSeatIds(seats: unknown[]): number[] {
  return seats.filter(isSelected).map(seatIdOf).filter((id): id is number => id !== undefined);
}

export function selectedSkillIds(skills: unknown[]): number[] {
  return skills.filter(isSelected).map(skillIdOf).filter((id): id is number => id !== undefined);
}

/**
 * 参考 bindSeatUIs 的 ai：真实玩家 0，普通小杀 1，简单小杀 2。
 * 原始 seatUIs 不一定带 ai，需要按 playerInfo.ClientId 计算。
 */
export function seatAiOf(ui: unknown): number {
  const record = asRecord(ui);
  const direct = Number(record?.ai);
  if (Number.isFinite(direct) && record?.ai !== undefined && record?.ai !== null) return direct;
  const seat = seatRecord(ui);
  const info = asRecord(seat?.playerInfo) ?? asRecord(seat?.PlayerInfo) ?? record?.playerInfo;
  const clientId = Number(info?.ClientId ?? info?.clientId);
  if (!Number.isFinite(clientId)) return 1;
  if (clientId < AUTO_BOT_AI_CLIENT_ID_THRESHOLD) return 0;
  return info?.IsNormalRobot === true ? 2 : 1;
}

/** 出牌兜底用的座位顺序：参考 bindSeatUIs 按同阵营标记、ai、固定座位次序排序。 */
export function buildSeatOrder(seats: unknown[]): number[] {
  // 参考 this.order 只收未隐藏座位；隐藏座位仍可被官方步骤点名，但不参与本地兜底排序。
  const visible = seats.filter((ui) => {
    const seat = seatRecord(ui);
    return seat?.isHide !== true && seat?.IsHide !== true;
  });
  const firstFigure = seatRecord(visible[0])?.figure ?? seatRecord(visible[0])?.Figure ?? 0;
  const rows = visible.map((ui, listIndex) => {
    const seat = seatRecord(ui);
    const seatId = seatIdOf(ui);
    const figure = seat?.figure ?? seat?.Figure ?? 0;
    const fixedViewId = Number(seat?.fixedViewId ?? seat?.FixedViewId ?? 0);
    return {
      seatId,
      // 参考 figure 是“是否与第一个座位同阵营”，不是阵营号；敌人排在前面。
      figure: String(figure) === String(firstFigure) ? 1 : 0,
      ai: seatAiOf(ui),
      index: -1,
      order: Number.isFinite(fixedViewId) ? fixedViewId - 1 : 0,
      listIndex
    };
  }).filter((row): row is typeof row & { seatId: number } => row.seatId !== undefined);
  rows.sort((left, right) => (
    left.figure - right.figure
    || right.ai - left.ai
    || left.index - right.index
    || left.order - right.order
    || left.listIndex - right.listIndex
  ));
  return rows.map((row) => row.seatId);
}

/** 点击 Laya 节点：优先 onMouse，其次 event(CLICK)，再 onClick/click。 */
export function clickNode(node: unknown, type = 'click'): boolean {
  const record = asRecord(node);
  if (!record) return false;
  try {
    if (typeof record.onMouse === 'function') {
      record.onMouse({ type });
      return true;
    }
    if (typeof record.event === 'function') {
      record.event(type, record.name ?? { type });
      return true;
    }
    if (typeof record.onClick === 'function') {
      record.onClick();
      return true;
    }
    if (typeof record.clickHandler === 'function') {
      record.clickHandler();
      return true;
    }
    if (typeof record.click === 'function') {
      record.click();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/** 点技能项：参考脚本用 Laya 的 onMouse/event，选中态由游戏自己维护。 */
export function clickSkillItem(ui: unknown): boolean {
  const record = asRecord(ui);
  if (!record || !isRecordVisible(record)) return false;
  return clickNode(record, 'click');
}

export function findButton(buttons: unknown[], name: string): UiRecord | null {
  for (const item of buttons) {
    const record = asRecord(item);
    if (!record) continue;
    if (String(record.name ?? '') === name && isRecordVisible(record) && isEnabled(record)) return record;
  }
  return null;
}

const BUTTONS_IGNORED_FOR_ACTIONABLE = new Set<string>(AUTO_BOT_BULK_BUTTON_NAMES);

/** 参考 clickBuilder 只认 _enabled 真值；缺失或 false 都视为不可点。 */
export function isReferenceButtonEnabled(value: unknown): boolean {
  return !!asRecord(value)?._enabled;
}

/** 牌池显示列表：参考只读 cardContainer.cardUis。 */
export function readCardUis(container: UiRecord | null): unknown[] {
  const cardUis = container?.cardUis;
  return Array.isArray(cardUis) ? cardUis : [];
}

/** 参考官方步骤的牌池：activatedCardtems + cardUis。 */
export function readPlayCardUis(container: UiRecord | null): unknown[] {
  const activated = container?.activatedCardtems;
  return [
    ...(Array.isArray(activated) ? activated : []),
    ...readCardUis(container)
  ];
}

/** 参考 dD：官方步骤或按钮/选项/技能/牌/座位任一激活才算可操作，不检查可见性。 */
export function hasActionableUi(input: {
  self: unknown;
  helpActionable: boolean;
  buttons: unknown[];
  selector: UiRecord | null;
  skills: unknown[];
  seats: unknown[];
}): boolean {
  if (input.helpActionable) return true;
  const bar = readButtonBar(input.self);
  if (bar?.visible && input.buttons.some((button) => {
    const record = asRecord(button);
    return isReferenceButtonEnabled(record)
      && !BUTTONS_IGNORED_FOR_ACTIONABLE.has(String(record?.name ?? ''));
  })) return true;
  if (input.selector?.visible && Array.isArray(input.selector.btnList)
    && (input.selector.btnList as unknown[]).some(isReferenceButtonEnabled)) {
    return true;
  }
  if (input.skills.some((item) => isActivated(item) === true)) return true;
  const container = readCardContainer(input.self);
  const activated = container?.activatedCardtems;
  if ((Array.isArray(activated) ? activated : []).some((item) => isActivated(item) === true)) return true;
  return input.seats.some((item) => isActivated(item) === true);
}

/** 按参考 btn 语义点按钮：只认 _enabled，直接调用 onClick，不检查可见性。 */
export function clickReferenceButton(button: unknown): boolean {
  const record = asRecord(button);
  if (!record || !isReferenceButtonEnabled(record) || typeof record.onClick !== 'function') return false;
  try {
    (record.onClick as () => void).call(record);
    return true;
  } catch {
    return false;
  }
}

/** 按参考 btn(name) 语义找按钮：名字相等且 _enabled。 */
export function findReferenceButton(buttons: unknown[], name: string): UiRecord | null {
  for (const item of buttons) {
    const record = asRecord(item);
    if (!record || String(record.name ?? '') !== name || !isReferenceButtonEnabled(record)) continue;
    return record;
  }
  return null;
}

/** 按参考 btn(0,1,2,3) 语义按按钮栏下标点，越界或未启用都算失败。 */
export function clickReferenceButtonByIndex(buttons: unknown[], index: number): UiRecord | null {
  const button = asRecord(buttons[index]);
  return button && clickReferenceButton(button) ? button : null;
}

/** 参考 select() 的选项点击：第一个 _enabled 且 selector 支持 btnClick 的选项。 */
export function clickFirstSelectorOption(selector: UiRecord | null): boolean {
  if (!selector?.visible || !Array.isArray(selector.btnList) || typeof selector.btnClick !== 'function') return false;
  const option = (selector.btnList as unknown[]).find(isReferenceButtonEnabled);
  if (!option) return false;
  try {
    (selector.btnClick as (item: unknown) => void)(option);
    return true;
  } catch {
    return false;
  }
}

/** 参考按 optionIndex 点选项，要求 _enabled 且 selector.btnClick 可用。 */
export function clickReferenceSelectorOption(selector: UiRecord | null, optionIndex: number): boolean {
  if (!selector?.visible || !Array.isArray(selector.btnList) || typeof selector.btnClick !== 'function') return false;
  const option = asRecord((selector.btnList as unknown[])[optionIndex]);
  if (!option || !isReferenceButtonEnabled(option)) return false;
  try {
    (selector.btnClick as (item: unknown) => void)(option);
    return true;
  } catch {
    return false;
  }
}

/** 参考官方目标点击：CardUI_Click → onClick → clickHandler → 技能点击 → mousedown。 */
export function clickCardUiNative(ui: unknown): boolean {
  const record = asRecord(ui);
  if (!record) return false;
  try {
    if (typeof record.CardUI_Click === 'function') {
      (record.CardUI_Click as (value: unknown) => void)(null);
      return true;
    }
    if (typeof record.onClick === 'function') {
      (record.onClick as () => void).call(record);
      return true;
    }
    if (typeof record.clickHandler === 'function') {
      (record.clickHandler as () => void).call(record);
      return true;
    }
    if (record.Skill) return clickNode(record, 'click');
    if (typeof record.event === 'function') {
      (record.event as (type: string) => void)('mousedown');
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/** 参考本地兜底点击座位：不调用 seatClickHandler，只派发 onMouse/event 的 SELECTE。 */
export function clickSeatViaEvent(ui: unknown): boolean {
  const record = asRecord(ui);
  if (!record) return false;
  try {
    if (typeof record.onMouse === 'function') {
      record.onMouse({ type: 'SELECTE' });
      return true;
    }
    if (typeof record.event === 'function') {
      record.event('SELECTE', record);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * 参考 du()：先返回已选牌；没有时全选手牌再返回；仍没有则选中第一张激活牌。
 * 传入过滤条件时跳过不满足条件的激活牌，也不走会绕过过滤的全选接口。
 */
export function selectFirstActivatedCard(
  container: UiRecord | null,
  isAllowed?: (card: unknown) => boolean
): number[] | null {
  if (!container) return null;
  const selectedOf = (items: unknown): number[] => (Array.isArray(items) ? items : [])
    .filter(isSelected)
    .map(cardIdOf)
    .filter((id): id is number => id !== undefined);
  const selected = selectedOf(container.cardUis);
  if (selected.length) return selected;
  if (!isAllowed) {
    const allSelect = container.AllSelectHandCards;
    if (typeof allSelect === 'function') {
      try { allSelect.call(container); } catch { /* 全选失败时继续按第一张激活牌兜底。 */ }
      const afterAll = selectedOf(container.cardUis);
      if (afterAll.length) return afterAll;
    }
  }
  const activated = container.activatedCardtems;
  const isPlayable = (item: unknown): boolean =>
    isActivated(item) === true && isRecordVisible(item) && (!isAllowed || isAllowed(item));
  const first =
    (Array.isArray(activated) ? activated : []).find(isPlayable) ??
    readCardUis(container).find(isPlayable);
  if (!first) return null;
  const record = asRecord(first);
  if (!record) return null;
  try {
    if (typeof record.setSelected === 'function') {
      (record.setSelected as (value: boolean) => void).call(record, true);
    } else if (!clickCardUiNative(record)) {
      return null;
    }
  } catch {
    return null;
  }
  const id = cardIdOf(first);
  return id === undefined ? null : [id];
}
