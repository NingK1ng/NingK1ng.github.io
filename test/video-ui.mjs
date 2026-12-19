// Optional end-to-end check after npm run build. Run with Node, ffmpeg and
// playwright-core. VIDEO_BROWSER and VIDEO_PLAYWRIGHT override local paths.
// The browser profile and videos live in temp storage. No GitHub calls.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)(process.env.VIDEO_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.VIDEO_BROWSER || undefined, headless: true });
const dir = await mkdtemp(join(tmpdir(), 'mp4-'));
const root = resolve(process.env.VIDEO_DIST || 'dist');
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const file = resolve(root, '.' + path + (path.endsWith('/') ? 'index.html' : ''));
  const ext = file.split('.').pop();
  const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2' };
  try {
    if (!file.startsWith(root + sep) || !Object.hasOwn(types, ext)) throw Error();
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[ext] });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});

try {
  const examples = [join(dir, '1.mp4'), join(dir, '2.mp4')];
  for (const [index, file] of examples.entries()) {
    const size = index ? '270x480' : '480x270';
    const result = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', `testsrc2=duration=6:size=${size}:rate=24`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', file]);
    assert.equal(result.status, 0, result.stderr?.toString() || result.error);
  }
  const clip = await readFile(examples[0], 'base64');
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const context = await browser.newContext();
  const blocked = [], faults = [];
  await context.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(origin + '/') || /^(blob:|data:)/.test(url)) return route.continue();
    blocked.push(new URL(url).origin);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  page.on('pageerror', error => faults.push(error.message));
  await page.addInitScript(() => localStorage.setItem('write:token', 'local-only'));
  for (const section of ['/write/', '/write/fiction/']) {
    await page.goto(origin + section);
    const editor = page.locator('.ProseMirror');
    await editor.waitFor();
    assert.equal(await page.locator('#videos').isVisible(), false);
    const count = await page.locator('#count').textContent();
    await page.locator('#title').fill('测试1');
    await page.locator('#image-file').setInputFiles(examples[0]);
    await page.locator('#videos video').waitFor();
    assert.equal(await page.locator('#count').textContent(), count);
    const player = page.locator('#videos video').first();
    const speed = page.getByRole('combobox', { name: '播放速度', includeHidden: true }).first();
    assert.equal(await speed.isVisible(), false);
    assert.equal(await player.evaluate(v => !v.controls && v.paused && v.poster.startsWith('blob:')), true);
    await page.locator('.video-start').press('Enter');
    await page.waitForFunction(() => {
      const v = document.querySelector('#videos video');
      return v.controls && !v.paused && v.currentTime > .05;
    });
    assert.equal(await speed.isVisible(), true);
    assert.equal(await speed.inputValue(), '1');
    const rates = ['0.5', '0.75', '1', '1.25', '1.5', '1.75'];
    assert.deepEqual(await speed.locator('option').allTextContents(), rates.map(r => r + '×'));
    for (const rate of rates) {
      await speed.selectOption(rate);
      assert.deepEqual(await player.evaluate(v => [v.playbackRate, v.paused]), [Number(rate), false]);
    }
    await player.evaluate(v => { v.pause(); v.currentTime = 2; });
    await page.waitForFunction(() => document.querySelector('#videos video').currentTime >= 2);
    assert.equal(await player.evaluate(v => v.playbackRate), 1.75);
    // Changes made by native controls must be reflected without adding a menu item.
    await player.evaluate(v => { v.playbackRate = 2; });
    await page.waitForFunction(() => document.querySelector('.video-speed').value === '2');
    await speed.selectOption('1.25');
    assert.equal(await speed.locator('option').count(), 6);
    assert.deepEqual(await player.evaluate(v => [v.paused, v.currentTime, v.playbackRate]), [true, 2, 1.25]);
    await player.evaluate(v => { v.currentTime = v.duration - .15; return v.play(); });
    await page.locator('.video-start').waitFor();
    assert.equal(await speed.isVisible(), false);
    await page.locator('.video-start').click();
    await page.waitForFunction(() => !document.querySelector('#videos video').paused);
    assert.equal(await player.evaluate(v => v.playbackRate), 1.25);
    await page.reload();
    await page.locator('#videos video').waitFor();
    assert.equal(await page.locator('#title').inputValue(), '测试1');
    const beforeReplace = await player.getAttribute('src');
    const picker = page.waitForEvent('filechooser');
    await page.locator('button[aria-label="替换视频"]').click();
    await (await picker).setFiles(examples[1]);
    await page.waitForFunction(src => {
      const current = document.querySelector('#videos video')?.src;
      return current && current !== src;
    }, beforeReplace);
    const inject = (kind, selector) => page.locator(selector).evaluate((node, { kind, clip }) => {
      const items = new DataTransfer();
      items.items.add(new File([Uint8Array.from(atob(clip), ch => ch.charCodeAt(0))], '1.mp4', { type: 'video/mp4' }));
      const common = { bubbles: true, cancelable: true };
      const event = kind === 'paste' ? new ClipboardEvent(kind, { ...common, clipboardData: items }) :
        new DragEvent(kind, { ...common, dataTransfer: items });
      node.dispatchEvent(event);
      return event.defaultPrevented;
    }, { kind, clip });
    assert.equal(await inject('paste', '.ProseMirror'), true);
    await page.locator('#videos video').nth(1).waitFor();
    const firstURL = await page.locator('#videos video').nth(1).getAttribute('src');
    assert.equal(await inject('paste', '.ProseMirror'), true);
    await page.waitForFunction(src => document.querySelectorAll('#videos video')[1]?.src !== src, firstURL);
    assert.equal(await page.locator('#videos video').count(), 2);
    await page.locator('button[aria-label="移除视频"]').last().click();
    await page.locator('#videos video').nth(1).waitFor({ state: 'detached' });
    assert.equal(await inject('drop', '.paper-viewport'), true);
    await page.locator('#videos video').nth(1).waitFor();
    assert.equal(await page.locator('#count').textContent(), count);
    assert.equal((await editor.textContent()).trim(), '');
    const record = await page.evaluate(() => new Promise(resolve => {
      const open = indexedDB.open('write');
      open.onsuccess = () => {
        const request = open.result.transaction('writer').objectStore('writer').getAll();
        request.onsuccess = () => resolve(request.result.find(note => note?.videos?.length === 2));
      };
    }));
    assert.equal(record.pendingVideoEdit, true);
    for (const video of record.videos) {
      assert.deepEqual(Object.keys(video).sort(), ['id', 'size']);
      assert.match(video.id, /^[a-f0-9]{64}$/);
      assert.ok(video.size > 100);
    }
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForFunction(() => {
      const sheet = document.querySelector('.paper-frames > div').getBoundingClientRect();
      const clips = document.getElementById('videos').getBoundingClientRect();
      return document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight &&
        sheet.bottom <= clips.top && clips.bottom <= innerHeight;
    });
    // Replacing the first video with the second must detach the old first clip.
    await page.locator('#videos input').first().setInputFiles(examples[0]);
    await page.waitForFunction(() => document.querySelectorAll('#videos video').length === 1);
    await page.locator('button[aria-label="移除视频"]').first().click();
    await page.waitForFunction(() => !document.querySelector('#videos video'));
    await page.reload();
    await editor.waitFor();
    assert.equal(await page.locator('#videos').isVisible(), false);
    await page.locator('#image-file').setInputFiles({ name: '0.mp4', mimeType: 'video/mp4', buffer: Buffer.from('0') });
    await page.getByText('Choose a playable MP4').waitFor();
    assert.equal(await page.locator('#videos').isVisible(), false);
    await page.locator('#submit').click();
    assert.equal(await page.locator('#publication').isVisible(), false);
    await page.setViewportSize({ width: 1280, height: 720 });
    console.log(section, 'OK');
  }
  assert.deepEqual(faults, []);
  assert.deepEqual(blocked, []);
  await context.close();
  await checkPaper(origin);
  await checkMath(origin);
  await checkPublication(origin, examples);
} finally {
  server.close();
  await browser.close();
  await rm(dir, { recursive: true, force: true });
}

