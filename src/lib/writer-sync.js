import { base64Bytes, createRepo, freeFolder, GitHubError, splitFrontMatter, toBase64, withFrontMatter } from './github.js';
import { createVideoPublisher, normalizeVideos, retireVideos, videoSource } from './video-storage.js';
import { countVoiceByDay, voiceSnapshot } from './voice-count.js';

export const PRIVATE_REPO = 'NingK1ng/bai-relay';
const branch = 'writer';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const keyPath = 'key.json';
const indexPath = 'index.json';
const activityPath = 'data/typed-activity.json';
const voicePath = 'data/voice-activity.json';
const publicationPath = 'data/writer-publications.json';
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
function validDay(value) {
  if (typeof value !== 'string' || !dayPattern.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function checkIdentities(notes) {
  const seen = new Set();
  for (const note of notes) {
    if (seen.has(note.id)) throw new Error('Duplicate draft ID');
    seen.add(note.id);
  }
}
const slugPattern = /^\d{4}-\d{2}-\d{2}(?:-\d+)?$/;
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/;
export const attachmentPattern = /^(?:_attachments\/)?img-[a-z0-9-]+\.(?:png|jpe?g|gif|webp)$/;
const sections = ['science', 'fiction'];

async function digest(text) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const importKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

async function encrypt(key, path, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(path) }, key, encoder.encode(text));
  return JSON.stringify({ iv: toBase64(iv), data: toBase64(new Uint8Array(data)) });
}

async function decrypt(key, path, text) {
  const { iv, data } = JSON.parse(text);
  const plain = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: base64Bytes(iv), additionalData: encoder.encode(path),
  }, key, base64Bytes(data));
  return decoder.decode(plain);
}

async function initializeBranch(repo) {
  if (await repo.call('GET', `git/ref/heads/${branch}`)) return;
  const tree = await repo.call('POST', 'git/trees', { tree: [{ path: 'README.md', mode: '100644', type: 'blob', content: 'Encrypted writer storage.\n' }] });
  const root = await repo.call('POST', 'git/commits', { message: 'Initialize writer storage', tree: tree.sha, parents: [] });
  try {
    await repo.call('POST', 'git/refs', { ref: `refs/heads/${branch}`, sha: root.sha });
  } catch (error) {
    if (error.status !== 422 || !await repo.call('GET', `git/ref/heads/${branch}`)) throw error;
  }
}

export function mergeActivity(...sources) {
  const events = {};
  for (const source of sources) {
    for (const [key, value] of Object.entries(source ?? {})) {
      if (!idPattern.test(key) || !sections.includes(value?.section) || !validDay(value.day) ||
          !Number.isSafeInteger(value.count) || value.count < 1) continue;
      if (!Object.hasOwn(events, key) || value.count > events[key].count) {
        events[key] = { section: value.section, day: value.day, count: value.count };
      }
    }
  }
  return events;
}

export function activityTotals(events) {
  const totals = { science: {}, fiction: {} };
  for (const { section, day, count } of Object.values(mergeActivity(events))) {
    totals[section][day] = (totals[section][day] ?? 0) + count;
  }
  return totals;
}

// An older browser kept dictation ranges on unpublished drafts instead of
// recording input events. Only those marked ranges can be credited safely.
export async function previousDictation(notes) {
  const events = {};
  for (const note of notes) {
    if (note?.visibility !== 'draft' || !note.voice || note.slug || note.publishedSlug || note.originalHash) continue;
    const id = await digest(note.id);
    for (const [day, count] of Object.entries(countVoiceByDay(voiceSnapshot(note.voice)))) {
      events[`legacy-${id}-${day}`] = { section: note.section, day, count };
    }
  }
  return mergeActivity(events);
}

