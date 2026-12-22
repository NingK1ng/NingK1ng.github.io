import test from 'node:test';
import assert from 'node:assert/strict';
import { headingLead } from '../src/lib/headings.js';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import rehypeStringify from 'rehype-stringify';
import { remarkWriterFormat } from '../src/lib/writer-format.js';
import { rehypeArticleHeadings } from '../src/lib/article-headings.js';

const render = unified().use(remarkParse).use(remarkWriterFormat)
  .use(remarkRehype).use(rehypeArticleHeadings).use(rehypeStringify);

test('reading pages style real headings, preserve their original text and leave ordinary prose alone', () => {
  const html = String(render.processSync([
    '**## Pt.2 数学框架**', '### 12. [实验 3](/test)', '> [!box]\n>\n> ### BOX 2：几何',
    '## 审稿人视角', '### Boxplot', '正文 **## 不升格**', '    ## 代码',
  ].join('\n\n')));
  assert.match(html, /<h2><span data-heading="part">Pt\.<\/span>/);
  assert.match(html, /data-break="after">2 <\/span>数学框架/);
  assert.match(html, /data-ordinal="（十二）">12\. <\/span><a href="\/test">实验 /);
  assert.match(html, /<h3><span data-heading="box">BOX <\/span><span data-heading="box-digit">2/);
  assert.match(html, /<h2>审稿人视角<\/h2>/);
  assert.match(html, /<h3>Boxplot<\/h3>/);
  assert.match(html, /正文 <strong>## 不升格<\/strong>/);
  assert.match(html, /<pre><code>## 代码/);
});

test('WeChat chapter labels retain the author’s spelling and punctuation', () => {
  for (const label of ['Pt.2', 'PT. 2', 'pt2', '2', '02.', '3、', '３．']) {
    assert.deepEqual(headingLead(label + ' 数学框架', 'h2'), { label, rest:'数学框架' });
  }
  assert.deepEqual(headingLead('3.实验', 'h2'), { label:'3.', rest:'实验' });
});

test('only numbered subheads change to parenthesized Chinese ordinals', () => {
  for (const [number, label] of [['1.', '（一）'], ['０９、', '（九）'], ['10', '（十）'],
    ['11)', '（十一）'], ['20．', '（二十）'], ['23', '（二十三）']]) {
    assert.deepEqual(headingLead(number + ' 小节', 'h3'), { label, rest:'小节' });
  }
  for (const title of ['审稿人视角', 'Box 1：分析', 'BOX 2', 'Boxplot', '3D 模型',
    '2026 年', '3.14 的含义', '1.2.3', '（二）投影', 'PTSD', 'Pt.2.5 模型']) {
    for (const tag of ['h2', 'h3']) assert.equal(headingLead(title, tag), null, title);
  }
});
