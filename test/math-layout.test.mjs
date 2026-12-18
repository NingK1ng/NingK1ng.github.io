import assert from 'node:assert/strict';
import test from 'node:test';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkMath from 'remark-math';
import remarkRehype from 'remark-rehype';
import rehypeKatex from 'rehype-katex';
import katex from 'katex';
import { layoutMath, remarkMathLayout } from '../src/lib/math-layout.js';

const processor = unified().use(remarkParse).use(remarkMath).use(remarkMathLayout);

function parse(markdown) {
  return processor.runSync(processor.parse(markdown), markdown);
}

test('published subscripts and boxes use the same layout classes as the editor', () => {
  const publish = processor().use(remarkRehype).use(rehypeKatex);
  const formula = '\\boxed{W_{\\mathrm{rec}}\\mathbf{r}_{t-1}}';
  for (const displayMode of [false, true]) {
    const markdown = displayMode ? '$$\n' + formula + '\n$$' : '$' + formula + '$';
    const tree = publish.runSync(publish.parse(markdown), markdown);
    const classes = [];
    function collect(node) {
      if (node.properties?.className) classes.push(node.properties.className.join(' '));
      node.children?.forEach(collect);
    }
    collect(tree);
    const preview = katex.renderToString(formula, { displayMode });
    const layout = Array.from(preview.matchAll(/class="([^"]+)"/g), match => match[1])
      .filter(name => /reset-size|fbox/.test(name));
    assert.ok(layout.some(name => name.includes('fbox')) && layout.some(name => name.includes('reset-size')));
    assert.deepEqual(classes.filter(name => /reset-size|fbox/.test(name)), layout);
  }
});

test('double dollars in a paragraph render as a display block', () => {
  const tree = parse('测试1 $x$：$$x^2$$ 测试2');
  assert.deepEqual(tree.children.map(node => node.type), ['paragraph', 'math', 'paragraph']);
  assert.equal(tree.children[0].children[1].type, 'inlineMath');
  const display = tree.children[1];
  assert.equal(display.value, 'x^2');
  assert.deepEqual(display.data.hChildren[0].properties.className, ['language-math', 'math-display']);
  assert.equal(display.data.hChildren[0].children[0].value, 'x^2');
});

test('standard display math, quoted blocks and literal code retain their context', () => {
  const tree = parse('$$\ny=x^2\n$$\n\n> 测试1：$$y=x^2$$测试2\n\n测试1 \x60$$y=x^2$$\x60');
  assert.deepEqual(tree.children.map(node => node.type), ['math', 'blockquote', 'paragraph']);
  assert.deepEqual(tree.children[1].children.map(node => node.type), ['paragraph', 'math', 'paragraph']);
  assert.equal(tree.children[2].children[1].type, 'inlineCode');
});

test('only new dictation infers display intent from an explicit lead-in', () => {
  const markdown = '测试1。核心公式：$x=(a+b)^2$。测试2 $a$。';
  assert.deepEqual(parse(markdown).children.map(node => node.type), ['paragraph']);
  const tree = processor.parse(markdown);
  layoutMath(tree, { value: markdown }, true);
  assert.deepEqual(tree.children.map(node => node.type), ['paragraph', 'math', 'paragraph']);
  assert.equal(tree.children[1].value, 'x=(a+b)^2');
  assert.equal(tree.children[2].children[0].value, '测试2 ');
  assert.equal(tree.children[2].children[1].type, 'inlineMath');
});

test('dictated single symbols stay inline, persisted choices are not inferred again', () => {
  const md = '核心公式：$x_i$，$\\theta$。';
  const tree = processor.parse(md);
  layoutMath(tree, { value:md }, true);
  assert.equal(tree.children.length, 1);
  assert.equal(tree.children[0].children.filter(node => node.type === 'inlineMath').length, 2);
  assert.equal(parse('核心公式：$L=\\sum_i x_i$').children[0].type,'paragraph');
  assert.equal(parse('$$\nx_i\n$$').children[0].type,'math');
});
