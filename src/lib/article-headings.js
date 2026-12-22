import { headingRuns } from './headings.js';

// Render on the server so a reader sees the final layout on first paint.
export function rehypeArticleHeadings() {
  function style(heading) {
    let first = true;
    function visit(node, following) {
      if (node.type === 'element') {
        if (['code', 'math', 'img', 'br'].includes(node.tagName) ||
            node.properties?.className?.includes('katex')) {
          first = false;
          return node;
        }
        node.children = node.children.flatMap((child, i, siblings) =>
          visit(child, following || i < siblings.length - 1));
        return node;
      }
      if (node.type !== 'text' || !node.value.trim()) return node;
      const runs = headingRuns(node.value, heading.tagName, first, following);
      first = false;
      if (!runs.length) return node;
      const text = (from, to) => ({ type:'text', value:node.value.slice(from, to) });
      const parts = [];
      let offset = 0;
      for (const { from, to, attrs } of runs) {
        if (offset < from) parts.push(text(offset, from));
        parts.push({ type:'element', tagName:'span', properties:attrs, children:[text(from, to)] });
        offset = to;
      }
      if (offset < node.value.length) parts.push(text(offset));
      return parts;
    }
    visit(heading, false);
  }
  function walk(node) {
    if (node.tagName === 'h2' || node.tagName === 'h3') style(node);
    else node.children?.forEach(walk);
  }
  return walk;
}
