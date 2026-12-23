/** 发布日志站：历史安装包只增不删，历史脚本保留最新 10 份；远端索引先合并，冲突立即中止。远端哈希批量一次 SSH 取回，Next 构建与归档上传并行。 */
const { spawn, spawnSync } = require('node:child_process')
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
const SEP = '\n__XC_LOG_SECTION__\n'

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

function runAsync(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: rootDir,
      stdio: 'inherit',
      ...options,
    })
    child.once('error', reject)
    child.once('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} failed (${code})`))
    })
  })
}

function ssh(command, capture = false) {
  return run(
    'ssh',
    withSshOpts([target, command]),
    capture ? { encoding: 'utf8', stdio: 'pipe' } : {},
  )
}

/** 通过 stdin 把文件列表喂给远端循环，一次 SSH 返回 Map<路径, sha256|'MISSING'>。 */
function remoteHashes(files) {
  const unique = [...new Set(files)]
  const map = new Map()
  if (!unique.length) return map
  const result = run(
    'ssh',
    withSshOpts([
      target,
      'while IFS= read -r file; do [ -z "$file" ] && continue; if test -f "$file"; then sha256sum "$file"; else printf "MISSING  %s\\n" "$file"; fi; done',
    ]),
    {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'inherit'],
      input: unique.join('\n') + '\n',
    },
  )
  for (const line of String(result.stdout).split(/\r?\n/)) {
    const match = /^(\S+)\s{2}([\s\S]+)$/.exec(line)
    if (match) map.set(match[2], match[1])
  }
  return map
}

