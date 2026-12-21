import { read, transact } from '../lib/writer-db.js';
import { createRepo, REPO, toBase64 } from '../lib/github.js';
import { countWritten, shortDay, writingDay } from '../lib/writing.js';
import { redeem } from '../lib/device.js';
import { activityRecorder, liveCounts, importPublic, mergeActivity, noteHash, readWriterNote, readWriterTrash, synchronizeWriter } from '../lib/writer-sync.js';
import { acknowledged, counted, readActivity, watchActivity, withWriterLock } from './checkins.js';
import { cachedDraftIndex, rememberDrafts } from './draft-index.js';
import { rememberPublication, waitForArticle } from '../lib/published-page.js';
import { createVideoEditor, isVideoFile } from '../lib/video-editor.js';
import { MAX_VIDEO_BYTES, resolveVideo } from '../lib/video-storage.js';
import { bindWriterVoice, localVoiceCommand } from '../lib/writer-voice.js';
import { bindWechatCopy } from './wechat-copy.js';

const TOKEN = 'write:token';
const $ = (id) => document.getElementById(id);
const page = document.querySelector('.write');
const section = page.dataset.section;
const oldDraft = section === 'fiction' ? 'write:fiction:draft' : 'write:draft';
const directory = `content/${section}`;
const raw = `https://raw.githubusercontent.com/${REPO}/main/${directory}`;
const title = $('title');
const dialog = $('publication');
const actions = dialog.querySelectorAll('[data-visibility]');
const date = $('writing-date');
const status = $('status');
const blobs = new Map();
const uploads = new Map();
const ledger = activityRecorder();
const cached = new Map();
const tab = crypto.randomUUID();
let state = {};
let activity = {};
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

const fresh = () => ({
  id: crypto.randomUUID(), section, day: writingDay(Date.now()), title: '', body: '',
  visibility: 'draft', reason: '', continued: [], assets: {}, pending: [],
});
const repo = () => createRepo({ token: localStorage.getItem(TOKEN) });

function setStatus(text = '', kind = '') {
  status.textContent = text;
  status.dataset.kind = kind;
}

let publication = 0;
function hideView() {
  publication++;
  page.classList.remove('submitted', 'sending');
  $('view').removeAttribute('href');
}

async function offerView({ slug, revision }) {
  const version = ++publication;
  const path = `/${section}/${slug}/`;
  rememberPublication(path, revision);
  page.classList.add('sending');
  setStatus('Saved · Deploying…');
  const url = await waitForArticle(path, revision, () => version === publication);
  if (version !== publication) return;
  page.classList.remove('sending');
  if (!url) return setStatus('Saved · Deployment pending');
  $('view').href = url;
  page.classList.add('submitted');
  showSaved();
}

function showSaved() {
  if (state.pendingRetire?.length) setStatus('Saved · Video removal pending', 'refused');
  else setStatus('Synced', 'done');
}

const videoMessages = {
  GITHUB_RATE_LIMIT: 'GitHub rate limit. Draft saved.',
  VIDEO_UNAVAILABLE: 'Video storage unavailable',
  VIDEO_UPLOAD: 'Could not upload the video',
  VIDEO_PENDING: 'Video not confirmed. Draft saved.',
  VIDEO_LIMIT: 'Video storage full',
  VIDEO_MISSING: 'Sync on the device where you added the video',
  VIDEO_FORMAT: 'Choose a playable MP4',
};

// Use distinct keys in the existing binary store so older tabs can stay open.
// The writer store, private sync and word counter see only the references.
const videoKey = video => 'video:' + video.id;
const videos = createVideoEditor($('videos'), {
  read: video => transact('images', 'readonly', store => store.get(videoKey(video))),
  remote: (video, note) => note.visibility === 'public'
    ? resolveVideo(video, { token: localStorage.getItem(TOKEN) }) : null,
  canEdit: () => !opening && !sending && !dialog.open,
  async changed(list, note, attachment) {
    if (note !== draft) return;
    const previous = draft.videos ?? [];
    const pending = draft.pendingVideoEdit;
    draft.videos = list;
    if (list.length !== previous.length || list.some((v, i) => v.id !== previous[i]?.id)) draft.pendingVideoEdit = true;
    hideView();
    setStatus();
    const removed = previous.filter(old => !list.some(item => item.id === old.id));
    try { await save(attachment, removed); }
    catch (error) {
      draft.videos = previous;
      draft.pendingVideoEdit = pending;
      throw error;
    }
  },
  failed: error => setStatus(error.code === 'VIDEO_LIMIT'
    ? `Choose an MP4 up to ${MAX_VIDEO_BYTES / 1024 / 1024} MiB`
    : videoMessages[error.code] ?? 'Could not save the video', 'refused'),
});

