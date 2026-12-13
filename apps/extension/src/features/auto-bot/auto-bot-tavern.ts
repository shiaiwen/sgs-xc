/**
 * 酒馆进度：读取每日/每周对局目标，供自动托管决定是否继续开房。
 */

import type { LayaObjectLocator } from '../../adapters/laya-object-locator.ts';

type UnknownRecord = Record<string, unknown>;

export type AutoBotTavernTarget = 'none' | 'dailyGame' | 'dailyWin' | 'weeklyWin';

export const AUTO_BOT_TAVERN_OPTIONS = {
  none: { taskId: 0, label: '无目标', targetSeconds: 0 },
  dailyGame: { taskId: 161114, label: '每日游戏时间', targetSeconds: 1800 },
  dailyWin: { taskId: 161115, label: '每日胜利时间', targetSeconds: 1800 },
  weeklyWin: { taskId: 161116, label: '每周胜利时间', targetSeconds: 5400 }
} as const;

export const AUTO_BOT_TAVERN_TASK_IDS = [161114, 161115, 161116] as const;

export interface TavernProgress {
  key: AutoBotTavernTarget;
  current: number;
  target: number;
  completed: boolean;
  available: boolean;
}

/** 这些协议会更新任务数据；只有命中酒馆任务编号才视为“今天的新数据”。 */
const TASK_DATA_MESSAGE_NAMES = new Set([
  'SmsgUpdateTaskProgressToClient',
  'SmsgUpdateTaskListToClient',
  'SmsgClientGetUserTaskDateResponse',
  'decodeUserQuestInfoRep'
]);

export function isTaskDataMessage(className: string): boolean {
  return TASK_DATA_MESSAGE_NAMES.has(className);
}

const TASK_ID_KEYS = [
  'TaskID', 'TaskId', 'taskId', 'task_id', 'Taskid', 'taskid',
  'UTaskID', 'UTaskId', 'uTaskID', 'uTaskId', 'utaskid',
  'QuestID', 'QuestId', 'questId', 'quest_id', 'questid'
] as const;

const TASK_LIST_KEYS = [
  'TaskItems', 'taskItems', 'TaskDataItems', 'taskDataItems', 'task_list', 'taskList', 'Tasks', 'tasks', 'info'
] as const;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' ? value as UnknownRecord : null;
}

function taskIdOf(value: unknown): number {
  const id = Number(value);
  return Number.isFinite(id) && id > 0 ? Math.floor(id) : 0;
}

/** 在已知字段里收任务编号，避免为了判断刷新日而遍历整棵协议树。 */
function collectTaskIds(record: UnknownRecord, ids: Set<number>, depth = 0): void {
  if (depth > 2) return;
  for (const key of TASK_ID_KEYS) {
    const id = taskIdOf(record[key]);
    if (id) ids.add(id);
  }
  for (const key of TASK_LIST_KEYS) {
    const list = record[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && typeof item === 'object') {
        const nested = asRecord(item);
        if (nested) collectTaskIds(nested, ids, depth + 1);
      } else {
        const id = taskIdOf(item);
        if (id) ids.add(id);
      }
    }
  }
}

/** 协议字段可能在顶层，也可能在 msg/data/ProtoObj 等包装层。 */
function messageBodies(payload: UnknownRecord): UnknownRecord[] {
  const bodies: UnknownRecord[] = [payload];
  const message = asRecord(payload.msg) ?? asRecord(payload.Msg);
  const data = asRecord(payload.Data) ?? asRecord(payload.data)
    ?? asRecord(message?.Data) ?? asRecord(message?.data);
  const candidates = [
    message,
    data,
    asRecord(payload.Protocol),
    asRecord(payload.protocol),
    asRecord(payload.ProtoObj),
    asRecord(payload.protoObj),
    asRecord(data?.Protocol),
    asRecord(data?.protocol),
    asRecord(data?.ProtoObj),
    asRecord(data?.protoObj),
    asRecord(message?.Protocol),
    asRecord(message?.protocol),
    asRecord(message?.ProtoObj),
    asRecord(message?.protoObj)
  ];
  for (const candidate of candidates) {
    if (candidate && !bodies.includes(candidate)) bodies.push(candidate);
  }
  return bodies;
}

