/**
 * 一条命令发版（目标 2 分钟内跑完）：串行打包小抄 → 并行本地准备（更新日志/拷贝门户/归档）→ 并行上传门户、版本服务与日志站（三者远端目录互不重叠）。
 * 前置构建未全部成功绝不进入上传；任一步失败整体以非零退出。
 * 用法：npm run release
 * 只打包不上传：npm run pack
 */
import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const startedAt = Date.now()

function elapsedSeconds() {
  return ((Date.now() - startedAt) / 1000).toFixed(1)
}

function runStep(step, options = {}) {
  return new Promise((resolve, reject) => {
    console.log(`\n[release] === ${step.name} 开始（${elapsedSeconds()}s）===`)
    const env = { ...process.env, ...step.env }
    const child = spawn(step.command || 'npm', step.args, {
      cwd: root,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env,
      ...options,
    })
    child.once('error', (error) => {
      reject(new Error(`${step.name}启动失败: ${error.message}`))
    })
    child.once('exit', (code) => {
      if (code === 0) {
        console.log(`[release] ${step.name}完成（${elapsedSeconds()}s）`)
        resolve()
      } else {
        reject(new Error(`${step.name}失败（退出码 ${code}）`))
      }
    })
  })
}

const packStep = {
  name: '打包小抄',
  args: ['run', 'pack', '-w', 'apps/extension'],
  env: { RELEASE_BUILD: '1' },
}
const localPrepSteps = [
  { name: '写入更新日志', args: ['run', 'ensure-changelog', '-w', 'apps/log'] },
  {
    name: '拷贝到门户下载目录',
    args: ['run', 'copy:portal', '-w', 'apps/extension'],
  },
  {
    name: '归档版本安装包',
    args: ['run', 'archive-release', '-w', 'apps/log'],
  },
]
const remoteDeploySteps = [
  {
    name: '上传门户下载文件',
    args: ['run', 'deploy:downloads', '-w', 'apps/portal'],
  },
  { name: '上传版本服务', args: ['run', 'deploy', '-w', 'apps/server'] },
  { name: '发布更新日志站', args: ['run', 'deploy', '-w', 'apps/log'] },
]

async function main() {
  try {
    await runStep(packStep)
    // 本地准备并行：更新日志依赖新版本号，归档和门户拷贝互不写同一目录。
    await Promise.all(localPrepSteps.map((step) => runStep(step)))
    // 三路远端部署目标目录不同，并行上传；等全部落定再报错，避免杀到一半的 scp。
    const results = await Promise.allSettled(
      remoteDeploySteps.map((step) => runStep(step)),
    )
    const failed = results
      .map((result, index) =>
        result.status === 'rejected'
          ? `${remoteDeploySteps[index].name}: ${result.reason.message}`
          : null,
      )
      .filter(Boolean)
    if (failed.length) {
      throw new Error(
        `${failed.join('；')}。后续未执行步骤可能未跑，线上可能处于中间状态。`,
      )
    }
  } catch (error) {
    console.error(
      `[release] ${error.message}，已中止（总耗时 ${elapsedSeconds()}s）。`,
    )
    process.exit(1)
  }

  console.log(
    `\n[release] 全部完成，总耗时 ${elapsedSeconds()}s。重开微端即可收到更新提示。`,
  )
  console.log(
    '[release] 请先核验线上 manifest.json 已是新版本；需要公告时再执行：npm run notice -- "公告内容"',
  )
}

main().catch((error) => {
  console.error(`[release] 未捕获异常: ${error?.message || error}，已中止。`)
  process.exit(1)
})
