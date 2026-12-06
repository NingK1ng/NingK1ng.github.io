// The paginated editor saves one Markdown draft. Text is typed here; images can be pasted or dropped.
import { createRepo, freeFolder, GitHubError, withFrontMatter, splitFrontMatter, REPO } from '../lib/github.js';
import { countWritten, inserted, shortDay, writingDay } from '../lib/writing.js';
import { redeem } from '../lib/device.js';

const TOKEN = 'write:token';
const $ = (id) => document.getElementById(id);
const page = document.querySelector('.write');
const section = page.dataset.section;
const fiction = section === 'fiction';
const label = fiction ? 'Fiction' : 'Science';
const DRAFT = fiction ? 'write:fiction:draft' : 'write:draft';
const directory = `content/${section}`;
const RAW = `https://raw.githubusercontent.com/${REPO}/main/${directory}`;
const title = $('title');
const status = $('status');
let editor;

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

// ---- Draft: the text, which note it continues, and the note as it stood when today began ----
const fresh = () => ({ title: '', body: '', target: null, pending: [], base: '', baseDay: writingDay(Date.now()), dirty: false });
let draft = fresh();
const saveDraft = () => {
  draft.title = title.value;
  draft.body = editor.value;
  localStorage.setItem(DRAFT, JSON.stringify(draft));
};
const firstDay = () => (draft.target ? draft.target.slice(0, 10) : writingDay(Date.now()));

function say(text, kind = '') {
  status.textContent = text;
  status.dataset.kind = kind;
  status.classList.remove('flash');
  void status.offsetWidth;
  status.classList.add('flash');
}

function where() {
  const today = writingDay(Date.now());
  const first = firstDay();
  $('day').textContent = shortDay(first);
  $('continuing').textContent = draft.target && today > first ? ` · 续 ${shortDay(today)}` : '';
  const open = $('open');
  if (draft.target && ![...open.options].some((option) => option.value === draft.target)) {
    // A note submitted after this page was built is not in the list yet.
    open.add(new Option(`${shortDay(draft.target.slice(0, 10))} ${draft.title}`.trim(), draft.target), 1);
  }
  open.value = draft.target ?? '';
}

/** Characters in the note, and what today added to it, by the same rule as the heatmap. */
function count() {
  const total = countWritten(editor.value);
  const today = inserted(draft.base ?? '', editor.value);
  $('count').textContent = `${total.toLocaleString('en-US')} ${total === 1 ? 'character' : 'characters'}` + (draft.target ? ` · +${today.toLocaleString('en-US')} today` : '');
}

let countTimer = 0;
function imageURL(src) {
  if (!src || /^(?:[a-z]+:|\/)/i.test(src)) return src;
  const name = src.replace(/^\.\//, '');
  return images.get(name)?.url ?? (draft.target ? `${RAW}/${draft.target}/${name}` : src);
}

function changed() {
  draft.dirty = true;
  saveDraft();
  where();
  clearTimeout(countTimer);
  countTimer = setTimeout(count, 90);
  page.classList.remove('submitted');
  say('Draft saved', 'quiet');
}

// ---- Typing only: refuse text from elsewhere, accept images ----
let copiedTitle = null;
const rememberTitle = () => { copiedTitle = title.value.slice(title.selectionStart, title.selectionEnd); };
title.addEventListener('copy', rememberTitle);
title.addEventListener('cut', rememberTitle);
const refuse = () => say('Text has to be typed here', 'refused');

async function addImages(files) {
  const openDraft = draft;
  try {
    for (const file of files) {
      const { blob, ext } = await shrink(file);
      if (draft !== openDraft) return;
      const name = `img-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}.${ext}`;
      await tx('readwrite', (s) => s.put(blob, name));
      if (draft !== openDraft) {
        await tx('readwrite', (s) => s.delete(name));
        return;
      }
      images.set(name, { blob, url: URL.createObjectURL(blob) });
      draft.pending.push(name);
      editor.insertImage(`./${name}`);
    }
  } catch {
    say('Could not insert the image', 'refused');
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
  bitmap.close();
  const png = file.type === 'image/png' || file.type === 'image/gif';
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, png ? 'image/png' : 'image/jpeg', 0.86));
  if (!blob) throw new Error('Image encoding failed');
  return { blob, ext: png ? 'png' : 'jpg' };
}