function releaseVideos(transaction, removed) {
  // A second draft or a conflict copy may still point at a local video.
  const request = transaction.objectStore('writer').getAll();
  request.onsuccess = () => {
    for (const video of removed) {
      if (!request.result.some(note => note?.videos?.some(item => item.id === video.id))) {
        transaction.objectStore('images').delete(videoKey(video));
      }
    }
  };
}

function editingPublished() {
  return draft.visibility === 'public' && Boolean(draft.publishedSlug || draft.slug);
}

function publishedDay() {
  const slug = draft.publishedSlug || draft.slug;
  const entry = Array.from($('notes').querySelectorAll('[data-published]')).find(el => el.dataset.target === slug);
  return entry?.dataset.published ?? draft.publishedDay ?? draft.continued?.at(-1) ?? draft.day;
}

function showCount() {
  const today = writingDay(Date.now());
  const editing = editingPublished();
  $('day').textContent = shortDay(editing ? publishedDay() : draft.day);
  $('continuing').textContent = !editing && draft.continued?.includes(today) ? ` · 续 ${shortDay(today)}` : '';
  const total = countWritten(editor.value).toLocaleString();
  const written = (liveCounts(activity.prior, activity.known, activity.local, ledger.events)[section][today] ?? 0)
    + (state.voiceTotals?.[section]?.[today] ?? 0);
  $('count').textContent = `${total} characters · +${written.toLocaleString()} today`;
}

function previewImage(src) {
  if (!src || /^(?:[a-z]+:|\/)/i.test(src)) return src;
  const name = src.replace(/^\.\//, '');
  const data = draft.assets?.[name];
  if (data) return `data:image/${name.endsWith('.png') ? 'png' : name.endsWith('.jpg') ? 'jpeg' : name.split('.').pop()};base64,${data}`;
  return blobs.get(name)?.url ?? (draft.slug ? `${raw}/${draft.slug}/${name}` : src);
}

function save(attachment, removed = []) {
  draft.title = title.value;
  draft.body = editor.value;
  draft.voice = editor.voice;
  const snapshot = structuredClone(draft);
  snapshot.localBase = state.bases?.[draft.id] ?? '';
  snapshot.savedBy = tab;
  const stores = attachment || removed.length ? ['writer', 'images'] : 'writer';
  // IndexedDB orders writes to the same store. Queue them immediately:
  // waiting for the previous completion event loses keystrokes on navigation.
  saving = transact(stores, 'readwrite', store => {
    if (attachment) store.transaction.objectStore('images').put(attachment.local, videoKey(attachment.video));
    store.put(snapshot, 'note:' + snapshot.id);
    if (removed.length) releaseVideos(store.transaction, removed);
    store.put(snapshot.id, 'active:' + section);
    if (Object.keys(ledger.events).length) {
      const eventKey = Object.keys(ledger.events)[0].slice(0, 36);
      store.put({ events: structuredClone(ledger.events) }, 'activity:' + eventKey);
    }
    // Video removal still needs to issue deletes from its read callback.
    if (!removed.length) store.transaction.commit?.();
  }).then(() => { cached.set(snapshot.id, snapshot); });
  return saving;
}

// A tab only knows the revisions it opened. Merge the acknowledged keys
// atomically and keep a resumed draft paired with the base it was edited on.
async function persistState(next) {
  const ids = Object.keys(next.bases).filter(id => id === draft.id || next.bases[id] !== state.bases?.[id]);
  await transact('writer', 'readwrite', store => {
    const get = store.get('state');
    get.onsuccess = () => {
      const current = get.result ?? {};
      const bases = { ...current.bases };
      const metadata = { ...current.metadata };
      for (const id of ids) {
        bases[id] = next.bases[id];
        if (next.metadata[id]) metadata[id] = next.metadata[id];
      }
      store.put({ ...current, ...next, bases, metadata, activity: mergeActivity(current.activity, next.activity) }, 'state');
    };
    const key = 'note:' + draft.id;
    const stored = store.get(key);
    stored.onsuccess = () => {
      if (stored.result?.savedBy === tab && next.bases[draft.id] !== stored.result.localBase) {
        store.put({ ...stored.result, localBase: next.bases[draft.id] }, key);
      }
    };
  });
  state = next;
}

function changed() {
  hideView();
  setStatus();
  showCount();
  return save().catch(() => setStatus('Could not save', 'refused'));
}

function typed(day, count) {
  if (!draft) return;
  ledger.add(section, day, count);
  if (!editingPublished() && day > draft.day && !draft.continued.includes(day)) draft.continued.push(day);
  changed().then(counted);
}

function listNotes() {
  const list = $('notes');
  list.querySelectorAll('[data-private]').forEach(button => button.remove());
  const local = [...cached.values()].filter(note => note.section === section && note.visibility !== 'trashed' && (note.body || note.title || note.videos?.length) &&
    (note.visibility !== 'public' || !list.querySelector(`[data-target="${String(note.publishedSlug || note.slug || '').replace(/[^0-9-]/g, '')}"]`)));
  local.sort((left, right) => right.day.localeCompare(left.day));
  for (const note of local) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.target = note.id;
    button.dataset.private = '';
    button.textContent = [shortDay(note.day), note.title].filter(Boolean).join(' ');
    if (note.visibility === 'draft') {
      button.append(dialog.querySelector('[data-visibility="draft"] svg').cloneNode(true));
      button.setAttribute('aria-label', button.textContent + ' · 草稿');
    }
    list.prepend(button);
  }
}