/**
 * 这条任务协议是否携带指定酒馆任务的数据。
 * 跨天后任务管理器可能还缓存昨天的完成状态，不能只凭“收到过任务消息”就信任它。
 * 当前进度只读每日胜利任务，所以判断刷新日时必须传它的任务号，不能被每日游戏/每周任务带偏。
 */
export function isTavernTaskMessage(
  payload: unknown,
  className: string,
  taskIds: readonly number[] = AUTO_BOT_TAVERN_TASK_IDS
): boolean {
  if (!TASK_DATA_MESSAGE_NAMES.has(className)) return false;
  const record = asRecord(payload);
  if (!record) return false;
  const ids = new Set<number>();
  for (const body of messageBodies(record)) collectTaskIds(body, ids);
  return taskIds.some((id) => ids.has(id));
}

/** 把秒数格式化成分秒文案。 */
export function formatTavernSeconds(seconds: number): string {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  const remain = total % 60;
  if (minutes) return remain ? `${minutes}分${remain}秒` : `${minutes}分`;
  return `${remain}秒`;
}

function callTask(locator: LayaObjectLocator, method: string, ...args: unknown[]): unknown {
  const manager = locator.manager('TaskManager');
  if (!manager) return null;
  const name = locator.obfuscatedMethodName(manager, 'TaskManager', method) || method;
  const fn = manager[name];
  if (typeof fn !== 'function') return null;
  try {
    return fn.apply(manager, args);
  } catch {
    return null;
  }
}

/** 向任务管理器请求酒馆任务进度。 */
export function requestTavernProgress(locator: LayaObjectLocator): boolean {
  const manager = locator.manager('TaskManager');
  if (!manager) return false;
  const fn = manager.reqTaskProgressByIds ?? manager.ReqTaskProgressByIds;
  if (typeof fn !== 'function') return false;
  try {
    fn.call(manager, [...AUTO_BOT_TAVERN_TASK_IDS]);
    return true;
  } catch {
    return false;
  }
}

/** 读取当前酒馆目标的完成进度。 */
export function readTavernProgress(
  locator: LayaObjectLocator,
  target: AutoBotTavernTarget
): TavernProgress | null {
  if (target === 'none') return null;
  const option = AUTO_BOT_TAVERN_OPTIONS[target];
  const task = asRecord(
    callTask(locator, 'GetServerTaskDataByTaskID', option.taskId)
    || callTask(locator, 'GetAllTaskDataByTaskID', option.taskId)
  );
  if (!task) {
    return { key: target, current: 0, target: option.targetSeconds, completed: false, available: false };
  }
  const conditions = Array.isArray(task.task_condition) ? task.task_condition as UnknownRecord[]
    : Array.isArray(task.taskConditions) ? task.taskConditions as UnknownRecord[]
      : [];
  const first = conditions.find((item) => Number(item?.condition_id ?? 0) === 0) || conditions[0] || null;
  const matched = conditions.find((item) => Number(item?.condition_id ?? option.taskId) === option.taskId) || first;
  const current = Math.max(0, Number(first?.condition_cnt ?? matched?.progress ?? 0) || 0);
  const goal = Math.max(
    1,
    Number(matched?.condition_max ?? asRecord(task.baseVo)?.TaskCount ?? option.targetSeconds) || option.targetSeconds
  );
  const completed = Number(task.task_state) === 3
    || Number(task.award_cnt) >= 1
    || Number(task.complete_cnt) >= 1
    || task.IsGetAward === true
    || task.isGetAward === true
    || current >= goal;
  return {
    key: target,
    current: completed ? goal : Math.min(current, goal),
    target: goal,
    completed,
    available: true
  };
}
