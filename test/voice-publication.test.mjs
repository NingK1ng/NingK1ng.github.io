import assert from 'node:assert/strict';
import test from 'node:test';
import { toBase64 } from '../src/lib/github.js';
import { countVoiceByDay, reconcileVoice } from '../src/lib/voice-count.js';
import { PRIVATE_REPO, readWriterTrash, syncPrivate, syncPublic } from '../src/lib/writer-sync.js';

const day = '2026-12-11';
const note = {
  id: 'fixture', section: 'science', day, title: '测试1', body: '测试1', visibility: 'public',
  voice: { text: '测试1', ranges: [[0, 2, day]] },
};
const paths = {
  article: 'content/science/' + day + '/index.md',
  speech: 'data/voice-activity.json',
  typing: 'data/typed-activity.json',
};

function repositories() {
  const privateFiles = new Map();
  const publicFiles = new Map();
  const blobs = new Map();
  const trees = new Map();
  let sha = 0;
  const reply = (data, status = 200) => ({ status, ok: status < 400, json: async () => data });
  const fetch = async (url, { method, body }) => {
    const [, , owner, name, ...rest] = new URL(url).pathname.split('/');
    const path = rest.join('/');
    const confidential = owner + '/' + name === PRIVATE_REPO;
    const files = confidential ? privateFiles : publicFiles;
    const data = body ? JSON.parse(body) : null;
    if (path === '') return reply({ private: confidential });
    if (method === 'GET' && path.startsWith('git/ref/heads/')) return reply({ object: { sha: 'current' } });
    if (method === 'GET' && path.startsWith('git/commits/')) return reply({ tree: { sha: 'base' } });
    if (method === 'GET' && path.startsWith('contents/')) {
      const name = path.slice('contents/'.length);
      if (files.has(name)) return reply({ content: toBase64(files.get(name)) });
      const links = [...files.keys()].filter(k => k.startsWith(name + '/')).map(k => k.slice(name.length + 1).split('/')[0]);
      return links.length ? reply([...new Set(links)].map(name => ({ name }))) : reply(null, 404);
    }
    if (method === 'POST' && path === 'git/blobs') {
      const id = String(++sha);
      blobs.set(id, Buffer.from(data.content, 'base64').toString());
      return reply({ sha: id });
    }
    if (method === 'POST' && path === 'git/trees') {
      const id = String(++sha);
      trees.set(id, data.tree);
      return reply({ sha: id });
    }
    if (method === 'POST' && path === 'git/commits') {
      for (const entry of trees.get(data.tree)) {
        if (entry.sha === null) files.delete(entry.path);
        else files.set(entry.path, blobs.get(entry.sha));
      }
      return reply({ sha: String(++sha) });
    }
    if (method === 'PATCH' && path.startsWith('git/refs/heads/')) return reply({});
    throw new Error('Unexpected request ' + method + ' ' + path);
  };
  return { request: fetch, privateFiles, publicFiles };
}

test('external prose edits retain surviving Han and exclude newly copied text', () => {
  const input = { text: '测试1 ABC 测试2', ranges: [[0, 2, day], [8, 10, day]] };
  assert.deepEqual(countVoiceByDay(reconcileVoice(input, '测试1 ABC 测2 test')), { [day]: 3 });
  assert.deepEqual(countVoiceByDay(reconcileVoice(input, '数字'.repeat(2000) + input.text)), { [day]: 4 });
  assert.deepEqual(countVoiceByDay({ text: '𠮷A12', ranges: [[0, 5, day]] }), { [day]: 1 });
});

test('publishing replaces speech totals and moving to trash keeps the body private', async () => {
  const { request, privateFiles, publicFiles } = repositories();
  const token = 'fixture';
  const events = { fixture: { section: 'science', day, count: 3 } };
  const upload = (notes) => syncPublic({ token, request, notes, events });
  const original = await syncPrivate({ token, request, notes: [note], events });
  await upload([note]);
  await upload([note]);
  assert.deepEqual(JSON.parse(publicFiles.get(paths.speech)).science, { [day]: 2 });
  assert.deepEqual(JSON.parse(publicFiles.get(paths.typing)).science, { [day]: 3 });
  assert(!publicFiles.get(paths.article).includes('ranges'));

  const updated = { ...note, body: '测1', voice: { text: '测1', ranges: [[0, 1, day]] } };
  const saved = await syncPrivate({ token, request, existingKey: original.key,
    notes: [{ ...updated, base: original.revisions[note.id] }], events });
  await upload([updated]);
  assert.deepEqual(JSON.parse(publicFiles.get(paths.speech)).science, { [day]: 1 });

  const trashed = { ...updated, visibility: 'trashed' };
  await syncPrivate({ token, request, existingKey: saved.key,
    notes: [{ ...trashed, base: saved.revisions[note.id] }], events });
  const receipt = await upload([trashed]);
  assert.equal(receipt.outcome[note.id].visibility, 'trashed');
  assert(!publicFiles.has(paths.article));
  assert.deepEqual(JSON.parse(publicFiles.get(paths.speech)).science, {});
  assert.deepEqual(JSON.parse(publicFiles.get(paths.typing)).science, { [day]: 3 });
  assert(![...privateFiles.values()].some(file => file.includes(updated.body)));
  const inTrash = await readWriterTrash({ token, request });
  assert.equal(inTrash[0].body, updated.body);
  assert.equal(inTrash[0].visibility, 'trashed');
  assert(inTrash[0].privateRevision);
});

test('new trash drafts and sealed Fiction add no public speech counts', async () => {
  const { request, publicFiles } = repositories();
  const notes = [
    { ...note, visibility: 'trashed' },
    { ...note, id: 'fiction-fixture', section: 'fiction', visibility: 'sealed', reason: '测试2' },
  ];
  const result = await syncPublic({ token: 'fixture', request, notes, events: {} });
  assert.equal(result.outcome[note.id].visibility, 'trashed');
  assert(!publicFiles.has(paths.article));
  assert(!publicFiles.has(paths.speech));
  assert.deepEqual(result.voiceTotals, { science: {}, fiction: {} });
});
