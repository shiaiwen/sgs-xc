/** 发布日志站：历史安装包只增不删，历史脚本保留最新 10 份；远端索引先合并，冲突立即中止。 */
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { withSshOpts } = require('../../../tools/deploy-ssh-options.cjs')
const {
  readIndex,
  mergeIndexes,
  sha256,
} = require('../scripts/archive-store.js')
const {
  limit,
  mergeScripts,
  readScripts,
  verifyScript,
} = require('../scripts/userscript-archive.js')

const rootDir = path.resolve(__dirname, '..')
const target = process.env.LOG_SSH || process.env.XC_SSH || 'admin@123.56.3.130'
const remote = process.env.LOG_REMOTE || '/opt/log'
if (!/^\/[a-zA-Z0-9/_-]+$/.test(remote)) throw new Error('LOG_REMOTE 路径无效')
const distDir = path.join(rootDir, 'dist')
const outDir = path.join(rootDir, 'out')
const localPackageIndexPath = path.join(rootDir, 'content/downloads.json')
const localScriptIndexPath = path.join(rootDir, 'content/userscripts.json')

function run(command, args = [], options = {}) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    stdio: 'inherit',
    ...options,
  })
  if (result.error || result.status !== 0)
    throw result.error || new Error(`${command} failed (${result.status})`)
  return result
}

function ssh(command, capture = false) {
  return run(
    'ssh',
    withSshOpts([target, command]),
    capture ? { encoding: 'utf8', stdio: 'pipe' } : {},
  )
}

