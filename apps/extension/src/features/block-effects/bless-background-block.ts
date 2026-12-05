import type { XiaochaoConfigStore } from '../../config/config-store';
import type { LayaObjectLocator, LayaRuntimeWindow } from '../../adapters/laya-object-locator';
import { createMethodPatcher } from '../../runtime/method-patch';
import { everyInterval } from '../../runtime/shared-ticker';

type Obj = Record<string, any>;

/** 背景含抽奖动画的进度回调，只隐藏画面，保留原生动画与领奖流程。 */
export function installBlessBackgroundBlock(
  configStore: Pick<XiaochaoConfigStore, 'get' | 'set' | 'subscribe'>,
  options: { globalObject: LayaRuntimeWindow; locator: LayaObjectLocator }
): () => void {
  const { globalObject, locator } = options;
  const patcher = createMethodPatcher();
  const hidden = new Map<Obj, number>();
  const controls = new Map<Obj, { control: Obj; layer: Obj; task: Obj; parent: Obj; change: () => void; click: () => void }>();
  const changeEvent = globalObject.Laya?.Event?.CHANGE ?? 'change';
  const clickEvent = globalObject.Laya?.Event?.CLICK ?? 'click';
  let syncingControl = false;

  function mountControl(view: Obj): void {
    const anchor = view.checkBox;
    const task = view.taskUI;
    const parent = view.contentSprite;
    const countTitle = task?.timesTitleTxt;
    const countBg = task?.bgTex;
    if (!anchor || !task || task.destroyed || !parent || parent.destroyed || !countTitle || !countBg
      || typeof parent.addChild !== 'function' || typeof view.btnSp?.constructor !== 'function') return;
    let entry = controls.get(view);
    if (entry && (entry.control.destroyed || entry.layer.destroyed || entry.task !== task || entry.parent !== parent)) {
      if (!entry.layer.destroyed) entry.layer.destroy(true);
      controls.delete(view);
      entry = undefined;
    }
    if (!entry) {
      // 清理热更新前挂在 taskUI 上的控件，避免旧文字压在底图上。
      for (const node of Array.isArray(task.textureList) ? [...task.textureList] : []) {
        if (node?.name === 'xcBlessBackgroundCheck') task.removeDrawChild(node);
      }
      parent.getChildByName?.('xcBlessBackgroundControlLayer')?.destroy?.(true);
      const layer = new view.btnSp.constructor();
      layer.name = 'xcBlessBackgroundControlLayer';
      layer.zOrder = 10;
      layer.mouseEnabled = true;
      layer.needStopPropagation = true;
      if (typeof layer.addDrawChild !== 'function') return;
      const bg = new countBg.constructor(countBg.texture);
      bg.sizeGrid = countBg.sizeGrid;
      bg.alpha = countBg.alpha;
      bg.mouseEnabled = false;
      layer.addDrawChild(bg);
      const CheckBox = anchor.constructor;
      const control = new CheckBox('屏蔽背景', CheckBox.CHECK_BOX_LAYOUT_TYPE);
      control.name = 'xcBlessBackgroundCheck';
      for (const key of ['labelFont', 'labelSize', 'labelBold', 'labelPadding']) {
        if (anchor[key] !== undefined) control[key] = anchor[key];
      }
      control.labelSize = 14;
      control.labelBold = true;
      control.background?.size?.(19, 19);
      control.labelColors = '#FFFFFF';
      const change = () => {
        if (!syncingControl) configStore.set('block.blessBackground', control.selected === true);
      };
      control.on(changeEvent, view, change);
      // SgsSprite 的扁平绘制子节点不会自行接收点击；整行统一作为点击区。
      const click = () => configStore.set('block.blessBackground', !configStore.get('block.blessBackground'));
      layer.on(clickEvent, view, click);
      layer.addDrawChild(control);
      parent.addChild(layer);
      entry = { control, layer, task, parent, change, click };
      controls.set(view, entry);
    }
    syncingControl = true;
    try {
      const selected = configStore.get('block.blessBackground');
      if (entry.control.selected !== selected) entry.control.selected = selected;
    }
    finally { syncingControl = false; }
    const height = Number(countBg.height) || 21;
    const rowHeight = 26;
    const x = Number(task.x) + Number(countBg.x);
    const y = Number(task.y) + Number(countBg.y) - height - rowHeight - 8;
    const width = Math.max(Number(countBg.width) || 0, Number(entry.control.width) + 8);
    if (entry.layer.x !== x || entry.layer.y !== y) entry.layer.pos(x, y);
    if (entry.layer.width !== width || entry.layer.height !== rowHeight) entry.layer.size(width, rowHeight);
    const bg = entry.layer.textureList?.[0];
    if (bg) {
      if (bg.x !== 0) bg.x = 0;
      if (bg.y !== 0) bg.y = 0;
      if (bg.width !== width) bg.width = width;
      if (bg.height !== rowHeight) bg.height = rowHeight;
    }
    const controlX = Number(countTitle.x) - Number(countBg.x);
    const controlY = (rowHeight - (Number(entry.control.height) || rowHeight)) / 2;
    if (entry.control.x !== controlX) entry.control.x = controlX;
    if (entry.control.y !== controlY) entry.control.y = controlY;
    if (entry.control.visible !== true) entry.control.visible = true;
  }

  function restore(): void {
    for (const [layer, alpha] of hidden) if (!layer.destroyed) layer.alpha = alpha;
    hidden.clear();
  }

  function update(view: Obj): void {
    mountControl(view);
    if (!configStore.get('block.blessBackground')) return;
    const layer = view.bgEffectSp;
    if (!layer || layer.destroyed) return;
    if (!hidden.has(layer)) hidden.set(layer, layer.alpha ?? 1);
    // 不改 visible 或销毁动画，避免背景动画的标签回调停止后卡住抽奖。
    if (layer.alpha !== 0) layer.alpha = 0;
  }

  function refresh(): void {
    const proto = locator.classPrototype('BlessNewWindowView');
    for (const method of ['UpdateBg', 'updateBackground', 'switchBgEffect', 'OnStageResize', 'UpdateButtonUI', 'UpdateTask']) {
      patcher.wrap(proto, method, original => function (...args) {
        const result = original.apply(this, args);
        update(this);
        return result;
      });
    }
    if (!configStore.get('block.blessBackground')) {
      restore();
    }
    const views = new Set(locator.findWindows('BlessNewWindowView'));
    const cached = locator.window('BlessNewWindowView');
    if (cached?.parent) views.add(cached);
    for (const view of views) update(view);
    for (const [layer] of hidden) if (layer.destroyed) hidden.delete(layer);
    for (const [view, entry] of controls) if (view.destroyed || entry.parent.destroyed || entry.layer.destroyed) controls.delete(view);
  }

  const unsubscribe = configStore.subscribe('block.blessBackground', refresh);
  refresh();
  const stop = everyInterval('bless-background-block', 1_000, refresh, { visualOnly: true }, globalObject);
  return () => {
    stop();
    unsubscribe();
    patcher.restoreAll();
    restore();
    for (const [view, entry] of controls) {
      entry.control.off(changeEvent, view, entry.change);
      entry.layer.off(clickEvent, view, entry.click);
      if (!entry.layer.destroyed) entry.layer.destroy(true);
    }
    controls.clear();
  };
}
