/**
 * 游戏消息源：微端从 console.log 取协议，浏览器从 ServerProxy.event 取。
 * 同一条消息两边都会出现时只处理一次。
 *
 * 两路入口都汇入 deliver() → translateGameMessages → gameEvents.publish。
 * 对象级去重（recentPayloads）挡同 tick 镜像；牌移动另有按签名的短窗口去重，
 * 保留「同一来源真实连发」的多次移动。
 */

import { installProtocolEventHooks } from './server-proxy-protocol-hook.ts';
import { findGameMessage, translateGameMessages } from './game-message-adapter.ts';
import type { GameEvent, GameEventBus } from '../runtime/game-event-bus.ts';
import { measureXiaochao } from '../runtime/perf-monitor.ts';
import { everyInterval } from '../runtime/shared-ticker.ts';
import { PROTOCOL_PARSE_LABEL } from '../const/perf-monitor.ts';
import { CONSOLE_LOG_HOOK_HEAL_MS } from '../const/poll-intervals.ts';

type MessageListener = (...rawArguments: unknown[]) => void;
type UnknownRecord = Record<string, unknown>;
type MessageSourceName = 'console' | 'server-proxy';

interface MessageSourceDiagnostics {
  state: string;
  startedAt: number;
  deliveries: Record<MessageSourceName, number>;
  protocolMessages: number;
  protocolClassCounts: Record<string, number>;
  recentProtocolEvents: UnknownRecord[];
  translatedEventCounts: Record<string, number>;
  lastClassName: string;
  lastCardMovementInput: UnknownRecord | null;
  lastCardMovementEvent: UnknownRecord | null;
  duplicateCardMovementsSuppressed: number;
  serverProxy: {
    managerFound: boolean;
    hooked: boolean;
    calls: number;
    protocolCalls: number;
    lastEventName: string;
  };
}

type MicroClientMessageWindow = Window;

export interface MicroClientMessageSourceOptions {
  /** 游戏处理协议前改写原始对象，例如屏蔽设置。 */
  mutateMessage?: (payload: Record<string, unknown>, className: string) => void;
  /** 为 true 时不交给游戏原 handler，用于势力口号、动画大表情等整包丢弃场景。 */
  shouldDropProtocolEvent?: (className: string, payload: Record<string, unknown>) => boolean;
}

