import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindWriterVoice } from '../src/lib/writer-voice.js';

function fixture(request, options = {}) {
  const button = new EventTarget();
  button.dataset = { stopLabel: 'Stop' };
  button.setAttribute = () => {};
  const saved = [], reported = [], calls = [];
  let partial = '';
  const target = {
    beginVoice() { partial = ''; return true; },
    voiceBuffer: () => partial,
    updateVoice(value) { partial = value; },
    endVoice(text) { saved.push(text); },
  };
  const voice = bindWriterVoice(button, {
    editor: () => target, canStart: () => true, label: 'TypeWhisper',
    status: message => { if (message) reported.push(message); }, failed: () => 'interrupted',
    command: async (action, id) => { calls.push(action); return request(action, id); },
    pollMs: 3, processingMs: 500, commandMs: 300, ...options,
  });
  const start = () => button.dispatchEvent(new Event('click'));
  return { start, voice, saved, button, reported, calls };
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
test('a late result cannot finish another session and stop can return the final text', async () => {
  let delayed, generation = 0;
  const f = fixture(async action => {
    if (action === 'start') { generation++; return { status: 'recording' }; }
    if (action === 'stop') return { status: 'completed', text: generation === 1 ? '测试1' : '测试2' };
    if (generation === 1) return new Promise(resolve => { delayed = resolve; });
    return { status: 'recording' };
  });
  f.start(); await sleep(10);
  await Promise.all([f.voice.finish(), f.voice.finish()]);
  f.start(); await sleep(8);
  delayed({ status: 'completed', text: '测试1' });
  await sleep(9); assert(f.voice.active);
  await f.voice.finish();
  assert.deepEqual(f.saved, ['测试1','测试2']);
  assert.equal(f.calls.filter(action => action === 'stop').length, 2);
});
test('only polling is retried on a temporary read error', async () => {
  let n = 0;
  const f = fixture(action => {
    if (action === 'result') {
      if (++n === 1) throw new Error('offline');
      return { status:'completed', text:'测试2' };
    }
    return {status: action === 'stop' ? 'processing' : 'recording'};
  });
  f.start(); assert(await f.voice.finish());
  assert.deepEqual(f.saved, ['测试2']);
  assert.deepEqual(f.calls.sort(), ['result','result','start','stop']);
  assert.deepEqual(f.reported, []);
});
test('a stuck finalizer recovers the last non-empty partial and releases the editor', async () => {
  let n=0;
  const f = fixture(action => action === 'start' ? {status:'recording'} :
    { status: 'processing', partial: n++ ? ' ' : '测试1' }, {processingMs:40});
  f.start(); await sleep(12);
  assert.equal(await f.voice.finish(),false);
  assert.deepEqual(f.saved, ['测试1']);
  assert.equal(f.button.disabled, false);assert(!f.voice.active);
  assert.deepEqual(f.reported,['interrupted']);
});
test('failed start completes repeated finish requests without submitting any stops', async () => {
  const f=fixture(async () => { throw new Error('workflow'); });
  f.start(); const result=await Promise.all([f.voice.finish(), f.voice.finish()]);
  assert.deepEqual(result,[false,false]); assert.deepEqual(f.calls,['start']);
  assert.equal(f.button.dataset.phase,'idle');
});
