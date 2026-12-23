import { Hono } from 'hono'
import { readActiveNotices, addNotice, removeNotice } from './store.js'

/** 管理操作的鉴权口令，走环境变量，不进仓库。 */
function adminToken() {
  return String(process.env.XC_ADMIN_TOKEN || '').trim()
}

function isAdmin(context) {
  const expected = adminToken()
  if (!expected) return false
  const header = context.req.header('authorization') || ''
  const token = header.startsWith('Bearer ')
    ? header.slice('Bearer '.length).trim()
    : ''
  return token.length > 0 && token === expected
}

function parseBody(raw) {
  if (!raw || typeof raw !== 'object') return null
  const content = String(raw.content || '').trim()
  if (!content) return null
  return {
    title: String(raw.title || '').trim(),
    content,
    level: raw.level === 'warning' ? 'warning' : 'info',
    startAt: String(raw.startAt || ''),
    endAt: String(raw.endAt || ''),
  }
}

/**
 * 小抄远程通知。
 * GET 公开：不传玩家 ID 时只返回全服通知，玩家 ID 不作为身份凭证。
 * POST / DELETE 需要 Authorization: Bearer <XC_ADMIN_TOKEN>。
 */
export function createNoticeRoutes() {
  const routes = new Hono()

  routes.get('/api/xiaochao-notices', (context) => {
    context.header('Cache-Control', 'private, no-store')
    return context.json({
      notices: readActiveNotices(Date.now(), context.req.query('playerId')),
    })
  })

  const publish = (targeted) => async (context) => {
    if (!isAdmin(context))
      return context.json({ ok: false, error: 'unauthorized' }, 401)
    let raw
    try {
      raw = await context.req.json()
    } catch {
      raw = null
    }
    const body = parseBody(raw)
    if (!body) return context.json({ ok: false, error: 'invalid' }, 400)
    if (targeted) body.playerId = raw.playerId
    else if ('playerId' in raw || raw.broadcast !== true)
      return context.json(
        { ok: false, error: 'explicit-broadcast-required' },
        400,
      )
    const notice = addNotice(body)
    if (!notice) return context.json({ ok: false, error: 'invalid' }, 400)
    return context.json({ ok: true, notice })
  }
  routes.post('/api/xiaochao-notices/targeted', publish(true))
  routes.post('/api/xiaochao-notices', publish(false))

  routes.delete('/api/xiaochao-notices/:id', (context) => {
    if (!isAdmin(context))
      return context.json({ ok: false, error: 'unauthorized' }, 401)
    const removed = removeNotice(context.req.param('id'))
    if (!removed) return context.json({ ok: false, error: 'not-found' }, 404)
    return context.json({ ok: true })
  })

  return routes
}
