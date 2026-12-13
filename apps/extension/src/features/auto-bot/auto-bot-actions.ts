/**
 * 自动挂机底层动作：操作窗口判定、单步决策代次与官方小杀可用性。
 * 正常推进由游戏事件驱动；这里的计时只用于识别推荐未到达或同一步未推进。
 */

export type AutoBotMode = 'off' | 'ai' | 'local' | 'trustee' | 'huangGai';
export type AutoBotDecisionStatus = 'waiting-official' | 'executing-official' | 'local-fallback';

/** 参考 xiaochao 1.7.07 的 deal 状态：官方优先，超时才逐级降级。 */
export interface AutoBotDecisionState {
  key: string;
  firstSeenAt: number;
  status: AutoBotDecisionStatus;
  /** 0=官方推荐优先，1=本地兜底，2=本地已持续未推进（只用于显示/托管提示）。 */
  fallbackLevel: 0 | 1 | 2;
  localStartedAt: number;
  lastOfficialSignature: string;
  officialStepSeenAt: number;
  lastOfficialActionAt: number;
  officialRequestAttempted: boolean;
  officialRequestedAt: number;
  officialFailures: number;
  /** 同一决策代次内脚本请求托管的次数；参考每代次只请求一次。 */
  trusteeAttempts: number;
  trusteeRequestedAt: number;
  /** 真实操作推进时间；事件驱动下供看门狗判断是否需要补偿。 */
  lastProgressAt?: number;
}

export interface AutoBotHelpRequest {
  data: Record<string, unknown> | null;
  protocol: Record<string, unknown> | null;
  protocolName: string;
  skillId?: number;
  cardIds: number[];
  cardUis: unknown[];
  /** completeSeatIds 优先，其次 seatIds；只取第一组非空来源，不合并。 */
  seatIds: number[];
  seatIdsRequireSelection: boolean;
  buttonName?: string;
  optionIndex?: number;
  target: unknown;
  actionable: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : null;
}

function positiveInteger(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : undefined;
}

function firstNumberList(groups: unknown[]): number[] {
  for (const group of groups) {
    const list = Array.isArray(group) ? group : group == null || group === '' ? [] : [group];
    if (!list.length) continue;
    const values: number[] = [];
    for (const item of list) {
      const value = Number(item);
      if (Number.isFinite(value) && value !== 0) values.push(value);
    }
    if (values.length) return values;
  }
  return [];
}

/** 座位 0 是有效目标，不能沿用牌号的过滤 0 规则。 */
function firstSeatList(groups: unknown[]): number[] {
  for (const group of groups) {
    const list = Array.isArray(group) ? group : group == null || group === '' ? [] : [group];
    if (!list.length) continue;
    const values: number[] = [];
    for (const item of list) {
      const value = Number(item);
      if (Number.isInteger(value) && value >= 0) values.push(value);
    }
    if (values.length) return values;
  }
  return [];
}

/** 新建一次操作代次；局面指纹变化后，旧的推荐请求和点击记录都不能沿用。 */
export function emptyDecisionState(key: string, now: number): AutoBotDecisionState {
  return {
    key,
    firstSeenAt: now,
    status: 'waiting-official',
    fallbackLevel: 0,
    localStartedAt: 0,
    lastOfficialSignature: '',
    officialStepSeenAt: 0,
    lastOfficialActionAt: 0,
    officialRequestAttempted: false,
    officialRequestedAt: 0,
    officialFailures: 0,
    trusteeAttempts: 0,
    trusteeRequestedAt: 0,
    lastProgressAt: now
  };
}

/** 局面没变就沿用当前代次，局面变了立即建立新代次。 */
export function refreshDecisionState(
  previous: AutoBotDecisionState | null,
  key: string,
  now: number
): AutoBotDecisionState {
  if (!previous || previous.key !== key) return emptyDecisionState(key, now);
  return previous;
}

/**
 * 是否轮到我操作。游戏 requestAiHelp 用同样的判定：
 * 倒计时还在、自己的回合，或正被询问目标。
 */
