/**
 * 自动任务规则：判断任务是否可领、是否应跳过等纯逻辑。
 */

type UnknownRecord = Record<string, unknown>;

/** 酒馆碎片任务。 */
export const TAVERN_TASK_IDS: readonly number[] = [161114, 161115, 161116];
/** 不自动领取的任务。 */
const EXCLUDED_TASK_IDS = new Set([97, 98, 126, 127]);
const HUAN_LE_DOU_ITEM_IDS = new Set(['9020101', '9030101']);
/** 特惠礼包等「免费礼盒」商品 id；不勾欢乐豆时不自动购买。 */
export const FREE_SHOP_BEAN_PROMO_GOODS_IDS = new Set([13360001, 11578201]);
const COST_TASK_PATTERN = /兑换|兑取|换取|消费|消耗|扣除|合成|盲盒/;
/** 已消费达标后的进度描述，领取时不再扣费。先从文案里摘掉，避免被上面的规则误伤。 */
const SPEND_PROGRESS_PATTERN = /累计实际扣除|扣除绑定元宝|扣除元宝|消耗绑定元宝|消耗元宝|累计消费|消费/g;
const COST_REQ_TYPE = 30;
const FREE_EXCHANGE_CLIENT_TASK_TYPES = new Set([34, 35]);

export interface RewardFilterContext {
  skipDiJiaQuan: boolean;
  skipHuanLeDou: boolean;
  goodsName(itemId: unknown): string;
}

export interface TaskRuleContext extends RewardFilterContext {
  skipTavern: boolean;
  /** true 时不领取隐藏任务；各界面里已经能领的任务仍会领取。 */
  skipHiddenRewards: boolean;
  /** 配置中的有效任务 id；配置未加载时为 null。 */
  taskIds: ReadonlySet<number> | null;
  /** 当期武将福利任务 id；配置未加载时为 null。 */
  newFuliTaskIds: ReadonlySet<number> | null;
  /** 新武将回归等隐藏入口任务；配置未加载时为 null。 */
  returnUnlockTaskIds: ReadonlySet<number> | null;
  /** 物品是否为需要自选的道具（游戏物品对象的 CheckHasPropItem）。 */
  goodsHasPropItem(itemId: unknown): boolean;
}

/** 游戏 TaskManager 的访问入口；方法名可能被压缩，由调用方解析。 */
export interface TaskManagerAccess {
  readonly manager: UnknownRecord;
  has(method: string): boolean;
  call(method: string, ...args: unknown[]): unknown;
}

/** 从任务对象上读取任务编号。 */
export function taskIdOf(task: unknown): unknown {
  const record = asRecord(task);
  const base = asRecord(record?.baseVo);
  return record?._id ?? record?.id ?? record?.taskId ?? base?._id ?? base?.id;
}

/** 读取任务奖励列表。 */
export function taskRewards(task: unknown): unknown[] {
  const record = asRecord(task);
  const base = asRecord(record?.baseVo);
  const rewards = base?.TaskRewardItem || base?.taskRewardItem || record?.TaskRewardItem || record?.taskRewardItem;
  return Array.isArray(rewards) ? rewards : [];
}

/** 读取一条奖励的道具编号。 */
export function rewardItemId(item: unknown): unknown {
  const record = asRecord(item);
  return record?.ItemID ?? record?.itemID ?? record?.itemId ?? record?.ItemId
    ?? record?.FfItemId ?? record?.ffItemId
    ?? record?.id ?? record?.ID
    ?? record?.goodsId ?? record?.GoodsID ?? record?.baseId ?? record?.BaseID;
}

