import crypto from 'node:crypto';
import { getPool, inTransaction } from '../db.js';
import { deleteTicketAttachmentFile, normalizeAttachmentList, toPublicAttachments } from './attachments.js';
import { feedbackAttachmentExpiresAt, feedbackCompletedAt, isFeedbackCompleted } from './retention.js';
import { ensureFeedbackTables } from './tables.js';

const STATUS_LABELS = {
  received: '已收到',
  processing: '处理中',
  waiting: '待补充',
  fixed: '已修复',
  closed: '已关闭',
  rejected: '已关闭'
};

const TYPE_LABELS = {
  bug: 'Bug',
  feature: '需求',
  other: '其他'
};

let schemaReady;

function ensureSchema() {
  schemaReady ??= inTransaction((client) => ensureFeedbackTables(client)).catch((error) => {
    schemaReady = undefined;
    throw error;
  });
  return schemaReady;
}

function attachmentFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    storedName: row.stored_name,
    contentType: row.content_type,
    size: Number(row.size) || 0,
    createdAt: Number(row.created_at) || 0,
    deletedAt: Number.isFinite(row.deleted_at) ? Number(row.deleted_at) : null
  };
}

function ticketFromRow(row, attachments) {
  return {
    token: row.token,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    type: row.type,
    body: row.body,
    clientVersion: row.client_version || '',
    platform: row.platform || '',
    contactType: row.contact_type || '',
    contact: row.contact || '',
    status: row.status === 'rejected' ? 'closed' : row.status,
    completedAt: Number.isFinite(row.completed_at) ? Number(row.completed_at) : null,
    retainAttachments: row.retain_attachments === true,
    publicNote: row.public_note || '',
    fixedVersion: row.fixed_version || '',
    changelogUrl: row.changelog_url || '',
    internalNote: row.internal_note || '',
    hidden: row.hidden === true,
    statusNotifyEmail: row.status_notify_email || '',
    notifyEmail: row.notify_email === true,
    attachments: normalizeAttachmentList(attachments)
  };
}

async function loadAttachmentsByToken(client, token) {
  const { rows } = await client.query(
    `SELECT id, ticket_token, name, stored_name, content_type, size, created_at, deleted_at
     FROM feedback_ticket_attachments
     WHERE ticket_token = $1
     ORDER BY created_at ASC`,
    [token]
  );
  return rows.map(attachmentFromRow);
}

async function loadTicketRecord(client, token, { includeHidden = false } = {}) {
  const normalized = String(token || '').trim();
  if (!normalized) return null;
  const { rows } = await client.query(
    `SELECT * FROM feedback_tickets WHERE token = $1`,
    [normalized]
  );
  if (!rows.length) return null;
  if (!includeHidden && rows[0].hidden === true) return null;
  const attachments = await loadAttachmentsByToken(client, normalized);
  return ticketFromRow(rows[0], attachments);
}

async function withClient(run) {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    return await run(client);
  } finally {
    client.release();
  }
}

export async function createFeedbackTicket(input) {
  const token = crypto.randomBytes(18).toString('base64url');
  const now = Date.now();
  const statusNotifyEmail = String(input.statusNotifyEmail || '').trim();
  const ticket = {
    token,
    createdAt: now,
    updatedAt: now,
    type: input.type,
    body: input.body,
    clientVersion: input.clientVersion || '',
    platform: input.platform || '',
    contactType: input.contactType,
    contact: input.contact,
    status: 'received',
    completedAt: null,
    retainAttachments: false,
    publicNote: '',
    fixedVersion: '',
    changelogUrl: '',
    internalNote: '',
    hidden: false,
    statusNotifyEmail,
    notifyEmail: Boolean(statusNotifyEmail),
    attachments: []
  };
  await withClient(async (client) => {
    await client.query(
      `INSERT INTO feedback_tickets (
        token, created_at, updated_at, type, body, client_version, platform,
        contact_type, contact, status, completed_at, retain_attachments,
        public_note, fixed_version, changelog_url, internal_note, hidden,
        status_notify_email, notify_email
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19
      )`,
      [
        ticket.token,
        ticket.createdAt,
        ticket.updatedAt,
        ticket.type,
        ticket.body,
        ticket.clientVersion,
        ticket.platform,
        ticket.contactType,
        ticket.contact,
        ticket.status,
        null,
        false,
        '',
        '',
        '',
        '',
        false,
        ticket.statusNotifyEmail,
        ticket.notifyEmail
      ]
    );
  });
  return ticket;
}

