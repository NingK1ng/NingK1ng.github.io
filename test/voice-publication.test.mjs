import assert from 'node:assert/strict';
import test from 'node:test';
import { splitFrontMatter, toBase64 } from '../src/lib/github.js';
import { openDraftIndex, readDraftIndex, sealDraftIndex } from '../src/lib/writer-sync.js';
import { countVoiceByDay, reconcileVoice } from '../src/lib/voice-count.js';
import { PRIVATE_REPO, liveCounts, previousDictation, readWriterDrafts, readWriterNote, readWriterTrash, syncActivity, syncPrivate, syncPublic, synchronizeWriter } from '../src/lib/writer-sync.js';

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

test('background check-ins share only totals, replay once and never sync an article', async () => {
  const { request, privateFiles, publicFiles } = repositories();
  const token = 'fixture';
  const event = count => ({ section: 'science', day, count });
  const check = events => syncActivity({ token, request, events, notes: [note] });
  await check({ a: event(5) });
  await check({ b: event(4) });
  const result = await check({ a: event(6) });
  await check({ a: event(5) });
  assert.deepEqual([...publicFiles.keys()], [paths.typing]);
  assert.deepEqual([...privateFiles.keys()].sort(), ['index.json', 'key.json']);
  assert.deepEqual(JSON.parse(publicFiles.get(paths.typing)).science, { [day]: 10 });
  assert.deepEqual(liveCounts(result.counts, result.activity, {a: event(8)}).science, { [day]: 12 });
  const draft = { ...note, voice: null, visibility: 'draft' };
  let state = {};
  const submit = visibility => synchronizeWriter({token,request,state,primaryId:note.id,notes:[{...draft,visibility}],
    events: { a: event(8) }, apply: async () => [], persist: async next => {state=next;} });
  await submit('draft');
  assert(!publicFiles.has(paths.article));
  await submit('public');
  assert.equal(JSON.parse(publicFiles.get(paths.typing)).science[day], 12);
  const saved = publicFiles.get(paths.article);
  const encrypted = privateFiles.get('drafts/' + note.id + '.json');
  await check({ b: event(7) });
  assert.equal(JSON.parse(publicFiles.get(paths.typing)).science[day], 15);
  assert.equal(publicFiles.get(paths.article), saved);
  assert.equal(privateFiles.get('drafts/' + note.id + '.json'), encrypted);
});

test('recover only marked draft speech, never pasted prose or already published speech', async () => {
  const { request, publicFiles } = repositories();
  const token = 'fixture';
  const draft = { ...note, visibility: 'draft', body: '测试1以及复制来的文字' };
  const events = await previousDictation([draft, note, {...draft,id:'old',slug:day}, {...draft,id:'paste',voice:null}]);
  assert.deepEqual(Object.values(events), [{section: 'science', day, count: 2}]);
  await syncActivity({token, request, events});
  await syncActivity({token, request, events});
  const posted = await syncPublic({token, request, events, notes:[note]});
  assert.deepEqual(posted.voiceTotals.science, {});
  assert.deepEqual(JSON.parse(publicFiles.get(paths.typing)).science, { [day]: 2 });
});

test('draft lists are private, scoped to a column, and read without fetching bodies', async () => {
  const { request, privateFiles } = repositories();
  const token = 'fixture';
  const draft = { ...note, id: 'draft1', title: '仅本人可见', body: '不公开正文', visibility: 'draft' };
  const fiction = { ...draft, id: 'draft2', section: 'fiction', title: '' };
  await syncPrivate({ token, request, notes: [
    note, draft, fiction, { ...draft, visibility: 'trashed', id: 'discarded' },
    { ...fiction, id: 'sealed', visibility: 'sealed', reason: '不公开' },
  ] });
  const list = section => readWriterDrafts({ token, request: (url, options) => {
    assert(!url.includes('/contents/drafts/'));
    return request(url, options);
  } }, section);
  assert.deepEqual(await list('science'), [{ id: draft.id, day, title: draft.title }]);
  assert.deepEqual(await list('fiction'), [{ id: fiction.id, day, title: '' }]);
  assert.equal((await readWriterNote({token, request}, draft.id)).body, draft.body);
  assert(![...privateFiles.values()].some(s => s.includes(draft.title) || s.includes(draft.body)));
  await assert.rejects(readWriterDrafts({ token: 'other', request }, 'science'));
  await assert.rejects(readWriterDrafts({ token, request: async () => ({
    ok: true, status: 200, json: async () => ({ private: false }),
  }) }, 'science'), { status: 403 });
});

