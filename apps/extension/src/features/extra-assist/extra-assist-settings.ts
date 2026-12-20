/**
 * 游戏辅助设置项：进阶辅助、自动换将、百胜等键与文案。
 */

import type { XiaochaoConfigKey } from '../../config/config-schema.ts'

export const SUNQUAN_ASSIST_KEY = 'assist.sunquanEnabled' satisfies XiaochaoConfigKey
export const PEIXIU_ASSIST_KEY = 'assist.peixiuEnabled' satisfies XiaochaoConfigKey
export const XUSHAO_ASSIST_KEY = 'assist.xushaoEnabled' satisfies XiaochaoConfigKey
export const ZHANGFEI_ASSIST_KEY = 'assist.zhangfeiEnabled' satisfies XiaochaoConfigKey
export const AUTO_HG_ENABLED_KEY = 'assist.autoHGEnabled' satisfies XiaochaoConfigKey
export const BAI_SHENG_ENABLED_KEY = 'assist.baiShengEnabled' satisfies XiaochaoConfigKey

export interface ExtraAssistCharacterSetting {
  key:
    | typeof SUNQUAN_ASSIST_KEY
    | typeof PEIXIU_ASSIST_KEY
    | typeof XUSHAO_ASSIST_KEY
    | typeof ZHANGFEI_ASSIST_KEY
  label: string
  tooltip: string
}

export const EXTRA_ASSIST_CHARACTER_SETTINGS: readonly ExtraAssistCharacterSetting[] = [
  { key: XUSHAO_ASSIST_KEY, label: '许邵', tooltip: '显示评鉴可连词框' },
  { key: PEIXIU_ASSIST_KEY, label: '裴秀', tooltip: '显示地图路线辅助' },
  {
    key: ZHANGFEI_ASSIST_KEY,
    label: '魔张飞',
    tooltip: '本人为魔张飞时显示各武将灼魂血量临界值',
  },
  { key: SUNQUAN_ASSIST_KEY, label: '魔孙权', tooltip: '显示权御增益状态' },
]

export const AUTO_HG_TOOLTIP = [
  '主公点将黄盖苦肉自杀速刷',
  '可用来刷武将百胜战功和官阶任务',
  '1.小号创建自选身份密码房，选择主公',
  '2.大号加入房间开启自动挂机和百胜战功',
  '3.小号打开盖主速刷（自动点黄盖、苦肉、结算再开）',
  '4.保持两窗口在前台',
  '自动化操作存在账号风险，请自行斟酌',
].join('\n')
