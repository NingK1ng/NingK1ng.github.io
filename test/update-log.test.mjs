import test from 'node:test';
import assert from 'node:assert/strict';
import { chain, dayLabel, saveNote } from '../src/lib/update-log.js';
import { heatmapGrid, spanStart, yearShade } from '../src/lib/heatmap.js';

// Every day from the 20th down to the 9th was written; those named also have a sentence.
const days = (...said) => Array.from({ length: 12 }, (_, i) => ({ day: `2026-12-${String(20 - i).padStart(2, '0')}`, said: said.includes(20 - i) }));

test('the chain runs four days past the oldest sentence and fades out', () => {
  assert.deepEqual([...chain(days(18, 16), '')], [
    ['2026-12-20', 1], ['2026-12-19', 1], ['2026-12-18', 1], ['2026-12-17', 1], ['2026-12-16', 1],
    ['2026-12-15', 0.8], ['2026-12-14', 0.55], ['2026-12-13', 0.35], ['2026-12-12', 0.18],
  ]);
  assert.deepEqual([...chain(days(), '').values()], [0.8, 0.55, 0.35, 0.18]);
  assert.equal(chain([], '').size, 0);
});

test('the chain keeps to the days of the calendars', () => {
  assert.deepEqual([...chain(days(18, 10), '2026-12-17')], [
    ['2026-12-20', 1], ['2026-12-19', 1], ['2026-12-18', 1], ['2026-12-17', 0.8],
  ]);
  assert.deepEqual([...chain(days(18, 10), '2026-12-10').values()], Array(11).fill(1));
});

test('the chain starts on the first day of the calendar and shares its shades', () => {
  const today = '2026-12-22';
  const counts = { '2025-12-01': 9000, '2026-12-01': 10, '2026-12-02': 20, '2026-12-03': 30, '2026-12-04': 40 };
  const shade = yearShade(counts, today);
  assert.equal(spanStart(5, today), '2026-11-23');
  assert.equal(heatmapGrid({ key: 'month', weeks: 5 }, today, counts, new Set(), shade).cells[0].day, spanStart(5, today));
  assert.deepEqual([0, 10, 20, 30, 40].map(shade), [0, 1, 2, 3, 4]);
});

test('a date names its year only after a year', () => {
  assert.equal(dayLabel('2026-12-28', '2027-01-03'), '12.28');
  assert.equal(dayLabel('2026-01-02', '2027-01-03'), '2026.01.02');
});

function repo(files) {
  const commits = [];
  return {
    files, commits,
    read: async (path) => files[path] ?? null,
    commit: async (message, prepare) => {
      const changes = await prepare({ commit: 'head' });
      if (!changes.length) return;
      commits.push(message);
      for (const change of changes) {
        if (change.remove) delete files[change.path];
        else files[change.path] = change.content;
      }
    },
  };
}
const path = 'data/updates/2026-12-16.json';

test('a sentence can be added to a past day, changed and taken away', async () => {
  const client = repo({});
  await saveNote(client, '2026-12-16', 'fiction', '', '下雨');
  assert.equal(client.files[path], '{\n  "fiction": "下雨"\n}\n');
  await saveNote(client, '2026-12-16', 'science', '', '改到第三稿');
  await saveNote(client, '2026-12-16', 'fiction', '下雨', '下雨，写得很慢');
  assert.deepEqual(JSON.parse(client.files[path]), { fiction: '下雨，写得很慢', science: '改到第三稿' });
  await saveNote(client, '2026-12-16', 'science', '改到第三稿', '');
  assert.deepEqual(JSON.parse(client.files[path]), { fiction: '下雨，写得很慢' });
  await saveNote(client, '2026-12-16', 'fiction', '下雨，写得很慢', '');
  assert.equal(path in client.files, false);
  assert.deepEqual(new Set(client.commits), new Set(['Updates 2026-12-16']));
});

test('a sentence changed elsewhere is never overwritten', async () => {
  const client = repo({ [path]: '{ "science": "别处写的" }' });
  await assert.rejects(saveNote(client, '2026-12-16', 'science', '', '这里写的'), /conflict/);
  assert.deepEqual(JSON.parse(client.files[path]), { science: '别处写的' });
  await saveNote(client, '2026-12-16', 'science', '', '别处写的');
  assert.equal(client.commits.length, 0);
});
