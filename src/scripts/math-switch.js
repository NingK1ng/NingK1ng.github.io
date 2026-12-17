import { Fragment } from '@milkdown/kit/prose/model';
import { Selection, TextSelection } from '@milkdown/kit/prose/state';
import { closeHistory } from '@milkdown/kit/prose/history';
import katex from 'katex';

const inline = n => n?.type.name === 'math_inline';
const display = n => n?.type.name === 'code_block' && n.attrs.language?.toLowerCase() === 'latex';
const paragraph = n => n?.type.name === 'paragraph';

// Crepe mounts CodeMirror only near the visible pages and tears it down
// again off screen. Measure the same typeset math in its lightweight
// placeholder so neither a tall matrix nor a short equation moves page breaks.
export function typesetOffscreenMath(view) {
  for (const code of view.dom.querySelectorAll('.milkdown-code-block-placeholder > code')) {
    if (code.firstElementChild || !code.textContent) continue;
    const node = view.state.doc.resolve(view.posAtDOM(code, 0)).parent;
    if (display(node)) katex.render(node.textContent, code, { displayMode: true, throwOnError: false });
  }
}

// Match the outer node, never KaTeX's hidden MathML, its individual glyphs,
// the source editor, a nested Markdown editor, or the ordinary code toolbar.
function hit(view, target) {
  if (!target?.closest || target.closest('.ProseMirror') !== view.dom) return;
  const dom = target.closest('[data-type="math_inline"]') ||
    target.closest('.preview .katex-display')?.closest('.milkdown-code-block');
  if (!dom || !dom.parentNode) return;
  const index = Array.prototype.indexOf.call(dom.parentNode.childNodes, dom);
  const pos = view.posAtDOM(dom.parentNode, index, 1);
  if (pos < 0 || view.nodeDOM(pos) !== dom) return;
  const node = view.state.doc.nodeAt(pos);
  if (inline(node) || display(node)) return { pos, node, dom };
}

// Typing needs a paragraph to continue into. A double-click instead
// records the original split so a second double-click can restore it.
export function insertDisplay(tr, from, to, value, splits) {
  const $at = tr.doc.resolve(from);
  const schema = tr.doc.type.schema;
  const parent = $at.parent;
  if (!paragraph(parent) || !value?.trim()) return false;
  const left = parent.content.cut(0, $at.parentOffset);
  const right = parent.content.cut(to - $at.start());
  const math = schema.nodes.code_block.create({ language: 'LaTeX' }, schema.text(value));
  const parts = [];
  if (left.size) parts.push(parent.copy(left));
  parts.push(math);
  if (right.size || !splits) parts.push(parent.copy(right));
  const container = $at.node(-1);
  const index = $at.index(-1);
  // A list item may require a leading paragraph.
  if (!container.canReplace(index, index + 1, Fragment.fromArray(parts))) {
    if (left.size) return false;
    parts.unshift(parent.copy(Fragment.empty));
    if (!container.canReplace(index, index + 1, Fragment.fromArray(parts))) return false;
  }
  splits?.set(math, { left: !!left.size, right: !!right.size, marks: $at.nodeAfter.marks });
  const start = $at.before();
  tr.replaceWith(start, $at.after(), parts);
  const end = start + (parts[0] === math ? 0 : parts[0].nodeSize) + math.nodeSize;
  tr.setSelection(Selection.near(tr.doc.resolve(end), right.size || !splits ? 1 : -1));
  return true;
}

export function installMathSwitch(view, blocked) {
  // Only remember which sentence this editor just split. Stored notes use
  // regular Markdown with no hidden delimiters or metadata.
  const splits = new WeakMap();
  function convert({ pos, node }) {
    const { state } = view;
    const $at = state.doc.resolve(pos);
    const types = state.schema.nodes;
    const tr = closeHistory(state.tr).setMeta('preserveDictationOrigin', true);
    if (inline(node)) {
      if (!insertDisplay(tr, pos, pos + node.nodeSize, node.attrs.value, splits)) return false;
    } else {
      const value = node.textContent;
      if (!value.trim()) return false;
      const saved = splits.get(node);
      const previous = $at.nodeBefore;
      const next = state.doc.resolve(pos + node.nodeSize).nodeAfter;
      // When opening an existing display, attach it to an unfinished sentence.
      // Never absorb a heading, another display, or an unrelated following paragraph.
      const left = paragraph(previous) && (saved?.left ??
        (!!previous.textContent.trim() && !/[。？！.!?…]\s*$/u.test(previous.textContent)));
      const right = paragraph(next) && (saved?.right ??
        /^[，。；、：！？,.!?:;）\]]/u.test(next.textContent));
      const math = types.math_inline.create({ value }, null, saved?.marks);
      let before = left ? previous.content : Fragment.empty;
      // $x$$y$ would merge two expressions on the next Markdown parse.
      if (inline(before.lastChild)) before = before.append(Fragment.from(state.schema.text(' ')));
      let after = right ? next.content : Fragment.empty;
      if (inline(after.firstChild)) after = Fragment.from(state.schema.text(' ')).append(after);
      const content = before.append(Fragment.from(math)).append(after);
      const para = types.paragraph.create(left ? previous.attrs : right ? next.attrs : null, content);
      const start = pos - (left ? previous.nodeSize : 0);
      const end = pos + node.nodeSize + (right ? next.nodeSize : 0);
      if (!$at.parent.canReplace($at.index() - Number(left), $at.index() + 1 + Number(right), Fragment.from(para))) return false;
      tr.replaceWith(start, end, para);
      tr.setSelection(TextSelection.create(tr.doc, start + 1 + before.size + math.nodeSize));
    }
    view.dispatch(tr.scrollIntoView());
    view.dispatch(closeHistory(view.state.tr));
    view.focus();
    return true;
  }

  const toggle = event => {
    if (event.button !== 0 || !view.editable || view.composing || blocked() ||
        event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const match = hit(view, event.target);
    if (!match) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type === 'dblclick') convert(match);
  };
  const down = event => { if (event.detail === 2) toggle(event); };
  // CodeMirror owns events inside its node view, so listen on the capture path.
  view.dom.addEventListener('mousedown', down, true);
  view.dom.addEventListener('dblclick', toggle, true);
}
