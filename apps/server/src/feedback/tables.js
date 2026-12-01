/**
 * 反馈工单表结构：工单主表 + 附件元数据表。附件文件仍在磁盘 feedback-attachments 目录。
 */
export async function ensureFeedbackTables(client) {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['feedback-tickets-schema']);
  await client.query(`
    CREATE TABLE IF NOT EXISTS feedback_tickets (
      token TEXT PRIMARY KEY,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      type TEXT NOT NULL,
      body TEXT NOT NULL,
      client_version TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT '',
      contact_type TEXT NOT NULL DEFAULT '',
      contact TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      completed_at BIGINT,
      retain_attachments BOOLEAN NOT NULL DEFAULT false,
      public_note TEXT NOT NULL DEFAULT '',
      fixed_version TEXT NOT NULL DEFAULT '',
      changelog_url TEXT NOT NULL DEFAULT '',
      internal_note TEXT NOT NULL DEFAULT '',
      hidden BOOLEAN NOT NULL DEFAULT false,
      status_notify_email TEXT NOT NULL DEFAULT '',
      notify_email BOOLEAN NOT NULL DEFAULT false
    )
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS feedback_tickets_updated_at_idx
    ON feedback_tickets (updated_at DESC)
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS feedback_ticket_attachments (
      id TEXT NOT NULL,
      ticket_token TEXT NOT NULL REFERENCES feedback_tickets(token) ON DELETE CASCADE,
      name TEXT NOT NULL,
      stored_name TEXT NOT NULL,
      content_type TEXT NOT NULL,
      size BIGINT NOT NULL,
      created_at BIGINT NOT NULL,
      deleted_at BIGINT,
      PRIMARY KEY (ticket_token, id)
    )
  `);
}