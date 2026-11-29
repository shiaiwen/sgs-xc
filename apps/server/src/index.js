import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { startGiftCodeRefresh } from './gift-codes/refresh.js';
import { createGiftCodeRoutes } from './gift-codes/routes.js';
import { createBackgroundConfigRoutes } from './background-config/routes.js';
import { createAccountSkinRoutes } from './account-skins/routes.js';
import { createAccountResetRoutes } from './account-reset/routes.js';
import { createLogRoutes } from './logs-page.js';
import { captureRequestLog } from './request-log.js';
import { createVersionRoutes } from './version/routes.js';
import { createFeedbackRoutes } from './feedback/routes.js';
import { startFeedbackAttachmentCleanup } from './feedback/cleanup.js';
import { createAnniversaryAssistRoutes } from './anniversary-assist/routes.js';
import { createCustomBackgroundRoutes } from './custom-backgrounds/routes.js';

const app = new Hono();
const port = Number(process.env.PORT) || 8787;

app.use('*', cors({
  origin: (origin) => origin || '*',
  credentials: true
}));

app.get('/health', (context) => context.json({ ok: true }));

app.use('*', async (context, next) => {
  await next();
  await captureRequestLog(context);
});

app.route('/', createLogRoutes());
app.route('/', createGiftCodeRoutes());
app.route('/', createBackgroundConfigRoutes());
app.route('/', createAccountSkinRoutes());
app.route('/', createAccountResetRoutes());
app.route('/', createVersionRoutes());
app.route('/', createFeedbackRoutes());
app.route('/', createAnniversaryAssistRoutes());
app.route('/', createCustomBackgroundRoutes());

// 礼包码跟着上游每小时刷一次，接口只读缓存，不受上游抖动影响。
startGiftCodeRefresh();

serve({ fetch: app.fetch, port }, () => {
  startFeedbackAttachmentCleanup();
  console.log(`服务已启动 http://127.0.0.1:${port}`);
});
