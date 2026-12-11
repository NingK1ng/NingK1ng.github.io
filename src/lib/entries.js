// The two columns as lists of entries: a piece appears on the day it was written,
// and again on each later day it was continued, labelled 续 with its first date.
import { getCollection } from 'astro:content';
import { versions } from './history.js';
import { dayOf, shortDay, writtenByDay } from './writing.js';
import typed from '../../data/typed-activity.json';

const uniqueDays = days => [...new Set(days)].sort();

/** 11.22, or 11.22 林: untitled pieces are known by their date. */
export const displayTitle = (day, title) => (title ? `${shortDay(day)} ${title}` : shortDay(day));

export async function science() {
  const posts = (await getCollection('science')).sort((a, b) => a.id.localeCompare(b.id));
  const entries = [];
  const counts = {};
  const continuedBy = {};
  for (const post of posts) {
    const first = post.data.date ?? dayOf(post.id);
    const days = writtenByDay(versions(post.filePath ?? `content/science/${post.id}/index.md`), first);
    const continued = uniqueDays([
      ...[...days.keys()].filter(day => day > first && (!post.data.writer || day < typed.from)),
      ...(post.data.continued ?? []),
    ]);
    const href = `/science/${post.id}/`;
    const title = post.data.title ?? '';
    entries.push({ key: post.id, day: first, first, title, href });
    for (const day of continued) entries.push({ key: `${post.id}+${day}`, day, first, title, href, continued: true });
    for (const [day, n] of days) counts[day] = (counts[day] ?? 0) + n;
    continuedBy[post.id] = continued;
  }
  return { posts, entries, counts, continuedBy };
}

export async function fiction() {
  const pieces = (await getCollection('fiction')).sort((a, b) => a.id.localeCompare(b.id));
  const entries = [];
  const webCounts = {};
  const continuedBy = {};
  for (const piece of pieces) {
    const { date: first, title = '', sealed, source } = piece.data;
    let continued = piece.data.continued ?? [];
    if (source === 'web' && !sealed) {
      const days = writtenByDay(versions(piece.filePath ?? `content/fiction/${piece.id}/index.md`), first);
      continued = uniqueDays([
        ...continued,
        ...[...days.keys()].filter(day => day > first && (!piece.data.writer || day < typed.from)),
      ]);
      for (const [day, n] of days) webCounts[day] = (webCounts[day] ?? 0) + n;
    }
    continuedBy[piece.id] = continued;
    const base = sealed ? { reason: sealed } : { href: `/fiction/${piece.id}/` };
    entries.push({ key: piece.id, day: first, first, title, ...base });
    for (const day of continued) entries.push({ key: `${piece.id}+${day}`, day, first, title, continued: true, ...base });
  }
  return { pieces, entries, webCounts, continuedBy };
}