/** 接入游戏协议：控制台日志与 ServerProxy 分发互为补充。 */
export function installMicroClientMessageSource(
  gameEvents: GameEventBus,
  globalObject: MicroClientMessageWindow = window,
  options: MicroClientMessageSourceOptions = {}
): () => void {
  // 同一 payload 对象引用在同 tick 内只处理一次（console 与 proxy 常指向同一对象）。
  const recentPayloads = new Set<object>();
  let recentPayloadsClearPending = false;
  const recentCardMovements = new Map<string, {
    startedAt: number;
    sourceCounts: Record<MessageSourceName, number>;
    emittedCount: number;
  }>();
  let lastMovementCleanupAt = 0;
  const diagnostics: MessageSourceDiagnostics = {
    state: 'active',
    startedAt: Date.now(),
    deliveries: { console: 0, 'server-proxy': 0 },
    protocolMessages: 0,
    protocolClassCounts: {},
    recentProtocolEvents: [],
    translatedEventCounts: {},
    lastClassName: '',
    lastCardMovementInput: null,
    lastCardMovementEvent: null,
    duplicateCardMovementsSuppressed: 0,
    serverProxy: {
      managerFound: false,
      hooked: false,
      calls: 0,
      protocolCalls: 0,
      lastEventName: ''
    }
  };
  (globalObject as unknown as UnknownRecord).__XIAOCHAO_MESSAGE_SOURCE__ = diagnostics;

  const listener: MessageListener = (...rawArguments) => {
    deliver(rawArguments, '', 'console');
  };

  function mutateProtocolPayload(payload: UnknownRecord, className: string): void {
    if (!options.mutateMessage || !className) return;
    try {
      options.mutateMessage(payload, className);
    } catch (error) {
      console.warn('[xiaochao] 协议改写失败', error);
    }
  }

  /** 统一投递：识别协议、改写、去重、翻译并发布。 */
  function deliver(
    rawArguments: unknown[],
    fallbackClassName = '',
    source: MessageSourceName = 'console'
  ): void {
    // console.log 劫持与协议钩子都在这条路径上，任一抛错都不能冒进游戏调用栈。
    try {
      // 微端 console 大多是游戏自己的调试输出，没带协议对象直接跳过，别把它们算进协议解析。
      if (source === 'console' && !findGameMessage(rawArguments)) return;
      measureXiaochao(PROTOCOL_PARSE_LABEL, () => deliverMeasured(rawArguments, fallbackClassName, source));
    } catch (error) {
      console.warn('[小抄] 协议解析抛错', fallbackClassName, error);
    }
  }

  /** 真正解析协议：两个来源共用类名回退、对象去重和事件发布顺序。 */
  function deliverMeasured(rawArguments: unknown[], fallbackClassName: string, source: MessageSourceName): void {
    diagnostics.deliveries[source] += 1;
    const message = findGameMessage(rawArguments);
    const payload = message?.payload ?? payloadFor(rawArguments, fallbackClassName);
    const className = message?.className || fallbackClassName || (payload ? readClassName(payload) : '');
    if (className) {
      diagnostics.protocolMessages += 1;
      diagnostics.lastClassName = className;
    }
    if (payload) {
      // 浏览器 event 的类名可能只在 type 参数中，补到对象上供统一翻译器识别。
      if (!message && className && !readClassName(payload)) payload.ClassName = className;
      mutateProtocolPayload(payload, className);
      // console 与 ServerProxy 常复用同一对象；同一事件循环内只翻译一次。
      if (recentPayloads.has(payload)) return;
      recentPayloads.add(payload);
      if (!recentPayloadsClearPending) {
        recentPayloadsClearPending = true;
        setTimeout(() => {
          recentPayloads.clear();
          recentPayloadsClearPending = false;
        }, 0);
      }
      if (className === 'PubGsCMoveCard' && isMessageSourceDebug(globalObject)) {
        diagnostics.lastCardMovementInput = snapshotMovementPayload(payload, className);
      }
    }
    // 先留下翻译结果的诊断，再按来源签名压掉镜像移牌，保留真实连发。
    translateGameMessages(rawArguments, message).forEach((event) => {
      diagnostics.translatedEventCounts[event.type] = (diagnostics.translatedEventCounts[event.type] ?? 0) + 1;
      if (event.type === 'cards-moved') {
        if (isMessageSourceDebug(globalObject)) {
          // 同时保留解析后的牌堆位置和技能号，便于与浏览器原始字段逐项对照。
          diagnostics.lastCardMovementEvent = {
            at: Date.now(),
            cardCount: event.cardCount,
            cardIds: [...event.cardIds],
            fromId: event.fromId,
            fromZone: event.fromZone,
            fromPosition: event.fromPosition,
            toId: event.toId,
            toZone: event.toZone,
            toPosition: event.toPosition,
            moveType: event.moveType,
            spellId: event.spellId
          };
        }
        if (!shouldPublishCardMovement(event, source)) {
          diagnostics.duplicateCardMovementsSuppressed += 1;
          return;
        }
      }
      gameEvents.publish(event);
    });
  }

  /**
   * 同一协议移动可能同时从 console 和 ServerProxy 到达。短窗口内按两个来源的
   * 出现次数取最大值，压掉镜像事件，同时保留单个来源里真实重复的移动。
   */
  function shouldPublishCardMovement(
    event: Extract<GameEvent, { type: 'cards-moved' }>,
    source: MessageSourceName
  ): boolean {
    const now = Date.now();
    // 手拼去重键：牌移动是最高频协议之一，避免每条都跑 JSON.stringify。
    const signature = [
      event.cardCount,
      event.cardIds.join(','),
      event.fromId,
      event.fromZone,
      event.fromPosition,
      event.fromZoneParam,
      event.toId,
      event.toZone,
      event.toPosition,
      event.toZoneParam,
      event.moveType,
      event.spellId,
      event.srcSeatId ?? ''
    ].join('|');
    const duplicateWindowMs = 1000;
    // 过期清理不必每条都全量扫 map，隔一个去重窗口扫一次即可。
    if (now - lastMovementCleanupAt >= duplicateWindowMs) {
      lastMovementCleanupAt = now;
      for (const [key, record] of recentCardMovements) {
        if (now - record.startedAt > duplicateWindowMs) recentCardMovements.delete(key);
      }
    }

    const previous = recentCardMovements.get(signature);
    if (!previous || now - previous.startedAt > duplicateWindowMs) {
      recentCardMovements.set(signature, {
        startedAt: now,
        sourceCounts: {
          console: source === 'console' ? 1 : 0,
          'server-proxy': source === 'server-proxy' ? 1 : 0
        },
        emittedCount: 1
      });
      while (recentCardMovements.size > 256) {
        const oldest = recentCardMovements.keys().next().value;
        if (oldest === undefined) break;
        recentCardMovements.delete(oldest);
      }
      return true;
    }

    previous.sourceCounts[source] += 1;
    const expectedCount = Math.max(
      previous.sourceCounts.console,
      previous.sourceCounts['server-proxy']
    );
    if (previous.emittedCount >= expectedCount) return false;
    previous.emittedCount = expectedCount;
    return true;
  }

  const consoleLogSource = installConsoleLogSource(listener, globalObject);
  // 选将也订阅这个宿主；共用钩子会给消息源单独分发，浏览器靠这路收到协议。
  const protocolHook = installProtocolEventHooks(globalObject, {
    mutate: (className, payload) => mutateProtocolPayload(payload, className),
    shouldDrop: (className, payload) => options.shouldDropProtocolEvent?.(className, payload) ?? false,
    onBeforeForward: (className, payload) => {
      if (!isProtocolEvent(className, payload)) return;
      diagnostics.serverProxy.calls += 1;
      diagnostics.serverProxy.managerFound = true;
      diagnostics.serverProxy.hooked = protocolHook.diagnostics.hookedTargets.length > 0;
      diagnostics.serverProxy.protocolCalls += 1;
      diagnostics.serverProxy.lastEventName = className;
      diagnostics.protocolClassCounts[className] = (diagnostics.protocolClassCounts[className] ?? 0) + 1;
      if (isMessageSourceDebug(globalObject)) {
        diagnostics.recentProtocolEvents.push(snapshotProtocolEvent(className, payload));
        diagnostics.recentProtocolEvents = diagnostics.recentProtocolEvents.slice(-30);
      }
      deliver([payload], className, 'server-proxy');
    }
  });
  (diagnostics as UnknownRecord).protocolHook = protocolHook.diagnostics;

  return () => {
    consoleLogSource.restore();
    protocolHook.restore();
    diagnostics.state = 'disposed';
  };
}

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' ? value as UnknownRecord : null;
}

