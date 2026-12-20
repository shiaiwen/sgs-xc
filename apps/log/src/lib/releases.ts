import fs from 'node:fs'
import path from 'node:path'
import matter from 'gray-matter'
import { readScripts } from '../../scripts/userscript-archive.js'
import { readIndex } from '../../scripts/archive-store.js'

const releasesDir = path.join(process.cwd(), 'content', 'releases')

export type Release = {
  version: string
  title: string
  date: string
  content: string
  script: { file: string; size: number; sha256: string } | null
  download: { file: string; size: number; sha256: string } | null
}

function asDate(value: unknown) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const year = value.getUTCFullYear()
    const month = String(value.getUTCMonth() + 1).padStart(2, '0')
    const day = String(value.getUTCDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }
  // 新版本写到分钟，例如 2026-11-10 02:35；旧版本只有日期，照原样显示。
  const text = value == null ? '' : String(value).trim()
  const matched = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/.exec(text)
  if (!matched) return text
  return matched[2] ? `${matched[1]} ${matched[2]}` : matched[1]
}

function asVersion(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return value == null ? '' : String(value).trim()
}

function compareVersions(left: string, right: string) {
  const leftParts = left.split('.')
  const rightParts = right.split('.')
  const length = Math.max(leftParts.length, rightParts.length)
  for (let index = 0; index < length; index += 1) {
    const leftNumber = Number(leftParts[index] ?? 0)
    const rightNumber = Number(rightParts[index] ?? 0)
    if (
      Number.isFinite(leftNumber) &&
      Number.isFinite(rightNumber) &&
      leftNumber !== rightNumber
    ) {
      return leftNumber - rightNumber
    }
    const compared = (leftParts[index] ?? '').localeCompare(
      rightParts[index] ?? '',
    )
    if (compared !== 0) return compared
  }
  return left.localeCompare(right)
}

export function getReleases(): Release[] {
  if (!fs.existsSync(releasesDir)) return []

  const scripts = readScripts(
    path.join(process.cwd(), 'content/userscripts.json'),
  )
  const downloads = readIndex(
    path.join(process.cwd(), 'content/downloads.json'),
  )
  const releases: Release[] = []
  const seen = new Set<string>()
  const files = fs
    .readdirSync(releasesDir)
    .filter((name) => name.endsWith('.md') && !name.startsWith('_'))

  for (const name of files) {
    const raw = fs.readFileSync(path.join(releasesDir, name), 'utf8')
    const { data, content } = matter(raw)
    const version = asVersion(data.version)
    const date = asDate(data.date)
    if (!version || !date) {
      throw new Error(`更新日志缺少 version 或 date：${name}`)
    }
    if (seen.has(version)) {
      throw new Error(`更新日志版本重复：${version}`)
    }
    seen.add(version)
    const titleText = data.title == null ? '' : String(data.title).trim()
    releases.push({
      version,
      title: titleText || `小抄 ${version}`,
      date,
      content: content.trim(),
      script:
        scripts.find((item: { version: string }) => item.version === version) ??
        null,
      download:
        downloads.find(
          (item: { version: string }) => item.version === version,
        ) ?? null,
    })
  }

  releases.sort((left, right) => {
    if (left.date !== right.date) return left.date < right.date ? 1 : -1
    return compareVersions(right.version, left.version)
  })
  return releases
}
