import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyAnniversaryAssistItems } from '../src/features/anniversary-assist/daily-bind-list-verify.ts';

const now = Date.now();
const host = {
  setTimeout: (callback, milliseconds) => setTimeout(callback, Math.min(milliseconds, 50)),
  clearTimeout,
};

class MutableListManager {
  static LIST_CHANGE = 'list';
  static GetBindTimeSeconds(entry) { return entry.seconds; }
  listeners = [];
  calls = [];
  state = { loaded: true, loading: false, refreshing: false, generation: 4,
    list: [], nextCursor: 'old-cursor', hasMore: false, totalCount: 0 };
  constructor(pages) { this.pages = pages; }
  on(event, owner, callback) { this.listeners.push({ event, owner, callback }); }
  off(event, owner, callback) { this.listeners = this.listeners.filter(listener => listener.callback !== callback); }
  GetListState() { return this.state; }
  RequestList(actId, direction, refresh) {
    this.calls.push({ direction, refresh });
    const page = this.pages[refresh ? 0 : this.calls.length - 1];
    this.state.loading = true;
    if (refresh) { this.state.generation++; this.state.refreshing = true; }
    queueMicrotask(() => {
      Object.assign(this.state, { loaded: true, loading: false, refreshing: false,
        list: refresh ? page.list.slice() : [...this.state.list, ...page.list],
        nextCursor: page.cursor ?? '', hasMore: Boolean(page.cursor), totalCount: page.totalCount });
      if (refresh) this.state.generation++;
      if (page.changeGeneration) this.state.generation++;
      for (const { callback } of this.listeners.slice()) callback(actId, direction);
    });
  }
}

const item = (direction = 2) => ({ id: 'job:give', otherAccountId: '1568727573', direction,
  since: now - 60_000, until: now + 60_000, checkMissing: direction === 2 });
const record = { otherUid: '1568727573', seconds: Math.floor(now / 1000) };

for (const direction of [2, 1]) {
  test(`accept refreshed direction ${direction} when the game reuses its list state object`, async () => {
    const manager = new MutableListManager([{ list: [record], totalCount: 1 }]);
    const originalState = manager.state;
    const result = await verifyAnniversaryAssistItems(manager, [item(direction)], () => true, host);
    assert.equal(manager.state, originalState);
    assert.deepEqual(result, [{ id: 'job:give', otherAccountId: record.otherUid, direction, bindTime: record.seconds * 1000 }]);
    assert.deepEqual(manager.calls, [{ direction, refresh: true }]);
    assert.equal(manager.listeners.length, 0);
  });
}

test('continue through mutable cursors to find a record on the third page', async () => {
  const manager = new MutableListManager([
    { list: [{ otherUid: 'other-1', seconds: record.seconds }], cursor: 'second', totalCount: 3 },
    { list: [{ otherUid: 'other-2', seconds: record.seconds }], cursor: 'third', totalCount: 3 },
    { list: [record], totalCount: 3 },
  ]);
  const result = await verifyAnniversaryAssistItems(manager, [item()], () => true, host);
  assert.equal(result.length, 1);
  assert.equal(manager.calls.length, 3);
  assert.deepEqual(manager.calls.map(call => call.refresh), [true, false, false]);
  assert.equal(manager.listeners.length, 0);
});

test('reject a later page from a replaced generation without reporting a missing record', async () => {
  const manager = new MutableListManager([
    { list: [], cursor: 'second', totalCount: 1 },
    { list: [record], totalCount: 1, changeGeneration: true },
  ]);
  assert.deepEqual(await verifyAnniversaryAssistItems(manager, [item()], () => true, host), []);
  assert.equal(manager.listeners.length, 0);
});

test('an unmatched incoming list does not claim that the sender failed', async () => {
  const manager = new MutableListManager([{ list: [], totalCount: 0 }]);
  assert.deepEqual(await verifyAnniversaryAssistItems(manager, [item(1)], () => true, host), []);
  assert.equal(manager.listeners.length, 0);
});