export async function findFeedbackTicket(token) {
  return withClient((client) => loadTicketRecord(client, token, { includeHidden: false }));
}

export async function findFeedbackTicketRecord(token) {
  return withClient((client) => loadTicketRecord(client, token, { includeHidden: true }));
}

/**
 * 物理删除工单：删库记录并尝试删掉磁盘附件；附件删失败仍删主记录。
 */
export async function deleteFeedbackTicket(token) {
  const normalized = String(token || '').trim();
  if (!normalized) return false;
  return withClient(async (client) => {
    const ticket = await loadTicketRecord(client, normalized, { includeHidden: true });
    if (!ticket) return false;
    for (const attachment of normalizeAttachmentList(ticket.attachments)) {
      if (attachment.deletedAt) continue;
      try {
        deleteTicketAttachmentFile(ticket.token, attachment);
      } catch {
        // 文件可能已被清理任务删掉，继续移除工单主记录。
      }
    }
    await client.query('DELETE FROM feedback_tickets WHERE token = $1', [normalized]);
    return true;
  });
}

/** 管理端更新说明或状态；完成时间只随状态流转变化，不能被说明编辑重置。 */
export async function updateFeedbackTicket(token, patch) {
  return withClient(async (client) => {
    const current = await loadTicketRecord(client, token, { includeHidden: true });
    if (!current) return null;
    const next = { ...current, ...patch, updatedAt: Date.now() };
    next.completedAt = feedbackCompletedAt(current, next, next.updatedAt);
    await client.query(
      `UPDATE feedback_tickets SET
        updated_at = $2,
        status = $3,
        completed_at = $4,
        retain_attachments = $5,
        public_note = $6,
        fixed_version = $7,
        changelog_url = $8,
        internal_note = $9,
        hidden = $10
      WHERE token = $1`,
      [
        token,
        next.updatedAt,
        next.status,
        next.completedAt,
        next.retainAttachments === true,
        next.publicNote || '',
        next.fixedVersion || '',
        next.changelogUrl || '',
        next.internalNote || '',
        next.hidden === true
      ]
    );
    return next;
  });
}

