/** 读取本家座位号，供结算协议匹配本人结果。 */

import type { LayaObjectLocator, LayaRuntimeWindow } from '../../adapters/laya-object-locator.ts';
import { locateGameScene } from '../seat-display/game-scene-locator.ts';

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' ? value as UnknownRecord : null;
}

/**
 * 读取本家座位号，所有出牌、事件和结算匹配都走这一份。
 *
 * 优先级先看当前牌桌 SelfSeatUi.seat 的 index，参考脚本的座位目标也用这个字段；
 * 再看同一个 seat 的 SeatID 兼容旧包体，然后看 GameContext.SelfSeat 和 SelfSeatIndex。
 * SelfSeatIndex 为 -1 或字段缺失时继续往下找，全部没有才返回 -1。
 */
export function readSelfSeatId(locator: LayaObjectLocator, globalObject?: LayaRuntimeWindow): number {
  const context = locator.gameContext();
  const scene = (globalObject ? asRecord(locateGameScene(globalObject)) : null) ?? asRecord(locator.gameScene());
  const self = asRecord(scene?.SelfSeatUi) ?? asRecord(scene?.selfSeatUi);
  const sceneSeat = asRecord(self?.seat) ?? asRecord(self?.Seat);
  const contextSeat = asRecord(context?.SelfSeat) ?? asRecord(context?.selfSeat);
  const candidates = [
    sceneSeat?.index,
    sceneSeat?.Index,
    sceneSeat?.SeatID,
    sceneSeat?.seatID,
    sceneSeat?.SeatId,
    sceneSeat?.seatId,
    contextSeat?.index,
    contextSeat?.Index,
    contextSeat?.SeatID,
    contextSeat?.seatID,
    contextSeat?.SeatId,
    contextSeat?.seatId,
    context?.SelfSeatIndex
  ];
  for (const candidate of candidates) {
    const value = Number(candidate);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return -1;
}