/**
 * 协议热路径上的诊断快照默认关：每条游戏消息都会经过这里，快照的对象分配
 * 没必要在没人看的时候也一直产生。需要排查时设 window.__XIAOCHAO_MESSAGE_SOURCE_DEBUG__ = true。
 */
function isMessageSourceDebug(globalObject: MicroClientMessageWindow): boolean {
  try {
    return (globalObject as unknown as UnknownRecord).__XIAOCHAO_MESSAGE_SOURCE_DEBUG__ === true;
  } catch {
    return false;
  }
}

/** 粗判是否为游戏协议事件名，避免把 UI 自定义事件当协议转发。 */
function isProtocolEvent(className: string, payload: UnknownRecord): boolean {
  if (readClassName(payload)) return true;
  return /^(decode|Msg|Client|GsC|PubGs|Smsg|CClient|CGs|SSC|SsC)/.test(className)
    || /chatmsg/i.test(className);
}

/** 无 findGameMessage 命中时，从参数末尾挑一个对象当 payload。 */
function payloadFor(rawArguments: unknown[], fallbackClassName: string): UnknownRecord | null {
  if (!fallbackClassName) return null;
  for (let index = rawArguments.length - 1; index >= 0; index -= 1) {
    const candidate = rawArguments[index];
    if (candidate !== null && typeof candidate === 'object') return candidate as UnknownRecord;
  }
  return null;
}

function readClassName(payload: UnknownRecord): string {
  return typeof payload.ClassName === 'string'
    ? payload.ClassName
    : typeof payload.className === 'string' ? payload.className : '';
}

interface ConsoleLogSource {
  restore(): void;
}

/**
 * 劫持 console.log 作为微端协议入口。
 * 用 getter/setter + 定时自愈：游戏加载会反复覆盖 console.log，
 * setter 接住赋值只换下游；若 defineProperty 被拆掉则周期性重挂。
 */