export function isSelfOperationWindow(input: {
  remainValue?: unknown;
  inOwnRound?: unknown;
  lastProtocolAskTargetIsMe?: unknown;
}): boolean {
  const remainValue = Number(input.remainValue);
  return (Number.isFinite(remainValue) && remainValue > 0)
    || input.inOwnRound === true
    || input.lastProtocolAskTargetIsMe === true;
}

/**
 * 官方小杀可用性（对齐参考 e0）：
 * - 身份/军争演武 -> true；
 * - TrusteeAiManual 有值 -> 按该值；
 * - CanOpenAiHelp===true -> true；
 * - 其余 -> undefined（执行官方 hint 仍可继续，但不主动请求）。
 */
export function officialAiAllowed(input: {
  enabled: boolean;
  modeType?: number;
  modeLabel?: string;
  trusteeAiManual?: boolean | null;
  canOpenAiHelp?: boolean | null;
}): boolean | undefined {
  if (!input.enabled) return false;
  const modeType = Number(input.modeType ?? 0);
  if (modeType === 74 || /身份(?:军争)?演武|军争演武/.test(String(input.modeLabel || ''))) return true;
  // 参考 e0：TrusteeAiManual 有值时完全按它判断，不再看 CanOpenAiHelp。
  const manual = input.trusteeAiManual;
  if (manual !== undefined && manual !== null) return manual === true;
  if (input.canOpenAiHelp === true) return true;
  return undefined;
}

/** 读取 SelfSeatUi.CurStepHelpData，字段名和取值顺序与参考 1.7.07 的 dR 一致。 */
export function readHelpRequest(self: unknown, selectorVisible: boolean): AutoBotHelpRequest {
  const seatUi = asRecord(self);
  const data = asRecord(seatUi?.CurStepHelpData) ?? asRecord(seatUi?.curStepHelpData);
  const protocol = asRecord(data?.protocol);
  const protocolName = String(protocol?._className_ ?? protocol?.className ?? '');
  const cardIds = firstNumberList([
    data?.cardIds, data?.CardIDs, protocol?.CardIDs, protocol?.CardID
  ]);
  const cardUis = Array.isArray(data?.cardUis)
    ? (data!.cardUis as unknown[]).filter(Boolean)
    : [];
  // 参考 Z0(..., true)：座位 0 是有效目标；只取第一组非空来源，不合并协议兜底。
  const seatIds = firstSeatList([data?.completeSeatIds, data?.seatIds]);
  const skillIdRaw = /UseCard/i.test(protocolName)
    ? undefined
    : positiveInteger(data?.skillId);
  const buttonNameRaw = data?.buttonName;
  const optionRaw = data?.optionIndex;
  const optionNumber = optionRaw === undefined || optionRaw === null || optionRaw === '' ? NaN : Number(optionRaw);
  const optionIndex = Number.isInteger(optionNumber) ? optionNumber : undefined;
  const target = data?.target;
  return {
    data,
    protocol,
    protocolName,
    skillId: skillIdRaw,
    cardIds,
    cardUis,
    seatIds,
    seatIdsRequireSelection: seatIds.length > 0,
    buttonName: buttonRaw(buttonNameRaw),
    optionIndex,
    target,
    actionable: !!(
      skillIdRaw
      || cardIds.length
      || cardUis.length
      || seatIds.length
      || buttonNameRaw
      || target
      || (selectorVisible && optionIndex !== undefined)
    )
  };
}

/** 参考直接使用 buttonName 的真值；假值不当作按钮名。 */
function buttonRaw(value: unknown): string | undefined {
  return value ? String(value) : undefined;
}

/** 选将列表里取第一张还能选的武将。 */
export function firstSelectableGeneral(generalUis: unknown): unknown | null {
  if (!Array.isArray(generalUis) || !generalUis.length) return null;
  return generalUis.find((item) => {
    if (!item || typeof item !== 'object') return false;
    const record = item as Record<string, unknown>;
    return record.CanSelect !== false && record.visible !== false;
  }) ?? generalUis[0];
}