function remoteHash(file) {
  const output = ssh(
    `if test -f ${file}; then sha256sum ${file}; else printf MISSING; fi`,
    true,
  ).stdout
  return output.trim().split(/\s+/)[0]
}

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-log-archive-'))
try {
  ssh(
    `sudo mkdir -p ${remote}/dist/downloads && sudo chown -R "$(whoami):$(whoami)" ${remote}`,
  )
  const directory = `${remote}/dist/downloads`
  // 缺索引只允许首次初始化；SSH/读取失败不能当作没有历史包。
  const remoteIndex = JSON.parse(
    ssh(
      `if test -f ${directory}/index.json; then node -p "require('fs').readFileSync('${directory}/index.json','utf8')"; else printf '[]'; fi`,
      true,
    ).stdout,
  )
  const index = mergeIndexes(remoteIndex, readIndex(localPackageIndexPath))
  const previousScripts = mergeScripts(
    JSON.parse(
      ssh(
        `if test -f ${directory}/userscripts.json; then cat ${directory}/userscripts.json; else printf '[]'; fi`,
        true,
      ).stdout,
    ),
  )
  for (const item of previousScripts) {
    if (remoteHash(`${directory}/${item.file}`) !== item.sha256)
      throw new Error('远端脚本缺失或冲突：' + item.file)
  }
  const scripts = mergeScripts(
    previousScripts,
    readScripts(localScriptIndexPath),
  ).slice(0, limit)
  const uploads = []
  for (const item of scripts) {
    if (previousScripts.some((old) => old.version === item.version)) continue
    const destination = `${directory}/${item.file}`
    const hash = remoteHash(destination)
    if (hash === item.sha256) continue
    if (hash !== 'MISSING') throw new Error('远端脚本冲突：' + item.file)
    const source = path.join(rootDir, 'public/downloads', item.file)
    if (!fs.existsSync(source))
      throw new Error('缺少已验证的脚本：' + item.file)
    const verified = verifyScript(fs.readFileSync(source), item.version)
    if (verified.sha256 !== item.sha256 || verified.size !== item.size)
      throw new Error('本地脚本损坏：' + item.file)
    uploads.push({ entry: item, source, destination })
  }
  for (const entry of index) {
    const destination = `${directory}/${entry.file}`
    const hash = remoteHash(destination)
    if (hash !== 'MISSING') {
      if (hash !== entry.sha256) throw new Error(`远端归档冲突：${entry.file}`)
      continue
    }
    const source = path.join(rootDir, 'public/downloads', entry.file)
    if (
      !fs.existsSync(source) ||
      sha256(fs.readFileSync(source)) !== entry.sha256 ||
      fs.statSync(source).size !== entry.size
    ) {
      throw new Error(`缺少已验证的安装包：${entry.file}`)
    }
    uploads.push({ entry, source, destination })
  }
  fs.writeFileSync(
    localScriptIndexPath,
    JSON.stringify(scripts, null, 2) + '\n',
  )
  fs.writeFileSync(localPackageIndexPath, JSON.stringify(index, null, 2) + '\n')
  run('npm run build', [], { shell: true })
  if (!fs.existsSync(outDir)) throw new Error('构建后没有找到 out 目录')
  fs.rmSync(distDir, { recursive: true, force: true })
  fs.cpSync(outDir, distDir, { recursive: true })
  // 包和脚本只经下面的校验流程上传；网站静态文件绝不覆盖 downloads。
  fs.rmSync(path.join(distDir, 'downloads'), { recursive: true, force: true })
  for (const { entry, source, destination } of uploads) {
    const uploaded = `${directory}/.upload-${entry.sha256}.part`
    run('scp', withSshOpts([source, `${target}:${uploaded}`]))
    ssh(
      `test "$(sha256sum ${uploaded} | cut -d ' ' -f 1)" = '${entry.sha256}' && if test -f ${destination}; then test "$(sha256sum ${destination} | cut -d ' ' -f 1)" = '${entry.sha256}' && rm ${uploaded}; else mv -n ${uploaded} ${destination}; fi`,
    )
  }
  for (const item of scripts) {
    if (remoteHash(`${directory}/${item.file}`) !== item.sha256)
      throw new Error('远端脚本校验失败：' + item.file)
  }
  run(
    'scp',
    withSshOpts([
      localScriptIndexPath,
      `${target}:${directory}/userscripts.next.json`,
    ]),
  )
  // 不再 rm -rf 远端 dist：历史包、旧静态资源和其它已有内容均保留。
  run('scp', withSshOpts(['-r', 'dist', `${target}:${remote}/`]))
  const indexFile = path.join(temporary, 'index.json')
  fs.writeFileSync(indexFile, JSON.stringify(index, null, 2) + '\n')
  run('scp', withSshOpts([indexFile, `${target}:${directory}/index.next.json`]))
  ssh(`mv ${directory}/index.next.json ${directory}/index.json`)
  const digest = sha256(fs.readFileSync(localScriptIndexPath))
  ssh(
    `test "$(sha256sum ${directory}/userscripts.next.json | cut -d ' ' -f 1)" = '${digest}' && mv ${directory}/userscripts.next.json ${directory}/userscripts.json`,
  )
  const remoteScripts = ssh(
    `for file in ${directory}/sgs-xc-*.user.js; do test -f "$file" && printf '%s\\n' "$file"; done; true`,
    true,
  )
    .stdout.trim()
    .split('\n')
    .filter(Boolean)
  const previousDigests = new Map(
    previousScripts.map((item) => [item.file, item.sha256]),
  )
  for (const file of remoteScripts) {
    const name = path.posix.basename(file)
    if (
      !/^sgs-xc-\d+\.\d+\.\d+\.user\.js$/.test(name) ||
      scripts.some((item) => item.file === name)
    )
      continue
    const expected = previousDigests.get(name)
    try {
      if (expected) {
        ssh(
          `test "$(sha256sum ${file} | cut -d ' ' -f 1)" = '${expected}' && rm -- ${file}`,
        )
      } else {
        ssh(`rm -- ${file}`)
      }
    } catch {
      console.warn('历史脚本清理失败：' + name)
    }
  }
  console.log(
    `已同步到 ${target}:${remote}/dist；归档 ${index.length} 个安装包版本、${scripts.length} 个脚本版本`,
  )
} finally {
  fs.rmSync(temporary, { recursive: true, force: true })
}
