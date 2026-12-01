import fs from 'node:fs';
import path from 'node:path';
import { getPool, inTransaction } from '../src/db.js';
import { ensureFeedbackTables } from '../src/feedback/tables.js';

const LEGACY_FILE = path.join(process.cwd(), 'data', 'feedback-tickets.json');

const argumentsList = process.argv.slice(2);
if (argumentsList.some((value) => value !== '--apply')) {
  throw new Error('只支持 --apply');
}

function normalizeLegacyDocument(raw) {
  const tickets = Array.isArray(raw?.tickets) ? raw.tickets : [];
  return tickets.filter((item) => item && item.token);
}

function ticketInsertParams(ticket) {
  const statusNotifyEmail = String(ticket.statusNotifyEmail || '').trim();
  return [
    ticket.token,
    Number(ticket.createdAt) || Date.now(),
    Number(ticket.updatedAt) || Date.now(),
    String(ticket.type || 'other'),
    String(ticket.body || ''),
    String(ticket.clientVersion || ''),
    String(ticket.platform || ''),
    String(ticket.contactType || ''),
    String(ticket.contact || ''),
    String(ticket.status || 'received'),
    Number.isFinite(ticket.completedAt) ? ticket.completedAt : null,
    ticket.retainAttachments === true,
    String(ticket.publicNote || ''),
    String(ticket.fixedVersion || ''),
    String(ticket.changelogUrl || ''),
    String(ticket.internalNote || ''),
    ticket.hidden === true,
    statusNotifyEmail,
    Boolean(statusNotifyEmail || ticket.notifyEmail === true)
  ];
}

async function importTickets(client, tickets) {
  for (const ticket of tickets) {
    await client.query(
      `INSERT INTO feedback_tickets (
        token, created_at, updated_at, type, body, client_version, platform,
        contact_type, contact, status, completed_at, retain_attachments,
        public_note, fixed_version, changelog_url, internal_note, hidden,
        status_notify_email, notify_email
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19
      )
      ON CONFLICT (token) DO NOTHING`,
      ticketInsertParams(ticket)
    );
    const attachments = Array.isArray(ticket.attachments) ? ticket.attachments : [];
    for (const attachment of attachments) {
      if (!attachment?.id || !attachment?.storedName) continue;
      await client.query(
        `INSERT INTO feedback_ticket_attachments (
          id, ticket_token, name, stored_name, content_type, size, created_at, deleted_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (ticket_token, id) DO NOTHING`,
        [
          attachment.id,
          ticket.token,
          String(attachment.name || attachment.storedName),
          String(attachment.storedName),
          String(attachment.contentType || 'application/octet-stream'),
          Number(attachment.size) || 0,
          Number(attachment.createdAt) || Number(ticket.createdAt) || Date.now(),
          Number.isFinite(attachment.deletedAt) ? attachment.deletedAt : null
        ]
      );
    }
  }
}

if (!argumentsList.includes('--apply')) {
  console.log(`将把 ${LEGACY_FILE} 中的工单导入 feedback_tickets / feedback_ticket_attachments`);
  console.log('确认后执行：node scripts/migrate-feedback-tickets.js --apply');
} else {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8'));
  } catch {
    console.log('未找到可读的 feedback-tickets.json，跳过导入');
    process.exit(0);
  }
  const tickets = normalizeLegacyDocument(raw);
  if (!tickets.length) {
    console.log('JSON 中没有工单，跳过导入');
    process.exit(0);
  }
  try {
    const imported = await inTransaction(async (client) => {
      await ensureFeedbackTables(client);
      const { rows } = await client.query('SELECT COUNT(*)::int AS count FROM feedback_tickets');
      if (rows[0].count > 0) {
        throw new Error(`库里已有 ${rows[0].count} 张工单，为避免重复导入请先确认或清空表后再迁移`);
      }
      await importTickets(client, tickets);
      return tickets.length;
    });
    console.log(`工单迁移完成：导入 ${imported} 张`);
  } finally {
    await getPool().end();
  }
}