async function checkMath(origin) {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.addInitScript(() => localStorage.setItem('write:token', 'local-only'));
  const editor = page.locator('#editor .ProseMirror').first();
  const inline = editor.locator('[data-type="math_inline"]');
  const display = editor.locator('.katex-display');
  const type = text => page.keyboard.type(text);
  const formula = '\\frac{d\\theta}{dt}=2\\pi(\\Delta\\omega-\\epsilon\\sin\\theta)';
  for (const section of ['/write/', '/write/fiction/']) {
    await page.goto(origin + section + '?new');
    await editor.focus();
    await type('相位 $x_i$$y_j$，方程为 $$' + formula + '$');
    assert.equal(await inline.count(), 2);
    assert.equal(await display.count(), 0);
    await type('$');
    await display.waitFor();
    await type('下一行');
    await page.keyboard.press('Enter');
    await type('$$');
    await page.keyboard.press('Enter');
    await type('x_i = y_j^2');
    await page.keyboard.press('Enter');
    await type('$$继续正文');
    const verify = async () => {
      await display.nth(1).waitFor();
      assert.equal(await display.count(), 2);
      assert.deepEqual(await inline.evaluateAll(nodes => nodes.map(n => n.dataset.value)), ['x_i', 'y_j']);
      assert.equal(await editor.locator('.katex-error').count(), 0);
      assert(!((await editor.textContent()).includes('\uFFFC')));
      assert.equal(await editor.locator(':scope > p').last().innerText(), '继续正文');
      const source = await editor.locator('.cm-content').allTextContents();
      assert.deepEqual(source, [formula, 'x_i = y_j^2']);
      const [above, below, inlineHeight, plainHeight] = await display.first().evaluate(async node => {
        await document.fonts.ready;
        const block = node.closest('.milkdown-code-block');
        const math = node.querySelector('.katex-html').getBoundingClientRect();
        const before = block.previousElementSibling.getBoundingClientRect();
        const after = block.nextElementSibling.getBoundingClientRect();
        return [math.top - before.bottom, after.top - math.bottom, before.height, after.height];
      });
      assert(above > 0 && above < 17 && Math.abs(above - below) < 1);
      assert.equal(inlineHeight, plainHeight);
    };
    await verify();
    await page.reload();
    await verify();
  }
  assert.deepEqual(faults, []);
  await page.close();
  console.log('Keyboard inline and display math, continuation and reload OK');
}

