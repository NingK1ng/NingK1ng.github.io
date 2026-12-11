import { createRepo, REPO, toBase64 } from '../lib/github.js';
import { countWritten, shortDay, writingDay } from '../lib/writing.js';
import { redeem } from '../lib/device.js';
import { activityRecorder, activityTotals, importPublic, mergeActivity, synchronizeWriter } from '../lib/writer-sync.js';
import { bindWriterVoice, localVoiceCommand } from '../lib/writer-voice.js';

const TOKEN = 'write:token';
const $ = (id) => document.getElementById(id);
const page = document.querySelector('.write');
const section = page.dataset.section;
const oldDraft = section === 'fiction' ? 'write:fiction:draft' : 'write:draft';
const directory = `content/${section}`;
const raw = `https://raw.githubusercontent.com/${REPO}/main/${directory}`;
const title = $('title');
const dialog = $('publication');
const form = $('publication-form');
const status = $('status');
const blobs = new Map();
const ledger = activityRecorder();
const cached = new Map();
let state = {};
let localActivity = {};
let draft;
let editor;
let opening = false;
let sending = false;
let saving = Promise.resolve();
let imageWork = Promise.resolve();
const voice = bindWriterVoice($('voice'), {
  editor: () => editor,
  command: (action, id) => localVoiceCommand(action, id, localStorage.getItem(TOKEN)),
  canStart: () => !opening && !sending && !dialog.open,
  status: text => setStatus(text, text ? 'refused' : ''),
  label: 'Dictate with TypeWhisper',
  failed: error => ({
    unauthorized: 'Unlock this browser again',
    busy: 'TypeWhisper is busy',
    workflow: 'LaTeX workflow unavailable',
    dictation: 'Dictation was interrupted',
    typewhisper: 'Enable the TypeWhisper API',
  })[error.message] ?? 'Open 白 on this Mac and allow local access',
});

