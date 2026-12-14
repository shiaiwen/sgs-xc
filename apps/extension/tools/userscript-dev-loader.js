/**
 * 本地开发加载器：扩展接口读取本机完整构建并注入游戏页面。
 * 加载器不随小抄热替换而卸载，启动失败后仍可接收下一份修复。
 */
import { liveLoaderSource } from './userscript-dev-live-loader.js';
import {
  USERSCRIPT_DEV_LOADER_NAME,
  USERSCRIPT_DEV_LOADER_UPDATE_URL,
  USERSCRIPT_EXCLUDES,
  USERSCRIPT_MATCHES,
  USERSCRIPT_NAMESPACE
} from '../src/const/userscript-meta.ts';

/** 加载器代码或权限变化时升级版本；带 updateURL 时油猴会自动更新，无需手动重装。 */
const LOADER_VERSION = '2.0.5';

export function createUserscriptDevLoader(snapshot) {
  const lines = [
    '// ==UserScript==',
    `// @name         ${USERSCRIPT_DEV_LOADER_NAME}`,
    `// @namespace    ${USERSCRIPT_NAMESPACE}`,
    `// @version      ${LOADER_VERSION}`,
    '// @description  本地开发热更新：大厅自动加载新构建，无需重新登录',
    ...USERSCRIPT_MATCHES.map((pattern) => `// @match        ${pattern}`),
    ...USERSCRIPT_EXCLUDES.map((pattern) => `// @exclude      ${pattern}`),
    '// @grant        GM_xmlhttpRequest',
    '// @grant        GM_addElement',
    '// @grant        GM_registerMenuCommand',
    '// @grant        unsafeWindow',
    '// @connect      127.0.0.1',
    `// @downloadURL  ${USERSCRIPT_DEV_LOADER_UPDATE_URL}`,
    `// @updateURL    ${USERSCRIPT_DEV_LOADER_UPDATE_URL}`,
    '// @run-at       document-start',
    '// ==/UserScript==',
    liveLoaderSource(snapshot, LOADER_VERSION), ''
  ];
  return lines.join('\n');
}
