import { test } from 'node:test';
import assert from 'node:assert/strict';
import { typedInput } from '../src/lib/typed-input.js';
import { activityTotals, mergeActivity, normalizeNote } from '../src/lib/writer-sync.js';

test('committed input follows the writing day and counts a Latin word once', () => {
  let now = Date.parse('2026-12-11T03:59:59+08:00');
  const entries = [];
  const reader = typedInput((day, count) => entries.push({ day, count }), () => now);
  reader.insert('测试1');
  now += 2000;
  for (const part of 'test') reader.insert(part);
  reader.reset();
  reader.insert('测试2');
  assert.deepEqual(entries, [
    { day: '2026-12-10', count: 3 },
    { day: '2026-12-11', count: 1 },
    { day: '2026-12-11', count: 3 },
  ]);
});

test('replayed counters and continuation days are counted once', () => {
  const first = { "fixture-science": { section: 'science', day: '2026-12-11', count: 3 } };
  const next = { "fixture-science": { section: 'science', day: '2026-12-11', count: 4 } };
  assert.deepEqual(activityTotals(mergeActivity(first, next, first)), {
    science: { '2026-12-11': 4 }, fiction: {},
  });
  const draft = normalizeNote({
    id: 'fixture-science', section: 'science', day: '2026-12-10', title: '测试1', body: '测试2',
    visibility: 'sealed', reason: '测试1', continued: ['2026-12-10', '2026-12-11', '2026-12-11'],
  });
  assert.deepEqual(draft.continued, ['2026-12-11']);
  assert.equal(draft.visibility, 'draft');
  assert.equal(draft.reason, '');
});
