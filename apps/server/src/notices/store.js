import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const noticesPath = path.join(process.cwd(), 'data', 'notices.json')

function emptyFile() {
  return { notices: [] }
}

/** 读取全部通知；文件缺失或损坏时视为没有通知。 */
export function readNoticesFile() {
  try {
    const parsed = JSON.parse(fs.readFileSync(noticesPath, 'utf8'))
    if (!parsed || !Array.isArray(parsed.notices)) return emptyFile()
    return {
      notices: parsed.notices.filter(
        (item) => item && typeof item === 'object',
      ),
    }
  } catch {
    return emptyFile()
  }
}

function writeNoticesFile(file) {
  fs.mkdirSync(path.dirname(noticesPath), { recursive: true })
  const tempPath = `${noticesPath}.tmp`
  fs.writeFileSync(tempPath, `${JSON.stringify(file, null, 2)}\n`)
  fs.renameSync(tempPath, noticesPath)
}

function toEpochMs(value) {
  if (value == null || value === '') return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

/** 规范化一条通知记录；必填缺失时返回 null。 */
export function normalizeNotice(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id || '').trim()
  const title = String(raw.title || '').trim()
  const content = String(raw.content || '').trim()
  if (!id || !content) return null
  if (
    'playerId' in raw &&
    (typeof raw.playerId !== 'string' || !/^[1-9]\d*$/.test(raw.playerId))
  )
    return null
  const level = raw.level === 'warning' ? 'warning' : 'info'
  return {
    id,
    ...('playerId' in raw ? { playerId: raw.playerId } : {}),
    title: title.slice(0, 80),
    content: content.slice(0, 500),
    level,
    createdAt: String(raw.createdAt || ''),
    startAt: String(raw.startAt || ''),
    endAt: String(raw.endAt || ''),
  }
}

/** 当前时间在生效窗口内的通知，按创建时间倒序。 */
export function readActiveNotices(now = Date.now(), playerId = '') {
  return readNoticesFile()
    .notices.map(normalizeNotice)
    .filter(Boolean)
    .filter((notice) => {
      if (notice.playerId && notice.playerId !== playerId) return false
      const startAt = toEpochMs(notice.startAt)
      const endAt = toEpochMs(notice.endAt)
      if (startAt != null && now < startAt) return false
      if (endAt != null && now > endAt) return false
      return true
    })
    .sort((left, right) =>
      String(right.createdAt).localeCompare(String(left.createdAt)),
    )
}

/** 新增一条通知，返回规范化后的记录。 */
export function addNotice(raw) {
  const notice = normalizeNotice({
    ...raw,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  })
  if (!notice) return null
  const file = readNoticesFile()
  file.notices.push(notice)
  writeNoticesFile(file)
  return notice
}

/** 删除一条通知，返回是否删掉了。 */
export function removeNotice(id) {
  const file = readNoticesFile()
  const before = file.notices.length
  file.notices = file.notices.filter(
    (notice) => String(notice?.id) !== String(id),
  )
  if (file.notices.length === before) return false
  writeNoticesFile(file)
  return true
}