async function publicNote(target) {
  if (!/^\d{4}-\d{2}-\d{2}(?:-\d+)?$/.test(target)) throw new Error('Invalid article');
  const path = `${directory}/${target}/index.md`;
  const published = await importPublic('public-' + section + '-' + target, section, target, await repo().read(path, 'main'));
  return loadNote(published.id, cached.get(published.id), published);
}

async function loadNote(id, local, published) {
  if (local && local.section !== section) throw new Error('Wrong section');
  // Prefer unsent edits on this device. Never advance their base to a newer
  // remote revision: doing so would overwrite the other copy on the next save.
  const base = state.bases?.[id];
  if (local && !base) return local;
  if (local && local.visibility === 'draft' && !published) {
    const index = await cachedDraftIndex(localStorage.getItem(TOKEN));
    if (index && Date.now() - index.time < 30_000 &&
        index.rows.some(row => row.section === section && row.id === id && row.revision === base)) return local;
  }
  if (local && await noteHash(await prepare(local)) !== base) return local;
  const remote = await readWriterNote({ token: localStorage.getItem(TOKEN), existingKey: state.key }, id)
    .catch(() => null);
  if (!remote) {
    if (local || published) return local ?? published;
    throw new Error('Draft unavailable');
  }
  if (remote.section !== section || remote.visibility === 'trashed') throw new Error('Draft unavailable');
  const { privateRevision, ...note } = remote;
  if (local && privateRevision === base) return local;
  state.bases = { ...state.bases, [id]: privateRevision };
  return { ...note, publishedSlug: published?.slug ?? local?.publishedSlug };
}

async function restoreImages(note) {
  for (const name of note.pending ?? []) {
    if (blobs.has(name)) continue;
    const blob = await transact('images', 'readonly', store => store.get(name));
    if (blob) blobs.set(name, { blob, url: URL.createObjectURL(blob) });
  }
}

