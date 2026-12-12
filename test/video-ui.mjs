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
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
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
  await checkPublication(origin, examples);
} finally {
  server.close();
  await browser.close();
  await rm(dir, { recursive: true, force: true });
}

// A tiny in-memory Git Data API. The site sees a full first project, room
// in the second one and one network interruption before the first upload.
async function checkPublication(origin, examples) {
  const shared = new Map(), privateFiles = new Map(), clips = new Map();
  const blobs = new Map(), trees = new Map();
  const faults = [];
  let offline = false, pushes = 0, checks = 0, inventory = 0, sequence = 0;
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
      return reply({});
    }
    if (url.hostname !== 'api.github.com') return route.abort();
    const [, , , repo, ...parts] = url.pathname.split('/');
    const path = parts.join('/');
    const data = request.postDataJSON();
    const files = repo === 'bai-relay' ? privateFiles : shared;
    if (!path) return reply({ private: repo === 'bai-relay' });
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
  async function writer() {
    const page = await browser.newPage();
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
  async function sync(page, visibility, expected = 'Synced') {
    await page.locator('#submit').click();
    await page.locator('input[name=visibility][value=' + visibility + ']').check();
    if (visibility === 'sealed') await page.locator('#reason').fill('测试2');
    await page.locator('#confirm-sync').click();
    await page.locator('#confirm-sync:enabled').waitFor({ state: 'attached' });
    const message = await page.evaluate(() => document.querySelector('#publication').open
      ? document.querySelector('#sync-error').textContent : document.querySelector('#status').textContent);
    assert.equal(message, expected);
    if (expected !== 'Synced') await page.locator('#cancel-sync').click();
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
  await sync(page, 'public');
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
  await sync(page, 'sealed');
  assert(!shared.get(article('fiction')).toString().includes('videos'));
  assert.equal(pushes, 1);
  assert.equal(inventory, after);
  assert.deepEqual(faults, []);
  console.log('Private, public, sealed, offline retry, multi-client, capacity and deduplication OK');
}
