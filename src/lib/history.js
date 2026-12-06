// Every version of a Science note comes from git: each submit from the write page is a commit.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
const body = (text) => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');

/** Committed versions of a file, oldest first, then the working copy when it differs (local edits not yet committed). */
export function versions(path) {
  const list = [];
  try {
    const log = git(['log', '--format=%H %ct', '--', path]).trim();
    for (const line of log ? log.split('\n').reverse() : []) {
      const [sha, seconds] = line.split(' ');
      try { list.push({ time: Number(seconds) * 1000, text: body(git(['show', `${sha}:${path}`])) }); } catch { /* the commit that deleted it */ }
    }
  } catch { /* not a git checkout */ }
  try {
    const current = body(readFileSync(path, 'utf8'));
    if (list.length === 0 || list[list.length - 1].text !== current) list.push({ time: Date.now(), text: current });
  } catch { /* deleted */ }
  return list;
}