function shq(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

async function main() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-log-archive-'))
  try {
    const directory = `${remote}/dist/downloads`
    // 一次 SSH 完成建目录、读两份远端索引、列出远端现存脚本文件名。
    const sections = ssh(
      [
        `sudo mkdir -p ${directory} && sudo chown -R "$(whoami):$(whoami)" ${remote}`,
        `if test -f ${directory}/index.json; then cat ${directory}/index.json; else printf '[]'; fi`,
        `if test -f ${directory}/userscripts.json; then cat ${directory}/userscripts.json; else printf '[]'; fi`,
        `for file in ${directory}/sgs-xc-*.user.js; do [ -e "$file" ] && basename "$file"; done; true`,
      ].join(" && printf '\\n__XC_LOG_SECTION__\\n' && "),
      true,
    ).stdout.split(SEP)
    if (sections.length !== 4) throw new Error('远端索引分段读取失败')

    // 缺索引只允许首次初始化；SSH/读取失败不能当作没有历史包。
    const remoteIndex = JSON.parse(sections[1].trim())
    const previousScripts = mergeScripts(JSON.parse(sections[2].trim()))
    const remoteScriptNames = sections[3]
      .split(/\r?\n/)
      .map((name) => name.trim())
      .filter(Boolean)

    const index = mergeIndexes(remoteIndex, readIndex(localPackageIndexPath))
    const scripts = mergeScripts(
      previousScripts,
      readScripts(localScriptIndexPath),
    ).slice(0, limit)

    const candidatePaths = [
      ...previousScripts.map((item) => `${directory}/${item.file}`),
      ...scripts.map((item) => `${directory}/${item.file}`),
      ...index.map((entry) => `${directory}/${entry.file}`),
    ]
    const hashes = remoteHashes(candidatePaths)

    for (const item of previousScripts) {
      if (hashes.get(`${directory}/${item.file}`) !== item.sha256)
        throw new Error('远端脚本缺失或冲突：' + item.file)
    }

    const uploads = []
    for (const item of scripts) {
      if (previousScripts.some((old) => old.version === item.version)) continue
      const destination = `${directory}/${item.file}`
      const hash = hashes.get(destination) || 'MISSING'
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
      const hash = hashes.get(destination) || 'MISSING'
      if (hash !== 'MISSING') {
        if (hash !== entry.sha256)
          throw new Error(`远端归档冲突：${entry.file}`)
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

    const scriptsJson = JSON.stringify(scripts, null, 2) + '\n'
    fs.writeFileSync(localScriptIndexPath, scriptsJson)
    fs.writeFileSync(
      localPackageIndexPath,
      JSON.stringify(index, null, 2) + '\n',
    )

    // 本地索引落盘后再启动 Next 构建（构建读取 content 索引）；构建与远端归档上传并行。
    const buildPromise = runAsync('npm run build', [], { shell: true })
    const uploadPromise = (async () => {
      if (uploads.length) {
        await Promise.all(
          uploads.map(({ source, entry }) => {
            const uploaded = `${directory}/.upload-${entry.sha256}.part`
            return runAsync(
              'scp',
              withSshOpts([source, `${target}:${uploaded}`]),
            )
          }),
        )
      }
      const checks = uploads.map(({ entry, destination }) => {
        const uploaded = `${directory}/.upload-${entry.sha256}.part`
        return (
          `test "$(sha256sum ${shq(uploaded)} | cut -d ' ' -f 1)" = ${shq(entry.sha256)} && { ` +
          `if test -f ${shq(destination)}; then test "$(sha256sum ${shq(destination)} | cut -d ' ' -f 1)" = ${shq(entry.sha256)} && rm -f ${shq(uploaded)}; ` +
          `else mv -n ${shq(uploaded)} ${shq(destination)}; fi; }`
        )
      })
      if (checks.length) {
        await runAsync('ssh', withSshOpts([target, checks.join(' && ')]))
      }
    })()

    await Promise.all([buildPromise, uploadPromise])

    if (!fs.existsSync(outDir)) throw new Error('构建后没有找到 out 目录')
    fs.rmSync(distDir, { recursive: true, force: true })
    fs.cpSync(outDir, distDir, { recursive: true })
    // 包和脚本只经上面的校验流程上传；网站静态文件绝不覆盖 downloads。
    fs.rmSync(path.join(distDir, 'downloads'), { recursive: true, force: true })

    const nextScriptPath = path.join(temporary, 'userscripts.next.json')
    const nextIndexPath = path.join(temporary, 'index.next.json')
    fs.writeFileSync(nextScriptPath, scriptsJson)
    fs.writeFileSync(nextIndexPath, JSON.stringify(index, null, 2) + '\n')
    const digest = sha256(fs.readFileSync(localScriptIndexPath))

    // 静态站 dist 与两份待替换索引并行上传，不覆盖远端 downloads。
    await Promise.all([
      runAsync('scp', withSshOpts(['-r', 'dist', `${target}:${remote}/`])),
      runAsync(
        'scp',
        withSshOpts([nextScriptPath, nextIndexPath, `${target}:${directory}/`]),
      ),
    ])

    // 一次 SSH 完成：复核全部保留脚本哈希 -> 原子替换两份索引 -> 清理超出保留数且哈希相符的旧脚本。
    const scriptAsserts = scripts.map(
      (item) =>
        `test "$(sha256sum ${shq(`${directory}/${item.file}`)} | cut -d ' ' -f 1)" = ${shq(item.sha256)}`,
    )
    const previousDigests = new Map(
      previousScripts.map((item) => [item.file, item.sha256]),
    )
    const cleanupLines = []
    for (const name of remoteScriptNames) {
      if (
        !/^sgs-xc-\d+\.\d+\.\d+\.user\.js$/.test(name) ||
        scripts.some((item) => item.file === name)
      )
        continue
      const targetFile = `${directory}/${name}`
      const expected = previousDigests.get(name)
      cleanupLines.push(
        expected
          ? `test "$(sha256sum ${shq(targetFile)} | cut -d ' ' -f 1)" = ${shq(expected)} && rm -f ${shq(targetFile)} || true`
          : `rm -f ${shq(targetFile)} || true`,
      )
    }
    const finalize = [
      ...(scriptAsserts.length ? scriptAsserts : ['true']),
      `mv ${shq(`${directory}/index.next.json`)} ${shq(`${directory}/index.json`)}`,
      `test "$(sha256sum ${shq(`${directory}/userscripts.next.json`)} | cut -d ' ' -f 1)" = ${shq(digest)} && mv ${shq(`${directory}/userscripts.next.json`)} ${shq(`${directory}/userscripts.json`)}`,
    ].join(' && ')
    const finalizeScript = cleanupLines.length
      ? `${finalize}; ${cleanupLines.join('; ')}; true`
      : finalize
    ssh(finalizeScript)

    console.log(
      `已同步到 ${target}:${remote}/dist；归档 ${index.length} 个安装包版本、${scripts.length} 个脚本版本`,
    )
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error.message || error)
  process.exitCode = 1
})
