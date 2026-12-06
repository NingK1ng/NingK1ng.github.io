// Totals of everything written in 白 for each writing day, for the Fiction heatmap.
// Only dates and numbers are written out; titles and text stay on the Mac.
// Later 白 exports this file itself when it publishes; this script serves local preview.
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { countWritten, writingDay } from '../src/lib/writing.js';

const SWIFT_EPOCH = Date.UTC(2001, 0, 1); // 白 stores dates as seconds from 2001-01-01
const store = join(homedir(), 'Library/Application Support/留白/topic-writing.json');

const totals = {};
for (const writing of JSON.parse(readFileSync(store, 'utf8'))) {
  const written = countWritten(writing.body ?? '');
  if (written === 0) continue;
  const day = writingDay(SWIFT_EPOCH + writing.createdAt * 1000);
  totals[day] = (totals[day] ?? 0) + written;
}
const sorted = Object.fromEntries(Object.entries(totals).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(new URL('../data/fiction-activity.json', import.meta.url), JSON.stringify(sorted, null, 2) + '\n');
console.log(`${Object.keys(sorted).length} writing days, ${Object.values(sorted).reduce((a, b) => a + b, 0)} characters`);