export function normalizeNote(note) {
  if (typeof note?.id !== 'string' || !idPattern.test(note.id) || !sections.includes(note.section) || !validDay(note.day) ||
      typeof note.title !== 'string' || typeof note.body !== 'string') throw new Error('Invalid draft');
  const continued = [...new Set((note.continued ?? []).filter(day => validDay(day) && day > note.day))].sort();
  const assets = Object.fromEntries(Object.entries(note.assets ?? {}).filter(([path, data]) =>
    attachmentPattern.test(path) && typeof data === 'string').sort(([left], [right]) => left.localeCompare(right)));
  const visibility = note.visibility === 'public' ? 'public' :
    note.visibility === 'sealed' && note.section === 'fiction' && note.reason?.trim() ? 'sealed' :
      note.visibility === 'trashed' && note.section === 'science' ? 'trashed' : 'draft';
  const voice = voiceSnapshot(note.voice);
  const videos = normalizeVideos(note.videos);
  return {
    id: note.id, section: note.section, day: note.day, title: note.title, body: note.body, visibility,
    reason: visibility === 'sealed' ? note.reason.trim() : '', continued, assets,
    slug: slugPattern.test(note.slug ?? '') ? note.slug : '',
    originalHash: /^[a-f0-9]{64}$/.test(note.originalHash ?? '') ? note.originalHash : '',
    aliases: [...new Set((note.aliases ?? []).filter(id => idPattern.test(id)))].sort(),
    ...(voice && { voice }),
    ...(videos.length && { videos }),
  };
}

export const noteHash = async (note) => digest(JSON.stringify(normalizeNote(note)));

async function readEncryptedNote(repo, commit, key, id, revision) {
  if (!idPattern.test(id)) throw new Error('Invalid draft ID');
  const path = 'drafts/' + id + '.json';
  const note = JSON.parse(await decrypt(key, path, await repo.read(path, commit)));
  if (note.id !== id || await noteHash(note) !== revision) throw new Error('Invalid draft revision');
  return note;
}

const wrappingKey = async (token) =>
  importKey(await crypto.subtle.digest('SHA-256', encoder.encode('bai-writer-key-v1\n' + token)));

async function readWriterIndex({ token, request, existingKey }) {
  const repo = createRepo({ token, repo: PRIVATE_REPO, branch, ...(request && { fetch: request }) });
  const [info, ref] = await Promise.all([repo.call('GET', ''), repo.call('GET', 'git/ref/heads/' + branch)]);
  if (info?.private !== true) throw new GitHubError(403, 'Private writing storage unavailable');
  if (!ref) return null;
  const commit = ref.object.sha;
  const [wrapped, encryptedIndex] = await Promise.all([repo.read(keyPath, commit), repo.read(indexPath, commit)]);
  if (wrapped !== null && !encryptedIndex) throw new Error('Missing writing index');
  if (!encryptedIndex) return null;
  let secret;
  try { secret = await decrypt(await wrappingKey(token), keyPath, wrapped); }
  catch (error) { if (!existingKey) throw error; secret = existingKey; }
  const key = await importKey(base64Bytes(secret));
  const { revisions, summaries = {} } = JSON.parse(await decrypt(key, indexPath, encryptedIndex));
  return { repo, commit, key, revisions, summaries };
}

async function readWriterNotes(options, id, trashOnly = false) {
  const index = await readWriterIndex(options);
  if (!index) return [];
  const { repo, commit, key, revisions, summaries } = index;
  const entries = Object.entries(revisions).filter(([key, revision]) => {
    if (id) return key === id;
    const item = summaries[key];
    return !trashOnly || item?.revision !== revision || (item.section === 'science' && item.visibility === 'trashed');
  });
  return Promise.all(entries.map(async ([id, revision]) => ({
    ...await readEncryptedNote(repo, commit, key, id, revision),
    privateRevision: revision,
  })));
}

// Stored inside the encrypted index. A column page only needs the date and
// title of drafts, never the body, assets or text of private reasons.
function summary(note, revision, pending = false) {
  const { section, visibility, day, title } = note;
  return { revision, section, visibility, ...(pending && { pending: true }),
    ...((visibility === 'draft' || pending) && { day, title }) };
}

function draftRow(id, revision, item) {
  const pending = item?.visibility === 'public' && item.pending;
  if ((item?.visibility === 'draft' || pending) && sections.includes(item.section) && validDay(item.day) && typeof item.title === 'string') {
    return { id, revision, section: item.section, day: item.day, title: item.title, ...(pending && {pending:true}) };
  }
}

// A first upload can stop after the encrypted save. Resolve pending entries
// against the public receipt, without ever sending a draft ID to the site.
function visibleDrafts(rows, publications) {
  return rows?.filter(row => !row.pending || !publications[row.id]?.hash);
}