test('the encrypted column cache follows confirmed saves and is bound to the unlocking token', async () => {
  const { request } = repositories();
  const token = 'local-test';
  const science = { ...note, visibility: 'draft', body: '正文', title: '私密标题' };
  const fiction = { ...science, section: 'fiction', id: 'fiction1' };
  const first = await syncPrivate({ token, request, primaryId: science.id, notes: [science, fiction] });
  const rows = await readDraftIndex({ token, request });
  assert.deepEqual(first.draftIndex, rows);
  assert.equal(rows.length, 2);
  assert(!JSON.stringify(rows).includes(science.body));
  const sealed = await sealDraftIndex(token, rows);
  assert(!sealed.includes(science.title));
  assert.deepEqual((await openDraftIndex(token, sealed)).rows, rows);
  await assert.rejects(openDraftIndex('different-token', sealed));
  const next = await syncPrivate({ token, request, primaryId: science.id,
    notes: [{ ...science, base: first.revisions[science.id], visibility: 'trashed' }] });
  assert.deepEqual(next.draftIndex.map(row => row.id), [fiction.id]);
});

test('only the chosen note is sent, edited, withdrawn and republished at its original address', async () => {
  const { request, publicFiles } = repositories();
  const token = 'fixture';
  let state = {};
  const send = (chosen, other) => synchronizeWriter({
    token, request, state, notes: [chosen, other], primaryId: chosen.id, events: {},
    apply: async incoming => { assert.deepEqual(incoming, []); return []; },
    persist: async value => { state = value; },
  });
  const draft = { ...note, id: 'private1', visibility: 'draft', title: '未发布', body: '草稿正文' };
  const dirty = { ...note, body: '尚未准备公开的修改' };
  const original = await send(note, draft);
  assert.equal(original.outcome[note.id].visibility, 'public');
  const live = publicFiles.get(paths.article);
  const saved = await send(draft, dirty);
  assert.equal(saved.outcome[draft.id].visibility, 'draft');
  assert.equal(publicFiles.get(paths.article), live);
  assert.equal((await readWriterNote({token, request}, note.id)).body, note.body);
  assert(![...publicFiles.values()].some(s => s.includes(draft.id) || s.includes(draft.title) || s.includes(draft.body)));
  const revised = { ...note, body: '修改后的正文' };
  await send(revised, draft);
  assert(publicFiles.get(paths.article).includes(revised.body));
  await send({ ...revised, visibility: 'draft' }, draft);
  assert(!publicFiles.has(paths.article));
  assert.equal((await readWriterDrafts({ token, request }, 'science')).length, 2);
  const restored = await send(revised, draft);
  assert.equal(restored.outcome[note.id].slug, original.outcome[note.id].slug);
  assert(publicFiles.get(paths.article).includes(revised.body));
  assert.equal((await readWriterDrafts({ token, request }, 'science')).length, 1);
});

test('a later correction changes the revision, not the dates, URL or check-in day', async () => {
  const { request, publicFiles } = repositories();
  const publish = (n,events={}) => syncPublic({token:'fixture',request,notes:[n],events});
  const continued = ['2026-12-12', '2026-12-13'];
  const original = await publish({...note,continued});
  const later = '2026-12-16';
  const updated = await publish({...note,day:later,continued:[later],body:'测试2'}, {
    edit:{section:'science',day:later,count:2},
  });
  const {fields,body} = splitFrontMatter(publicFiles.get(paths.article));
  assert.equal(fields.date,day);
  assert.deepEqual(fields.continued,continued);
  assert.equal(body.trim(),'测试2');
  assert.equal(updated.outcome[note.id].slug,original.outcome[note.id].slug);
  assert.notEqual(updated.outcome[note.id].revision,original.outcome[note.id].revision);
  assert.equal(updated.counts.science[later],2);
});