/** 展开嵌套奖励列表，兼容军典 JDShowRewardList、礼包预览等结构。 */
export function flattenRewardEntries(rewards: unknown): UnknownRecord[] {
  const out: UnknownRecord[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (value == null) return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const record = asRecord(value);
    if (!record || seen.has(record)) return;
    const hasIdentity = rewardItemId(record) != null
      || record.itemName || record.ItemName || record.name || record.Name
      || record.goodsName || record.GoodsName;
    if (hasIdentity) {
      seen.add(record);
      out.push(record);
    }
    for (const key of [
      'items', 'Items', 'rewards', 'Rewards', 'rewardList', 'RewardList',
      'goods', 'Goods', 'awardList', 'AwardList', 'showList', 'ShowList',
      'containGoods', 'ContainGoods', 'giftGoods', 'GiftGoods', 'previewList'
    ]) {
      visit(record[key]);
    }
  };
  visit(rewards);
  return out;
}

function rewardItemName(item: unknown, context: RewardFilterContext): string {
  const record = asRecord(item);
  return String(
    context.goodsName(rewardItemId(item))
    || record?.itemName || record?.ItemName || record?.name || record?.Name
    || record?.goodsName || record?.GoodsName || ''
  );
}

function someReward(
  rewards: unknown,
  context: RewardFilterContext,
  predicate: (itemId: unknown, name: string) => boolean
): boolean {
  const list = flattenRewardEntries(rewards);
  return list.some((item) => predicate(rewardItemId(item), rewardItemName(item, context)));
}

/** 奖励里是否包含抵价券。 */
export function rewardsContainDiJiaQuan(rewards: unknown, context: RewardFilterContext): boolean {
  return someReward(rewards, context, (_, name) => name.includes('抵价券'));
}

/** 道具编号是不是欢乐豆。 */
export function isHuanLeDouItem(itemId: unknown): boolean {
  return HUAN_LE_DOU_ITEM_IDS.has(String(itemId));
}

/** 奖励里是否包含欢乐豆。 */
export function rewardsContainHuanLeDou(rewards: unknown, context: RewardFilterContext): boolean {
  return someReward(rewards, context, (itemId, name) => name.includes('欢乐豆') || isHuanLeDouItem(itemId));
}

const GENERAL_GOODS_TYPES = new Set([0x95, 0xa1, 0xa2]);
const TIMED_GENERAL_TYPE = 0x19;
const TIMED_GENERAL_PERIOD_MAX = 0x12cc0300;

/** 新周卡、新月卡每日奖励里的武将、体验武将。 */
export function rewardLooksLikeGeneral(goods: { typeId: number; period: number } | null): boolean {
  if (!goods || !Number.isFinite(goods.typeId)) return false;
  if (GENERAL_GOODS_TYPES.has(goods.typeId)) return true;
  return goods.typeId === TIMED_GENERAL_TYPE
    && goods.period > 0
    && goods.period < TIMED_GENERAL_PERIOD_MAX;
}

/** 奖励含用户选择跳过的抵价券 / 欢乐豆。 */
export function rewardsBlocked(rewards: unknown, context: RewardFilterContext): boolean {
  return (context.skipDiJiaQuan && rewardsContainDiJiaQuan(rewards, context))
    || (context.skipHuanLeDou && rewardsContainHuanLeDou(rewards, context));
}

/**
 * ActivityManager 的 DDZTLL 领奖（协议 SendDDZTLLAwardReq，奖励为欢乐豆）。
 * 设置里不领欢乐豆时整段跳过。界面用 DDZLastCanRewardId 判断可领，
 * 红点状态与界面不同步时也应领取界面显示的奖励。
 */
export function shouldClaimDdztllReward(
  options: { skipHuanLeDou: boolean; hasRewardRed: boolean; rewardInfo: unknown },
  context: RewardFilterContext
): boolean {
  const reward = asRecord(options.rewardInfo);
  const visibleReward = Number(reward?.ItemID ?? reward?.itemId) > 0
    && Number(reward?.ItemNum ?? reward?.itemNum) > 0;
  if (options.skipHuanLeDou || (!options.hasRewardRed && !visibleReward)) return false;
  return !rewardsBlocked(options.rewardInfo, context);
}