async function showDraft(note) {
  const next = { ...fresh(), ...structuredClone(note) };
  await restoreImages(next);
  draft = next;
  title.value = draft.title;
  if (editor) editor.load(draft.body, draft.voice);
  else {
    const { createPaperEditor } = await import('./paper-editor.js');
    editor = await createPaperEditor(document.querySelector('.paper-area'), {
      initial: draft.body, initialVoice: draft.voice, onChange: changed, onTyped: typed, onFiles: addFiles,
      imageURL: previewImage, onRefused: () => setStatus('Images or MP4 only', 'refused'),
    });
  }
  videos.show(draft);
  showCount();
}

async function open(target, privateLink = false) {
  if (opening || sending) return;
  opening = true;
  $('open').open = false;
  try {
    if (voice.active) await voice.finish();
    await Promise.all([imageWork, videos.flush()]);
    if (draft && editor) await save();
    document.querySelector('.paper-area').inert = true;
    const found = cached.get(target) ?? [...cached.values()].find(note => note.section === section &&
      target && (note.slug === target || note.publishedSlug === target));
    let candidate;
    if (!target) candidate = fresh();
    else if (privateLink || found) candidate = await loadNote(found?.id ?? target, found);
    else candidate = await publicNote(target);
    await showDraft(candidate);
    await save();
    history.replaceState({ note: draft.id }, '', location.pathname);
    hideView();
    setStatus();
    document.querySelector('.paper-area').inert = false;
    editor.focus();
  } catch (error) {
    if (!editor) await showDraft(fresh());
    setStatus(videoMessages[error.code] ?? 'Could not open it', 'refused');
  } finally {
    document.querySelector('.paper-area').inert = false;
    opening = false;
  }
}

function addFiles(files) {
  const items = Array.from(files);
  const images = items.filter(file => !isVideoFile(file) && file.type.startsWith('image/'));
  if (images.length) addImages(images);
  videos.add(items.filter(isVideoFile));
}