test('external prose edits retain surviving Han and exclude newly copied text', () => {
  const input = { text: '测试1 ABC 测试2', ranges: [[0, 2, day], [8, 10, day]] };
  assert.deepEqual(countVoiceByDay(reconcileVoice(input, '测试1 ABC 测2 test')), { [day]: 3 });
  assert.deepEqual(countVoiceByDay(reconcileVoice(input, '数字'.repeat(2000) + input.text)), { [day]: 4 });
  assert.deepEqual(countVoiceByDay({ text: '𠮷A12', ranges: [[0, 5, day]] }), { [day]: 1 });
});

test('a failed first publication remains recoverable as a private draft in a second browser', async () => {
  const { request: original, publicFiles } = repositories();
  const token = 'fixture';
  let state = {}, fail = true;
  const request = (url, opts) => {
    if (fail && !url.includes(PRIVATE_REPO) && opts.method === 'POST') throw Error('offline');
    return original(url, opts);
  };
  const save = () => synchronizeWriter({token,request,notes:[note],state,primaryId:note.id,
    apply:async()=>[],persist:async value=>{state=value;}});
  await assert.rejects(save(), /offline/);
  assert.equal(publicFiles.size,0);
  assert.deepEqual((await readDraftIndex({token, request})).map(row=>row.id),[note.id]);
  assert.equal((await readWriterNote({token,request},note.id)).body,note.body);
  fail = false;
  assert.deepEqual((await save()).draftIndex,[]);
  assert.deepEqual(await readDraftIndex({token,request}),[]);
  await save();
  assert.equal([...publicFiles.keys()].filter(key=>key.endsWith('/index.md')).length,1);
});

test('the trash list never downloads unrelated published or draft attachments', async () => {
  const {request} = repositories();
  const token = 'fixture';
  const trash = {...note,id:'discarded',visibility:'trashed'};
  await syncPrivate({token,request,notes:[note,trash]});
  const result = await readWriterTrash({token,request:(url,opts)=>{
    assert(!url.includes('/drafts/fixture.json'));
    return request(url,opts);
  }});
  assert.deepEqual(result.map(item=>item.id),['discarded']);
});

test('a missing local image copy cannot delete a still-referenced published asset', async () => {
  const { request, publicFiles } = repositories();
  const image = 'img-abcd.png';
  const key = 'content/science/' + day + '/' + image;
  const upload = n => syncPublic({token:'fixture',request,notes:[n],events:{}});
  const original = {...note,body:'![](./'+image+')',assets:{[image]:toBase64('image')}};
  await upload(original);
  await upload({...original,body:original.body+' 测试2',assets:{}});
  assert.equal(publicFiles.get(key),'image');
  await upload({...original,body:'测试2',assets:{}});
  assert.equal(publicFiles.has(key),false);
});

