import { Hono } from 'hono'
import {
  attachmentLimits,
  readTicketAttachmentFile,
  saveTicketAttachment,
  toPublicAttachments,
} from './attachments.js'
import { notifyAdminFeedbackCreated } from './notify.js'
import {
  appendFeedbackAttachment,
  createFeedbackTicket,
  findFeedbackTicket,
  toPublicTicket,
} from './store.js'

const VALID_TYPES = new Set(['bug', 'feature', 'other'])
const VALID_PLATFORMS = new Set(['electron', 'userscript', ''])

const rateBuckets = new Map()
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000
const RATE_LIMIT_MAX = 8

function publicOrigin() {
  return String(
    process.env.FEEDBACK_PUBLIC_ORIGIN || 'https://xc.95chong.cn',
  ).replace(/\/$/, '')
}

function viewUrl(token) {
  return `${publicOrigin()}/feedback/view?token=${encodeURIComponent(token)}`
}

function clientIp(context) {
  const forwarded = context.req.header('x-forwarded-for')
  if (forwarded) return forwarded.split(',')[0].trim()
  return context.req.header('x-real-ip') || 'unknown'
}

function allowCreate(context) {
  const ip = clientIp(context)
  const now = Date.now()
  const bucket = rateBuckets.get(ip) || []
  const fresh = bucket.filter((time) => now - time < RATE_LIMIT_WINDOW_MS)
  if (fresh.length >= RATE_LIMIT_MAX) return false
  fresh.push(now)
  rateBuckets.set(ip, fresh)
  return true
}

function normalizeContact(body) {
  const contactType = String(body?.contactType || 'qq').trim()
  const contact = String(body?.contact || '').trim()
  // 联系方式选填；留空则工单只依赖进度页链接。
  if (!contact) {
    return { contactType: '', contact: '' }
  }
  if (contactType === 'qq' && /^\d{5,12}$/.test(contact)) {
    return { contactType: 'qq', contact }
  }
  if (contactType === 'email' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) {
    return { contactType: 'email', contact }
  }
  return null
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** 用户勾选邮件通知时，解析要发进展信的地址；可与 QQ 联系方式并存。 */
function resolveStatusNotifyEmail(body, contact) {
  if (body?.notifyEmail !== true) return ''
  const explicit = String(body?.statusNotifyEmail || '').trim()
  if (explicit && EMAIL_PATTERN.test(explicit)) return explicit
  if (contact?.contactType === 'email' && EMAIL_PATTERN.test(contact.contact))
    return contact.contact
  return ''
}

/** 用户反馈：创建工单、按 token 查询；管理端需 FEEDBACK_ADMIN_TOKEN。 */
export function createFeedbackRoutes() {
  const routes = new Hono()

  routes.post('/api/feedback', async (context) => {
    if (!allowCreate(context)) {
      return context.json({ error: 'rate_limited' }, 429)
    }
    const body = await context.req.json().catch(() => null)
    if (String(body?.website || '').trim()) {
      return context.json({ ok: true, viewUrl: viewUrl('invalid') })
    }
    const type = String(body?.type || '').trim()
    const text = String(body?.body || '').trim()
    const clientVersion = String(body?.clientVersion || '')
      .trim()
      .slice(0, 32)
    const platform = String(body?.platform ?? '').trim()
    const contact = normalizeContact(body)
    if (!VALID_TYPES.has(type) || !text || !contact) {
      return context.json({ error: 'invalid_payload' }, 400)
    }
    if (!VALID_PLATFORMS.has(platform)) {
      return context.json({ error: 'invalid_payload' }, 400)
    }
    // Bug 必须写明微端或浏览器；需求可不选使用方式。
    if (type === 'bug' && !platform) {
      return context.json({ error: 'invalid_payload' }, 400)
    }
    const statusNotifyEmail = resolveStatusNotifyEmail(body, contact)
    const ticket = await createFeedbackTicket({
      type,
      body: text,
      clientVersion,
      platform,
      contactType: contact.contactType,
      contact: contact.contact,
      statusNotifyEmail,
    })
    notifyAdminFeedbackCreated(ticket)
    return context.json({
      token: ticket.token,
      viewUrl: viewUrl(ticket.token),
      status: ticket.status,
      statusLabel: '已收到',
    })
  })

  routes.get('/api/feedback/:token', async (context) => {
    const ticket = await findFeedbackTicket(context.req.param('token'))
    if (!ticket) return context.json({ error: 'not_found' }, 404)
    return context.json(toPublicTicket(ticket))
  })

  /** 工单已创建后上传附件；一次可带多个文件字段 files。 */
  routes.post('/api/feedback/:token/attachments', async (context) => {
    const token = context.req.param('token')
    const ticket = await findFeedbackTicket(token)
    if (!ticket) return context.json({ error: 'not_found' }, 404)
    if (!allowCreate(context)) {
      return context.json({ error: 'rate_limited' }, 429)
    }
    const body = await context.req.parseBody({ all: true }).catch(() => null)
    if (!body) return context.json({ error: 'invalid_payload' }, 400)
    const rawFiles = body.files ?? body.file
    let files = []
    if (Array.isArray(rawFiles)) {
      files = rawFiles
    } else if (rawFiles) {
      files = [rawFiles]
    }
    if (!files.length) return context.json({ error: 'missing_files' }, 400)

    const existingCount = Array.isArray(ticket.attachments)
      ? ticket.attachments.length
      : 0
    if (existingCount + files.length > attachmentLimits().maxCount) {
      return context.json(
        { error: 'too_many', limits: attachmentLimits() },
        400,
      )
    }

    const limits = attachmentLimits()
    const saved = []
    let working = ticket
    for (const file of files) {
      if (
        !file ||
        typeof file !== 'object' ||
        typeof file.arrayBuffer !== 'function'
      ) {
        return context.json({ error: 'invalid_payload' }, 400)
      }
      const countNow = Array.isArray(working.attachments)
        ? working.attachments.length
        : 0
      const result = await saveTicketAttachment(token, file, countNow)
      if (result.error) {
        return context.json({ error: result.error, limits }, result.status)
      }
      working =
        (await appendFeedbackAttachment(token, result.attachment)) || working
      saved.push(result.attachment)
    }
    return context.json({
      attachments: toPublicAttachments(token, working.attachments, working),
      saved: toPublicAttachments(token, saved, working),
      limits,
    })
  })

  routes.get(
    '/api/feedback/:token/attachments/:attachmentId',
    async (context) => {
      const token = context.req.param('token')
      const attachmentId = context.req.param('attachmentId')
      const ticket = await findFeedbackTicket(token)
      if (!ticket) return context.json({ error: 'not_found' }, 404)
      const attachment = (
        Array.isArray(ticket.attachments) ? ticket.attachments : []
      ).find((item) => item.id === attachmentId)
      if (!attachment) return context.json({ error: 'not_found' }, 404)
      if (attachment.deletedAt)
        return context.json({ error: 'attachment_expired' }, 410)
      const file = readTicketAttachmentFile(token, attachment)
      if (!file) return context.json({ error: 'not_found' }, 404)
      const inline =
        String(file.contentType).startsWith('image/') ||
        file.contentType === 'application/pdf'
      return new Response(file.buffer, {
        headers: {
          'Content-Type': file.contentType,
          'Content-Length': String(file.buffer.length),
          'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
          'Cache-Control': 'private, max-age=3600',
        },
      })
    },
  )

  return routes
}