/**
 * 充消返利军典一键领取 ReqDrawAllJDRwd。
 * 不勾欢乐豆时不领；勾选且奖励未被抵价券规则挡住时可领。
 */
export function shouldClaimAllJdRechargeRewards(
  skipHuanLeDou: boolean,
  rewardList: unknown,
  context: RewardFilterContext
): boolean {
  if (skipHuanLeDou) return false;
  return !rewardsBlocked(rewardList, context);
}

/** 不勾欢乐豆时，商城免费礼盒等视为豆相关促销。 */
/** 官阶每日/每周俸禄为欢乐豆；不勾欢乐豆时不自动领。 */
export function shouldClaimOfficerSalaryReward(skipHuanLeDou: boolean): boolean {
  return !skipHuanLeDou;
}

/** 官阶通知字典中正数为可领帅点，0 为已领；这里的 id 是官阶任务 id。 */
export function officerTaskCanAward(officer: UnknownRecord, id: number): boolean {
  if (!Number.isInteger(id) || id <= 0) return false;
  // 社区绑定任务与游戏按钮一致，尚未触发入口时不能领取。
  if (id === 2401 && (officer.TaskHasClick ?? officer.taskHasClick) !== true) return false;
  const statuses = asRecord(officer.TaskStatusDic ?? officer.taskStatusDic);
  return !!statuses && typeof statuses.get === 'function' && Number(statuses.get.call(statuses, id)) > 0;
}

export function claimableOfficerTaskIds(officer: UnknownRecord): number[] {
  const statuses = asRecord(officer.TaskStatusDic ?? officer.taskStatusDic);
  if (!statuses || !Array.isArray(statuses.keys) || typeof statuses.get !== 'function') return [];
  const ids = new Set<number>();
  for (const key of statuses.keys) {
    const id = Number(key);
    if (officerTaskCanAward(officer, id)) ids.add(id);
  }
  return [...ids];
}

export function shouldSkipFreeShopGoodForHuanLeDou(
  skipHuanLeDou: boolean,
  goodsId: number,
  goodsDisplayName: string,
  rewardEntries: unknown,
  context: RewardFilterContext
): boolean {
  if (!skipHuanLeDou) return false;
  if (FREE_SHOP_BEAN_PROMO_GOODS_IDS.has(goodsId)) return true;
  if (/免费礼盒|欢乐豆/.test(goodsDisplayName)) return true;
  if (rewardsContainHuanLeDou(rewardEntries, context)) return true;
  return !flattenRewardEntries(rewardEntries).length;
}

/** 任务奖励表里看不出豆、但文案像充值免费礼或豆礼包。 */
export function taskLikelyGrantsHuanLeDou(task: unknown, context: RewardFilterContext): boolean {
  const record = asRecord(task);
  if (!record) return false;
  if (rewardsContainHuanLeDou(taskRewards(task), context)) return true;
  const text = taskText(record);
  const rewardText = rewardTextOf(record, context);
  const merged = `${text}${rewardText}`;
  if (/欢乐豆|免费好礼|免费礼盒/.test(merged)) return true;
  if (/充消返利|充值福利|消费福利/.test(text) && /免费|礼盒|礼包/.test(merged)) return true;
  return taskRewards(task).some((item) => {
    const name = rewardItemName(item, context);
    return /礼盒|礼包/.test(name) && /免费|充值|返利|福利/.test(text);
  });
}

/** 按数组 / datum / _objDatum / _maps 展开游戏容器。 */
export function flattenGameCollection(value: unknown): unknown[] {
  try {
    const record = asRecord(value);
    if (Array.isArray(value)) return value.filter(isPresent);
    if (Array.isArray(record?.datum)) return record.datum.filter(isPresent);
    if (Array.isArray(record?._objDatum) && record._objDatum.length) return record._objDatum.filter(isPresent);
    const maps = asRecord(record?._maps);
    if (maps) return Object.values(maps).flat().filter(isPresent);
  } catch {
    // 容器访问器抛错时视为空。
  }
  return [];
}