const db = new Promise((resolve, reject) => {
  const request = indexedDB.open('write', 2);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains('images')) request.result.createObjectStore('images');
    request.result.createObjectStore('writer');
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function transact(store, mode, operation) {
  const database = await db;
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, mode);
    const request = operation(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

const read = (key) => transact('writer', 'readonly', store => store.get(key));
const write = (key, value) => transact('writer', 'readwrite', store => store.put(value, key));
const fresh = () => ({
  id: crypto.randomUUID(), section, day: writingDay(Date.now()), title: '', body: '',
  visibility: 'draft', reason: '', continued: [], assets: {}, pending: [],
});
const repo = () => createRepo({ token: localStorage.getItem(TOKEN) });

function setStatus(text = '', kind = '') {
  status.textContent = text;
  status.dataset.kind = kind;
}

function showCount() {
  const today = writingDay(Date.now());
  $('day').textContent = shortDay(draft.day);
  $('continuing').textContent = draft.continued?.includes(today) ? ` · 续 ${shortDay(today)}` : '';
  const total = countWritten(editor.value).toLocaleString();
  const written = activityTotals(mergeActivity(state.activity, localActivity, ledger.events))[section][today] ?? 0;
  $('count').textContent = `${total} · +${written.toLocaleString()}`;
}

function previewImage(src) {
  if (!src || /^(?:[a-z]+:|\/)/i.test(src)) return src;
  const name = src.replace(/^\.\//, '');
  const data = draft.assets?.[name];
  if (data) return `data:image/${name.endsWith('.png') ? 'png' : name.endsWith('.jpg') ? 'jpeg' : name.split('.').pop()};base64,${data}`;
  return blobs.get(name)?.url ?? (draft.slug ? `${raw}/${draft.slug}/${name}` : src);
}

function save() {
  draft.title = title.value;
  draft.body = editor.value;
  const snapshot = structuredClone(draft);
  cached.set(snapshot.id, snapshot);
  saving = saving.catch(() => {}).then(() => transact('writer', 'readwrite', store => {
    store.put(snapshot, 'note:' + snapshot.id);
    store.put(snapshot.id, 'active:' + section);
    if (Object.keys(ledger.events).length) {
      const eventKey = Object.keys(ledger.events)[0].slice(0, 36);
      store.put({ events: structuredClone(ledger.events) }, 'activity:' + eventKey);
    }
  }));
  return saving;
}

function changed() {
  page.classList.remove('submitted');
  setStatus();
  showCount();
  save().catch(() => setStatus('Could not save', 'refused'));
}

function typed(day, count) {
  if (!draft) return;
  ledger.add(section, day, count);
  if (day > draft.day && !draft.continued.includes(day)) draft.continued.push(day);
  changed();
}

function listNotes() {
  const list = $('notes');
  list.querySelectorAll('[data-private]').forEach(button => button.remove());
  const local = [...cached.values()].filter(note => note.section === section && (note.body || note.title) &&
    !list.querySelector(`[data-target="${String(note.slug ?? '').replace(/[^0-9-]/g, '')}"]`));
  local.sort((left, right) => right.day.localeCompare(left.day));
  for (const note of local) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.target = note.id;
    button.dataset.private = '';
    button.textContent = [shortDay(note.day), note.title].filter(Boolean).join(' ');
    list.prepend(button);
  }
}

async function publicNote(target) {
  if (!/^\d{4}-\d{2}-\d{2}(?:-\d+)?$/.test(target)) throw new Error('Invalid article');
  const client = repo();
  const head = await client.head();
  const path = `${directory}/${target}/index.md`;
  return importPublic(`public-${section}-${target}`, section, target, await client.read(path, head.commit));
}

async function restoreImages(note) {
  for (const name of note.pending ?? []) {
    if (blobs.has(name)) continue;
    const blob = await transact('images', 'readonly', store => store.get(name));
    if (blob) blobs.set(name, { blob, url: URL.createObjectURL(blob) });
  }
}

async function showDraft(note) {
  draft = { ...fresh(), ...structuredClone(note) };
  await restoreImages(draft);
  title.value = draft.title;
  if (editor) editor.load(draft.body);
  else {
    const { createPaperEditor } = await import('./paper-editor.js');
    editor = await createPaperEditor(document.querySelector('.paper-area'), {
      initial: draft.body, onChange: changed, onTyped: typed, onFiles: addImages,
      imageURL: previewImage, onRefused: () => setStatus('Images only', 'refused'),
    });
  }
  showCount();
}

async function open(target) {
  if (opening || sending) return;
  opening = true;
  $('open').open = false;
  try {
    if (voice.active) await voice.finish();
    if (draft && editor) await save();
    const found = target ? (cached.get(target) ?? [...cached.values()].find(note => note.section === section && note.slug === target)) : null;
    const candidate = found ?? (target ? await publicNote(target) : fresh());
    await showDraft(cached.get(candidate.id) ?? candidate);
    await save();
    setStatus();
    editor.focus();
  } catch {
    setStatus('Could not open it', 'refused');
  } finally {
    opening = false;
  }
}

function addImages(files) {
  const target = draft;
  imageWork = imageWork.catch(() => {}).then(async () => {
    for (const file of files) {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      const png = file.type === 'image/png' || file.type === 'image/gif';
      const blob = await new Promise(resolve => canvas.toBlob(resolve, png ? 'image/png' : 'image/jpeg', 0.86));
      if (!blob || draft !== target) return;
      const name = `img-${crypto.randomUUID()}.${png ? 'png' : 'jpg'}`;
      await transact('images', 'readwrite', store => store.put(blob, name));
      if (draft !== target) return;
      blobs.set(name, { blob, url: URL.createObjectURL(blob) });
      draft.pending.push(name);
      editor.insertImage(`./${name}`);
    }
    await saving;
  }).catch(() => setStatus('Could not insert the image', 'refused'));
}

async function prepare(note) {
  const assets = {};
  for (const [name, value] of Object.entries(note.assets ?? {})) {
    if (note.body.includes(name)) assets[name] = value;
  }
  for (const name of note.pending ?? []) {
    if (!note.body.includes(name)) continue;
    const blob = blobs.get(name)?.blob ?? await transact('images', 'readonly', store => store.get(name));
    if (!blob) throw new Error('Missing image');
    assets[name] = toBase64(new Uint8Array(await blob.arrayBuffer()));
  }
  return { ...note, assets };
}

async function sync() {
  if (sending || opening) return;
  const visibility = form.elements.visibility.value;
  const reason = $('reason').value.trim();
  if (visibility === 'sealed' && !reason) return;
  sending = true;
  $('confirm-sync').disabled = true;
  $('cancel-sync').disabled = true;
  $('sync-error').textContent = 'Syncing…';
  try {
    await imageWork;
    Object.assign(draft, { visibility, reason, day: $('writing-date').value });
    await save();
    const records = await transact('writer', 'readonly', store => store.getAll());
    const local = records.filter(item => item?.id && (item.body || item.title || state.bases?.[item.id]));
    const events = mergeActivity(...records.filter(item => item?.events).map(item => item.events), ledger.events);
    const tokens = localStorage.getItem(TOKEN);
    const result = await synchronizeWriter({
      token: tokens, state, notes: await Promise.all(local.map(prepare)), events,
      apply: async notes => {
        await transact('writer', 'readwrite', store => {
          for (const note of notes) store.put({ ...note, pending: [] }, 'note:' + note.id);
        });
        for (const note of notes) cached.set(note.id, { ...note, pending: [] });
        return [];
      },
      persist: async next => { await write('state', next); state = next; },
    });
    const id = result.conflicts[draft.id] ?? draft.id;
    if (cached.has(id) && id !== draft.id) await showDraft(cached.get(id));
    else if (result.notes[id] && (result.notes[id].body !== draft.body || result.notes[id].title !== draft.title)) {
      await showDraft(cached.get(id) ?? result.notes[id]);
    }
    await save();
    listNotes();
    dialog.close();
    const receipt = result.outcome[id];
    if (receipt?.visibility === 'public') {
      $('view').href = `/${section}/${receipt.slug}/`;
      page.classList.add('submitted');
    }
    const conflict = Object.keys(result.conflicts).length || Object.values(result.outcome).some(item => item.conflict);
    setStatus(conflict ? 'Versions kept' : 'Synced', conflict ? 'refused' : 'done');
  } catch (error) {
    const messages = { 401: 'The device needs to be unlocked again', 403: 'Writing permission unavailable', 404: 'Writing storage unavailable' };
    $('sync-error').textContent = messages[error.status] ?? 'Could not sync';
  } finally {
    sending = false;
    $('confirm-sync').disabled = false;
    $('cancel-sync').disabled = false;
  }
}

function visibilityChanged() {
  const sealed = form.elements.visibility.value === 'sealed';
  $('reason').hidden = !sealed;
  $('reason').required = sealed;
}

async function showSync() {
  if (!draft || sending || opening || dialog.open) return;
  if (voice.active) await voice.finish();
  if (sending || opening || dialog.open) return;
  $('writing-date').value = draft.day;
  form.elements.visibility.value = draft.visibility ?? 'draft';
  $('reason').value = draft.reason ?? '';
  $('sync-error').textContent = '';
  visibilityChanged();
  dialog.showModal();
}

title.addEventListener('input', changed);
$('open').addEventListener('toggle', () => { if ($('open').open) listNotes(); });
$('notes').addEventListener('click', event => {
  const button = event.target.closest('[data-target]');
  if (button) open(button.dataset.target);
});
document.addEventListener('click', event => {
  if (!$('open').contains(event.target)) $('open').open = false;
});
$('pick-image').addEventListener('click', () => $('image-file').click());
$('image-file').addEventListener('change', event => { addImages(event.target.files); event.target.value = ''; });
$('submit').addEventListener('click', showSync);
$('cancel-sync').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', event => { if (sending) event.preventDefault(); });
form.addEventListener('input', visibilityChanged);
form.addEventListener('submit', event => { event.preventDefault(); sync(); });
addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && page.dataset.state === 'ready' && !event.isComposing) {
    event.preventDefault();
    if (dialog.open) form.requestSubmit();
    else showSync();
  }
});

