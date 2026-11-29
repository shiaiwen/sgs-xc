import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

// 每个测试进程使用独立临时工作目录，真实工单和附件始终不参与测试。
const originalCwd = process.cwd();
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-feedback-cleanup-'));
process.chdir(fixture);
const storePath = path.join(fixture, 'data', 'feedback-tickets.json');
fs.mkdirSync(path.dirname(storePath));
const store = await import('./store.js');
const { saveTicketAttachment } = await import('./attachments.js');
const { FEEDBACK_ATTACHMENT_RETENTION_MS: retention } = await import('./retention.js');
const { createFeedbackRoutes } = await import('./routes.js');
const { startFeedbackAttachmentCleanup } = await import('./cleanup.js');
const oldAdminToken = process.env.FEEDBACK_ADMIN_TOKEN;
process.env.FEEDBACK_ADMIN_TOKEN = 'local-retention-test';

beforeEach(() => fs.writeFileSync(storePath, JSON.stringify({ version: 1, tickets: [] })));
after(() => {
  process.chdir(originalCwd);
  if (oldAdminToken === undefined) delete process.env.FEEDBACK_ADMIN_TOKEN;
  else process.env.FEEDBACK_ADMIN_TOKEN = oldAdminToken;
  // 仅递归移除本次 mkdtemp 创建的目录，先验证绝对路径仍属于预期临时目录。
  assert.equal(path.dirname(path.resolve(fixture)), path.resolve(os.tmpdir()));
  assert.ok(path.basename(fixture).startsWith('xc-feedback-cleanup-'));
  fs.rmSync(fixture, { recursive: true, force: true });
});

/** 用真实存储和真实文件验证清理结果，不用假删除函数代替文件系统。 */
async function attachedTicket() {
  const ticket = store.createFeedbackTicket({ type: 'bug', body: 'local retention test', contactType: 'qq', contact: '123456' });
  const { attachment } = await saveTicketAttachment(ticket.token, new File(['sample'], 'sample.txt', { type: 'text/plain' }), 0);
  store.appendFeedbackAttachment(ticket.token, attachment);
  return { token: ticket.token, attachment, file: path.join(fixture, 'data', 'feedback-attachments', ticket.token, attachment.storedName) };
}

test('30-day boundary: delete bytes, preserve ticket and metadata, do not expose a dead link', async (t) => {
  let now = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const { token, file, attachment } = await attachedTicket();
  const closed = store.updateFeedbackTicket(token, { status: 'fixed', publicNote: 'resolved', fixedVersion: '1.0.73' });
  now += retention - 1;
  store.cleanupFeedbackAttachments();
  assert.ok(fs.existsSync(file));
  now += 1;
  const beforePreview = fs.readFileSync(storePath, 'utf8');
  assert.equal(store.cleanupFeedbackAttachments({ dryRun: true }).deleted, 1);
  assert.equal(fs.readFileSync(storePath, 'utf8'), beforePreview);
  assert.ok(fs.existsSync(file));
  assert.equal(store.cleanupFeedbackAttachments().deleted, 1);
  assert.equal(fs.existsSync(file), false);
  const saved = store.findFeedbackTicket(token);
  assert.equal(saved.updatedAt, closed.updatedAt);
  assert.equal(saved.publicNote, 'resolved');
  assert.equal(saved.fixedVersion, '1.0.73');
  assert.equal(saved.body, 'local retention test');
  const publicAttachment = store.toPublicTicket(saved).attachments[0];
  assert.equal(publicAttachment.name, attachment.name);
  assert.equal(publicAttachment.deletedAt, now);
  assert.equal(publicAttachment.url, '');
  assert.equal(publicAttachment.storedName, undefined);
  const response = await createFeedbackRoutes().request(`/api/feedback/${token}/attachments/${attachment.id}`);
  assert.equal(response.status, 410);
  assert.equal(store.cleanupFeedbackAttachments().deleted, 0);
});

