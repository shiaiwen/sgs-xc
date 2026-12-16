import { createLayaObjectLocator, type LayaRuntimeWindow } from '../../adapters/laya-object-locator';
import { createMethodPatcher } from '../../runtime/method-patch';
import { gameLoginAccountOf } from '../../runtime/game-account-session';
import { isOfficialDiscountRechargeAllowed } from './discount-recharge';
import { parseRechargeAmount, showCustomRechargePayment } from './custom-recharge-payment';
import { drawGameCheckbox, type GameCheckboxPalette } from '../../ui/game-checkbox';

type Node = Record<string, any>;
const ENTRY_WIDTH = 252;
const ENTRY_HEIGHT = 36;
const ENTRY_GAP = 16;
const CHECKBOX_SIZE = 17;
const CHECKBOX_CHECK_POINTS = [4, 8, 7, 11, 13, 5] as const;
const CHECKBOX_PALETTE: GameCheckboxPalette = {
  fill: '#FFFDF3',
  checkedFill: '#A9412B',
  border: '#A88A5C',
  checkedBorder: '#91331F',
  check: '#FFFFFF'
};

/** 自定义金额只接管填入金额时的充值点击，固定档位仍走游戏原流程。 */
export function installCustomRechargeController(
  globalObject = window as LayaRuntimeWindow,
  readAccountId: () => string = () => ''
): () => void {
  const locator = createLayaObjectLocator(globalObject);
  const patcher = createMethodPatcher();
  const states = new Map<Node, { entry: Node; input: Node; click: (...args: any[]) => unknown; native: (...args: any[]) => unknown; close?: () => void; reset: () => void }>();
  const runtime = globalObject as Node;
  const account = () => {
    const paired = gameLoginAccountOf(readAccountId());
    if (paired) return paired;
    const manager = locator.manager('LoginManager') as Node | null;
    const managerName = manager?.loginUserName || manager?.LoginUserName;
    if (typeof managerName === 'string' && managerName.trim()) return managerName.trim().toLowerCase();
    const login = runtime.Laya?.ClassUtils?.getClass?.('LoginManager') as Node | undefined;
    const className = login?.YokaAcc || login?.account;
    if (typeof className === 'string' && className.trim()) return className.trim().toLowerCase();
    try {
      const key = new URLSearchParams(runtime.location?.search || '').get('key');
      const urlAccount = key ? globalObject.atob(key).split(',')[2]?.trim() : '';
      return urlAccount?.toLowerCase() || '';
    } catch { return ''; }
  };
  const allowed = (win: Node) => isOfficialDiscountRechargeAllowed({
    isOfficialWindow: win.isOfficial !== false,
    platformName: '',
    isDebug: Boolean(runtime.isDebug), isExperience: Boolean(runtime.isExperience),
    isTestSpServer: Boolean(runtime.TestSPServer), channelId: null,
    locationSearch: runtime.location?.search || '', yokaAccount: account()
  });
  function remove(win: Node) {
    const state = states.get(win);
    if (!state) return;
    state.close?.();
    win.okBtn?.off('click', win, state.click);
    win.okBtn?.on('click', win, state.native);
    win.off?.('undisplay', win, state.reset);
    state.entry.destroy(true);
    states.delete(win);
  }
  function sync(win: Node) {
    if (!allowed(win)) { remove(win); return; }
    const laya = runtime.Laya;
    if (!win.okBtn || !laya?.Input || typeof win.onOKClick !== 'function') return;
    const host = win.okBtn.parent || win.contentSprite || win;
    if (typeof host.addChild !== 'function') return;
    let state = states.get(win);
    if (!state) {
      const entry = new laya.Sprite();
      entry.name = 'xiaochao-custom-recharge-entry';
      entry.size(ENTRY_WIDTH, ENTRY_HEIGHT);
      entry.mouseEnabled = true;
      entry.zOrder = Math.max(Number(win.okBtn.zOrder) || 0, 1000) + 1;
      let selected = false;
      const paint = () => {
        entry.graphics.clear();
        const fill = selected ? '#FFF2D3' : '#F1E6D0';
        const border = selected ? '#B77B39' : '#C8B18C';
        if (typeof entry.graphics.drawRoundRect === 'function') {
          entry.graphics.drawRoundRect(0, 0, ENTRY_WIDTH, ENTRY_HEIGHT, 6, fill, border, 1);
        } else {
          entry.graphics.drawRect(0, 0, ENTRY_WIDTH, ENTRY_HEIGHT, fill, border, 1);
        }
      };
      paint();
      const checkbox = new laya.Sprite();
      checkbox.size(CHECKBOX_SIZE, CHECKBOX_SIZE);
      checkbox.pos(10, (ENTRY_HEIGHT - CHECKBOX_SIZE) / 2);
      checkbox.mouseEnabled = true;
      const paintCheckbox = () => {
        drawGameCheckbox(
          checkbox.graphics,
          selected,
          { x: 0, y: 0, width: CHECKBOX_SIZE, height: CHECKBOX_SIZE },
          CHECKBOX_PALETTE,
          CHECKBOX_CHECK_POINTS
        );
      };
      paintCheckbox();
      entry.addChild(checkbox);
      const label = new laya.Text();
      Object.assign(label, { text: '自定义金额', fontSize: 13, bold: true, color: '#6C4328', font: 'Microsoft YaHei', mouseEnabled: true });
      label.size(90, ENTRY_HEIGHT);
      label.valign = 'middle';
      label.padding = [0, 0, 0, 0];
      label.pos(34, 0);
      entry.addChild(label);
      const input = new laya.Input();
      Object.assign(input, { prompt: '输入金额', font: 'Microsoft YaHei', fontSize: 13, color: '#56361F', bgColor: '#E9DECA', borderColor: '#C9AE84', restrict: '0-9.', maxChars: 12, align: 'center', valign: 'middle', padding: [0, 0, 0, 0] });
      input.size(84, 24);
      input.pos(130, (ENTRY_HEIGHT - 24) / 2);
      input.mouseEnabled = false;
      entry.addChild(input);
      const unit = new laya.Text();
      Object.assign(unit, { text: '元', fontSize: 13, color: '#6C4328', font: 'Microsoft YaHei', mouseEnabled: false });
      unit.size(22, ENTRY_HEIGHT);
      unit.valign = 'middle';
      unit.padding = [0, 0, 0, 0];
      unit.pos(220, 0);
      entry.addChild(unit);
      const validation = new laya.Text();
      Object.assign(validation, { text: '', fontSize: 12, bold: true, color: '#9C2F22', font: 'Microsoft YaHei', visible: false, mouseEnabled: false });
      validation.pos(6, -19);
      entry.addChild(validation);
      const toggle = () => {
        selected = !selected;
        input.mouseEnabled = selected;
        input.bgColor = selected ? '#FFFDF4' : '#E9DECA';
        validation.visible = false;
        paint();
        paintCheckbox();
      };
      checkbox.on('click', checkbox, toggle);
      label.on('click', label, toggle);
      input.on('input', input, () => { validation.visible = false; });
      const native = win.onOKClick;
      state = { entry, input, native, click: () => {}, reset: () => {} };
      const current = state;
      current.reset = () => {
        current.close?.(); current.close = undefined; input.text = '';
        selected = false; input.mouseEnabled = false;
        input.bgColor = '#E9DECA'; validation.visible = false;
        paint(); paintCheckbox();
      };
      current.click = function (...args: any[]) {
        if (!selected || win.isQR || !allowed(win)) return native.apply(win, args);
        const yuanbao = parseRechargeAmount(input.text);
        if (!yuanbao) { validation.text = '请输入正确金额，最多两位小数'; validation.visible = true; return; }
        const payer = account();
        if (!payer) { validation.text = '账号尚未加载，请稍后重试'; validation.visible = true; return; }
        current.close?.();
        current.close = showCustomRechargePayment(payer, yuanbao, () => account() === payer && allowed(win));
      };
      win.okBtn.off('click', win, native);
      win.okBtn.on('click', win, current.click);
      win.on('undisplay', win, current.reset);
      host.addChild(entry);
      states.set(win, state);
    }
    state.entry.pos(Math.max(0, win.okBtn.x - ENTRY_WIDTH - ENTRY_GAP), win.okBtn.y + (win.okBtn.height - ENTRY_HEIGHT) / 2);
    state.entry.visible = !win.isQR && win.okBtn.visible !== false;
  }
  function install() {
    const prototype = locator.classPrototype('RechargeWindow');
    if (prototype) {
      for (const name of ['enterWindow', 'showQRView']) {
        if (!patcher.isWrapped(prototype, name)) patcher.wrap(prototype, name, original => function (this: Node, ...args: any[]) {
          const result = original.apply(this, args); sync(this); return result;
        });
      }
      if (!patcher.isWrapped(prototype, 'destroy')) patcher.wrap(prototype, 'destroy', original => function (this: Node, ...args: any[]) {
        remove(this); return original.apply(this, args);
      });
    }
    const win = locator.window('RechargeWindow');
    if (win && !win.destroyed) sync(win);
  }
  install();
  const timer = globalObject.setInterval(install, 1600);
  return () => { globalObject.clearInterval(timer); for (const win of states.keys()) remove(win); patcher.restoreAll(); };
}
