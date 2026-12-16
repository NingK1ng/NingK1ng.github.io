import assert from 'node:assert/strict';
import test from 'node:test';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkStringify from 'remark-stringify';
import remarkMath from 'remark-math';
import { remarkMathLayout } from '../src/lib/math-layout.js';
import { remarkWriterFormat, writerFormatHandlers } from '../src/lib/writer-format.js';
import { inserted, tokens } from '../src/lib/writing.js';

const processor = unified().use(remarkParse).use(remarkMath).use(remarkMathLayout)
  .use(remarkWriterFormat).use(remarkStringify, { handlers: writerFormatHandlers });
const parse = md => processor.runSync(processor.parse(md), md);

test('boxed paragraphs keep links, emphasis, highlights and formulas through a save', () => {
  const md = '> [!box]\n>\n> <mark>**输入**与[输出](/)及 $x$</mark>\n>\n> 第二段。';
  const saved = processor.stringify(parse(md));
  assert.ok(saved.startsWith('> [!box]\n>\n> <mark>'));
  const [box] = parse(saved).children;
  assert.equal(box.type, 'writerBox');
  assert.deepEqual(box.data.hProperties.className, ['writer-box']);
  assert.equal(box.children.length, 2);
  const [mark] = box.children[0].children;
  assert.equal(mark.data.hName, 'mark');
  assert.deepEqual(mark.children.map(n => n.type), ['strong', 'text', 'link', 'text', 'inlineMath']);
});

test('highlighting a whole bold phrase between Han characters preserves the bold delimiters', () => {
  const text = '不要动**这几个字**的粗体。';
  const tree = parse(text);
  tree.children[0].children[1].children = parse('<mark>这几个字</mark>').children[0].children;
  const saved = processor.stringify(tree);
  const strong = parse(saved).children[0].children[1];
  assert.equal(strong.type, 'strong');
  assert.equal(strong.children[0].type, 'writerHighlight');
  assert.deepEqual(tokens(saved), tokens(text));
});

test('ordinary quotes, code examples and unmatched tags stay as written', () => {
  const source = '> 普通引用\n>\n> 下一段\n\n> [!box] 示例\n\n\x60<mark>示例</mark>\x60\n\n<mark>未闭合';
  const [quote, example, code, unclosed] = parse(source).children;
  assert.equal(quote.type, 'blockquote');
  assert.equal(example.type, 'blockquote');
  assert.equal(code.children[0].type, 'inlineCode');
  assert.equal(unclosed.children[0].type, 'html');
});

test('adding or removing either format does not add to a writing day', () => {
  const original = '第一段\n\nEnglish 句子';
  const formatted = '> [!box]\n>\n> <mark>第一段</mark>\n>\n> En<mark>gli</mark>sh 句子';
  assert.deepEqual(tokens(formatted), tokens(original));
  assert.equal(inserted(original, formatted), 0);
  assert.equal(inserted(formatted, original), 0);
});
