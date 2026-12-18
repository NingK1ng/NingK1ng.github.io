import { openDraftIndex, readDraftIndex, sealDraftIndex } from '../lib/writer-sync.js';

const DRAFT_INDEX = 'write:draft-index';
const owner = () => localStorage.getItem('write:token');
let generation = 0;

export async function cachedDraftIndex(token) {
  try {
    const text = localStorage.getItem(DRAFT_INDEX);
    if (text && token) return await openDraftIndex(token, text);
  } catch { /* A different device token cannot open these titles. */ }
}

// Compare against the snapshot from before the request. A late response
// must not roll back a save made in another tab.
export async function rememberDrafts(token, rows, previous) {
  if (!rows) return;
  try {
    const text = await sealDraftIndex(token, rows);
    if (token === owner() && (previous === undefined || previous === localStorage.getItem(DRAFT_INDEX))) {
      localStorage.setItem(DRAFT_INDEX, text);
    }
  } catch { /* Saving an article does not require local cache space. */ }
}

export async function refreshDrafts(token, render) {
  if (!token || token !== owner()) return;
  const version = ++generation;
  const previous = localStorage.getItem(DRAFT_INDEX);
  const current = () => version === generation && token === owner() && previous === localStorage.getItem(DRAFT_INDEX);
  const cached = await cachedDraftIndex(token);
  if (!current()) return;
  if (cached) render?.(cached.rows, false);
  // The homepage warms both columns. Lists always revalidate on entry.
  if (!render && cached && Date.now() - cached.time < 30_000) return;
  try {
    const rows = await readDraftIndex({ token });
    if (!current()) return;
    render?.(rows, true);
    await rememberDrafts(token, rows, previous);
  } catch (error) {
    if (current() && [401, 403].includes(error.status)) {
      localStorage.removeItem(DRAFT_INDEX);
      render?.([], false);
    }
    // On transient failures leave the last known list visible.
  }
}
