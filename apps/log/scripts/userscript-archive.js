const fs = require('node:fs')
const path = require('node:path')
const { sha256 } = require('./archive-store.js')

const limit = 10

function mergeScripts(...indexes) {
  const entries = new Map()
  for (const index of indexes) {
    if (!Array.isArray(index)) throw new Error('脚本索引格式错误')
    for (const item of index) {
      if (
        !item ||
        typeof item.version !== 'string' ||
        !/^\d+\.\d+\.\d+$/.test(item.version) ||
        item.file !== 'sgs-xc-' + item.version + '.user.js' ||
        !Number.isSafeInteger(item.size) ||
        item.size <= 0 ||
        !/^[a-f0-9]{64}$/.test(item.sha256) ||
        typeof item.publishedAt !== 'string' ||
        !Number.isFinite(Date.parse(item.publishedAt))
      )
        throw new Error('脚本归档字段错误')
      const previous = entries.get(item.version)
      if (
        previous &&
        (previous.sha256 !== item.sha256 || previous.size !== item.size)
      )
        throw new Error('同版脚本冲突：' + item.version)
      if (!previous) entries.set(item.version, item)
    }
  }
  return [...entries.values()].sort((left, right) =>
    right.version.localeCompare(left.version, 'en', { numeric: true }),
  )
}

function readScripts(file) {
  return fs.existsSync(file)
    ? mergeScripts(JSON.parse(fs.readFileSync(file, 'utf8')))
    : []
}

function verifyScript(bytes, version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version))
    throw new Error('脚本版本无效')
  const header = bytes
    .subarray(0, 16384)
    .toString('utf8')
    .split('// ==/UserScript==')[0]
  if (
    !header.includes('// ==UserScript==') ||
    /^\/\/\s*@version\s+(\S+)/m.exec(header)?.[1] !== version
  )
    throw new Error('油猴脚本版本与清单不一致')
  return {
    version,
    file: 'sgs-xc-' + version + '.user.js',
    size: bytes.length,
    sha256: sha256(bytes),
    publishedAt: new Date().toISOString(),
  }
}

function archiveScript(root, version, bytes) {
  const item = verifyScript(bytes, version)
  const file = path.join(root, 'content/userscripts.json')
  const index = mergeScripts(readScripts(file), [item]).slice(0, limit)
  const downloadsDir = path.join(root, 'public/downloads')
  fs.mkdirSync(downloadsDir, { recursive: true })
  const target = path.join(downloadsDir, item.file)
  if (fs.existsSync(target)) {
    if (sha256(fs.readFileSync(target)) !== item.sha256)
      throw new Error('脚本归档冲突：' + version)
  } else {
    fs.writeFileSync(target, bytes, { flag: 'wx' })
  }
  fs.writeFileSync(file + '.next', JSON.stringify(index, null, 2) + '\n')
  fs.renameSync(file + '.next', file)
  return item
}

module.exports = {
  limit,
  mergeScripts,
  readScripts,
  verifyScript,
  archiveScript,
}
