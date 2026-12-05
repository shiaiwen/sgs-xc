import { md5 } from './payment-md5';

const PAYMENT_CARD_STYLE = 'padding:14px 14px 11px;text-align:center;background:#fff;border:1px solid #ead9bd;border-radius:13px;box-shadow:0 5px 20px rgba(88,52,15,.09)';
const PAYMENT_CAPTION_STYLE = 'margin-top:9px;color:#6f644e;font-size:12px';

export function parseRechargeAmount(value: string): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return 0;
  const amount = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : 0;
}

/** 每个收银台独立管理请求与轮询，关闭后不再更新界面。 */
export function showCustomRechargePayment(account: string, yuanbao: number, isSameAccount: () => boolean): () => void {
  const overlay = document.createElement('div');
  overlay.id = 'xiaochao-custom-recharge-payment';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(24,13,9,.72);display:flex;align-items:center;justify-content:center;padding:18px;box-sizing:border-box';
  const panel = document.createElement('div');
  panel.style.cssText = 'width:min(540px,100%);max-height:calc(100vh - 36px);overflow:auto;box-sizing:border-box;background:#fff9ed;color:#533821;border:1px solid #d6b47d;border-radius:14px;box-shadow:0 18px 55px rgba(17,7,2,.45),inset 0 0 0 3px #f7e8c9;font:14px Microsoft YaHei,PingFang SC,sans-serif';
  const header = document.createElement('div');
  header.style.cssText = 'position:relative;padding:20px 25px 19px;color:#fff3d4;background:linear-gradient(118deg,#5d2c1e,#843b28 64%,#a25430);border-bottom:3px solid #c99b58';
  const eyebrow = document.createElement('div');
  eyebrow.textContent = '三国杀 OL  ·  官方收银台';
  eyebrow.style.cssText = 'color:#e3c58e;font-size:11px;font-weight:700;letter-spacing:2px';
  const heading = document.createElement('div');
  heading.textContent = '自定义金额充值';
  heading.style.cssText = 'margin-top:6px;font-size:23px;font-weight:700;line-height:1.3';
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.textContent = '×';
  closeButton.setAttribute('aria-label', '关闭收银台');
  closeButton.style.cssText = 'position:absolute;top:16px;right:18px;width:31px;height:31px;padding:0;color:#f6dfb2;background:#ffffff1a;border:1px solid #ffffff44;border-radius:8px;font:22px/26px Microsoft YaHei;cursor:pointer';
  header.append(eyebrow, heading, closeButton);
  const body = document.createElement('div');
  body.style.cssText = 'padding:22px 25px 21px';
  const summary = document.createElement('div');
  summary.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 18px;background:linear-gradient(135deg,#fffdf7,#f7ecd4);border:1px solid #e3cc9e;border-radius:10px';
  const price = document.createElement('div');
  const priceLabel = document.createElement('div');
  priceLabel.textContent = '本次应付';
  priceLabel.style.cssText = 'color:#8f7453;font-size:12px';
  const priceValue = document.createElement('div');
  priceValue.textContent = `¥ ${(yuanbao / 100).toFixed(2)}`;
  priceValue.style.cssText = 'margin-top:3px;color:#a23d25;font-size:29px;font-weight:800;font-variant-numeric:tabular-nums';
  price.append(priceLabel, priceValue);
  const yuanbaoValue = document.createElement('div');
  yuanbaoValue.textContent = `= ${yuanbao} 元宝`;
  yuanbaoValue.style.cssText = 'color:#80552d;font-size:15px;font-weight:700;white-space:nowrap';
  summary.append(price, yuanbaoValue);
  const accountLine = document.createElement('div');
  accountLine.textContent = `充值账号：${account}`;
  accountLine.style.cssText = 'margin:12px 2px 19px;color:#7c684f;font-size:12px;overflow-wrap:anywhere';
  const sectionTitle = document.createElement('div');
  sectionTitle.textContent = '选择支付方式';
  sectionTitle.style.cssText = 'margin-bottom:11px;font-size:15px;font-weight:700';
  const status = document.createElement('p');
  status.textContent = '请选择支付方式';
  status.style.cssText = 'min-height:20px;margin:16px 2px 0;color:#87633b;font-size:12px;line-height:1.6';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const actions = document.createElement('div');
  actions.style.cssText = 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:11px';
  const content = document.createElement('div');
  content.style.cssText = 'display:grid;place-items:center;margin-top:14px';
  const footer = document.createElement('div');
  footer.textContent = '◆  官服原价充值 · 不参与固定档位首充双倍 · 付款前请核对账号与金额';
  footer.style.cssText = 'padding:12px 25px;color:#897153;background:#f8efd9;border-top:1px solid #ecd9b4;font-size:11px;line-height:1.5';
  const abort = new AbortController();
  let stopped = false;
  let activeChannel: 'wechat' | 'alipay' | null = null;
  let generation = 0;
  let channelAbort = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const close = () => { stopped = true; abort.abort(); channelAbort.abort(); clearTimeout(timer); overlay.remove(); };
  closeButton.onclick = close;
  overlay.onclick = (event) => { if (event.target === overlay) close(); };
  const button = (label: string, symbol: string, detail: string, color: string, click: () => void) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.style.cssText = 'display:flex;align-items:center;gap:11px;min-height:67px;padding:10px 13px;text-align:left;color:#523a27;background:#fffdf7;border:1px solid #e1cfad;border-radius:10px;cursor:pointer;font:inherit';
    const icon = document.createElement('span');
    icon.textContent = symbol;
    icon.style.cssText = `display:grid;flex:none;place-items:center;width:38px;height:38px;color:white;background:${color};border-radius:11px;font-size:17px;font-weight:800`;
    const copy = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = label;
    name.style.cssText = 'display:block;font-size:14px';
    const description = document.createElement('small');
    description.textContent = detail;
    description.style.cssText = 'display:block;margin-top:2px;color:#9a8265;font-size:11px';
    copy.append(name, description);
    element.append(icon, copy);
    element.onclick = click;
    actions.append(element);
    return element;
  };
  async function request(path: string, payload: Record<string, string | number>, post = false, signal = channelAbort.signal) {
    if (!isSameAccount()) throw new Error('充值账号已改变，重新打开充值界面');
    const values: Record<string, string | number> = { ...payload, timestamp: Math.floor(Date.now() / 1000) };
    const plain = Object.keys(values).sort().map(key => `${key}=${values[key]}`).join('');
    values.sign = md5(plain + 'IqCUMcHyvGTtw4ThpEky5jtjEl8PG0V5').toUpperCase();
    const requestAbort = new AbortController();
    const stopRequest = () => requestAbort.abort();
    abort.signal.addEventListener('abort', stopRequest, { once: true });
    signal.addEventListener('abort', stopRequest, { once: true });
    if (signal.aborted || abort.signal.aborted) stopRequest();
    const timeout = setTimeout(stopRequest, 15000);
    try {
      const query = new URLSearchParams(Object.entries(values).map(([key, value]) => [key, String(value)]));
      const response = await fetch(`https://ol-payment.sanguosha.com${path}${post ? '' : `?${query}`}`, {
        method: post ? 'POST' : 'GET',
        ...(post ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) } : {}),
        signal: requestAbort.signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer'
      });
      if (!response.ok) throw new Error('官方充值服务暂时不可用');
      return await response.json();
    } finally {
      clearTimeout(timeout);
      abort.signal.removeEventListener('abort', stopRequest);
      signal.removeEventListener('abort', stopRequest);
    }
  }
  async function start(channel: 'wechat' | 'alipay') {
    if (stopped || activeChannel === channel) return;
    activeChannel = channel;
    const currentGeneration = ++generation;
    channelAbort.abort();
    channelAbort = new AbortController();
    const signal = channelAbort.signal;
    const isCurrent = () => !stopped && currentGeneration === generation;
    clearTimeout(timer);
    for (const [name, button] of [['wechat', wechat], ['alipay', alipay]] as const) {
      const selected = name === channel;
      button.style.borderColor = selected ? '#bd7e40' : '#e1cfad';
      button.style.background = selected ? '#fff1d5' : '#fffdf7';
      button.setAttribute('aria-pressed', String(selected));
    }
    status.textContent = '正在连接官方收银台，请稍候…';
    status.style.color = '#87633b';
    content.replaceChildren();
    const loading = document.createElement('div');
    loading.textContent = '正在生成支付信息…';
    loading.style.cssText = 'padding:25px;color:#8a6e4b;font-size:13px';
    content.append(loading);
    try {
      const result = await request(`/v1/${channel}/qrcode/order/create`, { account, yb: yuanbao, server_id: 1100, channel: '210000' }, true, signal);
      if (!isCurrent()) return;
      const order = result.data;
      if (result.code !== 0 || !order?.order_id) throw new Error(result.msg || '官方下单失败');
      content.replaceChildren();
      if (channel === 'wechat') {
        if (!/^data:image\/(?:png|jpeg);base64,[a-z0-9+/=\r\n]+$/i.test(order.code_url)) throw new Error('二维码图片异常');
        const image = document.createElement('img');
        image.src = order.code_url;
        image.alt = '微信支付二维码';
        image.style.cssText = 'display:block;width:238px;height:238px;object-fit:contain';
        const card = document.createElement('div');
        card.style.cssText = PAYMENT_CARD_STYLE;
        const caption = document.createElement('div');
        caption.textContent = '请使用微信扫一扫完成支付';
        caption.style.cssText = PAYMENT_CAPTION_STYLE;
        card.append(image, caption);
        content.append(card);
      } else {
        const url = new URL(order.code_url);
        if (url.origin !== 'https://openapi.alipay.com' || url.pathname !== '/gateway.do' || url.username || url.password || url.searchParams.get('method') !== 'alipay.trade.page.pay') throw new Error('支付宝地址异常');
        const info = JSON.parse(url.searchParams.get('biz_content') || '{}');
        if (info.out_trade_no !== order.order_id || Number(info.total_amount) !== yuanbao / 100) throw new Error('支付宝订单金额异常');
        const frame = document.createElement('iframe');
        frame.src = url.href;
        frame.title = '支付宝官方收银台';
        frame.referrerPolicy = 'no-referrer';
        // 官方支付宝收银页的二维码内容采用固定尺寸；在与微信相同的画布内居中。
        frame.style.cssText = 'display:block;flex:none;width:168px;height:184px;margin:0;border:0;overflow:hidden;background:white;box-sizing:border-box';
        frame.setAttribute('scrolling', 'no');
        const qrArea = document.createElement('div');
        qrArea.style.cssText = 'display:flex;align-items:center;justify-content:center;width:238px;height:238px;background:white';
        qrArea.append(frame);
        const card = document.createElement('div');
        card.style.cssText = PAYMENT_CARD_STYLE;
        const caption = document.createElement('div');
        caption.textContent = '请使用支付宝扫一扫完成支付';
        caption.style.cssText = PAYMENT_CAPTION_STYLE;
        card.append(qrArea, caption);
        content.append(card);
      }
      status.textContent = channel === 'wechat'
        ? '二维码已生成。支付完成后请回到游戏核对元宝到账。'
        : '请在支付宝官方收银台完成支付，完成后回到游戏核对元宝到账。';
      const poll = async () => {
        if (!isCurrent()) return;
        if (!isSameAccount()) {
          content.replaceChildren();
          status.textContent = '充值账号已改变，重新打开充值界面';
          return;
        }
        if (Date.now() - startedAt > 600000) {
          content.replaceChildren();
          status.textContent = '订单已超时，关闭后重新生成二维码';
          return;
        }
        try {
          const response = await request(`/v1/${channel === 'wechat' ? 'wechatpay' : 'alipay'}/web/order/status`, { order_id: order.order_id }, false, signal);
          if (!isCurrent()) return;
          if (response.code === 0 && response.data?.order_status === 1) {
            content.replaceChildren();
            status.textContent = '支付成功，返回游戏核对元宝到账。';
            status.style.color = '#257a53';
            return;
          }
        } catch { if (!isCurrent()) return; }
        timer = setTimeout(poll, 4000);
      };
      const startedAt = Date.now();
      timer = setTimeout(poll, 4000);
    } catch (error) {
      if (!isCurrent()) return;
      activeChannel = null;
      wechat.style.borderColor = alipay.style.borderColor = '#e1cfad';
      wechat.style.background = alipay.style.background = '#fffdf7';
      wechat.setAttribute('aria-pressed', 'false');
      alipay.setAttribute('aria-pressed', 'false');
      content.replaceChildren();
      status.textContent = error instanceof Error ? error.message : '生成失败，请重试';
      status.style.color = '#aa382c';
    }
  }
  const wechat = button('微信支付', '微', '扫码完成支付', '#20a669', () => { void start('wechat'); });
  const alipay = button('支付宝', '支', '官方收银台支付', '#1677c9', () => { void start('alipay'); });
  body.append(summary, accountLine, sectionTitle, actions, status, content);
  panel.append(header, body, footer);
  overlay.append(panel);
  document.body.append(overlay);
  return close;
}
