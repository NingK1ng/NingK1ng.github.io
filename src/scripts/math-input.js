import { inputRulesCtx } from '@milkdown/kit/core';
import { closeHistory } from '@milkdown/kit/prose/history';
import { Plugin } from '@milkdown/kit/prose/state';
import { $prose } from '@milkdown/kit/utils';
import { insertDisplay } from './math-switch.js';

// One character per document position. Never let a closing dollar consume
// an existing equation, image, or code span as part of its source.
function source(paragraph) {
  let text = '';
  paragraph.forEach(node => {
    if (node.type.name === 'hardbreak') text += '\n';
    else if (node.isText && !node.marks.some(mark => mark.type.spec.code)) text += node.text;
    else text += '\uFFFC'.repeat(node.nodeSize);
  });
  return text;
}

// Match runs, not individual dollars. The first $ at the end of $$x$$
// is still an incomplete closing delimiter, never the end of $x$.
export function scanMath(text, from = text.length, to = from) {
  let open;
  let ticks = 0;
  for (const match of text.matchAll(/\\[\\$`]|\uFFFC|\n|`+|\$+/g)) {
    const token = match[0];
    const at = match.index;
    if (token.startsWith('\\')) continue;
    if (token === '\uFFFC') {
      // A previously rendered inline equation can itself be wrapped in $.
      if (open && open.start + open.size === at && text[at + 1] === '$') continue;
      open = undefined;
      ticks = 0;
      continue;
    }
    if (token === '\n') { if (open?.size === 1) open = undefined; continue; }
    if (token[0] === '`') {
      if (!open) ticks = ticks === token.length ? 0 : ticks || token.length;
      continue;
    }
    if (ticks || token.length > 2) continue;
    const size = token.length;
    if (open?.size === size && (size === 2 || !/\s/.test(text[at - 1]))) {
      const end = at + size;
      // The author may add the opening pair last, around existing text.
      if ((open.start < to && open.start + size > from) || (at < to && end > from)) {
        const value = text.slice(open.start + size, at).trim();
        if (value) return { ...open, end, value };
      }
      open = undefined;
    } else if (size === 2 || (open?.size !== 2 && !/\s/.test(text[at + 1]))) {
      open = { start: at, size };
    } else if (open?.size === 1) open = undefined;
  }
  return open;
}

// When the author wraps existing text, Markdown may already have turned
// the two multiplication signs in x*y*z into emphasis around y.
function formulaText(parent, match) {
  const inner = parent.content.cut(match.start + match.size, match.end - match.size);
  let value = '';
  inner.forEach(node => {
    let part = node.text ?? '\n';
    for (const mark of node.marks) {
      if (!['emphasis', 'strong'].includes(mark.type.name)) continue;
      const marker = (mark.attrs.marker ?? '*').repeat(mark.type.name === 'strong' ? 2 : 1);
      part = marker + part + marker;
    }
    value += part;
  });
  return value.trim();
}

function render(tr, from, to) {
  const start = tr.doc.resolve(from);
  if (!start.parent.inlineContent || start.parent.type.spec.code) return false;
  const base = start.start();
  const match = scanMath(source(start.parent), from - base, to - base);
  if (!match?.end) return false;
  const left = base + match.start;
  const right = base + match.end;
  const { schema } = tr.doc.type;
  const inline = schema.nodes.math_inline;
  if (match.value.includes('\uFFFC')) {
    const node = tr.doc.nodeAt(left + match.size);
    return match.value === '\uFFFC' && node?.type === inline &&
      insertDisplay(tr, left, right, node.attrs.value);
  }
  const value = formulaText(start.parent, match);
  if (match.size === 2) return insertDisplay(tr, left, right, value);
  const parts = [inline.create({ value })];
  // $x$$y$ otherwise reopens as one invalid expression.
  if (tr.doc.resolve(left).nodeBefore?.type === inline) parts.unshift(schema.text(' '));
  if (tr.doc.resolve(right).nodeAfter?.type === inline) parts.push(schema.text(' '));
  tr.replaceWith(left, right, parts);
  return true;
}

function pending(pos) {
  if (!pos.parent.inlineContent || pos.parent.type.spec.code) return;
  return scanMath(source(pos.parent).slice(0, pos.parentOffset));
}

function finish(view, tr, from, to) {
  if (!render(tr, from, to)) return false;
  view.dispatch(closeHistory(tr).setMeta('preserveDictationOrigin', true).scrollIntoView());
  view.dispatch(closeHistory(view.state.tr));
  return true;
}

export const mathInput = $prose(ctx => {
  // Remove just Crepe's two dollar shortcuts, including their compositionend
  // retries. They otherwise consume the inner $x$ or open a code editor on "$$ ".
  ctx.update(inputRulesCtx, rules => rules.filter(rule =>
    !rule.match.test('$x$') && !rule.match.test('$$ ')));
  return new Plugin({
    props: {
      handleTextInput(view, from, _to, text, deflt) {
        if (view.composing) return false;
        if (text.includes('$')) return finish(view, deflt(), from, from + text.length);
        // Keep Markdown emphasis and list shortcuts out of TeX source.
        if (/[*_~` ]$/.test(text) && pending(view.state.doc.resolve(from))) {
          view.dispatch(deflt());
          return true;
        }
        return false;
      },
      handleDOMEvents: {
        compositionend(view, event) {
          if (!event.data?.endsWith('$')) return false;
          setTimeout(() => {
            if (view.isDestroyed || view.composing) return;
            const { selection, tr } = view.state;
            if (selection.empty && selection.$from.parentOffset) {
              finish(view, tr, selection.from - 1, selection.from);
            }
          }, 0);
          return false;
        },
      },
      handleKeyDown(view, event) {
        if (event.key !== 'Enter' || event.isComposing || view.composing ||
            event.metaKey || event.ctrlKey || event.altKey) return false;
        const { selection, tr, schema } = view.state;
        if (!selection.empty || pending(selection.$from)?.size !== 2) return false;
        // Keep the lines in one paragraph until the closing pair is typed.
        if (selection.$from.nodeBefore?.type.name === 'hardbreak') return false;
        view.dispatch(tr.replaceSelectionWith(schema.nodes.hardbreak.create()).scrollIntoView());
        return true;
      },
    },
  });
});
