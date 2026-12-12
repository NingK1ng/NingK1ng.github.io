import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { countWritten, inserted, writingDay, writtenByDay, continuationOf, shortDay } from '../src/lib/writing.js';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/counting.json', import.meta.url), 'utf8'));
const at = (iso) => Date.parse(iso);

test('counting units match the shared fixture', () => {
  for (const c of fixtures.count) assert.equal(countWritten(c.text), c.n, c.text);
});

test('insertions match the shared fixture', () => {
  for (const c of fixtures.inserted) assert.equal(inserted(c.before, c.after), c.n, `${c.before} -> ${c.after}`);
});

test('a writing day starts at 04:00 Beijing time', () => {
  assert.equal(writingDay(at('2026-11-23T00:15:00+08:00')), '2026-11-22');
  assert.equal(writingDay(at('2026-11-23T03:59:59+08:00')), '2026-11-22');
  assert.equal(writingDay(at('2026-11-23T04:00:00+08:00')), '2026-11-23');
});

test('continuing an old piece counts only what was added that day', () => {
  const days = writtenByDay([
    { time: at('2026-11-22T23:00:00+08:00'), text: '林中有雪。' },
    { time: at('2026-11-23T00:30:00+08:00'), text: '林中有雪。夜里很静。' },
    { time: at('2026-11-29T22:00:00+08:00'), text: '林中有雪。夜里很静。又下雪了。' },
  ], '2026-11-22');
  assert.deepEqual([...days], [['2026-11-22', 8], ['2026-11-29', 4]]);
});

test('a version committed later than its date is filed under that date', () => {
  const days = writtenByDay([{ time: at('2026-12-06T10:00:00+08:00'), text: '旧文。' }], '2025-06-27');
  assert.deepEqual([...days], [['2025-06-27', 2]]);
});

test('labels', () => {
  assert.equal(shortDay('2026-11-22'), '11.22');
  assert.equal(continuationOf('2026-11-22', '2026-12-04'), '续-11.22');
  assert.equal(continuationOf('2025-11-22', '2026-01-04'), '续-2025.11.22');
});

test('switching math mode never counts escaped spaces or digits as extra writing', () => {
  const before = '测试1 $x_i$ 测试2';
  const after = '测试1 \n\n$$\nx_i\n$$\n\n&#x20;测试2';
  assert.equal(countWritten(before), 6);
  assert.equal(countWritten(after), countWritten(before));
  assert.equal(inserted(before, after), 0);
  assert.equal(countWritten('测试1 $x$&#x32;'), 4);
  assert.equal(countWritten('测试1&#32;测试2'), 6);
});
