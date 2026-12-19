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
