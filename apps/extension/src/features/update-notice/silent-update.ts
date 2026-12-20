import { UPDATE_RELOAD_SESSION_KEY } from '../../const/update-reload.ts'
import { MICRO_CLIENT_UPDATE_STATUS_CHANNEL } from '../../const/micro-client-update.ts'
import {
  USERSCRIPT_PAYLOAD_DB_NAME,
  USERSCRIPT_PAYLOAD_VERSION_KEY,
  USERSCRIPT_PAYLOAD_BLOCKED_KEY,
} from '../../const/userscript-payload.ts'

export const SILENT_KEY = 'XC::silent-update'
export const SILENT_CHANGE = 'xc-silent-update-change'
export function silentEnabled(target: Window = window): boolean {
  try {
    return target.localStorage.getItem(SILENT_KEY) === '1'
  } catch {
    return false
  }
}

let revision = 0
export async function readDevicePreference() {
  if (!window.electron?.invoke) return
  const initial = revision
  const status = await window.electron
    .invoke(MICRO_CLIENT_UPDATE_STATUS_CHANNEL)
    .catch(() => null)
  if (initial !== revision) return
  const enabled =
    status &&
    typeof status === 'object' &&
    'silent' in status &&
    status.silent === true
  if (Boolean(enabled) !== silentEnabled()) {
    localStorage.setItem(SILENT_KEY, enabled ? '1' : '0')
    window.dispatchEvent(new Event(SILENT_CHANGE))
  }
}
export async function setSilentUpdate(enabled: boolean): Promise<void> {
  revision++
  const invoke = window.electron?.invoke
  if (invoke) {
    const result = await invoke(MICRO_CLIENT_UPDATE_STATUS_CHANNEL, {
      silent: enabled,
    })
    if (
      !result ||
      typeof result !== 'object' ||
      !('silent' in result) ||
      result.silent !== enabled
    )
      throw new Error('请先更新微端外壳')
  }
  localStorage.setItem(SILENT_KEY, enabled ? '1' : '0')
  window.dispatchEvent(new Event(SILENT_CHANGE))
  if (!enabled) sessionStorage.removeItem(UPDATE_RELOAD_SESSION_KEY)
  if (!enabled && !invoke) {
    localStorage.removeItem(USERSCRIPT_PAYLOAD_VERSION_KEY)
    localStorage.removeItem(USERSCRIPT_PAYLOAD_BLOCKED_KEY)
    try {
      indexedDB.deleteDatabase(USERSCRIPT_PAYLOAD_DB_NAME)
    } catch {
      return
    }
  }
}