const newestFirst = (a, b) => b.day.localeCompare(a.day) || b.id.localeCompare(a.id);

// Both columns share one encrypted index and one revision snapshot.
export async function readDraftIndex(options) {
  const index = await readWriterIndex(options);
  if (!index) return [];
  const { repo, commit, key, revisions, summaries } = index;
  const drafts = [];
  const entries = Object.entries(revisions);
  // Older writers may have omitted summaries or updated just the revision.
  for (let i = 0; i < entries.length; i += 4) {
    await Promise.all(entries.slice(i, i + 4).map(async ([id, revision]) => {
      if (!idPattern.test(id)) return;
      const item = summaries[id]?.revision === revision ? summaries[id]
        : await readEncryptedNote(repo, commit, key, id, revision);
      const row = draftRow(id, revision, item);
      if (row) drafts.push(row);
    }));
  }
  drafts.sort(newestFirst);
  if (!drafts.some(row => row.pending)) return drafts;
  const site = createRepo({ token: options.token, ...(options.request && {fetch: options.request}) });
  const published = await site.read(publicationPath, 'main');
  return visibleDrafts(drafts, JSON.parse(published ?? '{}'));
}

export async function readWriterDrafts(options, section) {
  return (await readDraftIndex(options)).filter(row => row.section === section).map(({ id, day, title }) => ({ id, day, title }));
}

const cachePath = 'browser/draft-list-v1';
export async function sealDraftIndex(token, rows) {
  return encrypt(await wrappingKey(token), cachePath, JSON.stringify({ time: Date.now(), rows }));
}

export async function openDraftIndex(token, text) {
  return JSON.parse(await decrypt(await wrappingKey(token), cachePath, text));
}

export async function readWriterTrash(options) {
  return (await readWriterNotes(options, null, true)).filter(note => note.section === 'science' && note.visibility === 'trashed');
}

export async function readWriterNote(options, id) {
  const [note] = await readWriterNotes(options, id);
  return note;
}

