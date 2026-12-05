import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import nodemailer from 'nodemailer';

if (existsSync('.env')) loadEnvFile('.env');
const read = (name) => String(process.env[name] || '').trim();
const required = ['FEEDBACK_SMTP_HOST', 'FEEDBACK_SMTP_FROM', 'FEEDBACK_ADMIN_NOTIFY_TO'];
const missing = required.filter((name) => !read(name));
if (read('FEEDBACK_SMTP_USER') && !read('FEEDBACK_SMTP_PASS')) missing.push('FEEDBACK_SMTP_PASS');

try {
  if (missing.length) throw new Error(`缺少配置：${missing.join('、')}`);
  const port = Number(read('FEEDBACK_SMTP_PORT') || 465);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SMTP 端口无效');
  const secure = read('FEEDBACK_SMTP_SECURE').toLowerCase();
  const transport = nodemailer.createTransport({
    host: read('FEEDBACK_SMTP_HOST'),
    port,
    secure: secure ? ['true', '1'].includes(secure) : port === 465,
    auth: read('FEEDBACK_SMTP_USER')
      ? { user: read('FEEDBACK_SMTP_USER'), pass: process.env.FEEDBACK_SMTP_PASS }
      : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000
  });
  try {
    await transport.verify();
    console.log('SMTP 连接及认证通过。');
    if (process.argv.includes('--send')) {
      const { sendFeedbackMail, feedbackAdminNotifyRecipients } = await import('../src/feedback/mail.js');
      await sendFeedbackMail({
        to: feedbackAdminNotifyRecipients(),
        subject: '【小抄工单】邮件通知测试',
        text: '这是一封配置测试邮件。收到后说明管理邮箱通知可以送达。用户进度通知将通过同一发信服务发送。'
      });
      console.log('测试邮件已提交，请在管理邮箱确认收件（包括垃圾邮件目录）。');
    }
  } finally {
    transport.close();
  }
} catch (error) {
  // 不输出 SMTP 错误原文，避免服务商回显认证信息。
  console.error('邮件检查失败：', missing.length ? error.message : (error.code || '请检查 SMTP 配置及网络'));
  process.exitCode = 1;
}
