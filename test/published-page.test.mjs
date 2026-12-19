import assert from 'node:assert/strict';
import test from 'node:test';
import { publicationDates } from '../src/lib/history.js';
import { waitForArticle } from '../src/lib/published-page.js';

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