function lookupTask(access: TaskManagerAccess, id: unknown): unknown {
  return access.call('GetServerTaskDataByTaskID', id) || access.call('GetAllTaskDataByTaskID', id);
}

/** 任务 id 是否在当日卡牌配置表里。 */
function isConfigListedTaskId(id: unknown, context: TaskRuleContext): boolean {
  const numericId = Number(id);
  return Number.isFinite(numericId) && context.taskIds?.has(numericId) === true;
}

/**
 * 收集候选任务：先按配置表和酒馆编号查找，再扫任务字典。
 * 活动界面上的可领任务常常只在字典里，不在那几份配置表中。
 * 隐藏奖励开关不在这里截断，只在后面把隐藏任务排除掉。按任务 id 去重。
 */
export function collectTasks(access: TaskManagerAccess, context: TaskRuleContext): unknown[] {
  const tasks = new Map<string, unknown>();
  const add = (task: unknown) => {
    const id = taskIdOf(task);
    if (id === undefined || id === null || tasks.has(String(id)) || EXCLUDED_TASK_IDS.has(Number(id))) return;
    tasks.set(String(id), task);
  };
  for (const id of context.taskIds ?? []) add(lookupTask(access, id));
  for (const id of context.newFuliTaskIds ?? []) add(lookupTask(access, id));
  for (const id of context.returnUnlockTaskIds ?? []) add(lookupTask(access, id));
  if (!context.skipTavern) TAVERN_TASK_IDS.forEach((id) => add(lookupTask(access, id)));

  const collectionKeys = ['allTasks', 'taskLocalConditionDict', 'typeTaskDict'] as const;
  for (const key of collectionKeys) {
    flattenGameCollection(access.manager[key]).forEach(add);
  }
  return [...tasks.values()];
}

/** 仅按游戏明确给出的可领取标志发起领奖。 */
export function taskCanAward(task: unknown): boolean {
  const record = asRecord(task);
  if (!record) return false;
  try {
    if (record.HasAward === true || record.hasAward === true) return false;
    const flag = record.CanAward ?? record.canAward;
    return flag === true || flag === 1 || flag === '1';
  } catch {
    // 读取领取标志失败时不发送请求，等下一轮数据就绪。
    return false;
  }
  return false;
}

function isExpired(task: UnknownRecord): boolean {
  try {
    if (task.HasExpired === true || task.hasExpired === true) return true;
  } catch {
    // 访问器抛错时继续判断。
  }
  const base = asRecord(task.baseVo) ?? task;
  try {
    if (base.EffectClientTime === false || base.effectClientTime === false) return true;
  } catch {
    // 访问器抛错时视为未过期。
  }
  return false;
}

function hasSelectReward(task: UnknownRecord): boolean {
  const base = asRecord(task.baseVo);
  return Boolean(base?.HaveSelectReward || base?.haveSelectReward || task.HaveSelectReward || task.haveSelectReward);
}

function isFreeExchangeTask(task: UnknownRecord): boolean {
  const base = asRecord(task.baseVo) ?? task;
  const type = Number(base.clientTaskType ?? base.ClientTaskType ?? task.clientTaskType ?? task.ClientTaskType ?? 0);
  return FREE_EXCHANGE_CLIENT_TASK_TYPES.has(type);
}

function rewardsNeedPropSelection(task: UnknownRecord, context: TaskRuleContext): boolean {
  if (isFreeExchangeTask(task)) return false;
  return taskRewards(task).some((item) => {
    const record = asRecord(item);
    return context.goodsHasPropItem(record?.ItemID ?? record?.itemID ?? record?.itemId ?? record?.id);
  });
}

function conditionsOf(task: UnknownRecord): UnknownRecord[] {
  return Array.isArray(task.taskConditions)
    ? task.taskConditions.map(asRecord).filter((item): item is UnknownRecord => item !== null)
    : [];
}

