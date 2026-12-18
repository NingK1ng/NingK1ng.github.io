import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { countWritten, inserted, writingDay, writtenByDay, entryDates, writingRange, shortDay } from '../src/lib/writing.js';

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

test('one date on the left, a range on the right and all writing days still linked', () => {
  const { day, days } = entryDates('2026-12-16', ['2026-12-18', '2026-12-17', '2026-12-18', '2026-12-15']);
  assert.deepEqual(days, ['2026-12-16', '2026-12-17', '2026-12-18']);
  assert.equal(shortDay(day), '12.18');
  assert.equal(writingRange(days[0], day), '12.16–12.18');
});

test('single dates need no range, gaps add no links, cross-year dates are explicit', () => {
  const once = entryDates('2026-11-22');
  assert.equal(shortDay(once.day), '11.22');
  assert.equal(writingRange(once.days[0], once.day), '');
  const next = entryDates('2025-12-30', ['2026-01-04']);
  assert.deepEqual(next.days, ['2025-12-30', '2026-01-04']);
  assert.equal(writingRange(next.days[0], next.day), '2025.12.30–2026.01.04');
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