test('open and retained tickets are protected; clearing retention resumes the original deadline', async (t) => {
  let now = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const received = await attachedTicket();
  const processing = await attachedTicket();
  const retained = await attachedTicket();
  store.updateFeedbackTicket(processing.token, { status: 'processing' });
  const completed = store.updateFeedbackTicket(retained.token, { status: 'rejected', retainAttachments: true });
  now += retention * 2;
  assert.equal(store.cleanupFeedbackAttachments().deleted, 0);
  for (const item of [received, processing, retained]) assert.ok(fs.existsSync(item.file));
  assert.equal(store.toPublicTicket(store.findFeedbackTicket(retained.token)).attachments[0].expiresAt, null);
  store.updateFeedbackTicket(retained.token, { retainAttachments: false });
  assert.equal(store.findFeedbackTicket(retained.token).completedAt, completed.completedAt);
  assert.equal(store.cleanupFeedbackAttachments().deleted, 1);
  assert.ok(fs.existsSync(received.file));
  assert.ok(fs.existsSync(processing.file));
});

test('note edits do not reset completion; reopening cancels cleanup and closing starts a fresh period', async (t) => {
  let now = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const { token, file } = await attachedTicket();
  const closedAt = store.updateFeedbackTicket(token, { status: 'fixed' }).completedAt;
  now += 1000;
  assert.equal(store.updateFeedbackTicket(token, { publicNote: 'updated note' }).completedAt, closedAt);
  assert.equal(store.updateFeedbackTicket(token, { status: 'rejected' }).completedAt, closedAt);
  assert.equal(store.updateFeedbackTicket(token, { status: 'processing' }).completedAt, null);
  now += retention * 2;
  assert.equal(store.cleanupFeedbackAttachments().deleted, 0);
  assert.ok(fs.existsSync(file));
  const closedAgain = store.updateFeedbackTicket(token, { status: 'fixed' });
  assert.equal(closedAgain.completedAt, now);
  now += retention - 1;
  store.cleanupFeedbackAttachments();
  assert.ok(fs.existsSync(file));
  now += 1;
  assert.equal(store.cleanupFeedbackAttachments().deleted, 1);
});

test('legacy completed tickets receive a full grace period, including hidden tickets', async (t) => {
  let now = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const { token, file } = await attachedTicket();
  const document = store.readFeedbackDocument();
  Object.assign(document.tickets[0], { status: 'fixed', hidden: true, updatedAt: 1 });
  delete document.tickets[0].completedAt;
  fs.writeFileSync(storePath, JSON.stringify(document));
  assert.equal(store.cleanupFeedbackAttachments({ dryRun: true }).initialized, 1);
  assert.equal(store.readFeedbackDocument().tickets[0].completedAt, undefined);
  assert.equal(store.cleanupFeedbackAttachments().initialized, 1);
  assert.ok(fs.existsSync(file));
  assert.equal(store.readFeedbackDocument().tickets[0].completedAt, now);
  now += retention;
  assert.equal(store.cleanupFeedbackAttachments().deleted, 1);
  assert.equal(fs.existsSync(file), false);
  assert.equal(store.readFeedbackDocument().tickets[0].token, token);
});

test('late attachments keep 30 days; missing files recover deletion metadata after an interrupted cleanup', async (t) => {
  let now = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const { token, file } = await attachedTicket();
  store.updateFeedbackTicket(token, { status: 'fixed' });
  now += retention;
  const { attachment } = await saveTicketAttachment(token, new File(['late'], 'late.txt', { type: 'text/plain' }), 1);
  store.appendFeedbackAttachment(token, attachment);
  const latePath = path.join(path.dirname(file), attachment.storedName);
  fs.unlinkSync(file);
  assert.equal(store.cleanupFeedbackAttachments().deleted, 1);
  assert.ok(fs.existsSync(latePath));
  now += retention;
  assert.equal(store.cleanupFeedbackAttachments().deleted, 1);
  assert.equal(fs.existsSync(latePath), false);
});

test('delete failures retry without marking success, and unsafe paths cannot delete unrelated files', async (t) => {
  let now = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const { token, file } = await attachedTicket();
  store.updateFeedbackTicket(token, { status: 'fixed' });
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  now += retention;
  const failed = store.cleanupFeedbackAttachments();
  assert.equal(failed.errors.length, 1);
  assert.equal(store.findFeedbackTicket(token).attachments[0].deletedAt, undefined);
  fs.rmdirSync(file);
  fs.writeFileSync(file, 'sample');
  assert.equal(store.cleanupFeedbackAttachments().deleted, 1);
  const unsafe = await attachedTicket();
  store.updateFeedbackTicket(unsafe.token, { status: 'fixed' });
  const unrelated = path.join(fixture, 'data', 'keep.txt');
  fs.writeFileSync(unrelated, 'keep');
  const document = store.readFeedbackDocument();
  document.tickets.find(item => item.token === unsafe.token).attachments[0].storedName = '../../keep.txt';
  fs.writeFileSync(storePath, JSON.stringify(document));
  now += retention;
  assert.equal(store.cleanupFeedbackAttachments().errors.length, 1);
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'keep');
});

