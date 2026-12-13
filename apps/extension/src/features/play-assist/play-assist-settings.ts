/**
 * 出牌辅助设置项：对局内自动处理无懈等询问。
 */

import type { XiaochaoConfigKey } from '../../config/config-schema.ts';

export type PlayAssistSwitchKey = XiaochaoConfigKey & `playAssist.${string}`;

export interface PlayAssistSwitchSetting {
  key: PlayAssistSwitchKey;
  label: string;
  tooltip: string;
}

export const PLAY_ASSIST_CANCEL_WUXIE_KEY = 'playAssist.cancelWuxie' satisfies PlayAssistSwitchKey;

export const PLAY_ASSIST_CANCEL_WUXIE_SETTING: PlayAssistSwitchSetting = {
  key: PLAY_ASSIST_CANCEL_WUXIE_KEY,
  label: '取消无懈',
  tooltip: '自动跳过无懈可击询问\n自己和其他角色打出的锦囊都会跳过'
};

export const PLAY_ASSIST_SWITCH_SETTINGS: readonly PlayAssistSwitchSetting[] = [
  PLAY_ASSIST_CANCEL_WUXIE_SETTING
];
