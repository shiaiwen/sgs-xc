import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { readJsonBody } from '../json-body.js';
import { runAnniversaryAssistAction, validateAnniversaryIdentity } from './store.js';
import { REQUEST_LIMIT_BYTES, REQUEST_WINDOW_MS, REQUESTS_PER_WINDOW, isActivityOpen, isActivitySettling } from './constants.js';

/** 周年庆互助账本与撮合，请求体自带 scopeKey + action。 */
export function createAnniversaryAssistRoutes() {
  const routes = new Hono();
  const buckets = new Map();

  routes.post('/api/anniversary-assist', bodyLimit({
    maxSize: REQUEST_LIMIT_BYTES,
    onError: (context) => context.json({ ok: false, error: 'body_too_large' }, 413)
  }), async (context) => {
    if (!isActivityOpen() && !isActivitySettling()) return context.json({ ok: false, error: 'activity_closed' }, 409);
    const now = Date.now();
    // 频率限制包含无效及伪造凭据请求；过期桶随访问清理，避免无限积累。
    for (const [key, bucket] of buckets) if (bucket.until <= now) buckets.delete(key);
    const ip = context.req.header('x-real-ip') || context.req.header('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
    const bucket = buckets.get(ip) ?? { count: 0, until: now + REQUEST_WINDOW_MS };
    buckets.set(ip, bucket);
    if (++bucket.count > REQUESTS_PER_WINDOW) return context.json({ ok: false, error: 'rate_limited' }, 429);
    const body = await readJsonBody(context);
    if (!body) return context.json({ ok: false, error: 'body_invalid' }, 400);
    if (!validateAnniversaryIdentity(body)) return context.json({ ok: false, error: 'scope_invalid' }, 403);
    try {
      const result = await runAnniversaryAssistAction(body);
      return context.json(result, result.ok ? 200 : 409);
    } catch (error) {
      // 数据库错误不带连接串或查询参数返回；故障期间也不能切换到独立的文件账本。
      if (error.code === '23505') return context.json({ ok: false, error: 'scope_conflict' }, 409);
      return context.json({ ok: false, error: error.code === '42P01' ? 'schema_not_ready' : 'storage_unavailable' }, 503);
    }
  });

  return routes;
}