export function taskText(task: UnknownRecord): string {
  const base = asRecord(task.baseVo) ?? task;
  return [
    base._name, base.name, base.Name, base._desc, base.desc, base.Desc,
    task._name, task.name, task.Name, task._desc, task.desc, task.Desc,
    ...conditionsOf(task).map((condition) => condition._desc || condition.desc || condition.Desc)
  ].filter(Boolean).join(' ');
}

function rewardTextOf(task: UnknownRecord, context: TaskRuleContext): string {
  return taskRewards(task).map((item) => {
    const row = asRecord(item);
    const name = rewardItemName(item, context);
    if (name) return name;
    return String(row?.itemName ?? row?.ItemName ?? row?.name ?? row?.Name ?? row?.desc ?? row?.Desc ?? '');
  }).join(' ');
}

/** 拥有新武将送经典版三国秀；入口隐藏时仍可能 CanAward。 */
export function isClassicGeneralShowWelfareTask(task: unknown, context: TaskRuleContext): boolean {
  const record = asRecord(task);
  if (!record) return false;
  const text = taskText(record);
  if (!/拥有/.test(text)) return false;
  const rewardText = rewardTextOf(record, context);
  return /经典版|经典形象|三国秀/.test(rewardText) || /经典版|原画装扮/.test(text);
}

/** 当期活动将任务：文案里直接出现将名或重阳祈福相关。 */
export function isActivityGeneralWelfareByText(task: unknown): boolean {
  const record = asRecord(task);
  if (!record) return false;
  const text = taskText(record);
  if (/谋田丰|田丰/.test(text)) return true;
  return /重阳|祈福/.test(text) && /使用|拥有|功勋|谋/.test(text);
}

/** 当期新将福利：如使用谋田丰完成局数领功勋，配置在 gn_new_fuli。 */
export function isGnNewFuliStyleTask(task: unknown, context: TaskRuleContext): boolean {
  const record = asRecord(task);
  if (!record) return false;
  const text = taskText(record);
  if (!/使用.{1,20}(完成|获胜|胜|局|升阶)|拥有.{1,20}/.test(text)) return false;
  const rewardText = rewardTextOf(record, context);
  return /功勋|经典|三国秀|原画/.test(rewardText) || /原画装扮/.test(text);
}

function isNewFuliConfigTask(id: unknown, context: TaskRuleContext): boolean {
  const numericId = Number(id);
  return Number.isFinite(numericId) && context.newFuliTaskIds?.has(numericId) === true;
}

/** 武将福利 / 隐藏入口任务：强制纳入自动领取。 */
export function isForcedGeneralWelfareTask(task: unknown, context: TaskRuleContext, id: unknown = taskIdOf(task)): boolean {
  return isNewFuliConfigTask(id, context)
    || isReturnUnlockTask(id, context)
    || isClassicGeneralShowWelfareTask(task, context)
    || isGnNewFuliStyleTask(task, context)
    || isActivityGeneralWelfareByText(task);
}

/** 没写进当天任务配置的招募令。拥有武将送的经典三国秀不在这里，那种即使入口藏着也要领。 */
function isConcealedRewardTask(task: UnknownRecord, context: TaskRuleContext): boolean {
  if (isClassicGeneralShowWelfareTask(task, context)) return false;
  const text = `${taskText(task)} ${rewardTextOf(task, context)}`;
  return /招募令/.test(text);
}

function gameMarkedHiddenTask(task: UnknownRecord): boolean {
  const base = asRecord(task.baseVo);
  return task.currentConfig === false
    || task.hiddenOrLegacyTask === true
    || base?.currentConfig === false
    || base?.hiddenOrLegacyTask === true;
}

function bypassHiddenTaskRules(task: UnknownRecord, context: TaskRuleContext, id: unknown): boolean {
  // 拥有武将送的经典三国秀入口是藏起来的，不勾隐藏奖励也要领。
  if (isClassicGeneralShowWelfareTask(task, context)) return true;
  // 关闭隐藏奖励时，当天配置里的任务仍可领，包括配置里的招募令。
  if (context.skipHiddenRewards) return isConfigListedTaskId(id, context);
  return isForcedGeneralWelfareTask(task, context, id);
}

