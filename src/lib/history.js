// For notes written on the site, each submit creates a version in git.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { relative } from 'node:path';
import { splitFrontMatter } from './github.js';
import { entryDates, writingDay } from './writing.js';

export const articleRevision = path => createHash('sha256').update(readFileSync(path)).digest('hex');

// A correction after publication still counts toward the day's writing.
// Only the first public version sets the byline and the original writing span.
export function publicationDates(history, first, continued) {
  const published = history.find(v => v.publication);
  if (!published) return entryDates(first, continued);
  const { date, days } = published.publication;
  return { day: writingDay(published.time), days: entryDates(date ?? first, days).days };
}

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
const body = (text) => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');

/** Committed versions of a file, oldest first, then the working copy when it differs (local edits not yet committed). */
export function versions(path) {
  path = relative(process.cwd(), path);
  const list = [];
  let published = false;
  try {
    const log = git(['log', '--format=%H %ct', '--', path]).trim();
    for (const line of log ? log.split('\n').reverse() : []) {
      const [sha, seconds] = line.split(' ');
      try {
        const source = git(['show', `${sha}:${path}`]);
        const version = { time: Number(seconds) * 1000, text: body(source) };
        if (!published) {
          const { fields } = splitFrontMatter(source);
          if (!fields.sealed) {
            version.publication = { date: fields.date, days: Array.isArray(fields.continued) ? fields.continued : [] };
            published = true;
          }
        }
        list.push(version);
      } catch { /* the commit that deleted it */ }
    }
  } catch { /* not a git checkout */ }
  try {
    const current = body(readFileSync(path, 'utf8'));
    if (list.length === 0 || list[list.length - 1].text !== current) list.push({ time: Date.now(), text: current });
  } catch { /* deleted */ }
  return list;
}