test('management API authenticates and validates retention; public callers cannot change it', async () => {
  const { token } = await attachedTicket();
  const app = createFeedbackRoutes();
  const options = body => ({ method: 'PATCH', headers: { authorization: 'Bearer local-retention-test', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await app.request(`/admin/feedback/${token}`, { method: 'PATCH', body: '{}' })).status, 401);
  assert.equal((await app.request(`/admin/feedback/${token}`, options({ retainAttachments: 'yes' }))).status, 400);
  const response = await app.request(`/admin/feedback/${token}`, options({ status: 'fixed', retainAttachments: true }));
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.retainAttachments, true);
  assert.ok(saved.completedAt > 0);
  assert.equal(saved.attachments[0].storedName, undefined);
  assert.ok(store.findFeedbackTicket(token).attachments[0].storedName.length > 0);
  assert.equal((await app.request(`/api/feedback/${token}`, options({ retainAttachments: false }))).status, 404);
  assert.equal(store.findFeedbackTicket(token).retainAttachments, true);
});

test('multipart upload, progress lookup and authenticated cleanup share the retention lifecycle', async (t) => {
  let now = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const app = createFeedbackRoutes();
  const created = await app.request('/api/feedback', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'bug', body: 'multipart retention lifecycle', platform: 'electron', contactType: 'qq', contact: '123456' })
  });
  assert.equal(created.status, 200);
  const { token } = await created.json();
  const form = new FormData();
  form.append('files', new File(['upload via API'], 'upload.txt', { type: 'text/plain' }));
  const upload = await app.request(`/api/feedback/${token}/attachments`, { method: 'POST', body: form });
  assert.equal(upload.status, 200);
  const { saved } = await upload.json();
  assert.equal(saved[0].expiresAt, null);
  assert.equal(saved[0].storedName, undefined);
  const closed = await app.request(`/admin/feedback/${token}`, {
    method: 'PATCH', headers: { authorization: 'Bearer local-retention-test', 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'fixed' })
  });
  assert.equal(closed.status, 200);
  const progress = await (await app.request(`/api/feedback/${token}`)).json();
  assert.equal(progress.attachments[0].expiresAt, now + retention);
  assert.equal((await app.request(progress.attachments[0].url)).status, 200);
  now += retention;
  const cleanupUrl = '/admin/feedback-attachments/cleanup';
  assert.equal((await app.request(cleanupUrl, { method: 'POST' })).status, 401);
  const cleaned = await app.request(cleanupUrl, { method: 'POST', headers: { authorization: 'Bearer local-retention-test' } });
  assert.equal((await cleaned.json()).deleted, 1);
  const expired = await (await app.request(`/api/feedback/${token}`)).json();
  assert.equal(expired.attachments[0].deletedAt, now);
  assert.equal(expired.attachments[0].url, '');
  assert.equal((await app.request(progress.attachments[0].url)).status, 410);
});

test('scheduler checks on startup and daily, and can be stopped', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 2_000_000_000_000 });
  const { token, file } = await attachedTicket();
  store.updateFeedbackTicket(token, { status: 'fixed' });
  t.mock.timers.setTime(Date.now() + retention);
  const scheduler = startFeedbackAttachmentCleanup();
  t.after(() => scheduler.stop());
  assert.equal(fs.existsSync(file), false);
  const daily = await attachedTicket();
  store.updateFeedbackTicket(daily.token, { status: 'rejected' });
  t.mock.timers.setTime(Date.now() + retention - 24 * 60 * 60 * 1000);
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  assert.equal(fs.existsSync(daily.file), false);
  scheduler.stop();
  const stopped = await attachedTicket();
  store.updateFeedbackTicket(stopped.token, { status: 'fixed' });
  t.mock.timers.tick(retention * 2);
  assert.ok(fs.existsSync(stopped.file));
});
