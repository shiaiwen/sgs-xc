/**
 * 上传源码到 95chong.cn 那台机器；锁文件未变且远端依赖目录在时跳过 npm ci，加快发版。
 * 用法：在本项目目录执行 npm run deploy
 *
 * 默认 admin@123.56.3.130:/opt/sgs-xc-server，应用监听 8787，进程由服务器上的 pm2 管理。
 * 换目标时设置 SGS_XC_SSH、SGS_XC_REMOTE。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { withSshOpts } = require('../../../tools/deploy-ssh-options.cjs')

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const target = process.env.SGS_XC_SSH || 'admin@123.56.3.130'
const remote = process.env.SGS_XC_REMOTE || '/opt/sgs-xc-server'
/** 工单、附件和远程通知都是服务端运行时数据，不用本地数据覆盖线上记录。 */
const DATA_UPLOAD_EXCLUDE = new Set([
  'feedback-attachments',
  'feedback-tickets.json',
  'anniversary-assist.json',
  'custom-backgrounds',
  'notices.json',
])

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    stdio: options.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    encoding: options.capture ? 'utf8' : undefined,
  })
  if (result.error) {
    console.error(result.error.message)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
  return options.capture ? result.stdout.trim() : ''
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function dataUploadPaths() {
  return readdirSync(path.join(rootDir, 'data'), { withFileTypes: true })
    .filter((entry) => !DATA_UPLOAD_EXCLUDE.has(entry.name))
    .map((entry) => path.join('data', entry.name))
}

const localLockHash = sha256File(path.join(rootDir, 'package-lock.json'))
const remoteLockHash = run(
  'ssh',
  withSshOpts([
    target,
    `sudo mkdir -p ${remote}/data && sudo chown -R admin:admin ${remote} && rm -rf ${remote}/src ${remote}/keep-alive.sh && if test -f ${remote}/package-lock.json; then sha256sum ${remote}/package-lock.json | cut -d ' ' -f 1; else printf MISSING; fi`,
  ]),
  { capture: true },
)

run(
  'scp',
  withSshOpts([
    '-r',
    'package.json',
    'package-lock.json',
    'scripts',
    'src',
    `${target}:${remote}/`,
  ]),
)
const dataPaths = dataUploadPaths()
if (dataPaths.length) {
  run('scp', withSshOpts(['-r', ...dataPaths, `${target}:${remote}/data/`]))
}

const lockUnchanged =
  remoteLockHash && remoteLockHash === localLockHash ? '1' : '0'
run(
  'ssh',
  withSshOpts([
    target,
    `cd ${remote} && if test '${lockUnchanged}' = '1' && test -d node_modules; then echo 'package-lock 未变化，跳过 npm ci'; else npm ci --omit=dev; fi`,
  ]),
)
console.log(`已同步到 ${target}:${remote}`)
