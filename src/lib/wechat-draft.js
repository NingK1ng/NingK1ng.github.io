import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkRehype from 'remark-rehype';
import rehypeKatex from 'rehype-katex';
import rehypeStringify from 'rehype-stringify';
import { remarkMathLayout } from './math-layout.js';
import { remarkWriterFormat } from './writer-format.js';
import { wechatArticle } from './wechat-article.js';

const render = unified().use(remarkParse).use(remarkGfm).use(remarkMath)
  .use(remarkMathLayout).use(remarkWriterFormat).use(remarkRehype)
  .use(rehypeKatex).use(rehypeStringify);

export function wechatDraft(markdown, resolve) {
  // Reuse the reader's CSS without fetching local paths or making a draft
  // visible. A template stays inert until its children are moved.
  const template = document.createElement('template');
  const file = render.processSync(markdown);
  if (file.messages.some(message => message.source === 'rehype-katex')) throw new Error('Invalid formula');
  template.innerHTML = String(file);
  for (const image of template.content.querySelectorAll('img')) {
    image.dataset.copySrc = image.getAttribute('src') ?? '';
    image.removeAttribute('src');
  }
  const body = document.createElement('div');
  body.className = 'prose';
  body.hidden = true;
  body.append(template.content);
  document.body.append(body);
  try { return wechatArticle(body, resolve); }
  finally { body.remove(); }
}
