const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { sha256 } = require('./archive-store.js')
const {
  limit,
  mergeScripts,
  readScripts,
  verifyScript,
  archiveScript,
} = require('./userscript-archive.js')

function script(version, extra = '') {
  return Buffer.from(
    [
      '// ==UserScript==',
      '// @name         小抄',
      `// @version      ${version}`,
      '// ==/UserScript==',
      `console.log(${JSON.stringify(version + extra)})`,
      '',
    ].join('\n'),
  )
}

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-userscript-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'content'), { recursive: true })
  return root
}

test('校验油猴脚本版本与头部', () => {
  const bytes = script('1.0.96')
  const item = verifyScript(bytes, '1.0.96')
  assert.equal(item.version, '1.0.96')
  assert.equal(item.file, 'sgs-xc-1.0.96.user.js')
  assert.equal(item.size, bytes.length)
  assert.equal(item.sha256, sha256(bytes))
  assert.equal(Number.isFinite(Date.parse(item.publishedAt)), true)
  assert.throws(() => verifyScript(bytes, '1.0.97'), /不一致/)
  assert.throws(
    () => verifyScript(Buffer.from('console.log(1)'), '1.0.96'),
    /不一致/,
  )
  assert.throws(() => verifyScript(bytes, '1.0'), /版本无效/)
})

test('合并脚本索引按版本去重排序并拒绝冲突', () => {
  const older = verifyScript(script('1.0.99'), '1.0.99')
  const newer = verifyScript(script('1.0.100'), '1.0.100')
  const merged = mergeScripts([older], [newer, older])
  assert.deepEqual(
    merged.map((item) => item.version),
    ['1.0.100', '1.0.99'],
  )
  assert.throws(
    () => mergeScripts([older], [{ ...older, sha256: '0'.repeat(64) }]),
    /冲突/,
  )
  assert.throws(
    () => mergeScripts([{ ...older, file: '../../x.user.js' }]),
    /字段错误/,
  )
  assert.throws(
    () => mergeScripts([{ ...older, publishedAt: 'bad' }]),
    /字段错误/,
  )
})

test('归档写入脚本和索引，索引最多保留最新 10 个版本', (t) => {
  const root = tempRoot(t)
  for (let patch = 0; patch < 11; patch += 1) {
    const version = `1.0.${90 + patch}`
    archiveScript(root, version, script(version))
  }
  const index = readScripts(path.join(root, 'content/userscripts.json'))
  assert.equal(limit, 10)
  assert.equal(index.length, 10)
  assert.equal(index[0].version, '1.0.100')
  assert.equal(index[index.length - 1].version, '1.0.91')
  assert.equal(
    fs.existsSync(path.join(root, 'public/downloads/sgs-xc-1.0.91.user.js')),
    true,
  )
  assert.equal(
    fs.existsSync(path.join(root, 'public/downloads/sgs-xc-1.0.100.user.js')),
    true,
  )
})

test('同版本同内容幂等，不同内容拒绝且保留原文件与索引', (t) => {
  const root = tempRoot(t)
  archiveScript(root, '1.0.96', script('1.0.96'))
  const indexPath = path.join(root, 'content/userscripts.json')
  const before = fs.readFileSync(indexPath, 'utf8')
  const same = archiveScript(root, '1.0.96', script('1.0.96'))
  assert.equal(same.file, 'sgs-xc-1.0.96.user.js')
  assert.equal(fs.readFileSync(indexPath, 'utf8'), before)
  const file = path.join(root, 'public/downloads/sgs-xc-1.0.96.user.js')
  const original = fs.readFileSync(file, 'utf8')
  assert.throws(
    () => archiveScript(root, '1.0.96', script('1.0.96', ' changed')),
    /冲突/,
  )
  assert.equal(fs.readFileSync(indexPath, 'utf8'), before)
  assert.equal(fs.readFileSync(file, 'utf8'), original)
})
