import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRepo, freeFolder, withFrontMatter, splitFrontMatter } from '../src/lib/github.js';

// A repository in memory that answers like GitHub; `moveOnce` lets someone else commit between our read and our update.
function fakeGitHub() {
  const state = { ref: 'c0', commits: { c0: { tree: 't0', parents: [] } }, trees: { t0: {} }, blobs: {}, n: 0, moveOnce: false, calls: [] };
  const fetch = async (url, { method, body }) => {
    const path = url.replace(/^.*\/repos\/[^/]+\/[^/]+\//, '');
    const data = body ? JSON.parse(body) : null;
    state.calls.push(`${method} ${path.split('?')[0]}`);
    const reply = (status, json) => ({ status, ok: status < 400, json: async () => json });
    if (method === 'GET' && path === 'git/ref/heads/main') return reply(200, { object: { sha: state.ref } });
    if (method === 'GET' && path.startsWith('git/commits/')) return reply(200, { tree: { sha: state.commits[path.split('/')[2]].tree } });
    if (method === 'GET' && path.startsWith('contents/')) {
      const [p, query] = path.slice(9).split('?ref=');
      const tree = state.trees[state.commits[query].tree];
      const names = [...new Set(Object.keys(tree).filter((k) => k.startsWith(p + '/')).map((k) => k.slice(p.length + 1).split('/')[0]))];
      return names.length ? reply(200, names.map((name) => ({ name }))) : reply(404, {});
    }
    if (method === 'POST' && path === 'git/blobs') { const sha = `b${state.n++}`; state.blobs[sha] = Buffer.from(data.content, 'base64').toString(); return reply(201, { sha }); }
    if (method === 'POST' && path === 'git/trees') {
      const tree = { ...state.trees[data.base_tree] };
      for (const e of data.tree) { if (e.sha === null) delete tree[e.path]; else tree[e.path] = e.sha; }
      const sha = `t${state.n++}`; state.trees[sha] = tree; return reply(201, { sha });
    }
    if (method === 'POST' && path === 'git/commits') { const sha = `c${state.n++}`; state.commits[sha] = { tree: data.tree, parents: data.parents, message: data.message }; return reply(201, { sha }); }
    if (method === 'PATCH' && path === 'git/refs/heads/main') {
      if (state.moveOnce) {
        state.moveOnce = false;
        const other = `c${state.n++}`;
        state.commits[other] = { tree: 'tx', parents: [state.ref] };
        state.trees.tx = { ...state.trees[state.commits[state.ref].tree], 'content/science/2026-12-06/index.md': 'someone else' };
        state.ref = other;
      }
      if (state.commits[data.sha].parents[0] !== state.ref) return reply(422, {});
      state.ref = data.sha; return reply(200, {});
    }
    return reply(404, {});
  };
  const files = () => Object.fromEntries(Object.entries(state.trees[state.commits[state.ref].tree]).map(([p, sha]) => [p, state.blobs[sha] ?? sha]));
  return { state, fetch, files };
}

test('one commit carries every file', async () => {
  const gh = fakeGitHub();
  const repo = createRepo({ token: 't', fetch: gh.fetch });
  await repo.commit('Science 12.06', async () => [{ path: 'content/science/2026-12-06/index.md', content: '测试1' }, { path: 'content/science/2026-12-06/a.png', content: new Uint8Array([137, 80, 78, 71]) }]);
  assert.equal(gh.files()['content/science/2026-12-06/index.md'], '测试1');
  assert.equal(gh.state.calls.filter((c) => c.startsWith('PATCH')).length, 1);
});

test('a lost response after the ref advances is acknowledged without a second write', async () => {
  const gh = fakeGitHub();
  const repo = createRepo({ token: 'fixture', fetch: async (url, options) => {
    const response = await gh.fetch(url, options);
    if (options.method === 'PATCH') throw new TypeError('connection lost');
    return response;
  }});
  const commit = await repo.commit('Test', async () => [{path:'test.md', content:'测试1'}]);
  assert.equal(commit, gh.state.ref);
  assert.equal(gh.state.calls.filter(call => call.startsWith('PATCH')).length, 1);
});

test('permission withdrawn while uploading assets stops the final ref update', async () => {
  const gh = fakeGitHub();
  const repo = createRepo({ token: 'fixture', fetch: gh.fetch });
  const recheck = async () => {
    assert.ok(gh.state.calls.includes('POST git/trees'));
    throw Object.assign(new Error('withdrawn'), { code: 'WRITER_CHANGED' });
  };
  await assert.rejects(repo.commit('Test', async () => [{path:'test.md', content:'测试'}], 4, recheck),
    { code: 'WRITER_CHANGED' });
  assert.deepEqual(gh.files(), {});
  assert.equal(gh.state.calls.some(call => call.startsWith('PATCH')), false);
});

test('reads recover from a short outage, never retry a denied request, and have deadlines', async () => {
  let count = 0;
  const repo = createRepo({token:'fixture', fetch:async (_, opts) => {
    count++;
    assert.ok(opts.signal instanceof AbortSignal);
    if (count === 1) return {ok:false, status:503};
    if (count === 2) return {ok:true, status:200, json:async()=>({ok:true})};
    return {ok:false, status:403};
  }});
  assert.deepEqual(await repo.call('GET',''), {ok:true});
  await assert.rejects(repo.call('GET',''), {status:403});
  assert.equal(count, 3);
});

test('when someone commits first, the changes are prepared again on the new head', async () => {
  const gh = fakeGitHub();
  const repo = createRepo({ token: 't', fetch: gh.fetch });
  gh.state.moveOnce = true;
  let prepared = 0;
  await repo.commit('Science 12.06', async (head) => {
    prepared++;
    const folder = freeFolder(await repo.list('content/science', head.commit), '2026-12-06');
    return [{ path: `content/science/${folder}/index.md`, content: '测试2' }];
  });
  assert.equal(prepared, 2);
  assert.equal(gh.files()['content/science/2026-12-06/index.md'], 'someone else');
  assert.equal(gh.files()['content/science/2026-12-06-2/index.md'], '测试2');
});

test('folders and front matter', () => {
  assert.equal(freeFolder([], '2026-12-06'), '2026-12-06');
  assert.equal(freeFolder(['2026-12-06', '2026-12-06-2'], '2026-12-06'), '2026-12-06-3');
  const text = withFrontMatter({ title: '测"试": 1', sealed: '', continued: ['2026-12-04'] }, '正文\n');
  assert.equal(text, '---\ntitle: "测\\"试\\": 1"\ncontinued: ["2026-12-04"]\n---\n\n正文\n');
  assert.deepEqual(splitFrontMatter(text), { fields: { title: '测"试": 1', continued: ['2026-12-04'] }, body: '正文\n' });
  assert.deepEqual(splitFrontMatter('无前言'), { fields: {}, body: '无前言' });
});

test('409 retries only after observing a newer branch head', async () => {
  const gh = fakeGitHub();
  gh.state.moveOnce = true;
  const repo = createRepo({ token: 'fixture', fetch: async (...args) => {
    const response = await gh.fetch(...args);
    if (response.status === 422) response.status = 409;
    return response;
  } });
  await repo.commit('Test', async () => [{ path:'test.md', content:'测试1' }]);
  assert.equal(gh.files()['test.md'],'测试1');
  assert.equal(gh.state.calls.filter(call => call.startsWith('PATCH')).length,2);
  const broken = fakeGitHub();
  let attempts = 0;
  const stable = createRepo({ token: 'fixture', fetch: async (url, options) => {
    if (options.method !== 'PATCH') return broken.fetch(url,options);
    attempts++;
    return { ok:false, status:409 };
  } });
  await assert.rejects(stable.commit('Test', async () => [{ path:'test.md', content:'测试2' }]));
  assert.equal(attempts,1);
});

test('retry transient Git blob faults and observe GitHub backoff without replaying dispatch', async () => {
  const calls = [], waits = [];
  const replies = [
    new TypeError('offline'),
    { status: 201, ok: true, json: () => ({ sha: 'ok' }) },
    { status: 403, ok: false, headers: new Headers({ 'retry-after': '4' }) },
    { status: 200, ok: true, json: () => ({ ready: true }) },
    new DOMException('lost response', 'TimeoutError'),
    { status: 429, ok: false, headers: new Headers({ 'retry-after': '300' }) },
  ];
  const repo = createRepo({ token: 'fixture', sleep: async ms => waits.push(ms), fetch: async (url, opts) => {
    calls.push([url, opts.method, opts.body]);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  } });
  assert.equal((await repo.call('POST', 'git/blobs', { content: 'test' })).sha, 'ok');
  assert.deepEqual(calls[0], calls[1]);
  assert.ok((await repo.call('GET', 'git/trees/main')).ready);
  await assert.rejects(repo.call('POST', 'dispatches', {}), { name: 'TimeoutError' });
  await assert.rejects(repo.call('GET', ''), { code: 'GITHUB_RATE_LIMIT', retryAfter: 300000 });
  assert.deepEqual(waits, [350, 4000]);
  assert.equal(calls.filter(([url]) => url.endsWith('/dispatches')).length, 1);
});
