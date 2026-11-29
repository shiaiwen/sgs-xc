import type { AnniversaryAssistController } from './anniversary-assist-controller.ts';

let controller: AnniversaryAssistController | null = null;
const listeners = new Set<() => void>();
/** 账号云同步尚未结束时控制器会晚装配；面板打开时补一次启动。 */
let bootstrapStart: (() => void) | null = null;

export function registerAnniversaryAssistBootstrap(start: () => void): void {
  bootstrapStart = start;
}

/** 控制器不存在时尝试补装配，避免刷新、开关联动静默无请求。 */
export function ensureAnniversaryAssistReady(): void {
  bootstrapStart?.();
}

export function setAnniversaryAssistController(next: AnniversaryAssistController | null): void {
  controller = next;
  listeners.forEach((listener) => listener());
}

/** 面板可能先于账号控制器挂载，控制器就绪或被销毁时重新订阅，避免一直显示旧状态。 */
export function subscribeAnniversaryAssistController(listener: () => void): () => void {
  listeners.add(listener);
  listener();
  return () => listeners.delete(listener);
}

export function getAnniversaryAssistController(): AnniversaryAssistController | null {
  return controller;
}