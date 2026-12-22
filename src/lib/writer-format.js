import { headingMarker } from './headings.js';

// A percentage in the optional Markdown title travels with each occurrence
// of an image. Keep the original link, alt text and human title intact.
export function imageSize(title = '') {
  const match = /(?:^| \| )width=(100|[1-9]\d?)%$/.exec(title);
  return match ? { title: title.slice(0, match.index), width: Number(match[1]) } : { title, width: null };
}

export function resizedTitle(current, width) {
  const { title } = imageSize(current);
  return width == null ? title : [title, 'width=' + width + '%'].filter(Boolean).join(' | ');
}

// The web editor and published articles read the same Markdown. Only a
// dedicated first paragraph marks a box. Ordinary quotations stay intact.
export function remarkWriterFormat() {
  function visit(node) {
    if (node.type === 'image' && node.title) {
      const { title, width } = imageSize(node.title);
      if (width) {
        node.data ??= {};
        node.data.hProperties = { ...node.data.hProperties, title: title || null, style: 'width: ' + width + '%' };
      }
    }
    if (!node.children) return;
    // Also accept a whole heading wrapped in bold, e.g. **## Intro**.
    const strong = node.type === 'paragraph' && node.children.length === 1 && node.children[0];
    if (strong?.type === 'strong' && strong.children[0]?.type === 'text') {
      const text = strong.children[0];
      const marker = headingMarker.exec(text.value);
      if (marker) {
        text.value = text.value.slice(marker[0].length);
        node.type = 'heading';
        node.depth = marker[1].length;
        node.children = strong.children;
      }
    }
    const children = node.children;
    const first = children[0];
    if (node.type === 'blockquote' && children.length > 1 && first.type === 'paragraph' &&
        first.children.length === 1 && first.children[0].type === 'text' && first.children[0].value === '[!box]') {
      children.shift();
      node.type = 'writerBox';
      node.data = { hName: 'div', hProperties: { className: ['writer-box'] } };
    }
    children.forEach(visit);

    // Match only balanced, literal tags in one inline context. Keep links,
    // emphasis and math as their original nodes, never parse arbitrary HTML.
    let start = -1;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.type !== 'html') continue;
      if (child.value === '<mark>') start = i;
      if (child.value !== '</mark>' || start < 0) continue;
      const mark = { type: 'writerHighlight', data: { hName: 'mark' }, children: children.slice(start + 1, i) };
      children.splice(start, i - start + 1, mark);
      i = start;
      start = -1;
    }
  }
  return visit;
}

export const writerFormatHandlers = {
  writerBox(node, parent, state, info) {
    return '> [!box]\n>\n' + state.handlers.blockquote(node, parent, state, info);
  },
  writerHighlight(node, _parent, state, info) {
    const tracker = state.createTracker(info);
    tracker.move('<mark>');
    const content = state.containerPhrasing(node, { ...tracker.current(), before: '>', after: '<' });
    return '<mark>' + content + '</mark>';
  },
};