function addImages(files) {
  if (!draft || sending || opening) return;
  files = Array.from(files);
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

async function referencedImages(note) {
  const assets = {};
  for (const [name, value] of Object.entries(note.assets ?? {})) {
    if (note.body.includes(name)) assets[name] = value;
  }
  for (const name of note.pending ?? []) {
    if (!note.body.includes(name)) continue;
    const blob = blobs.get(name)?.blob ?? await transact('images', 'readonly', store => store.get(name));
    if (!blob) throw new Error('Image unavailable');
    assets[name] = toBase64(new Uint8Array(await blob.arrayBuffer()));
  }
  return assets;
}

async function prepare(note) {
  return { ...note, assets: await referencedImages(note), voice: editor ? editor.matchVoice(note.body, note.voice) : note.voice };
}

bindWechatCopy($('wechat-copy'), async () => {
  const target = draft;
  await imageWork;
  if (!editor || target !== draft || opening) throw new Error('Draft unavailable');
  const note = { ...target, body: editor.value };
  const [{ wechatDraft }, assets] = await Promise.all([import('../lib/wechat-draft.js'), referencedImages(note)]);
  return wechatDraft(note.body, src => {
    if (!src || /^(?:[a-z]+:|\/)/i.test(src)) return src;
    const name = src.replace(/^\.\//, '');
    const slug = note.publishedSlug || note.slug;
    if (assets[name]) {
      const type = name.endsWith('.jpg') ? 'jpeg' : name.split('.').pop();
      return 'data:image/' + type + ';base64,' + assets[name];
    }
    return slug ? raw + '/' + slug + '/' + name : '';
  });
});

async function sync(visibility) {
  if (sending || opening || !draft) return;
  const trash = visibility === 'trashed';
  if (!trash && (!dialog.open || !date.reportValidity())) return;
  sending = true;
  for (const button of actions) button.disabled = true;
  date.disabled = true;
  hideView();
  const status = $('sync-error');
  status.toggleAttribute('data-busy', true);
  status.textContent = 'Syncing…';
  let timer;
  function onVideoProgress({ phase, sent, total }) {
    clearInterval(timer);
    if (phase === 'publishing') {
      const start = Date.now();
      const tick = () => {
        const seconds = Math.floor((Date.now() - start) / 1000);
        status.textContent = 'Processing video… ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
      };
      tick();
      timer = setInterval(tick, 1000);
    } else {
      status.textContent = phase === 'upload' ? 'Uploading… ' + sent + '/' + total : 'Saving article…';
    }
  }
  const trashButton = $('trash-note');
  if (trashButton) trashButton.disabled = true;
  if (trash) setStatus('Saving…');
  try {
    if (voice.active && !await voice.finish()) return;
    await Promise.all([imageWork, videos.flush()]);
    if (trash && !title.value.trim() && !editor.value.trim() && !draft.videos?.length) { setStatus(); return; }
    // The private sync may succeed before the public upload fails. In that
    // case only a new explicit confirmation on this draft should retry it.
    if (visibility === 'public' && draft.videos?.length) draft.pendingVideoEdit = true;
    const editing = editingPublished();
    Object.assign(draft, { visibility, reason: '', day: trash || editing ? draft.day : date.value });
    await save();
    const result = await withWriterLock(async () => {
      const latest = await readActivity();
      const current = await read('state');
      const token = localStorage.getItem(TOKEN);
      const result = await synchronizeWriter({
        token, state: { ...state, key: latest.key || state.key, pendingRetire: current?.pendingRetire, voiceTotals: current?.voiceTotals },
        primaryId: draft.id, loadVideo: videos.loadVideo, onVideoProgress, uploads, verifyOnDeploy: true,
        notes: [await prepare(draft)], events: mergeActivity(latest.known, latest.local, ledger.events),
        apply: async notes => {
          await transact('writer', 'readwrite', store => {
            for (const note of notes) store.put({ ...note, pending: [] }, 'note:' + note.id);
          });
          for (const note of notes) cached.set(note.id, { ...note, pending: [] });
          return [];
        },
        persist: persistState,
      });
      await rememberDrafts(token, result.draftIndex);
      await acknowledged({ key: state.key, activity: state.activity, counts: result.counts });
      return result;
    });
    const id = result.conflicts[draft.id] ?? draft.id;
    if (cached.has(id) && id !== draft.id) await showDraft(cached.get(id));
    else if (result.received.includes(id) && !result.failures.includes(id)) {
      // An unchanged body can still have a different privacy setting, date,
      // reason or assets. Do not write old metadata back over the received note.
      await showDraft(cached.get(id) ?? result.notes[id]);
    }
    const receipt = result.outcome[id];
    const conflict = result.failures.includes(id) || receipt?.visibility !== visibility;
    if (!conflict) {
      delete draft.pendingVideoEdit;
      if (receipt.slug) draft.publishedSlug = receipt.slug;
      if (receipt.visibility === 'public' && !editing) draft.publishedDay ??= writingDay(Date.now());
    }
    await save();
    if (!trash) history.replaceState({ note: draft.id }, '', location.pathname);
    listNotes();
    dialog.close();
    if (!conflict && receipt?.visibility === 'public') offerView(receipt);
    else if (conflict) setStatus('Versions kept', 'refused');
    else if (trash && receipt?.visibility === 'trashed' && !state.pendingRetire?.length) location.assign('/write/?trash');
    else showSaved();
    showCount();
  } catch (error) {
    const messages = { 401: 'The device needs to be unlocked again', 403: 'Writing permission unavailable', 404: 'Writing storage unavailable' };
    const message = error.code === 'WRITER_CHANGED' ? 'Changed on another device' :
      videoMessages[error.code] ?? messages[error.status] ?? 'Could not sync';
    if (trash) setStatus(message, 'refused');
    else $('sync-error').textContent = message;
  } finally {
    clearInterval(timer);
    status.removeAttribute('data-busy');
    sending = false;
    for (const button of actions) button.disabled = false;
    date.disabled = false;
    if (trashButton) trashButton.disabled = false;
  }
}

async function showSync() {
  if (!draft || sending || opening || dialog.open) return;
  if (voice.active && !await voice.finish()) return;
  try { await videos.flush(); } catch { return; }
  if (sending || opening || dialog.open) return;
  date.value = draft.day;
  date.hidden = editingPublished();
  $('publish-label').textContent = date.hidden ? '保存修改' : '直接发布';
  const empty = !title.value.trim() && !editor.value.trim() && !draft.videos?.length;
  for (const button of actions) button.disabled = empty && !state.bases?.[draft.id];
  if (page.classList.contains('sending')) dialog.querySelector('[data-visibility="public"]').disabled = true;
  $('sync-error').textContent = '';
  dialog.showModal();
  dialog.focus({ preventScroll: true });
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
$('image-file').addEventListener('change', event => { addFiles(event.target.files); event.target.value = ''; });
$('submit').addEventListener('click', showSync);
$('trash-note')?.addEventListener('click', () => sync('trashed'));
for (const button of actions) button.addEventListener('click', () => sync(button.dataset.visibility));
dialog.addEventListener('click', event => {
  if (sending || event.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
});
dialog.addEventListener('cancel', event => { if (sending) event.preventDefault(); });
addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && page.dataset.state === 'ready' && !event.isComposing) {
    event.preventDefault();
    if (!dialog.open) showSync();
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
async function showTrash(target) {
  page.dataset.state = 'trash';
  const status = $('trash-status');
  try {
    const notes = await readWriterTrash({ token: localStorage.getItem(TOKEN), existingKey: state.key });
    if (target) {
      const note = notes.find(item => item.id === target);
      if (!note) { status.textContent = 'Draft unavailable'; return; }
      const { privateRevision, ...draftNote } = note;
      state.bases = { ...state.bases, [note.id]: privateRevision };
      await showDraft(draftNote);
      page.dataset.state = 'ready';
      return;
    }
    const links = notes.sort((a, b) => b.day.localeCompare(a.day)).map(note => {
      const link = document.createElement('a');
      link.href = '/write/?trash&open=' + encodeURIComponent(note.id);
      link.textContent = [shortDay(note.day), note.title].filter(Boolean).join(' ');
      return link;
    });
    $('trash-list').replaceChildren(...links);
    status.textContent = links.length ? '' : 'Empty';
  } catch (error) {
    if ([401, 403].includes(error.status)) {
      localStorage.removeItem(TOKEN);
      document.documentElement.classList.remove('owner');
      page.dataset.state = 'locked';
      $('code').focus();
    } else status.textContent = 'Could not load trash';
  }
}

async function start() {
  page.dataset.state = 'loading';
  try {
    const params = new URLSearchParams(location.search);
    if (!params.has('trash')) import('./paper-editor.js').catch(() => {});
    state = await read('state') ?? {};
    const all = await transact('writer', 'readonly', store => store.getAll(IDBKeyRange.bound('note:', 'note:\uffff')));
    activity = await readActivity();
    state.key ||= activity.key;
    watchActivity(async () => {
      activity = await readActivity();
      if (draft && editor) showCount();
    });
    for (const note of all.filter(note => note?.id)) {
      cached.set(note.id, note);
      if (typeof note.localBase === 'string') (state.bases ??= {})[note.id] = note.localBase;
    }
    if (section === 'science' && params.has('trash')) {
      await showTrash(params.get('open'));
      return;
    }
    // Resolve an explicit destination before mounting the editor. An old
    // active note from another tab must not be shown or saved on the way.
    const draftId = new URLSearchParams(location.hash.slice(1)).get('draft');
    if (draftId) await open(draftId, true);
    else if (params.has('open')) await open(params.get('open'));
    else if (params.has('new')) await open(null);
    else {
      let remembered = cached.get(history.state?.note ?? await read('active:' + section));
      if (remembered?.visibility === 'trashed' || remembered?.section !== section) remembered = null;
      if (!remembered) {
        const previous = JSON.parse(localStorage.getItem(oldDraft) ?? 'null');
        if (previous?.body || previous?.title) {
          const original = previous.target ? await publicNote(previous.target).catch(() => ({})) : {};
          remembered = { ...fresh(), ...original, title: previous.title ?? '', body: previous.body ?? '', pending: previous.pending ?? [] };
        }
      }
      await showDraft(remembered ?? fresh());
      if (remembered) await save();
      history.replaceState({ note: draft.id }, '', location.pathname);
    }
    page.dataset.state = 'ready';
    editor.focus();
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
