import nodemailer from 'nodemailer';

/** @type {import('nodemailer').Transporter | null} */
let cachedTransport = null;

function readSmtpHost() {
  return String(process.env.FEEDBACK_SMTP_HOST || '').trim();
}

function readSmtpPort() {
  const raw = String(process.env.FEEDBACK_SMTP_PORT || '465').trim();
  const port = Number(raw);
  return Number.isFinite(port) && port > 0 ? port : 465;
}

function smtpSecureFromEnv() {
  const explicit = String(process.env.FEEDBACK_SMTP_SECURE || '').trim().toLowerCase();
  if (explicit === 'true' || explicit === '1') return true;
  if (explicit === 'false' || explicit === '0') return false;
  return readSmtpPort() === 465;
}

function readMailFrom() {
  return String(process.env.FEEDBACK_SMTP_FROM || '').trim();
}

/** 管理端收件人，逗号或分号分隔可多址。 */
export function feedbackAdminNotifyRecipients() {
  const raw = String(process.env.FEEDBACK_ADMIN_NOTIFY_TO || '').trim();
  if (!raw) return [];
  return raw.split(/[,;]/).map((item) => item.trim()).filter(Boolean);
}

/** SMTP 与发件人配置完整时可发信；管理端通知另需 FEEDBACK_ADMIN_NOTIFY_TO。 */
export function feedbackMailEnabled() {
  return canSendMail();
}

function canSendMail() {
  const host = readSmtpHost();
  const from = readMailFrom();
  return Boolean(host && from);
}

function getTransport() {
  if (cachedTransport) return cachedTransport;
  if (!canSendMail()) return null;
  const user = String(process.env.FEEDBACK_SMTP_USER || '').trim();
  const pass = String(process.env.FEEDBACK_SMTP_PASS || '');
  cachedTransport = nodemailer.createTransport({
    host: readSmtpHost(),
    port: readSmtpPort(),
    secure: smtpSecureFromEnv(),
    auth: user ? { user, pass } : undefined
  });
  return cachedTransport;
}

/**
 * 发送一封工单邮件；未配置 SMTP 时静默跳过。
 * 调用方用 queueFeedbackMail 包一层，避免阻塞 HTTP。
 */
export async function sendFeedbackMail({ to, subject, text }) {
  const recipients = Array.isArray(to) ? to : [to];
  const addresses = recipients.map((item) => String(item || '').trim()).filter(Boolean);
  if (!addresses.length) return;
  const transport = getTransport();
  const from = readMailFrom();
  if (!transport || !from) return;
  await transport.sendMail({
    from,
    to: addresses.join(', '),
    subject: String(subject || '').slice(0, 200),
    text: String(text || '')
  });
}

/** 异步发信，失败只打日志。 */
export function queueFeedbackMail(task) {
  Promise.resolve()
    .then(task)
    .catch((error) => {
      console.warn('[feedback-mail]', error?.message || error);
    });
}