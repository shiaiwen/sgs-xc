import { createLayaObjectLocator, type LayaObjectLocator, type LayaRuntimeWindow } from '../../adapters/laya-object-locator';
import type { CardConfigSource } from '../../adapters/card-config-source';
import { createMethodPatcher } from '../../runtime/method-patch';
import { everyInterval } from '../../runtime/shared-ticker';

type Obj = Record<string, any>;
const STYLE_KEYS = ['font', 'fontSize', 'color', 'bold', 'italic', 'align', 'valign', 'leading',
  'stroke', 'strokeColor', 'letterSpacing', 'padding', 'alpha'] as const;

function obj(value: unknown): Obj | null {
  return value !== null && (typeof value === 'object' || typeof value === 'function') ? value as Obj : null;
}

/** 原生绘制属性即使写回相同值也可能重建绘制命令。 */
function updateProperties(node: Obj, values: Obj): void {
  for (const [key, value] of Object.entries(values)) if (node[key] !== value) node[key] = value;
}

export function formatBlessRate(knots: number, times: number): string {
  const percent = (times > 0 ? knots / times * 100 : 0).toFixed(1).replace(/\.0$/, '');
  return `${percent}%(${knots}/${times})`;
}

/** 限时同心结属于本期：余额加回已兑换消耗，还原累计获得量。 */
export function readBlessKnots(manager: Obj, activity: Obj | null, roundId: number, raw: unknown): number | null {
  const root = obj(obj(raw)?.root);
  if (!root || !Array.isArray(root.Common) || !activity || !Array.isArray(activity.ExchangeItems)) return null;
  // 常驻同心结可跨期保留，不能将背包余额当成本期所得。
  if (manager.ActIsLimit?.(roundId) !== true) return null;
  const data = obj(manager.GetChangeInfoById?.(roundId));
  if (!data) return null;
  // 神秘商店的历史折扣未在回包中保留，不能用现价猜测历史消耗。
  if (data.secretExchangeData?.some((item: Obj) => Number(item.exchangeTimes) > 0)) return null;
  const balance = Number(manager.CoinCount?.(roundId));
  if (!Number.isSafeInteger(balance) || balance < 0) return null;
  let total = balance;
  for (const shop of root.Common) {
    if (Number(shop.type) !== 3 || Number(shop.pram) !== roundId) continue;
    for (const good of shop.goods ?? []) {
      const times = Number(activity.GetExchangeTimes?.(Number(shop.id), Number(good.Id)) ?? 0);
      const cost = Number(good.exchangecount1 ?? 0);
      if (!Number.isSafeInteger(times) || times < 0 || !Number.isSafeInteger(cost) || cost < 0) return null;
      total += times * cost;
    }
  }
  return total;
}

