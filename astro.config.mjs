import { defineConfig } from 'astro/config';
import { unified } from '@astrojs/markdown-remark';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { remarkMathLayout } from './src/lib/math-layout.js';
import { remarkWriterFormat } from './src/lib/writer-format.js';
import { rehypeArticleHeadings } from './src/lib/article-headings.js';

export default defineConfig({
  site: 'https://ningk1ng.github.io',
  trailingSlash: 'always',
  markdown: {
    // Formulas are typeset when the site is built, so readers load no math script.
    processor: unified({ remarkPlugins: [remarkMath, remarkMathLayout, remarkWriterFormat], rehypePlugins: [rehypeKatex, rehypeArticleHeadings] }),
    shikiConfig: { theme: 'github-light' },
  },
});
