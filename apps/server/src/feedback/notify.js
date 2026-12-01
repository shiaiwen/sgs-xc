import { STATUS_LABELS, TYPE_LABELS, feedbackStatusNotifyAddress } from './store.js';
import {
  feedbackAdminNotifyRecipients,
  feedbackMailEnabled,
  queueFeedbackMail,
  sendFeedbackMail
} from './mail.js';

function publicOrigin() {
  return String(process.env.FEEDBACK_PUBLIC_ORIGIN || 'https://xc.95chong.cn').replace(/\/$/, '');
}

function adminOrigin() {
  return String(process.env.FEEDBACK_ADMIN_ORIGIN || 'https://95chong.cn').replace(/\/$/, '');
}

function ticketPublicViewUrl(token) {
  return `${publicOrigin()}/feedback/view?token=${encodeURIComponent(token)}`;
}

function ticketAdminViewUrl(token) {
  return `${adminOrigin()}/admin/tickets/${encodeURIComponent(token)}`;
}

function formatPlatform(platform) {
  if (platform === 'electron') return '微端';
  if (platform === 'userscript') return '浏览器';
  if (!platform) return '未指定';
  return platform;
}

function clipBody(text, max = 1200) {
  const body = String(text || '').trim();
  if (body.length <= max) return body;
  return `${body.slice(0, max)}…`;
}

function formatTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
}

function ticketSummaryLines(ticket) {
  const typeLabel = TYPE_LABELS[ticket.type] || ticket.type;
  const statusLabel = STATUS_LABELS[ticket.status] || ticket.status;
  const attachmentCount = Array.isArray(ticket.attachments) ? ticket.attachments.length : 0;
  const contactLine = ticket.contact
    ? `${ticket.contactType === 'email' ? '邮箱' : 'QQ'}：${ticket.contact}`
    : '未留联系方式';
  return [
    `类型：${typeLabel}`,
    `状态：${statusLabel}`,
    `使用方式：${formatPlatform(ticket.platform)}`,
    `版本：${ticket.clientVersion || '未填'}`,
    contactLine,
    `附件：${attachmentCount} 个`,
    '',
    clipBody(ticket.body)
  ];
}

/** 用户提交工单后通知管理端。 */
export function notifyAdminFeedbackCreated(ticket) {
  if (!feedbackMailEnabled()) return;
  const recipients = feedbackAdminNotifyRecipients();
  if (!recipients.length) return;
  const subject = `【小抄工单】新提交 · ${TYPE_LABELS[ticket.type] || ticket.type}`;
  const lines = [
    '有新的用户反馈工单。',
    '',
    ...ticketSummaryLines(ticket),
    '',
    `用户进度页：${ticketPublicViewUrl(ticket.token)}`,
    `管理详情：${ticketAdminViewUrl(ticket.token)}`,
    '',
    `提交时间：${formatTime(ticket.createdAt)}`
  ];
  queueFeedbackMail(() => sendFeedbackMail({
    to: recipients,
    subject,
    text: lines.join('\n')
  }));
}

/** 用户补传附件后通知管理端，避免只有正文没有图时漏看。 */
export function notifyAdminFeedbackAttachments(ticket, savedCount) {
  if (!feedbackMailEnabled() || !(savedCount > 0)) return;
  const recipients = feedbackAdminNotifyRecipients();
  if (!recipients.length) return;
  const subject = `【小抄工单】新增附件 · ${TYPE_LABELS[ticket.type] || ticket.type}`;
  const total = Array.isArray(ticket.attachments) ? ticket.attachments.length : 0;
  const text = [
    `工单 ${ticket.token} 刚上传 ${savedCount} 个附件，当前共 ${total} 个。`,
    '',
    ticketAdminViewUrl(ticket.token),
    ticketPublicViewUrl(ticket.token)
  ].join('\n');
  queueFeedbackMail(() => sendFeedbackMail({ to: recipients, subject, text }));
}

function userVisibleFieldsChanged(before, after) {
  return before.status !== after.status
    || String(before.publicNote || '') !== String(after.publicNote || '')
    || String(before.fixedVersion || '') !== String(after.fixedVersion || '')
    || String(before.changelogUrl || '') !== String(after.changelogUrl || '');
}

/** 用户勾选邮件通知且工单创建成功后，发送「已收到」确认信。 */
export function notifyUserFeedbackSubmitted(ticket) {
  if (!feedbackMailEnabled()) return;
  const address = feedbackStatusNotifyAddress(ticket);
  if (!address) return;
  const typeLabel = TYPE_LABELS[ticket.type] || ticket.type;
  const statusLabel = STATUS_LABELS[ticket.status] || ticket.status;
  const text = [
    '你好，我们已收到你提交的小抄反馈。',
    '',
    `类型：${typeLabel}`,
    `当前状态：${statusLabel}`,
    '',
    '后续处理进度有更新时，会再发邮件通知你。',
    '',
    `查看进度：${ticketPublicViewUrl(ticket.token)}`,
    '',
    '此邮件由系统自动发送，请勿直接回复。'
  ].join('\n');
  const subject = `【小抄反馈】${statusLabel}`;
  queueFeedbackMail(() => sendFeedbackMail({ to: address, subject, text }));
}

/** 管理端更新状态或公开说明后，通知勾选邮件的用户。 */
export function notifyUserFeedbackUpdated(before, after) {
  if (!feedbackMailEnabled()) return;
  if (!userVisibleFieldsChanged(before, after)) return;
  const address = feedbackStatusNotifyAddress(after);
  if (!address) return;
  const statusLabel = STATUS_LABELS[after.status] || after.status;
  const typeLabel = TYPE_LABELS[after.type] || after.type;
  const lines = [
    '你好，你提交的小抄反馈有新的处理进展。',
    '',
    `类型：${typeLabel}`,
    `当前状态：${statusLabel}`,
  ];
  if (after.publicNote) {
    lines.push('', '处理说明：', String(after.publicNote));
  }
  if (after.fixedVersion) {
    const changelog = after.changelogUrl || `https://log.95chong.cn/#${after.fixedVersion}`;
    lines.push('', `修复版本：${after.fixedVersion}`, `更新日志：${changelog}`);
  }
  lines.push(
    '',
    `查看完整进度：${ticketPublicViewUrl(after.token)}`,
    '',
    '此邮件由系统自动发送，请勿直接回复。'
  );
  const subject = `【小抄反馈】${statusLabel}`;
  queueFeedbackMail(() => sendFeedbackMail({
    to: address,
    subject,
    text: lines.join('\n')
  }));
}