export async function listFeedbackTickets() {
  return withClient(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM feedback_tickets
       WHERE hidden IS NOT TRUE
       ORDER BY updated_at DESC`
    );
    if (!rows.length) return [];
    const tokens = rows.map((row) => row.token);
    const { rows: attachmentRows } = await client.query(
      `SELECT id, ticket_token, name, stored_name, content_type, size, created_at, deleted_at
       FROM feedback_ticket_attachments
       WHERE ticket_token = ANY($1::text[])
       ORDER BY created_at ASC`,
      [tokens]
    );
    const attachmentsByToken = new Map();
    for (const row of attachmentRows) {
      const list = attachmentsByToken.get(row.ticket_token) || [];
      list.push(attachmentFromRow(row));
      attachmentsByToken.set(row.ticket_token, list);
    }
    return rows.map((row) => ticketFromRow(row, attachmentsByToken.get(row.token) || []));
  });
}

export function toPublicTicket(ticket) {
  if (!ticket || ticket.hidden) return null;
  const changelogUrl = ticket.changelogUrl
    || (ticket.fixedVersion ? `https://log.95chong.cn/#${ticket.fixedVersion}` : '');
  return {
    token: ticket.token,
    type: ticket.type,
    typeLabel: TYPE_LABELS[ticket.type] || ticket.type,
    body: ticket.body,
    clientVersion: ticket.clientVersion,
    platform: ticket.platform,
    status: ticket.status,
    statusLabel: STATUS_LABELS[ticket.status] || ticket.status,
    publicNote: ticket.publicNote || '',
    fixedVersion: ticket.fixedVersion || '',
    changelogUrl,
    attachments: toPublicAttachments(ticket.token, ticket.attachments, ticket),
    submittedAt: ticket.createdAt,
    updatedAt: ticket.updatedAt
  };
}

export async function appendFeedbackAttachment(token, attachment) {
  return withClient(async (client) => {
    const current = await loadTicketRecord(client, token, { includeHidden: true });
    if (!current) return null;
    const createdAt = Number(attachment.createdAt) || Date.now();
    await client.query(
      `INSERT INTO feedback_ticket_attachments (
        id, ticket_token, name, stored_name, content_type, size, created_at, deleted_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        attachment.id,
        token,
        attachment.name,
        attachment.storedName,
        attachment.contentType,
        Number(attachment.size) || 0,
        createdAt,
        null
      ]
    );
    const updatedAt = Date.now();
    await client.query('UPDATE feedback_tickets SET updated_at = $2 WHERE token = $1', [token, updatedAt]);
    const attachments = normalizeAttachmentList(current.attachments);
    attachments.push({ ...attachment, createdAt });
    return { ...current, attachments, updatedAt };
  });
}

/**
 * 同步清理过期附件文件；删成功才写 deleted_at，失败留待重试。
 */
export async function cleanupFeedbackAttachments({ now = Date.now(), dryRun = false } = {}) {
  return withClient(async (client) => {
    const { rows } = await client.query('SELECT * FROM feedback_tickets');
    const tokens = rows.map((row) => row.token);
    const attachmentMap = new Map();
    if (tokens.length) {
      const { rows: attachmentRows } = await client.query(
        `SELECT id, ticket_token, name, stored_name, content_type, size, created_at, deleted_at
         FROM feedback_ticket_attachments
         WHERE ticket_token = ANY($1::text[])`,
        [tokens]
      );
      for (const row of attachmentRows) {
        const list = attachmentMap.get(row.ticket_token) || [];
        list.push(attachmentFromRow(row));
        attachmentMap.set(row.ticket_token, list);
      }
    }
    const result = { deleted: 0, reclaimedBytes: 0, initialized: 0, errors: [] };
    for (const row of rows) {
      const ticket = ticketFromRow(row, attachmentMap.get(row.token) || []);
      if (!isFeedbackCompleted(ticket)) continue;
      let completedAt = ticket.completedAt;
      if (!Number.isFinite(completedAt) || completedAt <= 0) {
        if (!dryRun) {
          await client.query(
            'UPDATE feedback_tickets SET completed_at = $2 WHERE token = $1',
            [ticket.token, now]
          );
        }
        completedAt = now;
        result.initialized += 1;
      }
      const ticketForExpiry = { ...ticket, completedAt };
      for (const attachment of normalizeAttachmentList(ticket.attachments)) {
        const expiresAt = feedbackAttachmentExpiresAt(ticketForExpiry, attachment);
        if (expiresAt === null || expiresAt > now) continue;
        try {
          if (!dryRun) {
            deleteTicketAttachmentFile(ticket.token, attachment);
            await client.query(
              `UPDATE feedback_ticket_attachments
               SET deleted_at = $3
               WHERE ticket_token = $1 AND id = $2`,
              [ticket.token, attachment.id, now]
            );
          }
          result.deleted += 1;
          result.reclaimedBytes += Number(attachment.size) || 0;
        } catch (error) {
          result.errors.push({ token: ticket.token, attachmentId: attachment.id, error: error.message });
        }
      }
    }
    return result;
  });
}

/** 读取工单上用于状态邮件的地址，兼容旧数据里仅 notifyEmail+邮箱联系方式的写法。 */
export function feedbackStatusNotifyAddress(ticket) {
  const explicit = String(ticket?.statusNotifyEmail || '').trim();
  if (explicit) return explicit;
  if (ticket?.notifyEmail === true && ticket?.contactType === 'email') {
    return String(ticket?.contact || '').trim();
  }
  return '';
}

export function toAdminTicket(ticket) {
  if (!ticket) return null;
  const statusNotifyEmail = feedbackStatusNotifyAddress(ticket);
  return {
    ...toPublicTicket(ticket),
    contactType: ticket.contactType,
    contact: ticket.contact,
    internalNote: ticket.internalNote || '',
    notifyEmail: Boolean(statusNotifyEmail),
    statusNotifyEmail,
    completedAt: ticket.completedAt || null,
    retainAttachments: ticket.retainAttachments === true,
    attachments: toPublicAttachments(ticket.token, ticket.attachments, ticket)
  };
}

export { STATUS_LABELS, TYPE_LABELS };