function skipCostOrRepeatForForced(task: UnknownRecord, context: TaskRuleContext, id: unknown): boolean {
  return isNewFuliConfigTask(id, context)
    || isReturnUnlockTask(id, context)
    || isGnNewFuliStyleTask(task, context)
    || isClassicGeneralShowWelfareTask(task, context)
    || isActivityGeneralWelfareByText(task);
}

/** 无奖励且不在当前配置里的任务视为隐藏或旧任务。 */
function isHiddenOrLegacyTask(id: unknown, task: UnknownRecord, context: TaskRuleContext): boolean {
  if (bypassHiddenTaskRules(task, context, id)) return false;
  if (taskRewards(task).length > 0) return false;
  if (context.taskIds) return ![...context.taskIds].some((taskId) => String(taskId) === String(id));
  return task.currentConfig === false || task.hiddenOrLegacyTask === true;
}

/** 文案是消费达标进度，而不是领取时再扣一次道具。 */
function isSpendProgressTask(text: string): boolean {
  return /累计实际扣除|扣除元宝|扣除绑定元宝|消耗元宝|消耗绑定元宝|累计消费|消费/.test(text);
}

/**
 * 兑换、消耗道具、可反复完成的任务不自动领取。
 * 消费回馈（累计实际扣除 / 消费达标）领取时不再扣费，多档可以一次领完。
 */
function isCostOrRepeatTask(task: UnknownRecord): boolean {
  if (isFreeExchangeTask(task)) return false;
  const text = taskText(task);
  const spendProgress = isSpendProgressTask(text);
  const costText = text.replace(new RegExp(SPEND_PROGRESS_PATTERN.source, 'g'), '');
  if (COST_TASK_PATTERN.test(costText)) return true;
  const paysOnClaim = conditionsOf(task).some((condition) => (
    Number(condition._reqType ?? condition.reqType ?? condition.ReqType) === COST_REQ_TYPE
  ));
  if (paysOnClaim && !spendProgress) return true;
  if (spendProgress) return false;
  const base = asRecord(task.baseVo) ?? task;
  const maxComplete = Number(base.maxComplete ?? base._maxComplete ?? task.maxComplete ?? task._maxComplete ?? 0);
  const canRewardCount = Number(task.CanRewardCount ?? task.canRewardCount ?? 0);
  return (Number.isFinite(maxComplete) && maxComplete > 1) || (Number.isFinite(canRewardCount) && canRewardCount > 1);
}

/** 任务是否不应自动领取。 */
function isReturnUnlockTask(id: unknown, context: TaskRuleContext): boolean {
  const numericId = Number(id);
  return Number.isFinite(numericId) && context.returnUnlockTaskIds?.has(numericId) === true;
}

export function isTaskExcluded(task: unknown, context: TaskRuleContext, id: unknown = taskIdOf(task)): boolean {
  const record = asRecord(task);
  if (!record) return true;
  const numericId = Number(id);
  if (EXCLUDED_TASK_IDS.has(numericId)) return true;
  if (record.TaskCompeleMax === true && asRecord(record.baseVo)?.IsRepect !== true) return true;
  if (Number.isFinite(numericId) && TAVERN_TASK_IDS.includes(numericId) && context.skipTavern) return true;
  // 没进当天配置的招募令仍跳过。经典三国秀和当天配置里的招募令继续往下判断能不能领。
  if (context.skipHiddenRewards && !isConfigListedTaskId(id, context)
    && !isClassicGeneralShowWelfareTask(record, context)
    && (gameMarkedHiddenTask(record) || isConcealedRewardTask(record, context))) {
    return true;
  }
  if (bypassHiddenTaskRules(record, context, id)) {
    const blockCost = !skipCostOrRepeatForForced(record, context, id) && isCostOrRepeatTask(record);
    return !taskCanAward(record)
      || isExpired(record)
      || hasSelectReward(record)
      || rewardsNeedPropSelection(record, context)
      || blockCost;
  }
  return !taskCanAward(record)
    || isExpired(record)
    || hasSelectReward(record)
    || rewardsNeedPropSelection(record, context)
    || isHiddenOrLegacyTask(id, record, context)
    || isCostOrRepeatTask(record);
}

