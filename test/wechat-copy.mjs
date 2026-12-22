// Optional component test after npm run build. The origin, local documents,
// clipboard and images are test fixtures. No network or system clipboard.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { splitFrontMatter } from '../src/lib/github.js';

const { chromium } = createRequire(import.meta.url)(process.env.VIDEO_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.VIDEO_BROWSER || undefined, headless: true });
const origin = 'https://blog.test';
const root = resolve('dist');
const report = process.env.COPY_REPORT;
const image = 'img-123.png';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvZAAAAAElFTkSuQmCC';
const faults = [];
const example = [
  '## Title', '天<mark>地</mark> $x_i$ **人**', '> [!box]\n>\n> 公式',
  '$$\\frac{1}{2}+\\sqrt{x^2}$$', '$$\\begin{bmatrix}a&b\\\\c&d\\end{bmatrix}$$',
  '![](./' + image + ' "width=57%")', '末段',
].join('\n\n');
const cssTypes = { js:'text/javascript', html:'text/html', css:'text/css', woff2:'font/woff2', svg:'image/svg+xml', webp:'image/webp' };
async function fixture(path, owner = true, markdown, pending = []) {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => faults.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://ningk1ng.github.io' && url.pathname.startsWith('/blog-videos-') &&
      url.pathname.endsWith('.jpg') && route.request().resourceType() === 'image') return route.abort();
    if (url.origin !== origin || route.request().method() !== 'GET') {
      faults.push('unexpected request: ' + url.origin + url.pathname);
      return route.abort();
    }
    let name = url.pathname;
    if (name.endsWith('/')) name += 'index.html';
    const contentType = cssTypes[name.split('.').pop()];
    if (!contentType) return route.abort();
    try { await route.fulfill({ path:join(root, name), contentType }); }
    catch { await route.abort(); }
  });
  await page.addInitScript(({ owner, markdown, png, image, fiction, pending }) => {
    if (owner) localStorage.setItem('write:token', 'fixture');
    window.copies = [];
    Object.defineProperty(navigator, 'clipboard', { value: { write: async ([item]) => {
      const html = await (await item.getType('text/html')).text();
      const text = await (await item.getType('text/plain')).text();
      window.copies.push({html, text});
    } } });
    if (markdown) {
      const seed = indexedDB.open('write', 2);
      seed.onupgradeneeded = () => {
        const store = seed.result.createObjectStore('writer');
        seed.result.createObjectStore('images');
        const section = fiction ? 'fiction' : 'science';
        store.put('test', 'active:' + section);
        store.put({ id:'test', section, day:'2026-12-15', body:markdown, title:'Private title',
          visibility:'draft', pending, continued:[], assets:{[image]:png} }, 'note:test');
      };
    }
  }, {owner, markdown, png, image, fiction:path.includes('fiction'), pending});
  await page.goto(origin + path);
  if (markdown) await page.waitForSelector('.write[data-state="ready"]');
  assert.equal(await page.locator('#wechat-copy').isVisible(), owner);
  return page;
}

async function copy(page) {
  await page.evaluate(() => document.getElementById('wechat-copy').click());
  await page.waitForSelector('#wechat-copy[data-copy]');
  const data = await page.evaluate(() => window.copies.at(-1));
  assert.ok(data, await page.locator('#wechat-copy').getAttribute('title'));
  const result = await page.evaluate(html => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return {
      photos: [...doc.images].map(i => [i.getAttribute('src'),i.style.width]),
      headings: [...doc.querySelectorAll('h2,h3')].map(h => ({
        text:h.textContent, align:h.style.textAlign, color:h.style.color, font:h.style.fontFamily,
        breaks:h.querySelectorAll('br').length, fonts:[...h.querySelectorAll('span')].map(s => s.style.fontFamily),
        sizes:[...h.querySelectorAll('span')].map(s => s.style.fontSize),
      })),
      math: [...doc.querySelectorAll('[role=math]')].map(n => [n.parentElement.style.textAlign, n.textContent]),
      marked: [...doc.querySelectorAll('span')].some(n => n.style.backgroundColor === 'rgb(255, 240, 156)'),
      boxed: [...doc.querySelectorAll('section')].some(n => n.style.border.includes('191, 194, 186')),
      extra: [...doc.querySelectorAll('script, svg, canvas, math, annotation, style, [class], [id], [onclick], [data-fence], input, button, iframe, form')].length,
      paper: doc.body.firstElementChild.style.backgroundColor, type:doc.body.firstElementChild.style.fontFamily,
    };
  }, data.html);
  assert.equal(result.extra, 0);
  assert.equal(result.paper, 'rgb(255, 255, 255)');
  assert.match(result.type, /Songti SC/);
  assert.match(result.type, /Times New Roman/);
  assert.doesNotMatch(data.html, /Private title|write:token|blob:|javascript:|\.ProseMirror|\\begin\{/i);
  return {...data, ...result};
}

