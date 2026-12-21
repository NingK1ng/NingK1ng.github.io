import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createVideoPublisher, MAX_VIDEO_BYTES, normalizeVideos, planVideo, PROJECT_CAPACITY, videoSource, VIDEO_PROJECTS } from '../src/lib/video-storage.js';
import { importPublic, normalizeNote, writerMetadata } from '../src/lib/writer-sync.js';

const bytes = new Uint8Array(48);
bytes.set([102,116,121,112], 4);
const poster = new Uint8Array([255,216,255,0,255,217]);
const video = { id: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
const note = { id:'fixture', day:'2026-12-12', title:'测试1', body:'测试2', section:'science', visibility:'public', videos:[video] };
const entry = (path,size) => ({ path, size, type:'blob' });
const tree = (...items) => ({ tree:items, truncated:false });
const stored = tree(entry(video.id + '.mp4', video.size),entry(video.id + '.jpg', poster.length));
const catalog = (a,b) => [{ project: VIDEO_PROJECTS[0], tree:a },{ project: VIDEO_PROJECTS[1], tree:b }];
const full = tree(entry('existing', PROJECT_CAPACITY - bytes.length));

test('capacity includes the cover and matching videos are reused across projects', () => {
  assert.equal(planVideo(catalog(full,tree()), video, poster.length).asset.project, VIDEO_PROJECTS[1]);
  assert.equal(planVideo(catalog(full,full),video,poster.length), undefined);
  const existing = planVideo(catalog(tree(),stored), video, poster.length);
  assert.ok(existing.found);
  assert.equal(existing.asset.project, VIDEO_PROJECTS[1]);
  assert.throws(()=>planVideo(catalog({truncated:true},tree()),video),{code:'VIDEO_UNAVAILABLE'});
  assert.equal(videoSource({...existing.asset,project:'../other'}),null);
  assert.equal(videoSource({...existing.asset,id:'../../private'}),null);
  assert.equal(videoSource({...existing.asset,provider:'other'}),null);
});

test('private notes keep only validated, unique references and never dispatch', async()=>{
  const publish = createVideoPublisher({ request:()=>assert.fail('network'), loadVideo:()=>assert.fail('read') });
  assert.throws(()=>normalizeVideos([{...video,size:MAX_VIDEO_BYTES+1}]),{code:'VIDEO_LIMIT'});
  assert.throws(()=>normalizeVideos([{...video,id:'bad'}]),{code:'VIDEO_FORMAT'});
  for (const visibility of ['sealed','trashed','draft']) {
    const n = normalizeNote({...note,visibility, section:visibility==='sealed'?'fiction':'science', reason:'测试1', videos:[{...video,data:'bytes'},video]});
    assert.deepEqual(n.videos,[video]);
    assert.deepEqual(writerMetadata(n).videos,[video]);
    assert.deepEqual(await publish(n),[]);
  }
});

test('a missing relay workflow fails before the first upload or polling delay', async () => {
  const request = async (url, options) => {
    assert.equal(options.method, 'GET');
    if (url.includes('blog-videos-')) return { status: 200, ok: true, json: () => tree() };
    assert.ok(url.endsWith('/bai-relay/contents/.github/workflows/blog-video.yml?ref=main'));
    return { status: 404, ok: false };
  };
  const publish = createVideoPublisher({ request, loadVideo: async () => ({ bytes, poster }),
    sleep: () => assert.fail('waiting for a missing workflow') });
  await assert.rejects(publish(note), { code: 'VIDEO_UNAVAILABLE' });
});

test('public writer sends only relay blobs, verifies both files without credentials, deduplicates and imports',async()=>{
  const calls=[]; let dispatched=false;
  const request=async (url,o)=>{
    const u=new URL(url),path=u.pathname;
    calls.push([o.method,path]);
    const result=(obj,status=200)=>({ok:status>=200&&status<300,status,json:()=>obj});
    if (o.method==='HEAD') {
      assert.equal(u.host,'ningk1ng.github.io'); assert.equal(o.credentials,'omit'); assert.equal(o.headers,undefined);
      return result(null);
    }
    assert.equal(u.host,'api.github.com');assert.equal(o.headers.Authorization,'Bearer fixture');
    if (path.includes('blog-videos-01')) return result(full);
    if (path.includes('blog-videos-02')) return result(dispatched?stored:tree());
    assert.ok(path.includes('bai-relay/'));
    if (path.endsWith('/contents/.github/workflows/blog-video.yml')) return result({type:'file',sha:'b'.repeat(40)});
    const data=JSON.parse(o.body);
    if (path.endsWith('/blobs')) {
      assert.ok([bytes,poster].some(b=>Buffer.from(b).equals(Buffer.from(data.content,'base64'))));
      return result({sha:'f'.repeat(40)});
    }
    assert.ok(path.endsWith('/dispatches'));
    assert.equal(data.client_payload.id,video.id);
    assert.equal(data.event_type,'publish-blog-video');
    assert.equal(data.client_payload.chunks.length,1);
    dispatched=true; return result(null,204);
  };
  const progress = [];
  const publish=createVideoPublisher({token:'fixture',request,loadVideo:async()=>({bytes,poster}),sleep:async()=>{},
    onVideoProgress: step => progress.push(step)});
  const output=await publish(note);
  assert.deepEqual(progress, [
    {phase:'upload',sent:0,total:1}, {phase:'upload',sent:1,total:1},
    {phase:'publishing'}, {phase:'ready'},
  ]);
  assert.equal(output[0].project,VIDEO_PROJECTS[1]);
  assert.equal(calls.filter(([m])=>m==='HEAD').length,2);
  const before=calls.length;
  assert.deepEqual(await publish(note),output);
  assert.deepEqual(await createVideoPublisher({})(note,output),output);
  assert.equal(calls.length,before);
  const restored=await importPublic('fixture','science',note.day,'---\nvideos: '+JSON.stringify(output)+'\n---\n\n测试1');
  assert.deepEqual(restored.videos,[video]);
});

test('corrupt file, missing local content and failed Pages deployment leave the article uncommitted',async()=>{
  const request=async (url,o)=>{assert.equal(o.method,'GET');return {ok:true,status:200,json:()=>tree()};};
  await assert.rejects(createVideoPublisher({request})(note),{code:'VIDEO_MISSING'});
  const changed=bytes.slice();changed[20]=5;
  await assert.rejects(createVideoPublisher({request,loadVideo:async()=>({bytes:changed,poster})})(note),{code:'VIDEO_MISSING'});
  await assert.rejects(createVideoPublisher({sleep:async()=>{},request:async(url,o)=>o.method==='HEAD'?{ok:false,status:404}:{ok:true,status:200,json:()=>stored}})(note),{code:'VIDEO_PENDING'});
});

test('an HTML fallback and a truncated MP4 are not proof that the media is live', async () => {
  for (const headers of [
    { 'content-type': 'text/html' },
    { 'content-type': 'video/mp4', 'content-length': String(video.size - 1) },
  ]) {
    const request = async (url, o) => o.method !== 'HEAD' ? {ok:true,status:200,json:()=>stored}
      : new Response(null, { headers: url.includes('.mp4?') ? headers : { 'content-type':'image/jpeg' } });
    await assert.rejects(createVideoPublisher({ sleep:async()=>{}, request })(note), {code:'VIDEO_PENDING'});
  }
});

test('web publication survives a lost dispatch response, waits for both Git files, then leaves Pages to CI', async () => {
  let dispatched = 0, polls = 0;
  const request = async (url, opts) => {
    assert.notEqual(opts.method, 'HEAD');
    const ok = value => ({ status: 200, ok: true, json: () => value });
    if (url.includes('blog-videos-01')) {
      if (!dispatched) return ok(tree());
      return ok(++polls === 1 ? tree(entry(video.id + '.mp4', video.size)) : stored);
    }
    if (url.includes('blog-videos-02')) return ok(tree());
    if (url.includes('blog-video.yml')) return ok({ type: 'file', sha: 'e'.repeat(40) });
    if (url.endsWith('/git/blobs')) return ok({ sha: 'e'.repeat(40) });
    assert.ok(url.endsWith('/dispatches'));
    dispatched++;
    throw new TypeError('lost response');
  };
  const publish = createVideoPublisher({ request, sleep: async () => {}, verifyOnDeploy: true,
    loadVideo: async () => ({ bytes, poster }) });
  const [asset] = await publish(note);
  assert.equal(asset.id, video.id);
  assert.equal(polls, 2);
  assert.equal(dispatched, 1);
});

test('a failed upload resumes from confirmed parts and cannot dispatch a changed draft', async () => {
  const data = new Uint8Array(6 * 1024 * 1024 + 128);
  data.set(bytes);
  const clip = { id: createHash('sha256').update(data).digest('hex'), size: data.length };
  const draft = { ...note, videos: [clip] };
  const uploads = new Map();
  let first = 0, rest = 0, failed = true, sent = 0, changed = true;
  const request = async (url, opts) => {
    const ok = value => ({ status: 200, ok: true, json: () => value });
    if (url.includes('blog-videos-')) return ok(sent && url.includes('blog-videos-01')
      ? tree(entry(clip.id + '.mp4', clip.size), entry(clip.id + '.jpg', poster.length)) : tree());
    if (url.includes('blog-video.yml')) return ok({ type: 'file', sha: 'e'.repeat(40) });
    const body = JSON.parse(opts.body);
    if (url.endsWith('/git/blobs')) {
      if (body.content.length > 1000) {
        first++;
        return ok({ sha: 'a'.repeat(40) });
      }
      if (body.content.length > 100) {
        rest++;
        if (failed) return { status: 503, ok: false };
      }
      return ok({ sha: 'b'.repeat(40) });
    }
    assert.ok(url.endsWith('/dispatches'));
    assert.deepEqual(body.client_payload.chunks, ['a'.repeat(40), 'b'.repeat(40)]);
    sent++;
    return { status: 204, ok: true };
  };
  const send = () => createVideoPublisher({ request, uploads, verifyOnDeploy: true, sleep: async () => {},
    loadVideo: async () => ({ bytes: data, poster }),
    verifyCurrent: async () => { if (changed) throw Object.assign(new Error(), { code: 'WRITER_CHANGED' }); },
  })(draft);
  await assert.rejects(send(), { code: 'VIDEO_UPLOAD' });
  assert.equal(rest, 3);
  failed = false;
  await assert.rejects(send(), { code: 'WRITER_CHANGED' });
  assert.equal(sent, 0);
  changed = false;
  await send();
  assert.equal(first, 1);
  assert.equal(rest, 4);
  assert.equal(sent, 1);
  assert.equal(uploads.size, 0);
});

test('deploy gate refuses 404, fallback HTML, incomplete video, missing headers or missing cover', async () => {
  const { waitForVideos } = await import('../scripts/wait-for-videos.mjs');
  const asset = { ...video, project: VIDEO_PROJECTS[0], provider: 'github-pages' };
  let pass = 0;
  const request = async (url, opts) => {
    assert.equal(opts.credentials, 'omit');
    assert.equal(opts.method, 'HEAD');
    assert.equal(opts.headers, undefined);
    const movie = url.includes('.mp4?');
    if (pass === 0 || (!movie && pass === 4)) return new Response(null, { status: 404 });
    if (pass === 1) return new Response(null);
    return new Response(null, { headers: {
      'Content-Type': pass === 2 ? 'text/html' : movie ? 'video/mp4' : 'image/jpeg',
      'Content-Length': String(movie ? video.size - Number(pass === 3) : poster.length),
    } });
  };
  const sleep = async () => { pass++; };
  await assert.rejects(waitForVideos([asset], { request, sleep, attempts: 5 }), /Media not ready/);
  assert.equal(pass, 4);
  await waitForVideos([asset], { request, sleep, attempts: 2 });
  assert.equal(pass, 5);
});
