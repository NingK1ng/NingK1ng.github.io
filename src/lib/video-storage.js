import { createRepo } from './github.js';

// Ordered, pre-provisioned Pages projects. The publisher enforces the same limit
// on a fresh tree immediately before its fast-forward push.
export const VIDEO_PROJECTS = ['blog-videos-01', 'blog-videos-02'];
export const PROJECT_CAPACITY = 800_000_000;
export const MAX_VIDEO_BYTES = 90 * 1024 * 1024;
const PART = 6 * 1024 * 1024;
const MAX_POSTER = 512 * 1024;
const origin = 'https://ningk1ng.github.io';
const error = code => Object.assign(new Error(code), { code });
const validID = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const videoFetch = (url, opts) => globalThis.fetch(url, {
  ...opts, signal: opts.signal ?? AbortSignal.timeout(15000),
});

export function normalizeVideos(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw error('VIDEO_FORMAT');
  const out = new Map();
  for (const item of list) {
    if (!validID(item?.id) || !Number.isSafeInteger(item.size) || item.size < 16) throw error('VIDEO_FORMAT');
    if (item.size > MAX_VIDEO_BYTES) throw error('VIDEO_LIMIT');
    if (out.has(item.id) && out.get(item.id).size !== item.size) throw error('VIDEO_FORMAT');
    out.set(item.id, { id: item.id, size: item.size });
  }
  return [...out.values()];
}

// The reader only accepts trusted project IDs; no arbitrary embeds or remote HTML.
export function videoSource(asset) {
  if (!asset || asset.provider !== 'github-pages' || !validID(asset.id) || !VIDEO_PROJECTS.includes(asset.project)) return null;
  const base = origin + '/' + asset.project + '/' + asset.id;
  return { src: base + '.mp4', poster: base + '.jpg' };
}

export function planVideo(trees, video, posterSize = 0) {
  const entries = trees.map(({ project, tree }) => {
    if (!VIDEO_PROJECTS.includes(project) || !tree || tree.truncated || !Array.isArray(tree.tree) ||
        tree.tree.some(row => row.type !== 'blob' || !Number.isSafeInteger(row.size) || row.size < 0)) throw error('VIDEO_UNAVAILABLE');
    const clip = tree.tree.find(row => row.path === video.id + '.mp4');
    const poster = tree.tree.find(row => row.path === video.id + '.jpg');
    const used = tree.tree.reduce((sum, row) => sum + row.size, 0);
    return { project, found: clip?.size === video.size && poster?.size > 0,
      fits: used - (clip?.size ?? 0) - (poster?.size ?? 0) + video.size + posterSize <= PROJECT_CAPACITY };
  });
  const chosen = entries.find(p => p.found) ?? entries.find(p => p.fits);
  return chosen && { found: chosen.found, asset: { ...video, provider: 'github-pages', project: chosen.project } };
}

async function inventory({ token, request, sleep }) {
  return Promise.all(VIDEO_PROJECTS.map(async project => {
    const repo = createRepo({ token, repo: 'NingK1ng/' + project, sleep,
      fetch: (url, opts) => (request ?? videoFetch)(url, { ...opts, cache: 'no-store' }) });
    const tree = await repo.call('GET', 'git/trees/main');
    return { project, tree };
  }));
}

export async function resolveVideo(video, options) {
  const match = planVideo(await inventory(options), normalizeVideos([video])[0]);
  return match?.found ? videoSource(match.asset) : null;
}

function encode(bytes) {
  // Avoid building one JavaScript string per byte for a large binary.
  if (bytes.toBase64) return bytes.toBase64();
  const parts = [];
  for (let i = 0; i < bytes.length; i += 0x6000) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 0x6000))));
  }
  return parts.join('');
}

async function videoRelay(options) {
  // Only explicitly published files become short-lived objects in the private
  // relay. No commits on writer, main or the phone branches, no filenames.
  const repo = createRepo({ token: options.token, repo: 'NingK1ng/bai-relay', fetch: options.request ?? videoFetch, sleep: options.sleep });
  // GitHub accepts repository_dispatch even if no workflow will receive it.
  // Check with the existing Contents permission before transferring any bytes.
  const worker = await repo.call('GET', 'contents/.github/workflows/blog-video.yml?ref=main');
  if (worker?.type !== 'file' || !/^[a-f0-9]{40}$/.test(worker.sha)) throw error('VIDEO_UNAVAILABLE');
  return repo;
}

async function dispatch(video, bytes, poster, options) {
  const repo = await videoRelay(options);
  const blob = async data => {
    const obj = await repo.call('POST', 'git/blobs', { encoding: 'base64', content: encode(data) });
    if (!/^[a-f0-9]{40}$/.test(obj?.sha)) throw error('VIDEO_UPLOAD');
    return obj.sha;
  };
  // A failed sync may be retried in the same editor. Keep only confirmed
  // object IDs, never file bytes, and expire them before the relay can prune.
  const cached = options.uploads?.get(video.id);
  const chunks = cached?.expires > Date.now() ? cached.chunks : [];
  options.uploads?.set(video.id, { chunks, expires: Date.now() + 20 * 60_000 });
  const total = Math.ceil(bytes.length / PART);
  options.onVideoProgress?.({ phase: 'upload', sent: chunks.length, total });
  for (let offset = chunks.length * PART; offset < bytes.length; offset += PART) {
    chunks.push(await blob(bytes.subarray(offset, offset + PART)));
    options.onVideoProgress?.({ phase: 'upload', sent: chunks.length, total });
  }
  const cover = await blob(poster);
  await options.verifyCurrent?.();
  try {
    await repo.call('POST', 'dispatches', {
      event_type: 'publish-blog-video',
      client_payload: { id: video.id, size: video.size, chunks, poster: cover },
    });
  } catch (cause) {
    // A timeout does not tell us whether GitHub accepted the dispatch.
    // Look for the verified files instead of sending a second publish job.
    if (!(cause instanceof TypeError || cause.name === 'TimeoutError' || cause.status >= 500)) throw cause;
  }
}