async function pasteAndResize(page) {
  await page.keyboard.press('Enter');
  await page.locator('.ProseMirror').evaluate(async editor => {
    const canvas = document.createElement('canvas');
    canvas.width = 1000;
    canvas.height = 500;
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([blob], 'figure.png', { type: 'image/png' }));
    editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  const image = page.locator('.paper-image img');
  await image.click();
  const handle = page.locator('.image-size');
  await handle.hover();
  const rect = await image.boundingBox();
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2, { steps: 5 });
  await page.mouse.up();
  assert.equal(await image.evaluate(el => el.parentElement.style.width), '50%');
}

async function checkPaper(origin) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem('write:token', 'local-only');
    const body = Array.from({ length: 65 }, (_, i) => i + ' 测试段落，修改字号后内容随窗口高度自动向右分页。').join('\n\n');
    localStorage.setItem('write:draft', JSON.stringify({ body }));
  });
  await page.goto(origin + '/write/');
  await page.locator('.ProseMirror').waitFor();
  await page.locator('.paper-frames > div').nth(2).waitFor({ state: 'attached' });
  await page.evaluate(() => document.fonts.ready);
  const layout = () => page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const sheet = document.querySelector('.paper-frames > div').getBoundingClientRect();
    const viewport = document.querySelector('.paper-viewport');
    const editor = document.querySelector('.ProseMirror');
    const font = parseFloat(getComputedStyle(editor).fontSize);
    return { font, height: sheet.height, pages: document.querySelector('.paper-frames').childElementCount,
      inset: sheet.bottom - editor.getBoundingClientRect().bottom,
      bottom: innerHeight - sheet.bottom, overflow: document.documentElement.scrollHeight - innerHeight,
      scroll: [scrollY, viewport.scrollTop] };
  });
  const base = await layout();
  assert(base.pages > 2 && base.bottom >= 0 && base.bottom < 24);
  await page.locator('.page-forward').click();
  const passage = await page.locator('.ProseMirror > p').evaluateAll(nodes => nodes.findIndex(p => {
    const x = p.getBoundingClientRect().left;
    return x > 0 && x < innerWidth;
  }));
  assert(passage > 0);
  for (let i = 0; i < 4; i++) await page.locator('#zoom-in').click();
  const enlarged = await layout();
  assert(enlarged.font > base.font && enlarged.pages > base.pages);
  assert.equal(enlarged.height, base.height);
  assert(await page.locator('.ProseMirror > p').nth(passage).evaluate(p => {
    const x = p.getBoundingClientRect().left;
    return x > 0 && x < innerWidth;
  }));
  await page.setViewportSize({ width: 1440, height: 650 });
  await page.mouse.move(420, 380);
  await page.mouse.wheel(0, 900);
  const short = await layout();
  for (const sheet of [base, enlarged, short]) assert(sheet.inset >= 6 && sheet.inset <= 14);
  assert.equal(short.height, base.height - 250);
  assert.equal(short.overflow, 0);
  assert.deepEqual(short.scroll, [0, 0]);

  const mode = page.locator('#paper-mode');
  const paragraph = page.locator('.ProseMirror > p').nth(passage);
  const inView = p => {
    const r = p.getBoundingClientRect();
    const view = p.closest('.paper-viewport').getBoundingClientRect();
    return r.left >= view.left && r.left < view.right && r.bottom > view.top && r.top < view.bottom;
  };
  await mode.click();
  const vertical = await layout();
  assert.equal(vertical.pages, 1);
  assert.equal(vertical.overflow, 0);
  assert(vertical.scroll[1] > 0 && await paragraph.evaluate(inView));
  assert.equal(await page.locator('.paper-navigation').isVisible(), false);
  const viewport = page.locator('.paper-viewport');
  await viewport.hover();
  await page.mouse.wheel(0, 310);
  await page.waitForFunction(top => document.querySelector('.paper-viewport').scrollTop > top, vertical.scroll[1]);
  const current = await page.locator('.ProseMirror > p').evaluateAll(nodes => nodes.findIndex(p =>
    p.getBoundingClientRect().top >= p.closest('.paper-viewport').getBoundingClientRect().top));
  const active = page.locator('.ProseMirror > p').nth(current);
  await active.click();
  await mode.click();
  assert.equal((await layout()).pages, short.pages);
  assert(await active.evaluate(inView));
  await page.keyboard.insertText('续写');
  assert((await active.innerText()).includes('续写'));
  await mode.click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  assert(!(await active.innerText()).includes('续写'));
  await page.reload();
  await page.locator('.paper-area.is-scrolling .ProseMirror').waitFor();
  assert.equal(await mode.getAttribute('aria-pressed'), 'true');
  await mode.click();
  await page.locator('.page-forward').waitFor();
  await page.close();
  console.log('Responsive writing sheets, font zoom, scrolling, selection and undo OK');
}

