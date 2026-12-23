/** 远程通知接口地址。和服务端 apps/server/src/notices/routes.js 对应。 */

/** 正式服通知列表。 */
export const REMOTE_NOTICES_URL = 'https://95chong.cn/api/xiaochao-notices'

/** 本机开发服务。 */
export const REMOTE_NOTICES_LOCAL_URL =
  'http://127.0.0.1:8787/api/xiaochao-notices'

export interface RemoteNotice {
  playerId?: string
  id: string
  title: string
  content: string
  level: 'info' | 'warning'
  createdAt: string
  startAt: string
  endAt: string
}

/** 解析接口返回；结构不对时返回空列表。 */
export function parseRemoteNotices(raw: unknown): RemoteNotice[] {
  if (!raw || typeof raw !== 'object') return []
  const list = (raw as { notices?: unknown }).notices
  if (!Array.isArray(list)) return []
  return list
    .map((item): RemoteNotice | null => {
      if (!item || typeof item !== 'object') return null
      const notice = item as Record<string, unknown>
      const id = String(notice.id ?? '').trim()
      const title = String(notice.title ?? '').trim()
      const content = String(notice.content ?? '').trim()
      if (!id || !content) return null
      if ('playerId' in notice && typeof notice.playerId !== 'string')
        return null
      return {
        playerId: notice.playerId as string | undefined,
        id,
        title,
        content,
        level:
          notice.level === 'warning' ? ('warning' as const) : ('info' as const),
        createdAt: String(notice.createdAt ?? ''),
        startAt: String(notice.startAt ?? ''),
        endAt: String(notice.endAt ?? ''),
      }
    })
    .filter((notice): notice is RemoteNotice => notice !== null)
}
