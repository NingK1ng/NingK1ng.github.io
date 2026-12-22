import { Plugin } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';
import { headingMarker, headingRuns } from '../lib/headings.js';

// Standard ## and ### input is handled by Milkdown. Handle a whole line
// wrapped in strong marks as well as text inserted in one input event.
export function completeHeading(view, from, to, text, defaultTransaction) {
  if (view.composing || (!text.endsWith('*') && !text.startsWith('##'))) return false;
  const { state } = view;
  const $from = state.doc.resolve(from);
  const block = $from.parent;
  if (block.type.name !== 'paragraph' || to !== $from.end() ||
      (state.storedMarks ?? $from.marks()).some(mark => mark.type.spec.code)) return false;
  const line = block.textBetween(0, $from.parentOffset, '', '\uFFFC') + text;
  const wrapped = /^\*\*(#{2,3}[ \t]+\S.*?)\*\*$/.exec(line);
  const marker = headingMarker.exec(wrapped ? wrapped[1] : line);
  if (!marker || (!wrapped && $from.parentOffset)) return false;
  const start = $from.start();
  const tr = defaultTransaction();
  if (wrapped) tr.delete(start + line.length - 2, start + line.length);
  tr.delete(start, start + marker[0].length + (wrapped ? 2 : 0));
  view.dispatch(tr.setBlockType(start, start, state.schema.nodes.heading, { level:marker[1].length }));
  return true;
}

export const paperHeadings = $prose(() => new Plugin({
  props: {
    decorations({ doc, selection }) {
      const spans = [];
      doc.descendants((block, pos) => {
        if (!block.isTextblock) return true;
        const level = block.attrs.level;
        if (block.type.name !== 'heading' || (level !== 2 && level !== 3)) return false;
        block.forEach((child, offset, i) => {
          if (!child.isText || child.marks.some(mark => mark.type.spec.code)) return;
          const start = pos + 1 + offset;
          for (const { from, to, attrs } of headingRuns(child.text, 'h' + level, i === 0, i + 1 < block.childCount)) {
            // Show the original digits while the caret is inside the number.
            if (attrs['data-ordinal'] && selection.head >= start + from && selection.head < start + to) continue;
            spans.push(Decoration.inline(start + from, start + to, attrs));
          }
        });
        return false;
      });
      return DecorationSet.create(doc, spans);
    },
  },
}));
