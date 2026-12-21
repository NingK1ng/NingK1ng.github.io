import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publicationDates, versions } from '../src/lib/history.js';
import { waitForArticle } from '../src/lib/published-page.js';

test('real Git history skips a sealed entry, later edits and removal when dating a restored article', () => {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'blog-history-'));
  const file = 'index.md';
  try {
    process.chdir(dir);
    const git = (args, when) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
      env: { ...process.env, ...(when && { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when }) },
    });
    git(['init', '-q']);
    function commit(when, contents) {
      if (contents == null) unlinkSync(file);
      else writeFileSync(file, contents);
      git(['add', '-A']);
      git(['commit', '-qm', 'fixture'], when);
    }
    const first = '2026-12-16';
    const header = '---\ndate: "2026-12-16"\ncontinued: ["2026-12-18"]\n';
    commit('2026-12-16T10:00:00+08:00', header+'sealed: "private"\n---\n');
    commit('2026-12-19T00:55:00+08:00', header+'---\nfirst');
    commit('2026-12-19T08:39:00+08:00', header+'---\ncorrected');
    commit('2026-12-20T09:00:00+08:00', null);
    commit('2026-12-21T09:00:00+08:00', header+'---\nrestored');
    writeFileSync(file, header+'---\nworking copy');
    const history = versions(file);
    assert.equal(history.at(-1).text, 'working copy');
    assert.deepEqual(publicationDates(history, first, ['2026-12-21']), {
      day: '2026-12-18', days: [first, '2026-12-18'],
    });
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the original publication and writing range survive corrections and a second deployment', () => {
  const first = '2026-12-16';
  const history = [
    { time: Date.parse('2026-12-19T00:55:50+08:00'), publication: { date: first, days: ['2026-12-17', '2026-12-18'] } },
    { time: Date.parse('2026-12-19T08:38:59+08:00') },
  ];
  assert.deepEqual(publicationDates(history, first, ['2026-12-19']), {
    day: '2026-12-18', days: [first, '2026-12-17', '2026-12-18'],
  });
  assert.deepEqual(publicationDates([{time:Date.parse('2027-01-02T10:00:00Z'),publication:{date:first,days:[]}}],first,[]),
    {day:'2027-01-02',days:[first]});
});

test('an existing route returning HTTP 200 for the old article is not ready', async () => {
  const revision = 'b'.repeat(64);
  const replies = [null, 'a'.repeat(64), revision];
  const request = async () => {
    const next = replies.shift();
    return {ok: !!next, text: async () => '<article data-revision="' + next + '"></article>'};
  };
  const url = await waitForArticle('/science/2026-12-16/', revision, () => true, {request,sleep:async()=>{}});
  assert.ok(url.startsWith('/science/2026-12-16/?v=bbbbbbbbbbbb-'));
  assert.equal(replies.length, 0);
});

test('changing documents during a deployment cannot surface an old View link', async () => {
  let active = true;
  const revision = 'a'.repeat(64);
  const request = async () => {
    active = false;
    return {ok:true,text:async()=>'<article data-revision="' + revision + '"></article>'};
  };
  assert.equal(await waitForArticle('/fiction/2026-12-16/',revision,()=>active,{request,sleep:async()=>{}}), undefined);
});

test('slow video sites can become ready after three minutes without another submit', async () => {
  let elapsed = 0;
  const revision = 'c'.repeat(64);
  const url = await waitForArticle('/science/2026-12-16/', revision, () => true, {
    sleep: async ms => { if (elapsed < 120000) assert.ok(ms <= 5000); elapsed += ms; },
    request: async () => ({ ok: elapsed > 180000, text: () => '<article data-revision="' + revision + '"></article>' }),
  });
  assert.ok(url.startsWith('/science/2026-12-16/?v=cccccccccccc-'));
});
