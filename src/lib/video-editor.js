import { enhanceVideos } from './video-player.js';
import { MAX_VIDEO_BYTES, normalizeVideos } from './video-storage.js';

export const isVideoFile = file => file.type.startsWith('video/') || /\.mp4$/i.test(file.name);
const videoError = code => Object.assign(new Error(code), { code });

function waitFor(video, event, start) {
  return new Promise((resolve, reject) => {
    function finish(result) {
      clearTimeout(timeout);
      video.removeEventListener(event, ready);
      video.removeEventListener('error', failed);
      result();
    }
    const ready = () => finish(resolve);
    const failed = () => finish(() => reject(videoError('VIDEO_FORMAT')));
    const timeout = setTimeout(failed, 15000);
    video.addEventListener(event, ready);
    video.addEventListener('error', failed);
    try { start(); } catch { failed(); }
  });
}

// Decode locally. Never upload a video or poster to extract a thumbnail.
async function thumbnail(file) {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    await waitFor(video, 'loadedmetadata', () => { video.src = url; });
    if (!video.videoWidth || !video.videoHeight || !Number.isFinite(video.duration) || video.duration <= 0) {
      throw videoError('VIDEO_FORMAT');
    }
    const scale = Math.min(1, 1280 / video.videoWidth, 960 / video.videoHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(scale * video.videoWidth));
    canvas.height = Math.max(1, Math.round(scale * video.videoHeight));
    // Skip typical fades and the initial black frame.
    await waitFor(video, 'seeked', () => { video.currentTime = Math.min(video.duration * .18, 3); });
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    for (const quality of [.84, .66, .45]) {
      const poster = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (poster && poster.size <= 512 * 1024) return poster;
    }
    throw videoError('VIDEO_FORMAT');
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

async function prepare(file) {
  if (file.size > MAX_VIDEO_BYTES) throw videoError('VIDEO_LIMIT');
  if (file.size < 16 || !(file.type === 'video/mp4' || /\.mp4$/i.test(file.name)) ||
      await file.slice(4, 8).text() !== 'ftyp') throw videoError('VIDEO_FORMAT');
  // A File selected in Finder can disappear or be changed after attachment.
  // Store an immutable blob of exactly the bytes used for the ID.
  const bytes = await file.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const id = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  const copy = new Blob([bytes], { type: 'video/mp4' });
  return { video: { id, size: bytes.byteLength }, file: copy, poster: await thumbnail(copy) };
}

function button(label, path, click) {
  const node = document.createElement('button');
  node.type = 'button';
  node.title = label;
  node.setAttribute('aria-label', label);
  node.innerHTML = `<svg viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${path}"/></svg>`;
  node.addEventListener('click', click);
  return node;
}

// Each adapter owns local binary storage. Only stable references enter notes.
export function createVideoEditor(element, { read, store, remote, changed, failed, canEdit = () => true }) {
  let current;
  let pending = Promise.resolve();

  function enqueue(task) {
    if (!current || !canEdit()) return pending;
    const owner = current;
    pending = pending.then(() => owner === current && task(owner)).catch(error => {
      if (owner !== current) return;
      owner.failure = error;
      failed(error);
    });
    return pending;
  }

  async function loadVideo(video, note) {
    const value = await read(video, note);
    if (!value?.file || !value.poster) throw videoError('VIDEO_MISSING');
    return {
      bytes: new Uint8Array(await value.file.arrayBuffer()),
      poster: new Uint8Array(await value.poster.arrayBuffer()),
    };
  }

  function dispose(entry) {
    entry.frame.querySelector('video')?.pause();
    entry.frame.remove();
    for (const url of entry.urls) URL.revokeObjectURL(url);
  }

  async function preview(entry, owner, cached) {
    const { frame, video, urls } = entry;
    const live = () => current === owner && element.contains(frame);
    frame.dataset.waiting = '';
    try {
      const value = cached ?? await read(video, owner.note);
      if (!live()) return;
      let source;
      if (value?.file && value.poster) {
        urls.push(URL.createObjectURL(value.file), URL.createObjectURL(value.poster));
        source = { src: urls[0], poster: urls[1] };
      } else {
        source = await remote?.(video, owner.note);
      }
      if (!live()) return;
      if (!source?.src) throw videoError('VIDEO_MISSING');
      const player = document.createElement('video');
      player.setAttribute('aria-label', '视频');
      player.preload = 'none';
      player.playsInline = true;
      player.controls = true;
      if (source.poster) player.poster = source.poster;
      player.src = source.src;
      frame.prepend(player);
      enhanceVideos(frame);
    } catch {
      if (!live()) return;
      frame.dataset.unavailable = '';
      const retry = button('重新载入视频', 'M3 11a9 9 0 1 1 2.6 7.3M3 4v7h7', () => {
        retry.remove();
        delete frame.dataset.unavailable;
        preview(entry, owner);
      });
      retry.className = 'video-retry';
      frame.prepend(retry);
    } finally {
      delete frame.dataset.waiting;
    }
  }

  function mount(video, owner, cached, replace) {
    const frame = document.createElement('div');
    frame.className = 'video-frame';
    const entry = { video, frame, urls: [] };
    const tools = document.createElement('div');
    tools.className = 'video-edit';
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.hidden = true;
    picker.accept = 'video/mp4,.mp4';
    picker.addEventListener('change', () => {
      const file = picker.files[0];
      picker.value = '';
      if (file) enqueue(active => attach(file, active, entry));
    });
    const remove = () => enqueue(async active => {
      const next = active.entries.filter(item => item !== entry);
      if (next.length === active.entries.length) return;
      await changed(next.map(item => item.video), active.note);
      active.entries = next;
      dispose(entry);
    });
    tools.append(
      button('替换视频', 'M4 9h16l-4-4M20 15H4l4 4', () => { if (canEdit()) picker.click(); }),
      button('移除视频', 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7', remove),
      picker,
    );
    frame.append(tools);
    if (replace) {
      owner.entries[owner.entries.indexOf(replace)] = entry;
      replace.frame.before(frame);
      dispose(replace);
    } else {
      owner.entries.push(entry);
      element.append(frame);
    }
    preview(entry, owner, cached);
    return entry;
  }

  async function attach(file, owner, replace) {
    const index = replace ? owner.entries.indexOf(replace) : owner.entries.length;
    if (index < 0) return;
    const { video, file: copy, poster } = await prepare(file);
    if (owner !== current) return;
    const next = owner.entries.map(item => item.video);
    const existing = owner.entries.findIndex(item => item.video.id === video.id);
    const local = { file: copy, poster };
    // A second device may have the reference but lack the local bytes.
    // Reattach in place. Replacing A with an existing B must remove A too.
    const duplicate = owner.entries[existing];
    if (replace || !duplicate) next[index] = video;
    if (replace && duplicate && duplicate !== replace) next.splice(existing, 1);
    // Native attachments live in the vault. On the web the adapter can
    // write both the file and the note in one IndexedDB transaction.
    if (store) await store(video, local, owner.note);
    if (owner !== current) return;
    await changed(next, owner.note, { video, local });
    if (owner !== current) return;
    if (replace && duplicate && duplicate !== replace) {
      owner.entries.splice(existing, 1);
      dispose(duplicate);
    }
    const entry = mount(video, owner, local, replace ?? duplicate);
    entry.frame.scrollIntoView({ block: 'nearest' });
  }

  return {
    show(note) {
      for (const entry of current?.entries ?? []) dispose(entry);
      current = { note, entries: [] };
      for (const video of normalizeVideos(note.videos ?? [])) mount(video, current);
    },
    add(files) {
      for (const file of files) enqueue(owner => attach(file, owner));
      return pending;
    },
    async flush() {
      await pending;
      // A failed replacement must not fall through to publishing the old
      // video. Report it to this action without poisoning the next attempt.
      if (current?.failure) {
        const error = current.failure;
        delete current.failure;
        throw error;
      }
    },
    loadVideo,
  };
}
