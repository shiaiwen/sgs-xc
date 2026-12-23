import { CONFIG_ACCOUNT_SYNC_EVENT } from '../../config/config-store.ts'
import { resolveGameAccountId } from '../../runtime/game-account-session.ts'
import { showReadToast } from '../../ui/toast/show-toast.ts'
import { REMOTE_NOTICE_SYNC_MS } from '../../const/poll-intervals'
import {
  REMOTE_NOTICES_URL,
  parseRemoteNotices,
  type RemoteNotice,
} from './remote-notice-endpoint.ts'

/** localStorage 里已读通知 id 列表的键。 */
export const REMOTE_NOTICE_READ_KEY = 'xc.remoteNotices.read'

export interface RemoteNoticeController {
  start(): void
  checkNow(): Promise<void>
  dispose(): void
}

function readReadIds(storage: Storage): Set<string> {
  try {
    const raw = storage.getItem(REMOTE_NOTICE_READ_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.map(String) : [])
  } catch {
    return new Set()
  }
}

function writeReadIds(storage: Storage, ids: Set<string>): void {
  try {
    storage.setItem(REMOTE_NOTICE_READ_KEY, JSON.stringify([...ids]))
  } catch {
    // 隐私模式等写不进去时，下次登录还会再弹，只影响体验。
  }
}

export function createRemoteNoticeController(options: {
  storage: Storage
  noticesUrl?: string
  fetchImpl?: typeof fetch
  intervalMs?: number
  getPlayerId?: () => string
}): RemoteNoticeController {
  const getPlayerId =
    options.getPlayerId ?? (() => resolveGameAccountId(window))
  const request = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  let timer: number | undefined
  let disposed = false
  const pending = new Set<string>()
  let account = ''
  let queue: RemoteNotice[] = []
  let current: { id: string; close: () => void } | undefined
  let closePreview: (() => void) | undefined
  const acknowledged = new Set<string>()

  function clearDisplay() {
    current?.close()
    current = undefined
    closePreview?.()
    closePreview = undefined
    queue = []
  }

  function displayNext() {
    if (disposed || !account || getPlayerId() !== account) return
    const playerId = account
    const seen = readReadIds(options.storage)
    const unread = queue.filter((notice) => {
      const key = playerId + ':' + notice.id
      return !seen.has(key) && !seen.has(notice.id) && !acknowledged.has(key)
    })
    if (current && unread.some((notice) => notice.id === current?.id)) return
    current?.close()
    current = undefined
    const next = unread[0]
    if (!next) return
    const close = showReadToast(
      next.title ? next.title + '：' + next.content : next.content,
      next.level === 'warning' ? 'warning' : 'success',
      () => {
        current = undefined
        if (disposed || getPlayerId() !== playerId) return
        const key = playerId + ':' + next.id
        acknowledged.add(key)
        writeReadIds(options.storage, readReadIds(options.storage).add(key))
        displayNext()
      },
    )
    if (close) current = { id: next.id, close }
  }

  function preview(event: Event) {
    const playerId = getPlayerId()
    if (!playerId || (event as CustomEvent).detail !== playerId || closePreview)
      return
    closePreview = showReadToast(
      '测试通知：仅本机当前账号可见',
      'success',
      () => {
        closePreview = undefined
      },
    )
  }

  async function checkNow() {
    if (disposed) return
    const playerId = getPlayerId()
    if (account !== playerId) {
      clearDisplay()
      account = playerId
    }
    if (!playerId || pending.has(playerId)) return
    pending.add(playerId)
    try {
      const url = new URL(options.noticesUrl ?? REMOTE_NOTICES_URL)
      url.searchParams.set('playerId', playerId)
      const response = await request(url.href, {
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      })
      if (!response.ok) return
      const notices = parseRemoteNotices(await response.json())
      if (disposed || getPlayerId() !== playerId) return
      queue = notices
        .reverse()
        .filter(
          (notice) =>
            notice.playerId === undefined || notice.playerId === playerId,
        )
      displayNext()
    } catch {
      return
    } finally {
      pending.delete(playerId)
    }
  }

  return {
    start() {
      if (disposed || timer !== undefined) return
      window.addEventListener('xc:notice-preview', preview)
      window.addEventListener(CONFIG_ACCOUNT_SYNC_EVENT, checkNow)
      timer = window.setInterval(
        checkNow,
        options.intervalMs ?? REMOTE_NOTICE_SYNC_MS,
      )
      void checkNow()
    },
    checkNow,
    dispose() {
      disposed = true
      clearDisplay()
      window.removeEventListener('xc:notice-preview', preview)
      window.removeEventListener(CONFIG_ACCOUNT_SYNC_EVENT, checkNow)
      window.clearInterval(timer)
    },
  }
}

/** 装配入口：storage 不可用时整个功能静默禁用。 */
export function installRemoteNoticeController(): RemoteNoticeController | null {
  let storage: Storage | undefined
  try {
    storage = window.localStorage
  } catch {
    storage = undefined
  }
  if (!storage) return null
  const controller = createRemoteNoticeController({ storage })
  controller.start()
  return controller
}