export function installBlessRateController(options: {
  cardConfigSource: Pick<CardConfigSource, 'getBlessExchangeRaw'>;
  globalObject?: LayaRuntimeWindow;
  locator?: LayaObjectLocator;
}): () => void {
  const host = options.globalObject ?? window as LayaRuntimeWindow;
  const locator = options.locator ?? createLayaObjectLocator(host);
  const patcher = createMethodPatcher();
  const rows = new Map<Obj, { bg: Obj; title: Obj; value: Obj }>();
  const renderedCounts = new WeakMap<Obj, string>();

  function countKey(view: Obj, task: Obj): string {
    return `${view.selectId}:${task.timesTitleNumTxt?.text}`;
  }

  function copyText(source: Obj): Obj {
    const text = new source.constructor();
    for (const key of STYLE_KEYS) {
      if (source[key] !== undefined) text[key] = Array.isArray(source[key]) ? [...source[key]] : source[key];
    }
    text.mouseEnabled = false;
    text.wordWrap = false;
    text.overflow = 'visible';
    return text;
  }

  function update(view: Obj, forceLayout = false, forceCalculate = false): void {
    const task = obj(view.taskUI);
    const source = obj(task?.timesTitleTxt);
    const sourceNum = obj(task?.timesTitleNumTxt);
    const sourceBg = obj(task?.bgTex);
    if (!task || task.destroyed || !source || !sourceNum || !sourceBg) return;
    let row = rows.get(task);
    // UpdateTask 可能在祈福窗口存续期间被游戏频繁调用；次数不变时不再计算或重绘。
    if (row && !forceLayout && !forceCalculate && renderedCounts.get(task) === countKey(view, task)) return;
    if (!row) {
      // 热更新前的版本没有节点标记，按旧行的标题及相邻底条、数值清理残留。
      const children = Array.isArray(task.textureList) ? [...task.textureList] : [];
      for (let index = 0; index < children.length; index += 1) {
        const title = children[index];
        if (!/^出节率[：:]?$/.test(String(title?.text ?? ''))) continue;
        const previous = children[index - 1];
        const next = children[index + 1];
        const stale = [title];
        if (previous && previous !== sourceBg && previous.texture === sourceBg.texture) stale.push(previous);
        if (next && /^(?:\d+÷\d+=\d+(?:\.\d+)?%|(?:\d+(?:\.\d+)?%)?\(\d+\/\d+\)|—)$/.test(String(next.text ?? ''))) stale.push(next);
        for (const node of stale) {
          node.visible = false;
          task.removeDrawChild(node);
        }
      }
      const bg = new sourceBg.constructor(sourceBg.texture);
      bg.sizeGrid = sourceBg.sizeGrid;
      bg.alpha = sourceBg.alpha;
      bg.mouseEnabled = false;
      task.addDrawChild(bg);
      const title = copyText(source);
      const value = copyText(sourceNum);
      task.addDrawChild(title);
      task.addDrawChild(value);
      row = { bg, title, value };
      rows.set(task, row);
    }
    if (forceCalculate || renderedCounts.get(task) !== countKey(view, task)) {
      const roundId = Number(view.selectId);
      const manager = locator.manager('BlessNewManager');
      const times = Number(manager?.MyScoreCount?.(roundId));
      const knots = manager ? readBlessKnots(manager, locator.manager('ActivityManager'), roundId,
        options.cardConfigSource.getBlessExchangeRaw()) : null;
      updateProperties(row.title, { text: '出节率', bold: true });
      updateProperties(row.value, {
        text: knots !== null && Number.isSafeInteger(times) && times >= 0 ? formatBlessRate(knots, times) : '—'
      });
      renderedCounts.set(task, countKey(view, task));
    }
    const height = Number(sourceBg.height) || 21;
    const y = Number(source.y) - height - 4;
    // 原生扁平绘制组件的 pos() 只更新布局值，不触发绘制命令刷新。
    // 通过属性 setter 定位并设置尺寸，确保文字和底条真正绘制在次数上方。
    updateProperties(row.title, { width: 0, height, x: Number(source.x), y });
    updateProperties(row.value, { width: 0, height, x: Number(source.x) + Number(row.title.textWidth), y });
    updateProperties(row.bg, {
      width: Math.max(Number(sourceBg.width), Number(row.title.textWidth) + Number(row.value.textWidth) + 6),
      height, x: Number(sourceBg.x), y: Number(sourceBg.y) - height - 4
    });
    for (const node of Object.values(row)) updateProperties(node, { visible: source.visible !== false });
    // 游戏更新祈福次数文字后再更新出节率，同次数通知不重复计算或绘制。
    patcher.wrap(task, 'UpdateProUI', original => function (...args) {
      const result = original.apply(this, args);
      if (renderedCounts.get(task) !== countKey(view, task)) update(view);
      return result;
    });
  }

  function refreshViews(forceCalculate = false): void {
    const views = new Set(locator.findWindows('BlessNewWindowView'));
    const cached = locator.window('BlessNewWindowView');
    if (cached?.parent) views.add(cached);
    for (const view of views) update(view, false, forceCalculate);
    for (const [task] of rows) if (task.destroyed) rows.delete(task);
  }

  function install(): boolean {
    const proto = locator.classPrototype('BlessNewWindowView');
    if (!proto) return false;
    for (const method of ['UpdateTask', 'OnStageResize']) {
      patcher.wrap(proto, method, original => function (...args) {
        const result = original.apply(this, args);
        try { update(this, method === 'OnStageResize'); } catch (error) { console.warn('[出节率] 刷新失败', error); }
        return result;
      });
    }
    refreshViews();
    return true;
  }
  refreshViews();
  // 只在游戏类尚未注册时等待安装，安装完成后没有出节率轮询。
  let stop = () => {};
  if (!install()) stop = everyInterval('bless-rate-install', 1_000, () => {
    if (install()) stop();
  }, { visualOnly: true }, host);
  const onConfigLoaded = () => refreshViews(true);
  host.addEventListener?.('xiaochao-autotask-config', onConfigLoaded);
  return () => {
    stop();
    host.removeEventListener?.('xiaochao-autotask-config', onConfigLoaded);
    patcher.restoreAll();
    for (const [task, row] of rows) if (!task.destroyed) for (const node of Object.values(row)) task.removeDrawChild(node);
    rows.clear();
  };
}
