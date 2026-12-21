import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from '@milkdown/kit/prose/model';
import { EditorState, TextSelection } from '@milkdown/kit/prose/state';
import { observeTypedInput } from '../src/lib/typed-input.js';
import { dictatedInsertion } from '../src/scripts/voice-origin.js';

const schema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { content: 'inline*' },
    text: { group: 'inline' },
    math_inline: { group: 'inline', inline: true, content: 'text*' },
  },
  marks: { inlineCode: {} },
});

function fixture() {
  const listeners = [];
  const counts = [];
  const clipboard = {
    addEventListener(name, fn, { signal }) {
      assert.equal(name, 'clipboardchange');
      this.change = timeStamp => { if (!signal.aborted) fn({ isTrusted: true, timeStamp }); };
    },
  };
  const root = {
    ownerDocument: { defaultView: { navigator: { clipboard } } },
    addEventListener(name, fn, capture = false) { listeners.push({ name, fn, capture }); },
  };
  let state = EditorState.create({ schema });
  let eligible = true;
  const reset = observeTypedInput(root, (_, units) => counts.push(units), () => eligible, () => {
    const before = state;
    return () => dictatedInsertion(before, state);
  });
  function emit(type, timeStamp, props = {}, commit) {
    const event = { target: root, isTrusted: true, timeStamp, ...props };
    const run = phase => listeners.filter(l => l.name === type && l.capture === phase).forEach(l => l.fn(event));
    run(true);
    commit?.();
    run(false);
  }
  function placeholder() {
    emit('compositionstart', 0);
    emit('compositionupdate', 0, { data: '\u200b' });
    emit('input', 1, { inputType: 'insertCompositionText', isComposing: true, data: '\u200b' });
    emit('compositionupdate', 1, { data: '' });
    emit('input', 2, { inputType: 'deleteContentBackward' });
    emit('compositionend', 2, { data: '', isTrusted: false });
  }
  function shortcut(at = 28, up = 29) {
    const v = { key: 'v', code: 'KeyV', metaKey: true };
    emit('keydown', at, v);
    emit('keyup', up, v);
  }
  function paste(text, types = ['text/plain'], props = {}) {
    emit('paste', 35, { clipboardData: { types }, ...props }, () => {
      if (text) state = state.apply(state.tr.insertText(text));
    });
  }
  return { counts, clipboard, reset, emit, placeholder, shortcut, paste, exclude: () => { eligible = false; } };
}

test('Mac Chrome Chatterfly trace counts one actual insertion, not its transient composition or duplicate input', async () => {
  const f = fixture();
  f.placeholder();
  f.shortcut();
  f.paste('测试1 测试2');
  await Promise.resolve();
  f.emit('input', 37, { inputType: 'insertFromPaste' });
  f.emit('input', 38, { inputType: 'historyUndo' });
  f.emit('input', 39, { inputType: 'historyRedo' });
  f.paste('测试1');
  assert.deepEqual(f.counts, [6]);
  await Promise.resolve();
  f.emit('beforeinput', 91, { inputType: 'insertText' });
  f.emit('input', 91, { inputType: 'insertText', data: '测试2' });
  assert.deepEqual(f.counts, [6, 3]);
});

test('physical Cmd+V, context paste, drop, stale shortcuts and other paste formats stay excluded', () => {
  for (const action of [
    f => f.emit('contextmenu', 31),
    f => f.emit('drop', 31),
    f => f.emit('pointerdown', 31),
    f => f.emit('focusout', 31),
    f => f.reset(),
    f => f.exclude(),
  ]) {
    const f = fixture();
    f.placeholder();
    f.shortcut();
    action(f);
    f.paste('测试1');
    f.clipboard.change?.(380);
    assert.deepEqual(f.counts, []);
  }
  for (const types of [['text/plain', 'text/html'], ['Files'], ['text/uri-list'], []]) {
    const f = fixture();
    f.placeholder();
    f.shortcut();
    f.paste('测试1', types);
    assert.deepEqual(f.counts, []);
  }
  const f = fixture();
  f.paste('测试1');
  f.placeholder();
  f.emit('keydown', 10, { key: 'Meta', metaKey: true });
  f.shortcut();
  f.paste('测试1');
  f.emit('keyup', 100, { key: 'Meta' });
  f.shortcut();
  f.emit('paste', 650, { clipboardData: { types: ['text/plain'] } });
  assert.deepEqual(f.counts, []);
});

test('do not count a rejected paste, scripted paste, or a TypeWhisper preview', () => {
  for (const [text, props] of [
    ['', {}], ['测试1', { isTrusted: false }], ['测试2', { target: { closest: () => true } }],
  ]) {
    const f = fixture();
    f.placeholder();
    f.shortcut();
    f.paste(text, ['text/plain'], props);
    assert.deepEqual(f.counts, []);
  }
});

test('without IME placeholder, require a quick command release and clipboard restore in the same draft', () => {
  const f = fixture();
  f.shortcut();
  f.paste('测试1');
  f.clipboard.change(40);
  assert.deepEqual(f.counts, []);
  f.clipboard.change(380);
  f.clipboard.change(400);
  assert.deepEqual(f.counts, [3]);
  for (const reason of ['switch', 'slow', 'late', 'physical']) {
    const g = fixture();
    if (reason === 'physical') g.emit('keydown', 4, { key: 'Meta', metaKey: true });
    g.shortcut(28, reason === 'slow' ? 170 : 29);
    g.paste('测试1');
    if (reason === 'switch') g.reset();
    g.clipboard.change?.(reason === 'late' ? 1500 : 380);
    assert.deepEqual(g.counts, []);
  }
});

test('an empty IME cancellation cannot swallow a subsequent keystroke or count the candidate twice', () => {
  const f = fixture();
  f.placeholder();
  f.emit('input', 20, { inputType: 'insertText', data: '测' });
  f.emit('compositionstart', 100);
  f.emit('input', 106, { inputType: 'insertCompositionText', data: '试', isComposing: true });
  f.emit('compositionend', 107, { data: '试' });
  f.emit('input', 108, { inputType: 'insertText', data: '试' });
  assert.deepEqual(f.counts, [1, 1]);
});

test('only replacement prose counts, excluding earlier and later text, inline code and math', () => {
  const initial = EditorState.create({ schema });
  const full = initial.apply(initial.tr.insertText('测试1测试2'));
  const before = full.apply(full.tr.setSelection(TextSelection.create(full.doc, 3, 5)));
  const after = before.apply(before.tr.insertText('测试2'));
  assert.equal(dictatedInsertion(before, after), '测试2');
  assert.equal(dictatedInsertion(before, before), '');
  const code = schema.text('a', [schema.mark('inlineCode')]);
  const math = schema.node('math_inline', null, schema.text('b'));
  const p = schema.node('paragraph', null, [code, schema.text('测试1'), math]);
  const mixed = initial.apply(initial.tr.replaceSelectionWith(p));
  assert.equal(dictatedInsertion(initial, mixed), '测试1');
});