// A tiny in-memory Git Data API. The site sees a full first project, room
// in the second one and one network interruption before the first upload.
async function checkPublication(origin, examples) {
  const shared = new Map(), privateFiles = new Map(), clips = new Map();
  const blobs = new Map(), trees = new Map();
  const faults = [];
  let offline = false, missingWorkflow = false, pushes = 0, checks = 0, inventory = 0, sequence = 0;
  async function intercept(route) {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
    const method = request.method();
    const reply = (json, status = 200) => route.fulfill({ status, headers: { 'Access-Control-Allow-Origin': '*' }, json });
    if (url.hostname === 'ningk1ng.github.io' && method === 'HEAD') {
      assert(url.pathname.startsWith('/blog-videos-02/'));
      assert(clips.has(url.pathname.split('/').pop()));
      checks++;
      const clip = clips.get(url.pathname.split('/').pop());
      return route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*',
        'Content-Type': url.pathname.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg',
        'Content-Length': String(clip.length) } });
    }
    if (url.hostname !== 'api.github.com') return route.abort();
    const [, , , repo, ...parts] = url.pathname.split('/');
    const path = parts.join('/');
    const data = request.postDataJSON();
    const files = repo === 'bai-relay' ? privateFiles : shared;
    if (!path) return reply({ private: repo === 'bai-relay' });
    if (repo === 'bai-relay' && path === 'contents/.github/workflows/blog-video.yml') {
      return missingWorkflow ? reply({}, 404) : reply({ type: 'file', sha: 'b'.repeat(40) });
    }
    if (path === 'git/trees/main' && repo.startsWith('blog-videos-')) {
      inventory++;
      if (offline) return route.abort();
      const tree = repo.endsWith('01') ? [{ path: 'used', type: 'blob', size: 799999999 }]
        : [...clips].map(([path, file]) => ({ path, type: 'blob', size: file.length }));
      return reply({ tree });
    }
    if (path === 'dispatches') {
      assert.equal(repo, 'bai-relay');
      if (data.client_payload.retire) {
        for (const id of data.client_payload.retire) {
          assert(clips.delete(id + '.mp4'));
          assert(clips.delete(id + '.jpg'));
        }
        return reply({});
      }
      const { id, size, chunks, poster } = data.client_payload;
      const bytes = Buffer.concat(chunks.map(key => blobs.get(key)));
      assert.equal(bytes.length, size);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), id);
      clips.set(id + '.mp4', bytes);
      clips.set(id + '.jpg', blobs.get(poster));
      pushes++;
      return reply({});
    }
    if (path.startsWith('git/ref/heads/')) return reply({ object: { sha: 'current' } });
    if (path.startsWith('git/commits/')) return reply({ tree: { sha: 'base' } });
    if (path.startsWith('contents/')) {
      const key = path.slice('contents/'.length);
      if (files.has(key)) return reply({ content: files.get(key).toString('base64') });
      const names = [...files.keys()].filter(k => k.startsWith(key + '/')).map(k => k.slice(key.length + 1).split('/')[0]);
      return names.length ? reply([...new Set(names)].map(name => ({ name }))) : reply({}, 404);
    }
    const sha = String(++sequence).padStart(40, 'a');
    if (path === 'git/blobs') blobs.set(sha, Buffer.from(data.content, 'base64'));
    else if (path === 'git/trees') trees.set(sha, data.tree);
    else if (path === 'git/commits') {
      for (const entry of trees.get(data.tree)) {
        if (entry.sha === null) files.delete(entry.path);
        else files.set(entry.path, blobs.get(entry.sha));
      }
    } else if (!path.startsWith('git/refs/heads/')) throw Error(path);
    return reply({ sha });
  }
  async function writer(context = browser) {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => faults.push(error.message));
    await page.route('**/*', intercept);
    await page.addInitScript(() => localStorage.setItem('write:token', 'local-only'));
    return page;
  }
  async function go(page, path) {
    await page.goto(origin + path);
    await page.locator('.ProseMirror').waitFor();
  }
  async function sync(page, visibility, expected = visibility === 'public' ? 'Publishing…' : 'Synced') {
    await page.locator('#submit').click();
    const editing = await page.locator('#writing-date').isHidden();
    assert.deepEqual((await page.locator('#publication button').allTextContents()).map(text => text.trim()), [editing ? '保存修改' : '直接发布', '存为草稿']);
    const action = page.locator('[data-visibility=' + visibility + ']');
    await action.click();
    await page.locator('[data-visibility=' + visibility + ']:enabled').waitFor({ state: 'attached' });
    const message = await page.evaluate(() => document.querySelector('#publication').open
      ? document.querySelector('#sync-error').textContent : document.querySelector('#status').textContent);
    assert.equal(message, expected);
    if (expected !== 'Synced' && expected !== 'Publishing…') await page.keyboard.press('Escape');
  }

  const page = await writer();
  await go(page, '/write/');
  await page.locator('#title').fill('测试1');
  await page.locator('#image-file').setInputFiles(examples[0]);
  await page.locator('#videos video').waitFor();
  await sync(page, 'draft');
  assert.equal(inventory, 0);
  offline = true;
  await sync(page, 'public', 'Could not upload the video');
  assert.equal(pushes, 0);
  offline = false;
  missingWorkflow = true;
  await sync(page, 'public', 'Video storage unavailable');
  assert.equal(pushes, 0);
  assert.equal(await page.locator('#sync-error[data-busy]').count(), 0);
  missingWorkflow = false;
  const before = inventory;
  await go(page, '/write/fiction/');
  await page.locator('#title').fill('测试2');
  await sync(page, 'public');
  assert.equal(inventory, before);
  const article = section => [...shared.keys()].find(k => k.startsWith('content/' + section + '/'));
  assert(article('fiction'));
  assert(!article('science'));

  // Another browser already has the private metadata after its first sync.
  // Syncing its own note again must not publish the pending Science draft.
  const other = await writer();
  await go(other, '/write/fiction/');
  await other.locator('#title').fill('测试1');
  await sync(other, 'draft');
  await sync(other, 'draft');
  await other.close();
  assert.equal(inventory, before);
  assert(!article('science'));

  await go(page, '/write/');
  await page.locator('#videos video').waitFor();
  await page.evaluate(() => {
    const status = document.getElementById('sync-error');
    window.uploadStages = [];
    new MutationObserver(() => window.uploadStages.push(status.textContent)).observe(status, { childList: true });
  });
  await sync(page, 'public');
  const stages = await page.evaluate(() => window.uploadStages);
  assert(stages.includes('Uploading… 1/1'));
  assert(stages.includes('Publishing… 0:00'));
  assert.equal(pushes, 1);
  assert.equal(checks, 2);
  assert(shared.get(article('science')).toString().includes('blog-videos-02'));
  const after = inventory;
  await page.locator('#title').fill('测试2');
  await sync(page, 'public');
  assert.equal(inventory, after);
  await page.locator('#videos input').setInputFiles(examples[1]);
  await sync(page, 'draft');
  assert(!article('science'));
  assert.equal(clips.size, 0);
  await go(page, '/write/fiction/');
  await page.locator('#image-file').setInputFiles(examples[1]);
  await page.locator('#videos video').waitFor();
  await sync(page, 'draft');
  assert(!article('fiction'));
  assert.equal(pushes, 1);
  assert.equal(inventory, after);
  // Cross-browser editing: a saved draft has no public URL, but opens from
  // the owner's normal column list. Exercise both the new and the old paths.
  const visitor = await browser.newPage();
  const requests = [];
  await visitor.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    requests.push(url.origin);
    return route.abort();
  });
  for (const section of ['science', 'fiction']) {
    const editor = section === 'science' ? '/write/' : '/write/fiction/';
    const column = '/' + section + '/';
    const title = '草稿标题 ' + section;
    const body = '只有自己能读的正文';
    const ownerContext = await browser.newContext();
    const fresh = await writer(ownerContext);
    await go(fresh, editor);
    await fresh.locator('#title').fill(title);
    await fresh.locator('.ProseMirror').fill(body);
    await fresh.locator('#submit').click();
    await fresh.keyboard.press('Escape');
    await fresh.locator('#publication').waitFor({ state: 'hidden' });
    await sync(fresh, 'draft');
    assert(![...shared.values()].some(bytes => bytes.toString().includes(title) || bytes.toString().includes(body)));
    // Re-enter the column with the private service unreachable. The local
    // snapshot must already reflect the save and carry no plaintext titles.
    const cached = await fresh.evaluate(() => localStorage.getItem('write:draft-index'));
    assert(cached && !cached.includes(title) && !cached.includes(body));
    const sameBrowser = await fresh.context().newPage();
    await sameBrowser.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    await sameBrowser.goto(origin + column);
    const cachedLink = sameBrowser.locator('li[data-draft] a').filter({ hasText: title });
    await cachedLink.waitFor({ timeout: 2000 });
    assert.equal(await sameBrowser.locator('.empty').isVisible(), false);
    await visitor.goto(origin + column);
    assert.equal(await visitor.locator('li[data-draft]').count(), 0);
    assert(!(await visitor.locator('main').innerText()).includes(title));
    const second = await writer();
    let resume;
    const waitForNetwork = new Promise(resolve => { resume = resolve; });
    await second.route('**/bai-relay', async route => { await waitForNetwork; await route.fallback(); });
    await second.goto(origin + column);
    assert.equal(await second.locator('.empty').isVisible(), false);
    resume();
    const link = second.locator('li[data-draft] a').filter({ hasText: title });
    await link.waitFor();
    assert.equal(await link.locator('svg').count(), 1);
    assert(!(await second.locator('main').innerText()).includes(body));
    await link.click();
    await second.waitForFunction(text => document.querySelector('#title')?.value === text, title);
    await second.waitForFunction(() => !document.querySelector('.paper-area').inert);
    assert.equal(await second.locator('.ProseMirror').innerText(), body);
    await second.locator('.ProseMirror').fill('第二台设备续写');
    await pasteAndResize(second);
    await sync(second, 'draft');
    await fresh.goto(origin + column);
    await fresh.locator('li[data-draft] a').filter({ hasText: title }).click();
    await fresh.waitForFunction(() => document.querySelector('.ProseMirror')?.innerText.trim() === '第二台设备续写' &&
      !document.querySelector('.paper-area').inert);
    await fresh.waitForFunction(() => document.querySelector('.paper-image img')?.naturalWidth === 1000);
    const ratio = await fresh.locator('.paper-image').evaluate(el => el.getBoundingClientRect().width / el.parentElement.clientWidth);
    assert(Math.abs(ratio - 0.5) < 0.005);
    let checksForPage = 0;
    const mockDeployment = async (tab, previous) => {
      let polls = 0;
      await tab.route(origin + column + '*/?v=*', route => {
        const url = new URL(route.request().url());
        const latest = shared.get('content' + url.pathname + 'index.md');
        const live = ++polls === 1 ? previous : latest;
        checksForPage++;
        if (!live) return route.fulfill({status:404});
        const revision = createHash('sha256').update(live).digest('hex');
        return route.fulfill({contentType:'text/html',body:'<article class="post" data-revision="' + revision + '"></article>'});
      });
    };
    await mockDeployment(fresh);
    await sync(fresh, 'public');
    await cachedLink.waitFor({ state: 'detached' });
    await sameBrowser.close();
    assert.equal(await fresh.locator('#view').isVisible(), false);
    await fresh.locator('#view').waitFor({ timeout: 6500 });
    assert.equal(checksForPage, 2);
    const url = new URL(await fresh.locator('#view').getAttribute('href'), origin).pathname;
    assert(url.startsWith(column));
    const path = 'content' + url + 'index.md';
    assert(shared.get(path).toString().includes('第二台设备续写'));
    assert(shared.get(path).toString().includes('width=50%'));
    assert([...shared.keys()].some(key => key.startsWith('content' + url + 'img-') && key.endsWith('.png')));
    const editing = await writer();
    await mockDeployment(editing, shared.get(path));
    await go(editing, editor + '?open=' + url.split('/')[2]);
    await editing.waitForFunction(text => document.querySelector('#title')?.value === text &&
      !document.querySelector('.paper-area').inert, title);
    await editing.locator('.ProseMirror').fill('公开后修改');
    await editing.locator('#submit').click();
    assert.equal(await editing.locator('#publish-label').textContent(), '保存修改');
    assert.equal(await editing.locator('#writing-date').isVisible(), false);
    await editing.keyboard.press('Escape');
    await sync(editing, 'public');
    assert.equal(await editing.locator('#view').isVisible(), false);
    await editing.locator('#view').waitFor({timeout:6500});
    assert.equal(checksForPage, 4);
    assert.equal(new URL(await editing.locator('#view').getAttribute('href'), origin).pathname, url);
    assert(shared.get(path).toString().includes('公开后修改'));
    await sync(editing, 'draft');
    assert(!shared.has(path));
    await editing.goto(origin + column);
    await editing.locator('li[data-draft] a').filter({ hasText: title }).waitFor();
    for (const tab of [fresh, second, editing]) await tab.close();
    await ownerContext.close();
  }
  assert.deepEqual(requests, []);
  await visitor.close();

  // No action in the upload dialog is needed for a writing day. Exercise
  // the same words via the keyboard, clipboard, interim and final dictation.
  const tally = await writer();
  // The mock relay has no record of today's writing in the static build.
  const tomorrow = Date.now() + 24 * 3600000;
  await tally.clock.setFixedTime(tomorrow);
  await tally.route('http://127.0.0.1:19183/voice', route => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': origin },
    json: route.request().postDataJSON()?.action === 'stop'
      ? { status: 'completed', text: '你好 ABC 123' }
      : { status: 'recording', partial: '临时结果' },
  }));
  await go(tally, '/write/');
  assert.equal(await tally.locator('#forget').count(), 0);
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(tomorrow - 4 * 3600000);
  const baseline = JSON.parse(shared.get('data/typed-activity.json')).science[day] ?? 0;
  const body = tally.locator('.ProseMirror').first();
  await body.click();
  await tally.keyboard.insertText('你好 ABC 123 ');
  await body.evaluate(el => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '不应该增加的字');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  await tally.locator('#voice').click();
  await tally.locator('.voice-preview').waitFor();
  assert((await body.innerText()).includes('不应该增加的字'));
  assert((await tally.locator('#count').innerText()).endsWith('+4 today'));
  await tally.locator('#voice').click();
  await tally.waitForFunction(() => document.getElementById('count').textContent.endsWith('+8 today'));
  await tally.goto(origin + '/');
  await tally.waitForFunction(({day, expected}) => {
    const row = document.querySelector('#update-days [data-day="' + day + '"] .science [data-count]');
    const cells = [...document.querySelectorAll('.science .c[data-day="' + day + '"]')];
    return row?.dataset.count === String(expected) && cells.length === 3 &&
      cells.every(cell => cell.dataset.tip.includes('· ' + expected + ' characters')) &&
      document.querySelector('.science .today .n').textContent === String(expected);
  }, { day, expected: baseline + 8 });
  assert(![...shared.values()].some(bytes => bytes.toString().includes('不应该增加的字')));
  await tally.close();
  // Both tabs read the same empty database before either writes. Saving the
  // second draft must not discard the first tab's last acknowledged revision.
  const tabs = await browser.newContext();
  const firstTab = await writer(tabs);
  const nextTab = await writer(tabs);
  await go(firstTab, '/write/?new');
  await go(nextTab, '/write/fiction/?new');
  await firstTab.locator('#title').fill('甲稿');
  await nextTab.locator('#title').fill('乙稿');
  await sync(firstTab, 'draft');
  await sync(nextTab, 'draft');
  const bases = await nextTab.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('write');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const request = open.result.transaction('writer').objectStore('writer').get('state');
      request.onsuccess = () => resolve(Object.keys(request.result.bases));
      request.onerror = () => reject(request.error);
    };
  }));
  assert.equal(bases.length, 2);
  await firstTab.reload();
  await firstTab.locator('.ProseMirror').fill('改完的甲稿');
  await sync(firstTab, 'draft');
  await tabs.close();
  console.log('Separate tabs preserve both revision histories OK');
  assert.deepEqual(faults, []);
  console.log('Private, public, offline retry, multi-client, capacity and deduplication OK');
}