async function checkFile(url, request, mime, size, strict) {
  try {
    const result = await request(url + '?ready=' + Date.now(), { method: 'HEAD', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
    if (!result.ok || result.status !== 200) return false;
    const type = result.headers?.get('content-type')?.split(';')[0].toLowerCase();
    const length = result.headers?.get('content-length');
    if (strict && (!type || !length)) return false;
    if (type && type !== mime && type !== 'application/octet-stream') return false;
    return length == null || (size ? Number(length) === size : Number(length) > 0);
  } catch { return false; }
}

export async function videoLive(asset, request = videoFetch, strict = false) {
  const source = videoSource(asset);
  if (!source || !Number.isSafeInteger(asset.size) || asset.size < 16) return false;
  return (await Promise.all([
    checkFile(source.src, request, 'video/mp4', asset.size, strict),
    checkFile(source.poster, request, 'image/jpeg', undefined, strict),
  ])).every(Boolean);
}

async function publishOne(video, note, options) {
  const { request = videoFetch, loadVideo, sleep = wait, onVideoProgress } = options;
  let trees = await inventory(options);
  let plan = planVideo(trees, video);
  if (!plan) throw error('VIDEO_LIMIT');
  if (!plan.found) {
    if (!loadVideo) throw error('VIDEO_MISSING');
    const { bytes, poster } = await loadVideo(video, note);
    if (!(bytes instanceof Uint8Array) || bytes.length !== video.size || String.fromCharCode(...bytes.subarray(4,8)) !== 'ftyp' ||
        !(poster instanceof Uint8Array) || poster.length < 5 || poster.length > MAX_POSTER ||
        poster[0] !== 255 || poster[1] !== 216 || poster[2] !== 255 || poster.at(-2) !== 255 || poster.at(-1) !== 217) throw error('VIDEO_FORMAT');
    const sha = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(sha, b => b.toString(16).padStart(2, '0')).join('') !== video.id) throw error('VIDEO_MISSING');
    if (!planVideo(trees,video,poster.length)) throw error('VIDEO_LIMIT');
    await dispatch(video, bytes, poster, options);
  }
  // The web publisher commits once the worker has written both files. The
  // deployment checks Pages in parallel with the site build. Clients without
  // that guarantee must still verify the live files before committing.
  onVideoProgress?.({ phase: 'publishing' });
  const deadline = Date.now() + 180000;
  for (let n = 0; n < 29; n++) {
    if (n) await sleep(Math.min(8000, 2500 + 500*n));
    if (Date.now() >= deadline) break;
    if (!plan?.found) {
      if (n === 0) continue;
      try { trees = await inventory(options); }
      catch (cause) {
        if (cause.status >= 400 && cause.status < 500) throw cause;
        continue;
      }
      plan = planVideo(trees, video);
      if (!plan) throw error('VIDEO_LIMIT');
    }
    if (!plan.found) continue;
    options.uploads?.delete(video.id);
    if (options.verifyOnDeploy || await videoLive(plan.asset, request)) {
      onVideoProgress?.({ phase: 'ready' });
      return plan.asset;
    }
  }
  throw error('VIDEO_PENDING');
}

// A future object-store adapter only needs to implement publish and resolve.
// Draft identities stay independent of where the public bytes are hosted.
export const githubPagesStorage = { resolve: resolveVideo, publish: publishOne, source: videoSource, retire: retireVideos };

export function createVideoPublisher(options, storage = githubPagesStorage) {
  const pending = new Map();
  return async function publish(note, previous = []) {
    if (note.visibility !== 'public') return [];
    const list = normalizeVideos(note.videos);
    if (!list.length) return [];
    const result = [];
    // Bound peak JS and native bridge memory to one MP4 per publication.
    for (const video of list) {
      const existing = Array.isArray(previous) && previous.find(v => v?.id === video.id && v.size === video.size && storage.source(v));
      if (existing) { result.push(existing); continue; }
      if (!pending.has(video.id)) pending.set(video.id, storage.publish(video, note, options).catch(e => {
        if (e?.code?.startsWith?.('VIDEO_') || e?.code === 'WRITER_CHANGED' ||
            e?.code === 'GITHUB_RATE_LIMIT' || [401, 403, 404].includes(e?.status)) throw e;
        throw error('VIDEO_UPLOAD');
      }));
      result.push(await pending.get(video.id));
    }
    return result;
  };
}


export async function retireVideos(ids, { token, request }) {
  // Only previously public IDs go to this endpoint. The worker rechecks the
  // latest published content and all references before removing a public file.
  const valid = [...new Set(ids.filter(validID))];
  if (!valid.length) return;
  const relay = await videoRelay({ token, request });
  for (let i = 0; i < valid.length; i += 100) {
    await relay.call('POST', 'dispatches', { event_type: 'publish-blog-video',
      client_payload: { retire: valid.slice(i, i + 100) } });
  }
}