// The relay resets main independently. Only this branch receives encrypted drafts and activity.
export async function syncPrivate({ token, request, notes = [], events = {}, existingKey, primaryId, activityOnly = false }) {
  const repo = createRepo({ token, repo: PRIVATE_REPO, branch, ...(request && { fetch: request }) });
  if ((await repo.call('GET', ''))?.private !== true) throw new GitHubError(403, 'Private writing storage unavailable');
  checkIdentities(notes);
  const wrap = await wrappingKey(token);
  const candidates = await Promise.all(notes.map(async (candidate) => {
    const note = normalizeNote(candidate);
    return { note, revision: await noteHash(note), base: candidate.base ?? '' };
  }));
  await initializeBranch(repo);
  let result;
  const savedCommit = await repo.commit('Sync writing', async ({ commit }) => {
    const [wrapped, encryptedIndex] = await Promise.all([repo.read(keyPath, commit), repo.read(indexPath, commit)]);
    let secret;
    if (wrapped !== null && !encryptedIndex) throw new Error('Missing writing index');
    let needsWrap = !wrapped;
    if (wrapped) {
      try { secret = await decrypt(wrap, keyPath, wrapped); }
      catch (error) {
        if (!existingKey) throw error;
        secret = existingKey;
        needsWrap = true;
      }
    } else {
      if (encryptedIndex) throw new Error('Missing writing key');
      secret = existingKey || toBase64(crypto.getRandomValues(new Uint8Array(32)));
    }
    const key = await importKey(base64Bytes(secret));
    const oldText = encryptedIndex ? await decrypt(key, indexPath, encryptedIndex) : '';
    const old = oldText ? JSON.parse(oldText) : { revisions: {}, events: {} };
    if (!old.revisions || typeof old.revisions !== 'object' || Array.isArray(old.revisions)) throw new Error('Invalid writing index');
    const revisions = Object.assign(Object.create(null), old.revisions);
    const summaries = Object.assign(Object.create(null), old.summaries);
    const activity = mergeActivity(old.events, events);
    const changes = [];
    const written = {};
    const conflicts = {};
    const publishable = {};
    for (const { note, revision, base } of candidates) {
      if (revisions[note.id] === revision) {
        written[note.id] = note;
        publishable[note.id] = note;
        continue;
      }
      if (base && revision === base && revisions[note.id]) continue;
      const collided = revisions[note.id] && revisions[note.id] !== base;
      // Retries must be idempotent, including when another writer already
      // edited the copy from a previous collision. Never replace that copy.
      let copy = note;
      let hash = revision;
      if (collided) {
        const stem = 'conflict-' + revision.slice(0, 32);
        for (let n = 1; ; n++) {
          const id = n === 1 ? stem : stem + '-' + n;
          copy = normalizeNote({ ...note, id, visibility: 'draft', slug: '', aliases: [], originalHash: '' });
          hash = await noteHash(copy);
          if (revisions[id] === hash || (!revisions[id] && !notes.some(item => item.id === id))) break;
        }
      }
      if (revisions[copy.id] !== hash) {
        const path = `drafts/${copy.id}.json`;
        changes.push({ path, content: await encrypt(key, path, JSON.stringify(copy)) });
        revisions[copy.id] = hash;
      }
      written[copy.id] = copy;
      if (collided) conflicts[note.id] = copy.id;
      else publishable[note.id] = note;
    }
    for (const [id, note] of Object.entries(written)) {
      const pending = id === primaryId && note.visibility === 'public' && !note.slug &&
        !notes.find(input => input.id === id)?.publishedSlug;
      summaries[id] = summary(note, revisions[id], pending);
    }
    const text = JSON.stringify({ revisions, events: activity, summaries });
    if (text !== oldText) changes.push({ path: indexPath, content: await encrypt(key, indexPath, text) });
    if (needsWrap) changes.push({ path: keyPath, content: await encrypt(wrap, keyPath, secret) });
    const missing = activityOnly ? [] : Object.keys(revisions).filter(id => (!primaryId || id === primaryId) && !Object.hasOwn(written, id));
    const loaded = await Promise.all(missing.map(async id =>
      [id, await readEncryptedNote(repo, commit, key, id, revisions[id])]));
    result = { key: secret, activity, revisions, notes: { ...Object.fromEntries(loaded), ...written }, conflicts, publishable };
    if (primaryId) {
      const rows = [];
      for (const [id, revision] of Object.entries(revisions)) {
        const item = summaries[id]?.revision === revision ? summaries[id] : result.notes[id];
        if (!item) return changes; // An older writer omitted summaries. Keep the last complete list.
        const row = draftRow(id, revision, item);
        if (row) rows.push(row);
      }
      result.draftIndex = rows.sort(newestFirst);
    }
    return changes;
  });
  return { ...result, savedCommit };
}

// A delayed request on a different device must not lower an existing day.
export function writingTotals(prior, events) {
  const totals = activityTotals(events);
  for (const section of sections) {
    for (const [day, number] of Object.entries(prior?.[section] ?? {})) {
      totals[section][day] = Math.max(number, totals[section][day] ?? 0);
    }
  }
  return { from: prior?.from ?? '2026-12-11', ...totals };
}

// The compiled page may already contain other devices' work. Add only the
// portion of each local session newer than its last known remote counter.
export function liveCounts(prior, known, ...local) {
  const counts = writingTotals(prior, known);
  for (const [id, event] of Object.entries(mergeActivity(...local))) {
    const increment = event.count - (known?.[id]?.count ?? 0);
    if (increment > 0) {
      const column = counts[event.section];
      column[event.day] = (column[event.day] ?? 0) + increment;
    }
  }
  return counts;
}

// Background check-ins never accept notes, read draft bodies or publish files
// from an editor. Only the two daily totals go to the public repository.
export async function syncActivity({ token, request, events, existingKey }) {
  const { key, activity } = await syncPrivate({ token, request, existingKey, events, activityOnly: true });
  const repo = createRepo({ token, ...(request && { fetch: request }) });
  let counts;
  await repo.commit('Update daily writing totals', async ({ commit }) => {
    const previous = await repo.read(activityPath, commit);
    counts = writingTotals(JSON.parse(previous ?? '{}'), activity);
    const next = JSON.stringify(counts);
    return next === previous?.trim() ? [] : [{ path: activityPath, content: next + '\n' }];
  });
  return { key, activity, counts };
}

