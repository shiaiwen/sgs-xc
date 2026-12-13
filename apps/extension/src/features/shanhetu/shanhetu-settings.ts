/**
 * 山河图设置键与文案：地图透视、商店预览等。
 */

import type { XiaochaoConfigKey } from '../../config/config-schema.ts';

export type ShanhetuSwitchKey = XiaochaoConfigKey & `shanhetu.${string}`;

export interface ShanhetuSwitchSetting {
  key: ShanhetuSwitchKey;
  label: string;
  tooltip: string;
}

/** 山河地图开关，默认开。 */
export const SHANHETU_MAP_KEY = 'shanhetu.mapEnabled' satisfies ShanhetuSwitchKey;

/** 地图与集市缺数据时请求完整山河同步；0x3f 是游戏原版 dataMark 掩码。 */
export const ROGUE_SHOP_DATA_REQ_MARK = 0x3f;

export const SHANHETU_MAP_SETTING: ShanhetuSwitchSetting = {
  key: SHANHETU_MAP_KEY,
  label: '山河地图',
  tooltip: '小地图上预览城池事件'
};

/** 打开山河图集市窗口。 */
export const SHANHETU_OPEN_SHOP_LABEL = '打开集市';
export const SHANHETU_OPEN_SHOP_TOOLTIP = '只在山河图里打开集市窗口';

/** 「集市预览」区域标题。 */
export const SHANHETU_SHOP_PREVIEW_LABEL = '集市透视';
export const SHANHETU_SHOP_PREVIEW_TOOLTIP = '进山河图后自动拉取 shopData，无需先打开游戏内集市；商品名来自山河配置表 Rplot';

export const SHANHETU_SHOP_PREVIEW_EMPTY_HINT = '暂无商品';
