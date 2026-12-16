import { remarkStringifyOptionsCtx } from '@milkdown/kit/core';
import { toggleMark, wrapIn } from '@milkdown/kit/prose/commands';
import { closeHistory } from '@milkdown/kit/prose/history';
import { NodeRange } from '@milkdown/kit/prose/model';
import { Selection } from '@milkdown/kit/prose/state';
import { liftTarget } from '@milkdown/kit/prose/transform';
import { $markSchema, $nodeSchema, $remark } from '@milkdown/kit/utils';
import { remarkWriterFormat, writerFormatHandlers } from '../lib/writer-format.js';

const highlight = $markSchema('writerHighlight', () => ({
  inclusive: false,
  parseDOM: [{ tag: 'mark' }],
  toDOM: () => ['mark', 0],
  parseMarkdown: {
    match: node => node.type === 'writerHighlight',
    runner(state, node, type) {
      state.openMark(type).next(node.children).closeMark(type);
    },
  },
  toMarkdown: {
    match: mark => mark.type.name === 'writerHighlight',
    runner(state, mark) { state.withMark(mark, 'writerHighlight'); },
  },
}));

const box = $nodeSchema('writerBox', () => ({
  content: 'block+',
  group: 'block',
  defining: true,
  parseDOM: [{ tag: 'div.writer-box' }],
  toDOM: () => ['div', { class: 'writer-box' }, 0],
  parseMarkdown: {
    match: node => node.type === 'writerBox',
    runner(state, node, type) { state.openNode(type).next(node.children).closeNode(); },
  },
  toMarkdown: {
    match: node => node.type.name === 'writerBox',
    runner(state, node) { state.openNode('writerBox').next(node.content).closeNode(); },
  },
}));

export function addPaperFormats(editor) {
  editor.config(ctx => ctx.update(remarkStringifyOptionsCtx, prev => {
    // Milkdown's fixed emphasis delimiters can become literal asterisks
    // next to <mark> in Chinese prose. Let remark choose valid boundaries.
    const { strong, emphasis, ...handlers } = prev.handlers;
    return { ...prev, handlers: { ...handlers, ...writerFormatHandlers } };
  })).use(highlight).use(box).use($remark('writerFormat', () => remarkWriterFormat));
}

function toggleBox(state, dispatch) {
  const type = state.schema.nodes.writerBox;
  const { $from, $to } = state.selection;
  // A click inside a frame removes that entire frame, leaving its children
  // and their marks intact. Wrapping and lifting also preserve dictation.
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type !== type) continue;
    if ($to.pos > $from.end(depth)) return;
    const range = new NodeRange(state.doc.resolve($from.start(depth)), state.doc.resolve($from.end(depth)), depth);
    const target = liftTarget(range);
    if (target != null) dispatch(state.tr.lift(range, target));
    return;
  }
  wrapIn(type)(state, dispatch);
}

export function bindPaperFormats(view, bar, blocked) {
  if (!bar) return () => {};
  const pen = bar.querySelector('#highlight');
  const frame = bar.querySelector('#box');
  if (!pen || !frame) return () => {};
  let armed;
  let pointer;

  function arm(tool) {
    pointer = undefined;
    armed = tool;
    pen.setAttribute('aria-pressed', String(armed === pen));
    frame.setAttribute('aria-pressed', String(armed === frame));
  }

  function apply(tool) {
    const { state } = view;
    if (blocked() || view.composing || !view.editable) return;
    if (tool === pen && state.selection.empty) return;
    arm(null);
    const dispatch = tr => {
      // Drop the selection so the yellow is immediately visible and the
      // next keystroke doesn't overwrite the passage.
      tr.setSelection(Selection.near(tr.doc.resolve(tr.selection.head)));
      view.dispatch(closeHistory(tr));
      view.dispatch(closeHistory(view.state.tr));
      view.focus();
    };
    if (tool === frame) toggleBox(state, dispatch);
    else toggleMark(state.schema.marks.writerHighlight, null, { removeWhenPresent: false })(state, dispatch);
  }

  for (const button of [pen, frame]) {
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => {
      if (armed === button) return arm(null);
      if (blocked() || view.composing) return;
      if (!view.state.selection.empty && (view.hasFocus() || document.activeElement === button)) apply(button);
      else arm(button);
    });
  }

  document.addEventListener('pointerdown', event => {
    if (!armed || event.button !== 0) return;
    if (view.dom.contains(event.target)) pointer = event.pointerId;
    else if (!pen.contains(event.target) && !frame.contains(event.target)) arm(null);
  }, true);
  document.addEventListener('pointercancel', () => { pointer = undefined; });
  document.addEventListener('pointerup', event => {
    if (pointer !== event.pointerId) return;
    pointer = undefined;
    // Let the browser finish the drag and ProseMirror read the selection.
    const tool = armed;
    requestAnimationFrame(() => {
      if (armed === tool && view.hasFocus()) apply(tool);
    });
  }, true);
  document.addEventListener('keydown', event => {
    if (armed && event.key === 'Escape') arm(null);
  });
  return () => arm(null);
}