const imagesIn = (list) => [...(list ?? [])].filter((f) => f.type.startsWith('image/'));
title.addEventListener('paste', (event) => {
  const text = event.clipboardData?.getData('text/plain') ?? '';
  if (text !== copiedTitle) { event.preventDefault(); refuse(); }
});
title.addEventListener('input', changed);
$('pick-image').addEventListener('click', () => $('image-file').click());
$('image-file').addEventListener('change', (event) => { addImages(imagesIn(event.target.files)); event.target.value = ''; });

// ---- Opening a note to continue it ----
const repo = () => createRepo({ token: localStorage.getItem(TOKEN) });

/** The note as it stood when today began, from its history; empty if it was begun today. */
async function baseline(target) {
  const path = `${directory}/${target}/index.md`;
  const start = new Date(Date.parse(`${writingDay(Date.now())}T04:00:00+08:00`)).toISOString();
  const commits = await repo().call('GET', `commits?path=${encodeURIComponent(path)}&until=${start}&per_page=1`);
  if (!Array.isArray(commits) || commits.length === 0) return '';
  const text = await repo().read(path, commits[0].sha);
  return text === null ? '' : splitFrontMatter(text).body;
}

async function open(target) {
  if (!target) {
    draft = fresh();
  } else {
    if (!/^\d{4}-\d{2}-\d{2}(?:-\d+)?$/.test(target)) { say('Could not open it', 'refused'); where(); return; }
    say('Opening…');
    const text = await fetch(`${RAW}/${target}/index.md`, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).catch(() => null);
    if (text === null) { say('Could not open it', 'refused'); where(); return; }
    const { fields, body } = splitFrontMatter(text);
    if (fiction && (fields.source !== 'web' || fields.sealed)) { say('Open this piece in 白', 'refused'); where(); return; }
    draft = { ...fresh(), title: fields.title ?? '', body, target, base: await baseline(target).catch(() => body) };
  }
  title.value = draft.title;
  editor.load(draft.body);
  saveDraft();
  where();
  count();
  say(target ? 'Opened' : 'New note', 'quiet');
  editor.focus();
}

$('open').addEventListener('change', (event) => {
  const target = event.target.value || null;
  if (draft.dirty && !confirm('The draft has not been submitted. Replace it?')) { where(); return; }
  open(target);
});

// ---- Submit ----
async function submit() {
  if (!localStorage.getItem(TOKEN) || $('submit').disabled) return;
  if (!editor.value.trim()) { say('Nothing to submit', 'refused'); return; }
  const button = $('submit');
  button.disabled = true;
  $('open').disabled = true;
  page.classList.add('sending');
  say('Submitting…');
  saveDraft();
  const today = writingDay(Date.now());
  const body = editor.value;
  const headline = title.value.trim();
  const referenced = draft.pending.filter((name) => body.includes(`./${name}`) && images.has(name));
  let folder = draft.target;
  try {
    const client = repo();
    await client.commit(
      draft.target ? `${label} ${shortDay(draft.target.slice(0, 10))}${today > draft.target.slice(0, 10) ? ` 续 ${shortDay(today)}` : ''}` : `${label} ${shortDay(today)}`,
      async (head) => {
        folder = draft.target ?? freeFolder(await client.list(directory, head.commit), today);
        const path = `${directory}/${folder}/index.md`;
        let fields = {};
        if (fiction && draft.target) {
          const current = await client.read(path, head.commit);
          fields = splitFrontMatter(current ?? '').fields;
          if (fields.source !== 'web' || fields.sealed) throw new GitHubError(409, 'This piece cannot be edited online');
        } else if (fiction) {
          fields = { date: today, source: 'web' };
        }
        fields.title = headline;
        const changes = [{ path, content: withFrontMatter(fields, body.replace(/\s+$/, '') + '\n') }];
        for (const name of referenced) changes.push({ path: `${directory}/${folder}/${name}`, content: new Uint8Array(await images.get(name).blob.arrayBuffer()) });
        return changes;
      },
    );
    for (const name of referenced) await tx('readwrite', (s) => s.delete(name));
    draft.pending = draft.pending.filter((name) => !referenced.includes(name));
    draft.target = folder;
    draft.dirty = editor.value !== body || title.value.trim() !== headline;
    saveDraft();
    where();
    count();
    say(draft.dirty ? 'Submitted · draft saved' : 'Submitted', 'done');
    $('view').href = `/${section}/${folder}/`;
    page.classList.add('submitted');
  } catch (error) {
    const reason = { 401: 'The token was refused', 403: 'The token cannot write here', 404: 'The token cannot see the repository', 409: 'This piece cannot be edited online', 422: 'The repository kept changing; try again' }[error.status];
    say(reason ?? 'Could not reach GitHub', 'refused');
  } finally {
    button.disabled = false;
    $('open').disabled = false;
    page.classList.remove('sending');
  }
}
$('submit').addEventListener('click', submit);
addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && page.dataset.state === 'ready') { event.preventDefault(); submit(); }
});

