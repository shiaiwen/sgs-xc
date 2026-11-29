import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBackgroundUploadQueue } from '../src/features/skin-background/background-upload-queue.ts';

async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('queue did not finish');
}

test('retry automatically after a transient error and process one file at a time', async () => {
  let attempts = 0;
  let active = 0;
  let peak = 0;
  const completed = [];
  const queue = createBackgroundUploadQueue(async (account, id) => {
    active++; peak = Math.max(peak, active);
    try {
      await new Promise(resolve => setTimeout(resolve, 2));
      if (++attempts === 1) throw new Error('temporary offline');
      completed.push(`${account}:${id}`);
    } finally { active--; }
  }, 5);
  try {
    queue.enqueue('first-account', 'one');
    queue.enqueue('second-account', 'two');
    queue.enqueue('first-account', 'one');
    await until(() => completed.length === 2);
    assert.deepEqual(completed.sort(), ['first-account:one', 'second-account:two']);
    assert.equal(attempts, 3);
    assert.equal(peak, 1);
  } finally { await queue.dispose(); }
});

test('cancel and dispose prevent queued work and future retries', async () => {
  let attempts = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const queue = createBackgroundUploadQueue(async () => { attempts++; await gate; }, 5);
  queue.enqueue('account', 'one');
  queue.enqueue('account', 'two');
  await until(() => attempts === 1);
  await queue.cancel('account', 'two');
  release();
  await queue.dispose();
  queue.enqueue('account', 'three');
  assert.equal(attempts, 1);
});