async function checkHeadingStyles(page, root) {
  const headings = await page.locator(root + ' :is(h2,h3)').evaluateAll(nodes =>
    nodes.slice(0, 3).map(h => {
      const style = getComputedStyle(h);
      return [h.localName, style.textAlign, style.color, style.fontFamily.split(',')[0],
        h.querySelector('[data-ordinal]')?.dataset.ordinal || null,
        [...h.querySelectorAll('[data-heading]')].map(s => s.dataset.heading)];
    }));
  assert.deepEqual(headings.map(h => h.slice(0, 3)), [
    ['h2','center','rgb(140, 48, 55)'], ['h3','left','rgb(168, 74, 81)'], ['h3','left','rgb(168, 74, 81)'],
  ]);
  assert.ok(headings.every(h => h[3].includes('Kaiti SC')));
  assert.deepEqual(headings[0][5].slice(0, 2), ['part', 'part-digit']);
  assert.equal(headings[1][4], '（一）');
  assert.deepEqual(headings[2][5], ['box', 'box-digit']);
}

// Rich text editors can remove empty spans, zero-width spaces and transforms.
// Verify the delimiters survive as real text on both sides of each table.
async function cleanedMath(page, html) {
  return page.evaluate(source => {
    const doc = new DOMParser().parseFromString(source, 'text/html');
    return [...doc.querySelectorAll('[role=math]')].map(formula => {
      for (const el of formula.querySelectorAll('span')) {
        if (!el.textContent.replace(/[\s\u200b]/g, '')) el.remove();
        el.removeAttribute('style');
      }
      return formula.textContent.replace(/[\s\u200b]/g, '');
    });
  }, html);
}

async function checkDerivation(html) {
  const paste = await browser.newPage({ viewport:{ width:320, height:540 }, deviceScaleFactor:2 });
  try {
    await paste.setContent('<main contenteditable style="width:280px;padding:10px;text-align:center"></main>');
    const layout = await paste.evaluate(source => {
      const doc = new DOMParser().parseFromString(source, 'text/html');
      const formula = [...doc.querySelectorAll('[role=math]')].find(n => n.textContent.includes('√52') &&
        n.textContent.includes('['));
      const dest = document.querySelector('main');
      dest.focus();
      document.execCommand('insertHTML', false, formula.outerHTML);
      dest.blur();
      for (const el of dest.querySelectorAll('span')) {
        if (!el.textContent.replace(/[\s\u200b]/g, '')) el.remove();
      }
      const spans = [...dest.querySelectorAll('span')];
      const equations = spans.filter(el => el.textContent === '=' && !el.childElementCount);
      const roots = spans.filter(el => el.textContent === '√');
      return {
        text:dest.textContent, fits:dest.scrollWidth <= dest.clientWidth,
        equals:equations.map(eq => eq.getBoundingClientRect().left),
        roots:roots.map(sign => {
          const body = sign.nextElementSibling;
          const rect = body.getBoundingClientRect();
          return { height:rect.height, top:rect.top, bottom:rect.bottom,
            stretch:sign.getBoundingClientRect().height, padding:parseFloat(getComputedStyle(body).paddingTop) };
        }),
      };
    }, html);
    assert.ok(layout.fits);
    assert.match(layout.text, /\[3\s+4\]/);
    assert.equal(layout.equals.length, 3);
    assert.ok(Math.max(...layout.equals) - Math.min(...layout.equals) < 1);
    assert.equal(layout.roots.length, 3);
    for (const [i, root] of layout.roots.entries()) {
      assert.ok(root.padding > 2 && root.stretch >= root.height * .98);
      if (i) assert.ok(root.top - layout.roots[i-1].bottom > 4);
    }
    if (report) await paste.locator('main').screenshot({ path:join(report,'derivation-paste.png') });
  } finally { await paste.close(); }
}