function unlocked(token) {
  localStorage.setItem(TOKEN, token);
  document.documentElement.classList.add('owner');
  start();
}

$('unlock').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type=submit]');
  button.disabled = true;
  try { unlocked(await redeem($('code').value, { repo: REPO })); }
  catch { $('gate-note').textContent = 'Code unavailable or expired'; }
  finally { button.disabled = false; }
});
$('use-token').addEventListener('click', () => {
  const row = document.querySelector('.token-row');
  row.hidden = !row.hidden;
  if (!row.hidden) $('token').focus();
});
$('save-token').addEventListener('click', () => {
  const token = $('token').value.trim();
  if (!/^[A-Za-z0-9_]{20,255}$/.test(token)) { $('gate-note').textContent = 'Invalid token'; return; }
  $('token').value = '';
  unlocked(token);
});
$('forget').addEventListener('click', async () => {
  if (!confirm('Forget the token in this browser? Writing will need a new device code.')) return;
  await saving;
  localStorage.removeItem(TOKEN);
  location.reload();
});

async function start() {
  page.dataset.state = 'loading';
  try {
    state = await read('state') ?? {};
    const all = await transact('writer', 'readonly', store => store.getAll());
    localActivity = mergeActivity(...all.filter(item => item?.events).map(item => item.events));
    for (const note of all.filter(note => note?.id)) cached.set(note.id, note);
    let remembered = cached.get(await read('active:' + section));
    if (!remembered) {
      const previous = JSON.parse(localStorage.getItem(oldDraft) ?? 'null');
      if (previous?.body || previous?.title) {
        const original = previous.target ? await publicNote(previous.target).catch(() => ({})) : {};
        remembered = { ...fresh(), ...original, title: previous.title ?? '', body: previous.body ?? '', pending: previous.pending ?? [] };
      }
    }
    await showDraft(remembered ?? fresh());
    if (remembered) await save();
    page.dataset.state = 'ready';
    const params = new URLSearchParams(location.search);
    history.replaceState(null, '', location.pathname);
    if (params.has('open')) await open(params.get('open'));
    else if (params.has('new')) await open(null);
    else editor.focus();
  } catch {
    $('gate-note').textContent = 'Could not start the editor';
    page.dataset.state = 'locked';
  }
}

if (localStorage.getItem(TOKEN)) start();
else {
  page.dataset.state = 'locked';
  $('code').focus();
}
