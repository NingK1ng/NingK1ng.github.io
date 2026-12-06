// The write page: Markdown on the left, the page as it will look on the right, one key to submit.
// Text can only be typed here: pasting or dropping text from elsewhere is refused, images are welcome.
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkRehype from 'remark-rehype';
import rehypeKatex from 'rehype-katex';
import rehypeStringify from 'rehype-stringify';
import { createRepo, freeFolder, withFrontMatter, splitFrontMatter, REPO } from '../lib/github.js';
import { shortDay, writingDay } from '../lib/writing.js';

const TOKEN = 'write:token';
const DRAFT = 'write:draft';
const RAW = `https://raw.githubusercontent.com/${REPO}/main/content/science`;
const $ = (id) => document.getElementById(id);
const page = document.querySelector('.write');
const editor = $('editor');
const title = $('title');
const preview = $('preview');
const status = $('status');

const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkMath).use(remarkRehype).use(rehypeKatex).use(rehypeStringify);

// ---- Images: kept in IndexedDB until submitted, shown from memory meanwhile ----
const store = new Promise((resolve, reject) => {
  const open = indexedDB.open('write', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('images');
  open.onsuccess = () => resolve(open.result);
  open.onerror = () => reject(open.error);
});
const tx = async (mode, run) => {
  const db = await store;
  return new Promise((resolve, reject) => {
    const t = db.transaction('images', mode);
    const request = run(t.objectStore('images'));
    t.oncomplete = () => resolve(request?.result);
    t.onerror = () => reject(t.error);
  });
};
const images = new Map(); // name -> { blob, url }

// ---- Draft ----
let draft = { title: '', body: '', target: null, pending: [] };
const saveDraft = () => {
  draft.title = title.value;
  draft.body = editor.value;
  localStorage.setItem(DRAFT, JSON.stringify(draft));
};

function say(text, kind = '') {
  status.textContent = text;
  status.dataset.kind = kind;
  status.classList.remove('flash');
  void status.offsetWidth;
  status.classList.add('flash');
}

function where() {
  const today = writingDay(Date.now());
  const first = draft.target ? draft.target.slice(0, 10) : today;
  $('day').textContent = shortDay(first);
  $('continuing').textContent = draft.target && today > first ? ` · 续 ${shortDay(today)}` : '';
  const open = $('open');
  if (draft.target && ![...open.options].some((option) => option.value === draft.target)) {
    // A note submitted after this page was built is not in the list yet.
    open.add(new Option(`${shortDay(draft.target.slice(0, 10))} ${draft.title}`.trim(), draft.target), 1);
  }
  open.value = draft.target ?? '';
}

let renderTimer = 0;
function render() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    try { preview.innerHTML = String(markdown.processSync(editor.value)); } catch { return; }
    for (const img of preview.querySelectorAll('img')) {
      const src = img.getAttribute('src') ?? '';
      if (/^[a-z]+:|^\//i.test(src)) continue;
      const name = src.replace(/^\.\//, '');
      img.src = images.get(name)?.url ?? (draft.target ? `${RAW}/${draft.target}/${name}` : '');
    }
  }, 90);
}

function changed() {
  saveDraft();
  render();
  say('Draft saved', 'quiet');
}

// ---- Typing only: refuse text from elsewhere, accept images ----
let copied = null;   // the last text copied or cut from this editor; pasting it back moves your own words
let dragging = false;
editor.addEventListener('copy', () => { copied = editor.value.slice(editor.selectionStart, editor.selectionEnd); });
editor.addEventListener('cut', () => { copied = editor.value.slice(editor.selectionStart, editor.selectionEnd); });
editor.addEventListener('dragstart', () => { dragging = true; });
editor.addEventListener('dragend', () => { dragging = false; });

function refuse() {
  say('Text has to be typed here', 'refused');
  editor.classList.remove('nudge');
  void editor.offsetWidth;
  editor.classList.add('nudge');
}

function insert(text) {
  editor.focus();
  if (!document.execCommand('insertText', false, text)) editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, 'end');
  changed();
}

async function addImages(files) {
  for (const file of files) {
    const { blob, ext } = await shrink(file);
    const name = `img-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}.${ext}`;
    images.set(name, { blob, url: URL.createObjectURL(blob) });
    await tx('readwrite', (s) => s.put(blob, name));
    draft.pending.push(name);
    const before = editor.value.slice(0, editor.selectionStart);
    insert(`${before && !before.endsWith('\n') ? '\n' : ''}![](./${name})\n`);
  }
}

/** Long edge at most 2000 px; photographs as JPEG, screenshots and drawings stay PNG. */
async function shrink(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const png = file.type === 'image/png' || file.type === 'image/gif';
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, png ? 'image/png' : 'image/jpeg', 0.86));
  return { blob, ext: png ? 'png' : 'jpg' };
}

