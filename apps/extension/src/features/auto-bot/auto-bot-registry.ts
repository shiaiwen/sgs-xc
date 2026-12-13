/** 自动挂机控制器注册表：设置面板可能先于账号控制器挂载。 */
import type { AutoBotController } from './auto-bot-controller.ts';

let controller: AutoBotController | null = null;
/** 装配异常直接给面板显示，避免一直停在“等待账号初始化”。 */
let installError = '';
/** 启动阶段的账号/装配进度，面板等待时一并显示，省得每次翻控制台。 */
let bootstrapState = '';
const listeners = new Set<() => void>();

export function setAutoBotController(next: AutoBotController | null): void {
  controller = next;
  if (next) installError = '';
  listeners.forEach((listener) => listener());
}

export function getAutoBotController(): AutoBotController | null {
  return controller;
}

export function setAutoBotInstallError(message: string | null): void {
  const next = String(message || '');
  if (next === installError) return;
  installError = next;
  listeners.forEach((listener) => listener());
}

export function getAutoBotInstallError(): string {
  return installError;
}

export function setAutoBotBootstrapState(message: string): void {
  const next = String(message || '');
  if (next === bootstrapState) return;
  bootstrapState = next;
  listeners.forEach((listener) => listener());
}

export function getAutoBotBootstrapState(): string {
  return bootstrapState;
}

/** 控制器安装/销毁时通知面板重新订阅状态，避免一直显示旧阶段。 */
export function subscribeAutoBotController(listener: () => void): () => void {
  listeners.add(listener);
  listener();
  return () => listeners.delete(listener);
}
