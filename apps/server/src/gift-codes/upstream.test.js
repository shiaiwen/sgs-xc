import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchUpstreamGiftCodes, giftCodeUpstreamUrl } from './upstream.js';

test('configured upstream account preserves existing query parameters', () => {
  const previous = { url: process.env.GIFT_CODE_UPSTREAM_URL, id: process.env.GIFT_CODE_UPSTREAM_ACCOUNT_ID };
  try {
    process.env.GIFT_CODE_UPSTREAM_URL = 'https://example.com/codes?source=test&accountId=old';
    process.env.GIFT_CODE_UPSTREAM_ACCOUNT_ID = '123456789';
    const url = new URL(giftCodeUpstreamUrl());
    assert.equal(url.searchParams.get('accountId'), '123456789');
    assert.equal(url.searchParams.get('source'), 'test');
  } finally {
    for (const [key, value] of Object.entries({ GIFT_CODE_UPSTREAM_URL: previous.url, GIFT_CODE_UPSTREAM_ACCOUNT_ID: previous.id })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('new account list supports empty results and normalizes codes', async () => {
  for (const [codes, expected] of [[[], []], [[{ code: ' first ' }, 'first', 'second'], ['first', 'second']]]) {
    const result = await fetchUpstreamGiftCodes({
      url: 'https://example.com/codes', accountId: '123456789',
      fetcher: async (url, init) => {
        assert.equal(new URL(url).searchParams.get('accountId'), '123456789');
        assert.equal(init.method, 'GET');
        assert.equal(init.body, undefined);
        return Response.json({ ok: true, codes });
      }
    });
    assert.deepEqual(result, expected);
  }
});

test('empty HTTP responses and malformed lists stay failures', async () => {
  for (const response of [new Response(null, { status: 204 }), Response.json({ ok: true }), Response.json({ ok: false, codes: [] }), Response.json({ codes: [{}] })]) {
    await assert.rejects(fetchUpstreamGiftCodes({ fetcher: async () => response }));
  }
});