// Explicit projection. Private drafts and their attachments never become blobs in the public repo.
export async function syncPublic({ token, request, notes, events, loadVideo, onVideoProgress, primaryId, verifyCurrent, draftIndex, pendingRetire = [], verifyOnDeploy = false, uploads }) {
  const publishVideos = createVideoPublisher({ token, request, loadVideo, onVideoProgress, verifyCurrent, verifyOnDeploy, uploads });
  checkIdentities(notes);
  const repo = createRepo({ token, ...(request && { fetch: request }) });
  let outcome = {};
  let voiceTotals;
  let counts;
  let withdrawn;
  let drafts;
  const receipt = await repo.commit('Sync writing', async ({ commit }) => {
    const [previous, oldCounts, oldVoice] = await Promise.all([
      repo.read(publicationPath, commit), repo.read(activityPath, commit), repo.read(voicePath, commit),
    ]);
    const map = previous ? JSON.parse(previous) : {};
    const voiceNotes = { ...JSON.parse(oldVoice ?? '{}').notes };
    counts = writingTotals(JSON.parse(oldCounts ?? '{}'), events);
    const changes = [];
    outcome = {};
    withdrawn = new Set(pendingRetire);
    const folders = {};
    const assigned = new Set();
    // A withdrawn article still owns its permalink if it is restored later.
    const reserved = Object.values(map).filter(row => row?.removed && row.slug);

    let fictionIndex;
    for (const item of notes) {
      const note = normalizeNote(item);
      const old = Object.hasOwn(map, note.id) ? map[note.id] : undefined;
      let slug = old?.slug || note.slug;
      let legacySeal = false;
      if (!slug && note.section === 'fiction') {
        if (!fictionIndex) fictionIndex = JSON.parse(await repo.read('data/fiction-index.json', commit) ?? '{}');
        const matches = [...new Set([note.id, ...note.aliases].map(id => fictionIndex[id]).filter(Boolean))];
        if (matches.length > 1) {
          outcome[note.id] = { conflict: true };
          continue;
        }
        slug = matches[0];
        legacySeal = Boolean(slug) && note.visibility === 'sealed';
      }
      const privateOnly = note.visibility === 'draft' || note.visibility === 'trashed';
      if (privateOnly && !old && !slug) {
        outcome[note.id] = { visibility: note.visibility };
        continue;
      }
      if (slug && !slugPattern.test(slug)) throw new Error('Invalid published path');
      const parent = `content/${note.section}`;
      if (!folders[note.section]) {
        folders[note.section] = await repo.list(parent, commit);
        for (const record of reserved) {
          if (!record.section || record.section === note.section) folders[note.section].push(record.slug);
        }
        for (const item of notes) {
          if (item.section === note.section && item.slug) folders[note.section].push(item.slug);
        }
      }
      const target = slug || freeFolder(folders[note.section], note.day);
      const folder = `${parent}/${target}`;
      const path = `${folder}/index.md`;
      if (assigned.has(path)) throw new Error('Duplicate published path');
      assigned.add(path);
      const current = slug ? await repo.read(path, commit) : null;
      if (current && !(legacySeal && splitFrontMatter(current).fields.sealed) &&
          await digest(current) !== (old?.hash || note.originalHash)) {
        outcome[note.id] = { conflict: true };
        continue;
      }
      // Legacy writers can still submit through their old interface. Never replace a different article.
      if (slug && !current && !old?.removed) {
        outcome[note.id] = { conflict: true };
        continue;
      }
      const prior = current ? splitFrontMatter(current).fields : null;
      const priorVideos = prior?.videos ?? [];
      const nextVideos = note.visibility === 'public' ? note.videos ?? [] : [];
      // A failed upload on a different device may have synced only its draft.
      // Publishing a different note must not send or withdraw its attachments.
      if (primaryId && note.id !== primaryId &&
          JSON.stringify(normalizeVideos(priorVideos)) !== JSON.stringify(nextVideos)) continue;
      for (const oldVideo of priorVideos) {
        if (videoSource(oldVideo) && !nextVideos.some(v => v.id === oldVideo.id)) withdrawn.add(oldVideo.id);
      }
      if (privateOnly) {
        if (current) changes.push({ path, remove: true });
        for (const asset of old?.assets ?? []) {
          if (attachmentPattern.test(asset)) changes.push({ path: `${folder}/${asset}`, remove: true });
        }
        if (!old?.removed) map[note.id] = { slug: target, section: note.section, removed: true };
      } else {
        const sealed = note.visibility === 'sealed';
        const editing = prior && !prior.sealed && !sealed;
        const fields = {
          id: note.id, date: editing ? prior.date ?? target.slice(0, 10) : note.day, title: note.title,
          continued: editing ? prior.continued ?? [] : note.continued, writer: 1,
        };
        if (sealed) fields.sealed = note.reason;
        else if (note.section === 'fiction') fields.source = 'web';
        if (!sealed) {
          // Only publish after checking private revisions, visibility and the public article hash.
          if (note.videos?.length) fields.videos = await publishVideos(note, priorVideos);
          if (!editing) fields.continued = [...new Set([...fields.continued, ...Object.keys(countVoiceByDay(note.voice)).filter(day => day > note.day)])].sort();
        }
        const text = withFrontMatter(fields, sealed ? '' : note.body.replace(/\s+$/, '') + '\n');
        const assets = sealed ? [] : Object.keys(note.assets);
        const hash = await digest(text);
        const assetHashes = {};
        for (const asset of assets) assetHashes[asset] = await digest(note.assets[asset]);
        // A browser opening the public Markdown may have no local copy of its
        // attachments. Removing a local blob is not a request to remove a link.
        if (!sealed) for (const asset of old?.assets ?? []) {
          if (attachmentPattern.test(asset) && !assets.includes(asset) && note.body.includes(asset)) {
            assets.push(asset);
            if (old.assetHashes?.[asset]) assetHashes[asset] = old.assetHashes[asset];
          }
        }
        if (current !== text) changes.push({ path, content: text });
        for (const asset of old?.assets ?? []) {
          if (attachmentPattern.test(asset) && !assets.includes(asset)) changes.push({ path: `${folder}/${asset}`, remove: true });
        }
        for (const asset of assets) {
          if (old?.assetHashes?.[asset] !== assetHashes[asset]) changes.push({ path: `${folder}/${asset}`, content: base64Bytes(note.assets[asset]) });
        }
        map[note.id] = { slug: target, hash, assets, assetHashes,
          ...(fields.videos?.length && { videoIds: fields.videos.map(video => video.id) }) };
      }
      const days = note.visibility === 'public' ? countVoiceByDay(note.voice) : {};
      if (Object.keys(days).length) {
        const id = await digest(note.id);
        for (const day of Object.keys(days)) {
          const credited = events?.[`legacy-${id}-${day}`]?.count ?? 0;
          if (credited >= days[day]) delete days[day];
          else days[day] -= credited;
        }
      }
      if (Object.keys(days).length) voiceNotes[note.id] = { section: note.section, days };
      else delete voiceNotes[note.id];
      folders[note.section].push(target);
      outcome[note.id] = { slug: target, visibility: note.visibility,
        ...(note.visibility === 'public' && { revision: map[note.id].hash }) };
    }
    for (const row of Object.values(map)) for (const id of row?.videoIds ?? []) withdrawn.delete(id);
    drafts = visibleDrafts(draftIndex, map);
    const next = JSON.stringify(map);
    if (next !== (previous?.trim() ?? '{}')) changes.push({ path: publicationPath, content: next + '\n' });
    const nextCounts = JSON.stringify(counts);
    if (nextCounts !== oldCounts?.trim()) changes.push({ path: activityPath, content: nextCounts + '\n' });
    voiceTotals = { science: {}, fiction: {} };
    for (const { section, days } of Object.values(voiceNotes)) {
      for (const [day, count] of Object.entries(days)) {
        voiceTotals[section][day] = (voiceTotals[section][day] ?? 0) + count;
      }
    }
    const nextVoice = JSON.stringify({ notes: voiceNotes, ...voiceTotals });
    if ((oldVoice || Object.keys(voiceNotes).length) && nextVoice !== oldVoice?.trim()) {
      changes.push({ path: voicePath, content: nextVoice + '\n' });
    }
    if (changes.length && notes.length) await verifyCurrent?.();
    return changes;
  }, 4, notes.length ? verifyCurrent : undefined);
  // The article has already been committed. A failed dispatch must not lose
  // the last record of which public files were removed from its Markdown.
  const saved = { receipt, outcome, voiceTotals, counts, draftIndex: drafts };
  if (withdrawn?.size) {
    try { await retireVideos([...withdrawn], { token, request }); }
    catch { return { ...saved, pendingRetire: [...withdrawn] }; }
  }
  return { ...saved, pendingRetire: [] };
}