try {
  const path = '/science/2026-12-16/';
  const visitor = await fixture(path, false);
  await checkHeadingStyles(visitor, '.prose');
  await visitor.close();
  const page = await fixture(path);
  const reader = await copy(page);
  const [chapter, sub, box] = reader.headings;
  assert.equal(chapter.align, 'center');
  assert.equal(chapter.color, 'rgb(140, 48, 55)');
  assert.match(chapter.font, /Kaiti SC/);
  assert.equal(chapter.breaks, 1);
  assert.match(chapter.fonts.join(), /Apple Chancery/);
  assert.match(chapter.fonts.join(), /Didot/);
  assert.equal(sub.align, 'left');
  assert.equal(sub.color, 'rgb(168, 74, 81)');
  assert.equal(sub.text, '（一）Fetz 的疑问');
  assert.equal(box.text, 'Box 1：经典的神经元调谐研究');
  assert.equal(box.color, sub.color);
  assert.equal(box.font, sub.font);
  assert.match(box.fonts[0], /Apple Chancery/);
  assert.match(box.fonts[1], /Didot/);
  assert.deepEqual(box.sizes, ['21px', '20px']);
  assert.match(reader.text, /Box 1：经典的神经元调谐研究/);
  assert.match(reader.text, /1\. Fetz 的疑问/);
  assert.equal(await page.locator('.prose h3').first().textContent(), '1. Fetz 的疑问');
  assert.equal(reader.math.length, 12);
  assert.equal(reader.math.filter(([align]) => align === 'center').length, 11);
  assert.equal(reader.photos.length, 1);
  assert.match(reader.photos[0][0], /^https:\/\/blog\.test\/_astro\//);
  assert.equal(reader.photos[0][1], '57%');
  assert(reader.marked && reader.boxed);
  assert.match(reader.math[0][1], /ℝD/);
  assert.match(reader.text, /\\begin\{aligned\}/);
  assert.equal(reader.html.includes('data-revision'), false);
  assert.equal(await page.evaluate(() => window.copies.length), 1);
  await page.evaluate(() => {
    navigator.clipboard.write = () => Promise.reject(new Error('denied'));
    document.execCommand = () => false;
    document.getElementById('wechat-copy').click();
  });
  await page.waitForSelector('#wechat-copy[data-copy=error]');
  assert.equal(await page.evaluate(() => window.copies.length), 1);
  await page.evaluate(() => {
    document.execCommand = action => {
      if (action !== 'copy') return false;
      const clipboardData = new DataTransfer();
      document.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles:true, cancelable:true }));
      window.copies.push({html:clipboardData.getData('text/html'),text:clipboardData.getData('text/plain')});
      return true;
    };
  });
  const fallback = await copy(page);
  assert.equal(fallback.html, reader.html);
  assert.equal(await page.evaluate(() => window.copies.length), 2);
  if (report) await writeFile(join(report, 'article.html'), reader.html);
  console.log('Reader OK',reader.html.length,'characters,', reader.math.length, 'math,',reader.photos.length,'photo');
  await page.close();
  const source = splitFrontMatter(await readFile('content'+path+'index.md', 'utf8')).body;
  const draft = await fixture('/write/', true, source.replace(/img-[\da-f-]+\.png/, image));
  const writer = await copy(draft);
  await checkHeadingStyles(draft, '.ProseMirror');
  assert.deepEqual(writer.headings, reader.headings);
  assert.deepEqual(writer.math, reader.math);
  assert.match(writer.math[0][1], /\[x1x2⋮xD\]/);
  assert(writer.boxed && writer.marked);
  assert.equal(writer.photos[0][1], '57%');
  assert.equal(writer.photos[0][0], 'data:image/png;base64,' + png);
  if (report) await writeFile(join(report,'draft.html'),writer.html);
  await draft.close();
  const jacobian = await fixture('/science/2026-12-19/');
  const published = await copy(jacobian);
  const cleaned = await cleanedMath(jacobian, published.html);
  assert.ok(cleaned.includes('J(x)=[∂r1∂x1⋅⋅∂r1∂xm⋮⋱⋮∂rn∂x1⋅⋅∂rn∂xm]'));
  assert.ok(cleaned.includes('[u1u2][1001][v1v2]'));
  assert.match(published.text, /\\left\[\\begin\{array\}/);
  await checkDerivation(published.html);
  await jacobian.close();
  const article = splitFrontMatter(await readFile('content/science/2026-12-19/index.md', 'utf8')).body;
  const secondDraft = await fixture('/write/', true, article.replace(/img-[\da-f-]+\.png/g, image));
  const secondCopy = await copy(secondDraft);
  assert.deepEqual(secondCopy.math, published.math);
  await checkDerivation(secondCopy.html);
  await secondDraft.close();

  const matrices = ['bmatrix','pmatrix','vmatrix','Vmatrix','Bmatrix','matrix','cases'];
  const matrixPage = await fixture('/write/', true, matrices.map(name =>
    '$$\\begin{' + name + '}a&b\\\\c&d\\end{' + name + '}$$').join('\n\n'));
  const matrixCopy = await copy(matrixPage);
  assert.deepEqual(await cleanedMath(matrixPage, matrixCopy.html),
    ['[abcd]', '(abcd)', '∣abcd∣', '∥abcd∥', '{abcd}', 'abcd', '{abcd']);
  assert.equal(matrixCopy.photos.length, 0);
  assert.match(matrixCopy.html, /scaleY\(/);
  assert.match(matrixCopy.text, /\\begin\{pmatrix\}/);
  await matrixPage.close();
  const typing = await fixture('/write/fiction/', true, '正文');
  const body = typing.locator('.ProseMirror').first();
  await body.click();
  await typing.keyboard.press('End');
  for (const line of ['## Pt.2 数学框架', '### 1. 实验', '### Box 1：测试', '**## 标题**']) {
    await typing.keyboard.press('Enter');
    await typing.keyboard.type(line);
  }
  await checkHeadingStyles(typing, '.ProseMirror');
  await typing.keyboard.press('Enter');
  await typing.keyboard.insertText('**### 一次输入**');
  const titles = ['Pt.2 数学框架','1. 实验','Box 1：测试','标题','一次输入'];
  assert.deepEqual(await body.locator('h2,h3').allTextContents(), titles);
  await typing.waitForFunction(async () => {
    const saved = await new Promise(resolve => {
      const db = indexedDB.open('write', 2);
      db.onsuccess = () => {
        const request = db.result.transaction('writer').objectStore('writer').get('note:test');
        request.onsuccess = () => resolve(request.result?.body);
        db.result.close();
      };
    });
    return saved?.includes('### 一次输入') && saved.includes('### 1. 实验') && !saved.includes('data-heading');
  });
  await typing.reload();
  await typing.waitForSelector('.write[data-state="ready"]');
  assert.deepEqual(await body.locator('h2,h3').allTextContents(), titles);
  await checkHeadingStyles(typing, '.ProseMirror');
  await typing.close();
  const section = await fixture('/write/', true, [
    '## 3. 实验', '### 12. **投影**', '## 审稿人视角', '### BOX 2：几何',
    '## PT.2 [RNN](/science/) 与 $x_i$', '段落里的 1. 和 Pt.3、Box 2',
    '### Boxplot 3', '### 对照 Box 2', '### **Box１２**：投影', '### Box：附注',
  ].join('\n\n'));
  const sample = await copy(section);
  assert.deepEqual(sample.headings.map(h => h.breaks), [1, 0, 0, 0, 1, 0, 0, 0, 0]);
  assert.equal(sample.headings[1].text, '（十二）投影');
  assert.equal(sample.headings[2].text, '审稿人视角');
  assert.equal(sample.headings[3].text, 'BOX 2：几何');
  assert.deepEqual(sample.headings[3].fonts, box.fonts);
  assert.deepEqual(sample.headings[3].sizes, box.sizes);
  for (const h of sample.headings.slice(5, 7)) assert.doesNotMatch(h.fonts.join(), /Apple Chancery/);
  assert.equal(sample.headings[7].text, 'Box１２：投影');
  assert.deepEqual(sample.headings[7].fonts, box.fonts);
  assert.equal(sample.headings[8].text, 'Box：附注');
  assert.deepEqual(sample.headings[8].fonts, [box.fonts[0]]);
  assert.match(sample.html, /<strong>投影<\/strong>/);
  assert.match(sample.html, /href="https:\/\/blog.test\/science\/"/);
  assert.match(sample.html, /段落里的 1\. 和 Pt\.3、Box 2/);
  assert.equal(sample.math.length, 1);
  assert.match(sample.text, /12\. 投影/);
  await section.close();
  const fiction = await fixture('/write/fiction/', true, example);
  const post = await copy(fiction);
  assert.equal(post.math.length, 3);
  assert(post.marked && post.boxed);
  assert.equal(post.photos.length, 1);
  assert.match(post.html, /末段/);
  if (report) await writeFile(join(report, 'short.html'), post.html);
  const size = await fiction.evaluate(() => [document.documentElement.scrollWidth,innerWidth]);
  assert(size[0] <= size[1]);
  await fiction.close();
  const missing = await fixture('/write/', true, '末段\n\n![](./img-lost.png)', ['img-lost.png']);
  await missing.evaluate(() => document.getElementById('wechat-copy').click());
  await missing.waitForSelector('#wechat-copy[data-copy=error]');
  assert.equal(await missing.evaluate(() => window.copies.length), 0);
  await missing.close();
  assert.deepEqual(faults, []);
  console.log('Science & Fiction drafts OK');
} finally { await browser.close(); }
