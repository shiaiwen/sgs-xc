#!/usr/bin/env node
/**
 * 发版公告命令：向全服发布一条远程消息通知。
 *
 * 口令读环境变量 XC_ADMIN_TOKEN，未设置时从 apps/server/.env 读取。
 * 必须在整套发版全部完成、线上已是新版本之后再执行。
 * 用法：npm run notice -- "公告内容"
 */
import fs from 'node:fs'

function loadEnvFile() {
  try {
    const raw = fs.readFileSync(new URL('../.env', import.meta.url), 'utf8')
    for (const line of raw.split(/\r?\n/)) {
      const match = line.match(/^([^#=]+)=(.*)$/)
      if (!match) continue
      const key = match[1].trim()
      if (!process.env[key]) process.env[key] = match[2].trim()
    }
  } catch {
    // 本地没有 .env 时继续用环境变量
  }
}

loadEnvFile()

const content = process.argv.slice(2).join(' ').trim()
const base = (process.env.XC_API_BASE || 'https://95chong.cn').replace(/\/$/, '')
const token = process.env.XC_ADMIN_TOKEN || ''

if (!content) {
  console.error('用法: npm run notice -- "公告内容"')
  process.exit(1)
}
if (!token) {
  console.error('缺少 XC_ADMIN_TOKEN（可写在 apps/server/.env）')
  process.exit(1)
}

const response = await fetch(`${base}/api/xiaochao-notices`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  },
  body: JSON.stringify({
    broadcast: true,
    content,
    level: 'info',
  }),
})
const body = await response.json().catch(() => null)
if (!response.ok || !body?.ok) {
  console.error(`发送失败 ${response.status}:`, body || '未知响应')
  process.exit(1)
}
console.log('已发布全服通知:', body.notice.content)