editor.addEventListener('paste', (event) => {
  const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
  if (files.length) { event.preventDefault(); addImages(files); return; }
  const text = event.clipboardData?.getData('text/plain') ?? '';
  if (text && text === copied) return;
  event.preventDefault();
  if (text) refuse();
});
editor.addEventListener('drop', (event) => {
  const files = [...(event.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
  if (files.length) { event.preventDefault(); addImages(files); return; }
  if (!dragging) { event.preventDefault(); refuse(); }
});
title.addEventListener('paste', (event) => {
  const text = event.clipboardData?.getData('text/plain') ?? '';
  if (text !== copied) { event.preventDefault(); refuse(); }
});
title.addEventListener('copy', () => { copied = title.value.slice(title.selectionStart, title.selectionEnd); });
editor.addEventListener('input', changed);
title.addEventListener('input', changed);

// ---- Opening a note to continue it ----
$('open').addEventListener('change', async (event) => {
  const target = event.target.value || null;
  if ((editor.value.trim() || title.value.trim()) && !confirm('Replace what is in the editor?')) { where(); return; }
  if (!target) {
    draft = { title: '', body: '', target: null, pending: [] };
  } else {
    say('Opening…');
    const text = await fetch(`${RAW}/${target}/index.md`, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).catch(() => null);
    if (text === null) { say('Could not open it', 'refused'); where(); return; }
    const { fields, body } = splitFrontMatter(text);
    draft = { title: fields.title ?? '', body, target, pending: [] };
  }
  title.value = draft.title;
  editor.value = draft.body;
  saveDraft();
  where();
  render();
  say(target ? 'Opened' : 'New note', 'quiet');
});

// ---- Submit ----
async function submit() {
  const token = localStorage.getItem(TOKEN);
  if (!token) return;
  if (!editor.value.trim()) { say('Nothing to submit', 'refused'); return; }
  const button = $('submit');
  button.disabled = true;
  page.classList.add('sending');
  say('Submitting…');
  saveDraft();
  const repo = createRepo({ token });
  const today = writingDay(Date.now());
  const referenced = draft.pending.filter((name) => editor.value.includes(`./${name}`) && images.has(name));
  let folder = draft.target;
  try {
    await repo.commit(
      draft.target ? `Science ${shortDay(draft.target)}${today > draft.target.slice(0, 10) ? ` 续 ${shortDay(today)}` : ''}` : `Science ${shortDay(today)}`,
      async (head) => {
        folder = draft.target ?? freeFolder(await repo.list('content/science', head.commit), today);
        const changes = [{ path: `content/science/${folder}/index.md`, content: withFrontMatter({ title: title.value.trim() }, editor.value.replace(/\s+$/, '') + '\n') }];
        for (const name of referenced) changes.push({ path: `content/science/${folder}/${name}`, content: new Uint8Array(await images.get(name).blob.arrayBuffer()) });
        return changes;
      },
    );
    for (const name of referenced) await tx('readwrite', (s) => s.delete(name));
    draft.pending = draft.pending.filter((name) => !referenced.includes(name));
    draft.target = folder;
    saveDraft();
    where();
    say('Submitted', 'done');
    $('view').href = `/science/${folder}/`;
    page.classList.add('submitted');
  } catch (error) {
    const reason = { 401: 'The token was refused', 403: 'The token cannot write here', 404: 'The token cannot see the repository', 422: 'The repository kept changing; try again' }[error.status];
    say(reason ?? 'Could not reach GitHub', 'refused');
  } finally {
    button.disabled = false;
    page.classList.remove('sending');
  }
}
$('submit').addEventListener('click', submit);
addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); submit(); }
});
editor.addEventListener('input', () => page.classList.remove('submitted'));
$('toggle-preview').addEventListener('click', () => page.classList.toggle('previewing'));

// ---- Token: pasted once, kept in this browser only ----
$('token-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const value = $('token').value.trim();
  if (!/^[A-Za-z0-9_]{20,255}$/.test(value)) { $('token-note').textContent = 'That does not look like a GitHub token.'; return; }
  localStorage.setItem(TOKEN, value);
  document.documentElement.classList.add('owner');
  page.dataset.state = 'ready';
  editor.focus();
});
$('forget').addEventListener('click', () => {
  if (!confirm('Forget the token in this browser?')) return;
  localStorage.removeItem(TOKEN);
  document.documentElement.classList.remove('owner');
  page.dataset.state = 'locked';
});

// ---- Start ----
(async () => {
  try { draft = { ...draft, ...JSON.parse(localStorage.getItem(DRAFT) ?? '{}') }; } catch { /* a fresh start */ }
  draft.pending ??= [];
  for (const name of draft.pending) {
    const blob = await tx('readonly', (s) => s.get(name)).catch(() => null);
    if (blob) images.set(name, { blob, url: URL.createObjectURL(blob) });
  }
  title.value = draft.title ?? '';
  editor.value = draft.body ?? '';
  page.dataset.state = localStorage.getItem(TOKEN) ? 'ready' : 'locked';
  where();
  render();
  if (page.dataset.state === 'ready') editor.focus();
})();
