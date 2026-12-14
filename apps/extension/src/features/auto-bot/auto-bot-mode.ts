/**
 * 自动托管模式检测：识别当前玩法种类和建房默认参数。
 */

import type { XiaochaoConfigStore } from '../../config/config-store.ts';
import { AUTO_BOT_ENABLED_KEY, AUTO_BOT_MODE_KEY, AUTO_BOT_ROOM_PLAY_SECONDS } from '../../const/auto-bot.ts';

export function isTrusteeOnlyMode(store: XiaochaoConfigStore): boolean {
  if (!store.get(AUTO_BOT_ENABLED_KEY) || store.get(AUTO_BOT_MODE_KEY) !== 'wins') return false;
  const mode = store.get('autoBot.winMode');
  return mode === 'directed' || mode === 'officer';
}

export type AutoBotKind = 1 | 11 | 28 | 29;

export const ROGUE_1V1_SCENE = 'RogueLike1v1Scene';
export const CREATE_TABLE_PASSWORD = '1943';

/** 按场景和模式名区分山河图、老友和普通托管。 */
export function detectAutoBotKind(input: {
  sceneName?: string;
  modeId?: number;
  modeLabel?: string;
}): AutoBotKind {
  if (input.sceneName === ROGUE_1V1_SCENE) return 11;
  const label = String(input.modeLabel || '');
  if (label.includes('国战老友')) return 28;
  if (label.includes('身份老友')) return 29;
  return 1;
}

export type HallCreatePlan = 'none' | 'country' | 'junzheng-drill' | 'identity-drill';

/**
 * 只在这三个大厅页建房：身份演武、国战演武、欢乐。
 * 国战建房窗口是 CreatOFRoomWindow，身份演武和欢乐走 CreateTableWindow。
 */
export function hallCreatePlan(label: string): HallCreatePlan {
  const text = String(label || '').replace(/\s/g, '');
  if (text.includes('国战演武')) return 'country';
  if (text.includes('身份演武')) return 'identity-drill';
  if (text.includes('欢乐') && !text.includes('演武')) return 'identity-drill';
  return 'none';
}

/** 自建托管房/演武房直接代开；普通房只有房主且座位已满时代开。 */
export function canAutoStartTable(input: {
  managedRoom: boolean;
  drill: boolean;
  isHost: boolean;
  hasEmptySeats: boolean;
}): boolean {
  if (input.hasEmptySeats) return false;
  return input.managedRoom || input.drill || input.isHost;
}

/** 把难度数字换成建房界面上的小杀文案。 */
export function aiPromptLabel(level: number): string {
  if (level >= 3) return '小杀(王者)';
  if (level === 2) return '小杀(高级)';
  return '小杀(普通)';
}

/** 按真实文案选择指定秒数；找不到时拒绝提交，不能把固定索引误当成秒数。 */
export function applyAutoBotRoomTime(timeBox: {
  labels?: unknown[] | string;
  _labels?: unknown[];
  selectedIndex?: number;
} | null | undefined): boolean {
  if (!timeBox) return false;
  const raw = timeBox.labels ?? timeBox._labels;
  const labels = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const index = labels.findIndex((label) => Number(String(label).replace(/<[^>]*>/g, '').match(/\d+/)?.[0]) === AUTO_BOT_ROOM_PLAY_SECONDS);
  if (index < 0) return false;
  timeBox.selectedIndex = index;
  return timeBox.selectedIndex === index;
}

/** 建房窗口填上模式、8 秒时间和密码；模式与时间都要确认成功才提交。 */
export function applyCreateTableDefaults(windowInstance: {
  showMoreHandler?: () => void;
  modeBox?: { labels?: unknown[] | string; selectedIndex?: number };
  timeBox?: { labels?: unknown[] | string; _labels?: unknown[]; selectedIndex?: number };
  banItemBox?: { selected?: boolean };
  passwordInput?: { text?: string };
}, options: { preferIdentity?: boolean; banItems?: boolean } = {}): boolean {
  windowInstance.showMoreHandler?.();
  const rawLabels = windowInstance.modeBox?.labels;
  const labels = Array.isArray(rawLabels) ? rawLabels : typeof rawLabels === 'string' ? rawLabels.split(',') : [];
  if (labels.length && windowInstance.modeBox) {
    const identity = options.preferIdentity
      ? labels.findIndex((label) => String(label).replace(/\s/g, '') === '自选身份')
      : -1;
    if (options.preferIdentity && identity < 0) return false;
    windowInstance.modeBox.selectedIndex = identity >= 0 ? identity : labels.length - 1;
    if (options.preferIdentity && windowInstance.modeBox.selectedIndex !== identity) return false;
  } else if (options.preferIdentity) {
    return false;
  }
  if (!applyAutoBotRoomTime(windowInstance.timeBox)) return false;
  if (windowInstance.banItemBox) windowInstance.banItemBox.selected = options.banItems !== false;
  if (!windowInstance.passwordInput) return false;
  windowInstance.passwordInput.text = CREATE_TABLE_PASSWORD;
  return windowInstance.passwordInput.text === CREATE_TABLE_PASSWORD;
}