/** 任务还没接取：本地有未接取数据，服务器侧没有。 */
export function isUnacceptedTask(access: TaskManagerAccess, id: unknown, task?: unknown): boolean {
  try {
    if (!access.call('GetNoGetTaskDataByTaskID', id)) return false;
    if (access.call('GetServerTaskDataByTaskID', id)) return false;
    const data = asRecord(task || access.call('GetAllTaskDataByTaskID', id));
    return !(data?.isFromServer || data?.IsFromServer);
  } catch {
    return false;
  }
}

function canRewardCount(task: unknown): number {
  const record = asRecord(task);
  const count = Number(record?.CanRewardCount ?? record?.canRewardCount ?? 0);
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

/** 连锁任务须先领完前置任务，不能仅凭当前任务的本地进度发领奖请求。 */
export function taskPrerequisiteMet(access: TaskManagerAccess, task: unknown): boolean {
  const record = asRecord(task);
  const base = asRecord(record?.baseVo);
  const id = Number(base?.prevTask ?? base?.PrevTask ?? record?.prevTask ?? record?.PrevTask ?? 0);
  if (!Number.isFinite(id) || id <= 0) return true;
  const previous = asRecord(lookupTask(access, id));
  return previous?.HasAward === true || previous?.hasAward === true;
}

/** 被拒绝的任务只有在服务器状态或进度发生变化后才允许重试。 */
export function taskClaimState(task: unknown): string {
  const row = asRecord(task) ?? {};
  const conditions = row.condition_data ?? row._condition_data ?? row.task_condition
    ?? row.TaskConditions ?? row.taskConditions;
  const progress = (Array.isArray(conditions) ? conditions : []).map((item) => {
    const condition = asRecord(item) ?? {};
    return [condition.condition_id ?? condition.reqId ?? condition._reqId,
      condition.condition_cnt ?? condition.NowCount ?? condition.progress ?? condition._nowCount,
      condition.Completed];
  });
  return JSON.stringify([row.Status ?? row.status ?? row.taskState ?? row.task_state,
    row.IsFromServer ?? row.isFromServer, row.HasTake, row.HasAward,
    row.completeTimes ?? row.complete_cnt, row.ExpiredTime, canRewardCount(task), progress]);
}

/** 节流键：未接取的任务先接取，否则领取奖励。 */
export function taskClaimKey(access: TaskManagerAccess, id: unknown, task: unknown): string {
  const accepting = isUnacceptedTask(access, id, task) && access.has('RequestAcceptTask');
  return `${accepting ? 'taskAccept:' : 'task:'}${String(id)}`;
}

/** 接取或领取单个任务；返回 false 表示没有发出请求。 */
export function claimTask(access: TaskManagerAccess, id: unknown, task: unknown, context: TaskRuleContext): unknown {
  const current = access.call('GetServerTaskDataByTaskID', id) || access.call('GetAllTaskDataByTaskID', id) || task;
  if (isTaskExcluded(current, context, id) || !taskPrerequisiteMet(access, current)) return false;
  if (isUnacceptedTask(access, id, current) && access.has('RequestAcceptTask')) {
    return access.call('RequestAcceptTask', id, id, 0);
  }
  if (!access.has('RequestTaskAward')) return false;
  const count = canRewardCount(current);
  const result = access.call('RequestTaskAward', id, 0, count);
  return result === false && count !== 0 ? access.call('RequestTaskAward', id, 0, 0) : result;
}

function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' ? value as UnknownRecord : null;
}