// ---- Unlocking this browser: a device code from 白, or a token pasted once ----
function unlocked(token) {
  localStorage.setItem(TOKEN, token);
  document.documentElement.classList.add('owner');
  start();
}
$('unlock').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.target.querySelector('button[type="submit"]');
  button.disabled = true;
  $('gate-note').textContent = 'Checking…';
  try { unlocked(await redeem($('code').value, { repo: REPO })); $('gate-note').textContent = ''; }
  catch { $('gate-note').textContent = 'That code did not work, or it has expired.'; }
  finally { button.disabled = false; }
});
$('use-token').addEventListener('click', () => { document.querySelector('.token-row').hidden = false; $('token').focus(); });
$('save-token').addEventListener('click', () => {
  const value = $('token').value.trim();
  if (!/^[A-Za-z0-9_]{20,255}$/.test(value)) { $('gate-note').textContent = 'That does not look like a GitHub token.'; return; }
  unlocked(value);
});
$('forget').addEventListener('click', () => {
  if (!confirm('Forget the token in this browser? Writing will need a new device code.')) return;
  localStorage.removeItem(TOKEN);
  document.documentElement.classList.remove('owner');
  page.dataset.state = 'locked';
});

// ---- Start: restore the draft, then follow ?new or ?open from the + button and Continue links ----
async function start() {
  page.dataset.state = 'loading';
  try { draft = { ...fresh(), ...JSON.parse(localStorage.getItem(DRAFT) ?? '{}') }; } catch { draft = fresh(); }
  draft.pending ??= [];
  for (const name of draft.pending) {
    if (images.has(name)) continue;
    const blob = await tx('readonly', (s) => s.get(name)).catch(() => null);
    if (blob) images.set(name, { blob, url: URL.createObjectURL(blob) });
  }
  title.value = draft.title ?? '';
  try {
    if (editor) editor.load(draft.body ?? '');
    else {
      const { createPaperEditor } = await import('./paper-editor.js');
      editor = await createPaperEditor(document.querySelector('.paper-area'), {
        initial: draft.body ?? '', onChange: changed, onFiles: addImages, imageURL, onRefused: refuse,
      });
    }
  } catch {
    $('gate-note').textContent = 'Could not start the editor. Refresh to retry.';
    page.dataset.state = 'locked';
    return;
  }
  page.dataset.state = 'ready';
  const params = new URLSearchParams(location.search);
  history.replaceState(null, '', location.pathname);
  const asked = params.has('open') ? params.get('open') : params.has('new') ? '' : undefined;
  const today = writingDay(Date.now());
  if (asked !== undefined && asked !== (draft.target ?? '') && !draft.dirty) { await open(asked || null); return; }
  if (asked !== undefined && asked !== (draft.target ?? '')) say('Kept the draft you had not submitted', 'refused');
  else if (draft.baseDay !== today) {
    // A new day: what the note had when today began is what it has now.
    draft.base = draft.target ? await baseline(draft.target).catch(() => draft.body) : '';
    draft.baseDay = today;
    saveDraft();
  }
  where();
  count();
  editor.focus();
}

if (localStorage.getItem(TOKEN)) start();
else {
  page.dataset.state = 'locked';
  $('code').focus();
}