function installConsoleLogSource(
  listener: MessageListener,
  globalObject: MicroClientMessageWindow = window
): ConsoleLogSource {
  const descriptor = Object.getOwnPropertyDescriptor(console, 'log');
  let downstreamLog: unknown = console.log;
  const wrappedLog = (...rawArguments: unknown[]) => {
    listener(...rawArguments);
    return typeof downstreamLog === 'function' ? downstreamLog.apply(console, rawArguments) : undefined;
  };
  let hookInstalled = false;
  const assertHook = () => {
    if (hookInstalled && console.log === wrappedLog) return;
    try {
      // 游戏加载过程中会给 console.log 重新赋值；用 setter 接住赋值，只替换下游函数，
      // 否则包装被覆盖后协议消息会整局丢失。
      Object.defineProperty(console, 'log', {
        configurable: true,
        enumerable: descriptor?.enumerable ?? true,
        get: () => wrappedLog,
        set: (value: unknown) => {
          downstreamLog = value;
        }
      });
      hookInstalled = true;
    } catch {
      hookInstalled = false;
    }
  };
  assertHook();
  if (!hookInstalled) {
    return { restore: () => undefined };
  }
  const stopHealing = everyInterval('协议日志接管', CONSOLE_LOG_HOOK_HEAL_MS, assertHook, {}, globalObject);
  return {
    restore() {
      stopHealing();
      if (console.log !== wrappedLog) return;
      try {
        if (descriptor) Object.defineProperty(console, 'log', descriptor);
        else delete (console as Partial<Console>).log;
      } catch {
        // 页面销毁时无需继续恢复不可写属性。
      }
    }
  };
}

/** 诊断快照：摊平多层 Protocol/Data 后摘牌移动关键字段，供浏览器顶牌问题复现。 */
function snapshotMovementPayload(payload: UnknownRecord, className: string): UnknownRecord {
  const message = asRecord(payload.msg) ?? asRecord(payload.Msg);
  const data = asRecord(payload.Data) ?? asRecord(payload.data);
  const nested = asRecord(payload.Protocol)
    ?? asRecord(payload.protocol)
    ?? asRecord(payload.ProtoObj)
    ?? asRecord(payload.protoObj)
    ?? asRecord(data?.Protocol)
    ?? asRecord(data?.protocol)
    ?? asRecord(data?.ProtoObj)
    ?? asRecord(data?.protoObj)
    ?? asRecord(message?.Protocol)
    ?? asRecord(message?.protocol)
    ?? asRecord(message?.ProtoObj)
    ?? asRecord(message?.protoObj)
    ?? data;
  const records = nested && nested !== payload ? [payload, nested] : [payload];
  // 诊断保留原始外层优先级；与翻译后的 event 对照可看出哪层字段被占位覆盖。
  const read = (...keys: string[]): unknown => {
    for (const record of records) {
      for (const key of keys) if (record[key] !== undefined) return record[key];
    }
    return undefined;
  };
  const rawCardIds = read('CardIDs', 'CardIds', 'cardIDs', 'cardIds', 'card_ids', 'card_list', 'CardList');
  const cardIds = rawCardIds && typeof rawCardIds === 'object' && Number.isInteger((rawCardIds as { length?: unknown }).length)
    ? Array.from(rawCardIds as ArrayLike<unknown>, Number).slice(0, 30)
    : [];
  return {
    at: Date.now(),
    className,
    payloadKeys: Object.keys(payload).slice(0, 40),
    bodyKeys: nested ? Object.keys(nested).slice(0, 40) : [],
    cardCount: read('CardCount', 'cardCount', 'card_count'),
    moveType: read('MoveType', 'moveType', 'move_type'),
    fromId: read('FromID', 'FromId', 'fromID', 'fromId', 'from_id'),
    fromZone: read('FromZone', 'fromZone', 'from_zone'),
    fromPosition: read('FromPosition', 'fromPosition', 'from_position'),
    toId: read('ToID', 'ToId', 'toID', 'toId', 'to_id'),
    toZone: read('ToZone', 'toZone', 'to_zone'),
    toPosition: read('ToPosition', 'toPosition', 'to_position'),
    spellId: read('SpellID', 'SpellId', 'spellID', 'spellId', 'spell_id'),
    cardId: read('CardID', 'CardId', 'cardID', 'cardId'),
    cardIds
  };
}

/** 诊断快照：只记键名与类名，避免把整包协议堆进监控环。 */
function snapshotProtocolEvent(eventName: string, payload: UnknownRecord): UnknownRecord {
  const protocol = asRecord(payload.Protocol) ?? asRecord(payload.protocol);
  const data = asRecord(payload.Data) ?? asRecord(payload.data);
  const protoObject = asRecord(payload.ProtoObj)
    ?? asRecord(payload.protoObj)
    ?? asRecord(data?.ProtoObj)
    ?? asRecord(data?.protoObj);
  return {
    at: Date.now(),
    eventName,
    payloadClassName: readClassName(payload),
    payloadKeys: Object.keys(payload).slice(0, 35),
    protocolKeys: protocol ? Object.keys(protocol).slice(0, 25) : [],
    dataKeys: data ? Object.keys(data).slice(0, 35) : [],
    protoObjectKeys: protoObject ? Object.keys(protoObject).slice(0, 35) : []
  };
}