export function writerMetadata(note) {
  const { day, visibility, reason, continued, slug, originalHash, voice } = note;
  return { day, visibility, reason, continued, slug, originalHash, voice: voice ?? null, ...(note.videos?.length && { videos: normalizeVideos(note.videos) }) };
}

export function activityRecorder() {
  const session = crypto.randomUUID();
  const events = {};
  return {
    events,
    add(section, day, units) {
      const id = `${session}-${section}-${day}`;
      events[id] = { section, day, count: (events[id]?.count ?? 0) + units };
    },
  };
}

export async function synchronizeWriter({ token, request, state, notes, events, apply, persist, loadVideo, onVideoProgress, primaryId, protectedIds = [], verifyOnDeploy = false, uploads }) {
  const protectedNotes = new Set(protectedIds);
  // A web action authorizes only the open article. Keep the full sync for
  // clients that explicitly request it without a primaryId.
  notes = notes.filter(n => (!primaryId || n.id === primaryId) && !protectedNotes.has(n.id));
  const sent = Object.fromEntries(notes.map(note => [note.id, normalizeNote(note)]));
  const result = await syncPrivate({
    token, request, notes: notes.map(note => ({ ...note, base: state.bases?.[note.id] })),
    events: mergeActivity(state.activity, events), existingKey: state.key, primaryId,
  });
  const received = [];
  for (const [id, note] of Object.entries(result.notes)) {
    if (protectedNotes.has(id)) continue;
    if (sent[id] && await noteHash(sent[id]) === result.revisions[id]) continue;
    received.push(note);
  }
  const failures = new Set(await apply(received));
  const next = { key: result.key, activity: result.activity, bases: { ...state.bases }, metadata: { ...state.metadata } };
  for (const [id, note] of Object.entries(result.notes)) {
    if (failures.has(id) || protectedNotes.has(id)) continue;
    next.bases[id] = result.revisions[id];
    next.metadata[id] = writerMetadata(note);
  }
  next.voiceTotals = state.voiceTotals;
  next.pendingRetire = state.pendingRetire ?? [];
  await persist(next);
  // A slow upload can outlive a second device's edit or withdrawal. A
  // changed branch head alone could also just be a background check-in.
  const relay = createRepo({ token, repo: PRIVATE_REPO, branch, ...(request && { fetch: request }) });
  async function verifyCurrent() {
    const head = await relay.call('GET', 'git/ref/heads/' + branch);
    if (head?.object?.sha === result.savedCommit) return;
    const index = await readWriterIndex({ token, request, existingKey: result.key });
    for (const id of Object.keys(result.publishable)) {
      if (index?.revisions?.[id] !== result.revisions[id]) {
        throw Object.assign(new Error('Writing changed on another device'), { code: 'WRITER_CHANGED' });
      }
    }
  }
  const publication = await syncPublic({
    token, request, loadVideo, onVideoProgress, primaryId, verifyCurrent, verifyOnDeploy, uploads, pendingRetire: next.pendingRetire,
    notes: Object.values(result.publishable), events: result.activity, draftIndex: result.draftIndex,
  });
  await persist({ ...next, voiceTotals: publication.voiceTotals, pendingRetire: publication.pendingRetire });
  return { ...publication, received: received.map(note => note.id), conflicts: result.conflicts, failures: [...failures], notes: result.notes };
}

export async function importPublic(id, section, slug, text) {
  if (!slugPattern.test(slug) || typeof text !== 'string') throw new Error('Unreadable article');
  const { fields, body } = splitFrontMatter(text);
  return normalizeNote({
    id: fields.id && idPattern.test(fields.id) ? fields.id : id, section, slug,
    day: fields.date ?? slug.slice(0, 10), title: fields.title ?? '', body,
    visibility: fields.sealed ? 'sealed' : 'public', reason: fields.sealed, continued: fields.continued,
    originalHash: await digest(text), videos: fields.videos,
  });
}