test('an older device must not publish a note another device made private during the save', async () => {
  const { request, publicFiles } = repositories();
  const token = 'fixture';
  let first = true;
  await assert.rejects(synchronizeWriter({ token,request,state:{},notes:[note],primaryId:note.id,events:{},
    apply: async () => [], persist: async state => {
      if (!first) return;
      first = false;
      await syncPrivate({token,request,existingKey:state.key,notes:[{...note,visibility:'draft',base:state.bases[note.id]}]});
    },
  }), {code:'WRITER_CHANGED'});
  assert(!publicFiles.has(paths.article));
  assert.equal((await readWriterNote({token,request},note.id)).visibility,'draft');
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

test('a retry cannot overwrite a subsequently edited conflict copy', async () => {
  const { request } = repositories();
  const sync = notes => syncPrivate({ token: 'fixture', request, notes });
  await sync([note]);
  const concurrent = { ...note, title: '测试2' };
  const fork = await sync([concurrent]);
  const id = fork.conflicts[note.id];
  const later = { ...fork.notes[id], body: '测试2', base:fork.revisions[id] };
  await sync([later]);
  const repeated = await sync([concurrent]);
  assert.equal(repeated.notes[id].body,'测试2');
  assert.notEqual(repeated.conflicts[note.id], id);
  assert.equal(repeated.notes[repeated.conflicts[note.id]].body,'测试1');
  const again = await sync([concurrent]);
  assert.deepEqual(again.conflicts,repeated.conflicts);
});
test('a removed post and a second post from the same day keep distinct paths when both return', async () => {
  const { publicFiles,request } = repositories();
  const send = notes => syncPublic({token:'fixture',request,notes,events:{}});
  const other={...note,id:'fixture2',body:'测试2'};
  await send([note]);
  await send([{...note,visibility:'draft'}]);
  const result=await send([other,note]);
  assert.notEqual(result.outcome[note.id].slug,result.outcome[other.id].slug);
  assert.equal([...publicFiles.keys()].filter(key=>key.endsWith('index.md')).length,2);
});
test('invalid calendar dates and repeated draft identities cannot change the private store', async () => {
  const { request,privateFiles }=repositories();
  const sync=notes=>syncPrivate({token:'fixture',request,notes});
  await assert.rejects(sync([{...note,day:'2026-02-30'}]));
  await assert.rejects(sync([note,{...note,title:'测试2'}]));
  assert.equal(privateFiles.size,0);
});
test('a wrapped key without the draft index cannot initialize a new, empty history',async()=>{
  const {request,privateFiles}=repositories();
  await syncPrivate({token:'fixture',request,notes:[note]});
  privateFiles.delete('index.json');
  await assert.rejects(syncPrivate({token:'fixture',request,notes:[]}));
  assert(!privateFiles.has('index.json'));
});

test('a remote change to visibility alone must be applied and retained locally', async () => {
  const {request}=repositories();
  const token='fixture';
  const original = await syncPrivate({token,request,notes:[note]});
  const revised = {...note,visibility:'draft',day:'2026-12-10',base:original.revisions[note.id]};
  await syncPrivate({token,request,notes:[revised]});
  let received, saved;
  const result=await synchronizeWriter({token,request,notes:[note],state:{bases:original.revisions},events:{},
    apply:async incoming => {received=incoming;return [];},
    persist:async value=>{saved=value;}});
  assert.deepEqual(result.received,[note.id]);
  assert.equal(received[0].body,note.body);
  assert.equal(saved.metadata[note.id].visibility,'draft');
  assert.equal(saved.metadata[note.id].day,'2026-12-10');
});

test('video sharing, cross-device pending edits and last-reference withdrawal preserve body and privacy', async()=>{
  const {request:mock, publicFiles} = repositories();
  const retirements=[];
  const video={id:'a'.repeat(64),size:100};
  const request=async(url,options)=>{
    if(url.includes('contents/.github/workflows/blog-video.yml')) return {status:200,ok:true,json:()=>({type:'file',sha:'b'.repeat(40)})};
    if(url.endsWith('/dispatches')) {
      retirements.push(JSON.parse(options.body).client_payload.retire);
      return {status:204,ok:true};
    }
    if(options.method==='HEAD')return {status:200,ok:true};
    if(url.includes('blog-videos-'))return {status:200,ok:true,json:()=>({tree:[
      {path:video.id+'.mp4',type:'blob',size:100},{path:video.id+'.jpg',type:'blob',size:9}]})};
    return mock(url,options);
  };
  const upload=(notes,primaryId)=>syncPublic({token:'fixture',request,notes,primaryId,events:{}});
  const a={...note,videos:[video]},b={...note,id:'fixture2',day:'2026-12-12',videos:[video]};
  await upload([a,b],b.id);
  assert.ok(!publicFiles.has(paths.article));
  await upload([a],a.id);
  assert.ok(publicFiles.get(paths.article).includes(video.id));
  await upload([{...a,visibility:'trashed'}],a.id);
  assert.ok(!publicFiles.has(paths.article));
  assert.deepEqual(retirements,[]);
  await upload([{...b,videos:[]}],b.id);
  assert.deepEqual(retirements,[[video.id]]);
  assert.ok(![...publicFiles.values()].join('').includes(video.id));
});

test('a failed retirement survives the public change, rechecks references and retries without republishing', async () => {
  const { request: mock, publicFiles } = repositories();
  let state = {}, available = false;
  const video = { id: 'd'.repeat(64), size: 144 };
  const retired = [];
  const request = async (url, options) => {
    if (url.includes('contents/.github/workflows/blog-video.yml')) return available
      ? { status: 200, ok: true, json: () => ({ type: 'file', sha: 'b'.repeat(40) }) }
      : { status: 404, ok: false };
    if (url.endsWith('/dispatches')) {
      retired.push(...JSON.parse(options.body).client_payload.retire);
      return { status: 204, ok: true };
    }
    if (options.method === 'HEAD') return { status: 200, ok: true };
    if (url.includes('blog-videos-')) return { status: 200, ok: true, json: () => ({ tree: [
      { path: video.id+'.mp4', type: 'blob', size: 144 }, { path: video.id+'.jpg', type: 'blob', size: 9 }] }) };
    return mock(url, options);
  };
  const send = videos => synchronizeWriter({ token: 'fixture', request, state, notes: [{ ...note, videos }],
    primaryId: note.id, apply: async () => [], persist: async next => { state = next; } });
  await send([video]);
  await send([]);
  assert(!publicFiles.get(paths.article).includes(video.id));
  assert.deepEqual(retired, []);
  assert.deepEqual(state.pendingRetire, [video.id]);
  available = true;
  await send([video]);
  assert.deepEqual(retired, []);
  available = false;
  await send([]);
  available = true;
  await send([]);
  await send([]);
  assert.deepEqual(retired, [video.id]);
  assert.deepEqual(state.pendingRetire, []);
});

test('syncing another draft does not overwrite a locally protected video edit',async()=>{
  const {request}=repositories();
  const prior=await syncPrivate({token:'fixture',request,notes:[note],events:{}});
  let saved,applied;
  await synchronizeWriter({token:'fixture',request,state:{key:prior.key},notes:[],events:{},protectedIds:[note.id],
    apply:async received=>{applied=received;return []},persist:async value=>{saved=value}});
  assert.deepEqual(applied,[]);
  assert.equal(saved.bases[note.id],undefined);
});

test('a multi-day web article and its stored clip commit once while video Pages is building', async () => {
  const { request: backend, publicFiles } = repositories();
  const video = { id: 'e'.repeat(64), size: 82713249 };
  const body = '测试1'.repeat(1334);
  const original = { ...note, body, voice: null, continued: ['2026-12-12', '2026-12-13'],
    assets: { 'img-a.png': toBase64('a'), 'img-b.png': toBase64('b'), 'img-c.png': toBase64('c') },
    videos: [video] };
  let state = {}, updates = 0, lookup = 0;
  const request = async (url, opts) => {
    assert.notEqual(opts.method, 'HEAD');
    assert.ok(!url.endsWith('/dispatches'));
    if (url.includes('blog-videos-')) {
      lookup++;
      return { ok: true, status: 200, json: () => ({ tree: url.includes('blog-videos-01') ? [
        { path: video.id + '.mp4', type: 'blob', size: video.size },
        { path: video.id + '.jpg', type: 'blob', size: 32058 },
      ] : [] }) };
    }
    if (opts.method === 'PATCH' && !url.includes(PRIVATE_REPO)) updates++;
    return backend(url, opts);
  };
  const submit = () => synchronizeWriter({ token: 'fixture', request, primaryId: original.id,
    verifyOnDeploy: true, state, notes: [original], events: {},
    apply: async () => [], persist: async next => { state = next; } });
  const first = await submit();
  const second = await submit();
  assert.deepEqual(first.outcome, second.outcome);
  assert.equal(updates, 1);
  assert.equal(lookup, 2);
  const published = splitFrontMatter(publicFiles.get(paths.article));
  assert.equal(published.body.trim(), body);
  assert.deepEqual(published.fields.continued, original.continued);
  assert.equal(published.fields.videos.length, 1);
  assert.equal(published.fields.videos[0].id, video.id);
  assert.equal([...publicFiles.keys()].filter(p => p.endsWith('.png')).length, 3);
});
