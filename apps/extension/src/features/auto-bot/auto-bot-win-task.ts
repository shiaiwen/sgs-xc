/** 定向百胜/官阶任务：依据 1.7.07 的战功快照、任务顺序和反贼点将确认协议推进。 */
import { isTavernTaskMessage, isTaskDataMessage } from './auto-bot-tavern.ts';
import type { LayaObjectLocator, LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import type { AutoBotTaskConfig } from './auto-bot-task-config.ts';
import { readUserDataSelf, resolveGameAccountId } from '../../runtime/game-account-session.ts';

type Row = Record<string, any>;
type Mode = 'directed' | 'officer';
export interface AutoBotWinTaskStatus {
  message: string;
  generalId: number | null;
  generalName: string;
  current: number | null;
  target: number | null;
  remaining: number | null;
}
interface Target { generalId: number; current: number; required: number; taskId?: number }
const record = (value: unknown): Row | null => value && typeof value === 'object' ? value as Row : null;
/** 解码对象的访问器和 ProtoObj 常分别保存字段；按字段合并，不能整份覆盖其中一层。 */
const body = (value: unknown): Row => {
  const row = record(value) ?? {};
  const nested = record(row.ProtoObj) ?? record(row.protoObj) ?? {};
  const merged = { ...nested, ...row };
  for (const key of ['requestType', 'NickName', 'Achs', 'SzNickName', 'List', 'SelfResult', 'Players', 'game_results', 'game_id', 'game_total_time', 'time',
    'userID', 'CriteriaID', 'Conut', 'id', 'ID', 'type', 'Type', 'detailInfo', 'DetailInfo', 'GeneralID', 'generalID', 'generalId', 'Figure', 'figure',
    'userId', 'user_id', 'GeneralId', 'general_id', 'Result', 'result', 'IsEscape']) {
    if (row[key] != null) merged[key] = row[key];
  }
  return merged;
};

export function createAutoBotWinTask(options: {
  locator: LayaObjectLocator;
  globalObject: LayaRuntimeWindow;
  getMode(): Mode | null;
  getConfig(mode: Mode): AutoBotTaskConfig | null;
  getGeneralName(id: number): string | null;
  account(): string;
  pause(): void;
  onOfficerUpdated?(): void;
}) {
  const { locator, globalObject } = options;
  let status: AutoBotWinTaskStatus | null = null;
  let target: Target | null = null;
  /** 本次挂机轮次内点将不可用的武将；换下一个候选，避免每局重复失败。 */
  const blocked = new Set<number>();
  let snapshot: { finishes: Map<number, number>; progress: Map<number, number> } | null = null;
  let requestedAt: number | null = null;
  let nextRequest = 0;
  let requestedNickname = '';
  // 专精快照属于登录账号，开关挂机或切换模式都不清空它。
  let officerRows: Target[] | null = null;
  let officerAccount = '';
  function matchesOfficerAccount(): boolean {
    if (!officerAccount || officerAccount !== options.account()) return false;
    // 房间/牌局里 UserData.Self 可能读不到，用带兜底的账号解析，避免专精数据一直不刷新。
    return resolveGameAccountId(globalObject) === officerAccount;
  }
  let officerMessage = '正在读取武将专精进度';
  let pendingPoint: { scene: Row; manager: Row; id: number; sent: number; confirmed: boolean; event: string; handler: (value: unknown) => void } | null = null;
  const claimed = new Set<number>();
  let cancelling: { scene: Row; manager: Row; sent: number } | null = null;
  let waitingProgressSince: number | null = null;
  let retriedProgress = false;
  let awardIds: number[] = [];
  let configReady = () => {};
  let detachOfficer = () => {};
  let officerMessageReceived = (_payload: Row, _name: string) => {};
  let revision = 0;
  const caller = {};
  function nickname(): string {
    const self = readUserDataSelf(globalObject);
    return String(self?.NickNameForLocal ?? self?.Nickname ?? self?.nickname ?? '').trim();
  }
  function setStatus(message: string, selected = target, remaining = status?.remaining ?? null): void {
    status = describe(message, selected, remaining);
  }
  function describe(message: string, selected: Target | null, remaining: number | null): AutoBotWinTaskStatus {
    return {
      message, generalId: selected?.generalId ?? null,
      generalName: selected ? options.getGeneralName(selected.generalId) || `武将 ${selected.generalId}` : '',
      current: selected?.current ?? null, target: selected?.required ?? null, remaining
    };
  }
  function clearPoint(): void {
    cancelling = null;
    if (pendingPoint) {
      try { pendingPoint.manager.off(pendingPoint.event, caller, pendingPoint.handler); } catch { /* 场景已销毁 */ }
    }
    pendingPoint = null;
  }
  function pause(message: string): false {
    setStatus(message);
    clearPoint();
    options.pause();
    return false;
  }
  function reset(preserveStatus = false): void {
    clearPoint();
    target = null;
    blocked.clear();
    snapshot = null;
    requestedAt = null;
    nextRequest = 0;
    requestedNickname = '';
    if (!preserveStatus) status = null;
  }
  function requestAchievements(now: number): void {
    if (snapshot || now < nextRequest || requestedAt !== null && now - requestedAt < 5000) return;
    const manager = locator.manager('AchievementManager');
    const name = nickname();
    if (!name || typeof manager?.sendGetAchInfo !== 'function') {
      if (!target) setStatus('等待游戏战功接口就绪');
      return;
    }
    requestedNickname = name;
    requestedAt = now;
    nextRequest = now + 15000;
    try { manager.sendGetAchInfo(name, 0); }
    catch { requestedAt = null; setStatus('战功读取失败，稍后重试'); }
  }
  function clearOfficer(): void {
    waitingProgressSince = null;
    revision++;
    officerAccount = '';
    if (options.getMode() === 'officer') {
      clearPoint();
      target = null;
      status = null;
    }
    detachOfficer();
    detachOfficer = configReady = () => {};
    officerMessageReceived = () => {};
    claimed.clear();
    officerRows = null;
    awardIds = [];
    officerMessage = '正在读取武将专精进度';
  }
  /** 每个账号登录、每局结算各请求一次。配置和原生数据无论谁先就绪，都由事件推进。 */
  function refreshOfficer(requireFresh = false): void {
    clearOfficer();
    retriedProgress = false;
    const expected = revision;
    officerAccount = options.account();
    const current = () => expected === revision && matchesOfficerAccount();
    if (options.getMode() !== 'directed') { target = null; status = null; }
    let requested = false;
    let queued = false;
    let taskIds: number[] = [];
    const listeners: Array<() => void> = [];
    const watched = new Set<Row>();
    detachOfficer = () => { for (const remove of listeners) remove(); };
    // 同一批协议可能同时派发多个事件，等原生管理器写完缓存再统一读取。
    function schedule(fresh = false): void {
      if (!current()) return;
      if (fresh && requested) waitingProgressSince = null;
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (current()) load();
      });
    }
    function watch(manager: Row | null, events: string[]): void {
      if (!manager?.on || !manager.off || watched.has(manager)) return;
      watched.add(manager);
      for (const event of events) {
        const callback = (id?: number) => {
          if (requested && event === 'DATA_UPDATE') return;
          if (event === 'TASK_PROGRESS' && !taskIds.includes(Number(id))) return;
          schedule(event === 'TASK_PROGRESS' || event === 'TASK_DETAILDATA_NOTIFY');
        };
        manager.on(event, caller, callback);
        listeners.push(() => { try { manager.off(event, caller, callback); } catch { /* 已退出账号 */ } });
      }
    }
    function load(): void {
      if (!current()) return;
      const rows = options.getConfig('officer')?.officerTasks;
      const tasks = record(locator.manager('TaskManager'));
      const officer = record(locator.manager('OfficerManager'));
      const generals = record(locator.manager('GameGeneralManager'));
      watch(tasks, ['TASK_DETAILDATA_NOTIFY', 'TASK_PROGRESS']);
      watch(officer, ['DATA_UPDATE', 'OFFICER_TASKS_UPDATE']);
      if (!rows || !tasks?.allTasks?.count || !officer?.DataInited || !officer.TaskStatusDic
        || typeof tasks.GetServerTaskDataByTaskID !== 'function' || typeof generals?.HasGeneral !== 'function'
        || !Number.isFinite(Number(officer.OfficerSLv))) return;
      if (!requested) {
        taskIds = [...new Set(rows.map((row) => row.taskId))];
        const method = typeof tasks.reqTaskProgressByIds === 'function' ? 'reqTaskProgressByIds'
          : typeof tasks.ReqTaskProgressByIds === 'function' ? 'ReqTaskProgressByIds'
          : locator.obfuscatedMethodName?.(tasks, 'TaskManager', 'reqTaskProgressByIds');
        if (taskIds.length && (!method || typeof tasks[method] !== 'function')) {
          officerMessage = '等待武将专精进度接口就绪';
          options.onOfficerUpdated?.();
          return;
        }
        requested = true;
        if (taskIds.length && method && typeof tasks[method] === 'function') {
          if (requireFresh) waitingProgressSince = Date.now();
          try { tasks[method](taskIds); }
          catch { officerMessage = '武将专精进度请求失败'; options.onOfficerUpdated?.(); return; }
        }
      }
      if (waitingProgressSince !== null) return;
      const available: Target[] = [];
      let unfinished = false;
      let waitingPreTask = false;
      awardIds = [];
      for (const row of rows) {
        const data = tasks.GetServerTaskDataByTaskID(row.taskId);
        const done = officer.TaskStatusDic.get(row.id);
        if (Number(done) > 0 && !claimed.has(row.id)) awardIds.push(row.id);
        if (done != null || data?.HasAward || data?.CanAward) continue;
        const progress = Math.max(0, Number(data?.FirstNowCount) || 0);
        if (progress >= row.required) continue;
        unfinished = true;
        // 和游戏 TaskCanVisible 一致：前置任务必须已领取（状态 0），否则该任务不是当前任务，
        // 刷了也不涨进度（例如孙坚前置没完成时不能去刷马超）。
        const preTaskReady = !row.preTask || Number(officer.TaskStatusDic.get(row.preTask)) === 0;
        if (!preTaskReady) { waitingPreTask = true; continue; }
        if (row.level <= Number(officer.OfficerSLv) && generals.HasGeneral(row.generalId)) {
          available.push({ ...row, current: progress });
        }
      }
      const previous = officerRows?.[0];
      const index = previous ? available.findIndex(row => row.taskId === previous.taskId) : -1;
      if (index > 0) available.unshift(...available.splice(index, 1));
      officerRows = available;
      officerMessage = !rows.length ? '未读取到武将专精任务配置，请重新加载游戏'
        : available.length ? '武将专精进度已更新'
        : waitingPreTask ? '等待官阶任务前置领取'
        : unfinished ? '当前已解锁且拥有武将的专精任务已刷完' : '武将专精胜场已全部刷满';
      options.onOfficerUpdated?.();
    }
    configReady = () => { if (!requested) schedule(); };
    officerMessageReceived = (payload, name) => {
      if (name === 'ClientGeneralFromRep') schedule();
      else if (isTaskDataMessage(name) && (!requested || isTavernTaskMessage(payload, name, taskIds))) schedule(true);
    };
    load();
  }
  function tick(): void {
    if (options.getMode() === 'officer' && !officerRows && matchesOfficerAccount()) configReady();
    if (options.getMode() !== 'directed') return;
    if (!options.getConfig('directed')) { setStatus('正在加载百胜配置'); return; }
    requestAchievements(Date.now());
  }
  function achievementDetails(): Map<number, Target & { completed: boolean }> {
    const details = new Map<number, Target & { completed: boolean }>();
    if (!snapshot) return details;
    for (const ach of options.getConfig('directed')?.achievements ?? []) {
      const required = ach.criteria.reduce((sum, c) => sum + c.count, 0);
      const current = ach.criteria.reduce((sum, c) => sum + (snapshot!.progress.get(c.id) ?? 0), 0);
      const completed = (snapshot.finishes.get(ach.id) ?? 0) > 0 || required > 0 && current >= required;
      const old = details.get(ach.generalId);
      if (!old || completed || current > old.current) details.set(ach.generalId, { generalId: ach.generalId, required, current, completed });
    }
    return details;
  }
  function selectTarget(manager: Row): boolean {
    if (options.getMode() === 'directed') {
      const generals = record(locator.manager('GameGeneralManager'));
      if (typeof generals?.HasGeneral !== 'function') { setStatus('等待已拥有武将数据'); return false; }
      if (!snapshot) { setStatus('正在读取百胜战功进度'); return false; }
      const details = achievementDetails();
      if (!details.size) return pause('未读取到百胜战功配置，请重新加载游戏');
      const owned = [...details.values()].filter((row) =>
        !row.completed && row.required > 0 && generals.HasGeneral(row.generalId));
      if (!owned.length) { target = null; setStatus('已拥有武将的百胜战功已全部完成', null, 0); return pause('已拥有武将的百胜战功已全部完成'); }
      const available = owned.filter((row) => !blocked.has(row.generalId));
      if (!available.length) {
        target = null;
        setStatus('当前武将均无法点将', null, 0);
        return pause('当前武将均无法点将，请检查点将条件后重新开启');
      }
      // 当前点将位优先；没有时沿用上一目标，最后按剩余胜场从少到多挑选。
      const selected = Number(manager.getfigureState(2));
      target = available.find((row) => row.generalId === selected)
        ?? available.find((row) => row.generalId === target?.generalId)
        ?? [...available].sort((a, b) => (a.required - a.current) - (b.required - b.current)
          || a.generalId - b.generalId)[0];
      setStatus('准备点将', target, owned.length);
    } else {
      if (!officerRows) {
        if (waitingProgressSince !== null) {
          const elapsed = Date.now() - waitingProgressSince;
          if (!retriedProgress && elapsed >= 5000) {
            refreshOfficer(true);
            retriedProgress = true;
            if (waitingProgressSince !== null) officerMessage = '正在重新查询武将专精进度';
          } else if (retriedProgress && elapsed >= 15000) return pause('等待专精进度超时，请重新开启');
        }
        return false;
      }
      // 预加载只读进度，领取动作留到官阶挂机实际准备时。
      const officer = record(locator.manager('OfficerManager'));
      if (typeof officer?.SendClientGJGetTaskPointReq === 'function') {
        awardIds = awardIds.filter((id) => {
          try { officer.SendClientGJGetTaskPointReq(id); claimed.add(id); return false; } catch { return true; }
        });
      }
      if (!officerRows.length && claimed.size && officerMessage === '等待官阶任务前置领取') {
        setStatus(officerMessage, null, 0);
        return false;
      }
      const available = blocked.size ? officerRows.filter((row) => !blocked.has(row.generalId)) : officerRows;
      target = available[0] ?? null;
      if (!target) {
        const message = officerRows.length ? '已拥有的专精武将均不可点将，请检查点将条件' : officerMessage;
        setStatus(message, null, 0);
        return pause(message);
      }
      setStatus('准备点将；小号请使用慢刷', target, available.length);
    }
    return !!target;
  }
  function prepare(scene: Row): boolean {
    tick();
    if (options.getMode() === 'officer' && !matchesOfficerAccount()) {
      clearPoint();
      target = null;
      status = null;
      return false;
    }
    const view = record(scene.dianjiangView);
    const manager = record(view?.manger) ?? record(view?.manager);
    if (!manager || !view || typeof manager.getfigureState !== 'function') { setStatus('等待房间点将接口就绪'); return false; }
    if (cancelling) {
      if (cancelling.scene !== scene || cancelling.manager !== manager) return pause('点将取消期间房间已变化，请重新开启');
      if (manager.HaveDianJiang !== false) {
        if (Date.now() - cancelling.sent > 5000) return pause('取消旧点将超时，请检查后重新开启');
        return false;
      }
      cancelling = null;
    }
    if (pendingPoint && (pendingPoint.scene !== scene || pendingPoint.manager !== manager)) clearPoint();
    if (pendingPoint && options.getMode() === 'officer' && !officerRows?.some(row => row.taskId === target?.taskId)) {
      if (!pendingPoint.confirmed && manager.HaveDianJiang !== true) return pause('点将期间任务已变化，请检查后重新开启');
      clearPoint();
    }
    if (pendingPoint) {
      // 只有当前请求从未开启切换为已开启时才允许用开关状态确认。
      if ((pendingPoint.confirmed || manager.HaveDianJiang === true) && Number(manager.getfigureState(2)) === pendingPoint.id) {
        // 服务端确认才允许准备；窗口尚未关闭时仍等下一拍。
        const win = locator.window('DianJiangWindow');
        if (win && !win.destroyed && win.parent && win.visible !== false) return false;
        setStatus('点将已确认，等待开局');
        return true;
      }
      if (Date.now() - pendingPoint.sent > 5000) return pause('点将未获确认，请检查反贼位和点将卡后重新开启');
      setStatus('等待服务器确认点将');
      return false;
    }
    if (!selectTarget(manager) || !target) return false;
    if (manager.HaveDianJiang === true) {
      if (Number(manager.getfigureState(2)) !== target.generalId) {
        if (typeof manager.cancelDianJiang !== 'function' || !(Number(manager.getfigureState(2)) > 0)
          || [0, 1, 3].some(index => Number(manager.getfigureState(index)) > 0)) return pause('已有其他身份点将配置，请先取消后重新开启');
        cancelling = { scene, manager, sent: Date.now() };
        setStatus('正在取消旧点将，等待切换目标');
        try { manager.cancelDianJiang(); } catch { return pause('取消旧点将失败，请检查后重新开启'); }
        return false;
      }
      setStatus('点将已开启，等待开局');
      return true;
    }
    const win = locator.window('DianJiangWindow');
    const name = nickname();
    if (!name) return false;
    if (win && (win.isRobot || win.destNick && win.destNick !== name)) return pause('请关闭其他玩家的点将窗口后重新开启');
    const required = ['clearFigureState', 'updateAllFigureState', 'HasIllegalDianjiang', 'canDianJiang', 'on', 'off'];
    if (required.some((key) => typeof manager[key] !== 'function')) { setStatus('等待完整点将接口就绪'); return false; }
    try {
      manager.allSame = 0; manager.figureId = 2;
      manager.clearFigureState(); manager.updateAllFigureState(target.generalId);
      if (Array.from({ length: 4 }, (_, i) => Number(manager.getfigureState(i) || 0)).some((id, i) => i === 2 ? id !== target!.generalId : id > 0)) return pause('反贼点将配置未生效，请检查房间身份设置');
      if (manager.HasIllegalDianjiang()) {
        // 该武将当前不可点：换下一个候选，不直接停挂机。
        blocked.add(target.generalId);
        target = null;
        setStatus('该武将不可点将，尝试下一个');
        return false;
      }
      if (!manager.canDianJiang()) return pause('无法点将，请检查点将卡后重新开启');
      const id = target.generalId;
      manager.event?.('DJ_SELECT_GENERAL', { ItemID: id, Id: id });
      manager.saveFigureConfiger?.();
      const event = manager['constructor']?.UPDATE_OTHER_DJ || 'UPDATE_OTHER_DJ';
      const handler = (value: unknown) => {
        const data = body(value);
        const returnedName = String(data.SzNickName ?? data.szNickname ?? '');
        // 原生空昵称表示本人（sgsGame decodeClientOtherDianjiangRep）。
        if (returnedName && returnedName !== name) return;
        const list = data.List ?? data.list ?? data.data;
        if (pendingPoint?.handler === handler && Array.isArray(list) && list.some((entry) => {
          const row = body(entry);
          return Number(row.GeneralID ?? row.generalID ?? row.generalId) === id && Number(row.Figure ?? row.figure) === 3;
        })) pendingPoint.confirmed = true;
      };
      pendingPoint = { scene, manager, id, event, handler, confirmed: false, sent: Date.now() };
      manager.on(event, caller, handler);
      if (win) {
        if (typeof win.sendDianJiang !== 'function' || typeof win.Remove !== 'function') return pause('点将窗口接口不可用，请重新开启');
        // 优先走本人牌桌的开启点将按钮，窗口关闭后等待服务端确认。
        try {
          if (typeof view.onOpenDJClick === 'function') view.onOpenDJClick();
          else win.sendDianJiang();
        } finally { win.Remove(true); }
      } else if (typeof view.onOpenDJClick === 'function') view.onOpenDJClick();
      else return pause('点将入口不可用，请重新开启');
      setStatus('等待服务器确认点将');
    } catch { return pause('点将失败，请检查反贼位和点将卡后重新开启'); }
    return false;
  }
  function filterMessage(payload: Row, className: string): void {
    officerMessageReceived(payload, className);
    if (options.getMode() !== 'directed') return;
    const data = body(payload);
    if (/ClientDbsGetuserachinfoRep$/.test(className) && requestedAt !== null) {
      if (Number(data.requestType) !== 0 || data.NickName && String(data.NickName) !== requestedNickname || !Array.isArray(data.Achs)) return;
      const finishes = new Map<number, number>();
      const progress = new Map<number, number>();
      for (const entry of data.Achs) {
        const row = body(entry);
        const id = Number(row.id ?? row.ID), type = Number(row.type ?? row.Type), value = Number(row.detailInfo ?? row.DetailInfo);
        if (!Number.isSafeInteger(id) || id <= 0 || !Number.isFinite(value) || value < 0) continue;
        if (type & 1) finishes.set(id, Math.max(finishes.get(id) ?? 0, value));
        else if (type & 2) progress.set(id, Math.max(progress.get(id) ?? 0, value));
      }
      snapshot = { finishes, progress }; requestedAt = null;
      if (target) {
        const updated = achievementDetails().get(target.generalId);
        if (updated) { target = updated; setStatus('百胜战功进度已更新'); }
      }
    } else if (/GsClientAchievementProgressUpdate$/.test(className) && snapshot) {
      if (String(data.userID ?? '') !== options.account()) return;
      const id = Number(data.CriteriaID), value = Number(data.Conut);
      if (id > 0 && Number.isFinite(value) && value >= 0) snapshot.progress.set(id, Math.max(snapshot.progress.get(id) ?? 0, value));
      if (target) { const updated = achievementDetails().get(target.generalId); if (updated) { target = updated; setStatus('百胜战功进度已更新'); } }
    }
  }
  function settled(): void {
    clearPoint();
    if (options.getMode() === 'directed') { snapshot = null; requestedAt = null; nextRequest = Date.now() + 1000; }
  }
  return {
    tick, prepare, filterMessage, settled, reset, refreshOfficer, clearOfficer,
    configReady: () => configReady(),
    get officerStatus() {
      if (!matchesOfficerAccount()) return describe('等待当前账号同步', null, null);
      return status ?? describe(officerMessage, officerRows?.[0] ?? null, officerRows?.length ?? null);
    },
    get status() { return status; },
    get generalId() { return options.getMode() === 'officer' && !matchesOfficerAccount() ? null : target?.generalId ?? null; }
  };
}
