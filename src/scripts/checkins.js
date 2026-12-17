import typed from '../../data/typed-activity.json';
import { read, transact, write } from '../lib/writer-db.js';
import { liveCounts, mergeActivity, previousDictation, syncActivity } from '../lib/writer-sync.js';

const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('writing-counts') : null;
const checkpoint = 'count-checkpoint';
const token = () => localStorage.getItem('write:token');
const idle = 30_000;
let timer, deadline, retry;

// Private index updates and article uploads share a branch, including on the
// first run when the browser is initializing its key.
export const withWriterLock = task => navigator.locks
  ? navigator.locks.request('writer-sync', task) : task();

async function recoverDraftCounts() {
  const marker = 'activity:legacy';
  if (await read(marker)) return;
  const drafts = await transact('writer', 'readonly', store => store.getAll(IDBKeyRange.bound('note:', 'note:\uffff')));
  await write(marker, { events: await previousDictation(drafts) });
}

let recovery;
export async function readActivity() {
  await (recovery ??= recoverDraftCounts());
  const [state, saved, sessions] = await Promise.all([
    read('state'), read(checkpoint),
    transact('writer', 'readonly', store => store.getAll(IDBKeyRange.bound('activity:', 'activity:\uffff'))),
  ]);
  const known = mergeActivity(state?.activity, saved?.activity);
  const local = mergeActivity(...sessions.map(row => row.events));
  const prior = { from: typed.from, science: { ...typed.science }, fiction: { ...typed.fiction } };
  for (const section of ['science', 'fiction']) {
    for (const [day, n] of Object.entries(saved?.counts?.[section] ?? {})) {
      prior[section][day] = Math.max(prior[section][day] ?? 0, n);
    }
  }
  return {
    key: state?.key || saved?.key, known, local, prior,
    pending: Object.keys(local).some(id => local[id].count > (saved?.activity?.[id]?.count ?? 0)),
    counts: liveCounts(prior, known, local), voice: state?.voiceTotals,
  };
}

export async function acknowledged({ key, activity, counts }) {
  await write(checkpoint, { key, activity, counts });
  window.dispatchEvent(new Event('writing-counts'));
  channel?.postMessage('synced');
}

async function flush() {
  clearTimeout(timer);
  clearTimeout(deadline);
  clearTimeout(retry);
  deadline = null;
  if (!navigator.onLine || !token()) return;
  try {
    await withWriterLock(async () => {
      const { pending, known, local, key } = await readActivity();
      if (!pending || !token()) return;
      const result = await syncActivity({ token: token(), existingKey: key, events: mergeActivity(known, local) });
      await acknowledged(result);
    });
  } catch {
    // Keep the durable counters pending. A retry sends the same session IDs.
    retry = setTimeout(flush, 120_000);
  }
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(flush, idle);
  deadline ??= setTimeout(flush, 180_000);
}

export function counted() {
  channel?.postMessage('input');
  schedule();
}

export function watchActivity(refresh, home = false) {
  window.addEventListener('writing-counts', refresh);
  channel?.addEventListener('message', event => {
    refresh();
    if (event.data === 'input') schedule();
  });
  window.addEventListener('online', flush);
  window.addEventListener('pageshow', event => {
    if (event.persisted) { refresh(); flush(); }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flush();
    else { refresh(); if (home) flush(); }
  });
  if (home) flush();
  else schedule();
}
