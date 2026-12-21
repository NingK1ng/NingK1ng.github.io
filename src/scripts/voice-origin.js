import { isHistoryTransaction } from '@milkdown/kit/prose/history';
import { Plugin } from '@milkdown/kit/prose/state';
import { ReplaceStep } from '@milkdown/kit/prose/transform';
import { $markSchema, $prose } from '@milkdown/kit/utils';
import { reconcileVoice, voiceSnapshot } from '../lib/voice-count.js';

const origin = 'dictationOrigin';
const preserve = 'preserveDictationOrigin';
const han = /\p{Script=Han}+/gu;

export const voiceOriginMark = $markSchema(origin, () => ({
  attrs: { day: {} },
  inclusive: false,
  toDOM: () => ['span', 0],
  parseMarkdown: { match: () => false, runner: () => {} },
  toMarkdown: { match: mark => mark.type.name === origin, runner: () => false },
}));

// Strip inherited provenance from newly typed or pasted text. History carries the
// marks themselves, so undo and redo can restore the original attribution.
export const voiceOriginEdits = $prose(() => new Plugin({
  appendTransaction(transactions, _previous, state) {
    if (transactions.some(isHistoryTransaction)) return null;
    const update = state.tr;
    transactions.forEach((transaction, index) => {
      if (!transaction.docChanged || transaction.getMeta(preserve)) return;
      transaction.steps.forEach((step, stepIndex) => {
        if (!(step instanceof ReplaceStep) || !step.slice.size) return;
        const position = (n, bias) => {
          let mapped = transaction.mapping.slice(stepIndex + 1).map(n, bias);
          for (const next of transactions.slice(index + 1)) mapped = next.mapping.map(mapped, bias);
          return mapped;
        };
        step.getMap().forEach((_oldFrom, _oldTo, from, to) => {
          update.removeMark(position(from, 1), position(to, -1), state.schema.marks[origin]);
        });
      });
    });
    return update.docChanged ? update.setMeta(preserve, true) : null;
  },
}));

function projection(doc) {
  let text = '';
  const leaves = [];
  doc.descendants((node, position) => {
    if (node.type.spec.code || node.type.name.startsWith('math_')) return false;
    if (node.isTextblock && text) text += '\n';
    if (node.type.name === 'hardbreak') text += '\n';
    if (node.isText && !node.marks.some(mark => mark.type.name === 'inlineCode')) {
      leaves.push({ node, position, offset: text.length });
      text += node.text;
    }
  });
  return { text, leaves };
}

// Only the range actually committed by the editor, excluding code and math.
export function dictatedInsertion(before, after) {
  const from = before.selection.from;
  const to = after.selection.to;
  if (to <= from || before.doc.eq(after.doc)) return '';
  return projection(after.doc.slice(from, to).content).text;
}

export function captureVoice(doc) {
  const { text, leaves } = projection(doc);
  const ranges = [];
  for (const { node, offset } of leaves) {
    const mark = node.marks.find(item => item.type.name === origin);
    if (!mark) continue;
    for (const match of node.text.matchAll(han)) {
      ranges.push([offset + match.index, offset + match.index + match[0].length, mark.attrs.day]);
    }
  }
  return voiceSnapshot({ text, ranges });
}

export function restoreVoice(state, input) {
  const { text, leaves } = projection(state.doc);
  const voice = reconcileVoice(input, text);
  const tr = state.tr.setMeta(preserve, true).setMeta('addToHistory', false);
  if (!voice) return tr;
  const type = state.schema.marks[origin];
  let index = 0;
  for (const { node, position, offset } of leaves) {
    const end = offset + node.text.length;
    while (index < voice.ranges.length && voice.ranges[index][1] <= offset) index++;
    for (let i = index; i < voice.ranges.length && voice.ranges[i][0] < end; i++) {
      const [from, to, day] = voice.ranges[i];
      tr.addMark(position + Math.max(from - offset, 0), position + Math.min(to - offset, node.text.length), type.create({ day }));
    }
  }
  return tr;
}

export function tagDictation(transaction, day) {
  const type = transaction.doc.type.schema.marks[origin];
  const mark = type.create({ day });
  const { leaves } = projection(transaction.doc);
  const tail = transaction.mapping.maps.at(-1);
  tail?.forEach((_oldFrom, _oldTo, from, to) => {
    for (const { node, position } of leaves) {
      if (position >= to) break;
      if (position + node.text.length <= from) continue;
      for (const match of node.text.matchAll(han)) {
        const left = Math.max(from, position + match.index);
        const right = Math.min(to, position + match.index + match[0].length);
        if (left < right) transaction.addMark(left, right, mark);
      }
    }
  });
  return transaction.setMeta(preserve, true);
}

export const matchVoiceToDocument = (doc, voice) => voice && doc ? reconcileVoice(voice, projection(doc).text) : null;
