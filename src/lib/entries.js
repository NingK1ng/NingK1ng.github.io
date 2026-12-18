// List each piece on its last writing day. Daily activity stays separate.
import { getCollection } from 'astro:content';
import { versions } from './history.js';
import { dayOf, entryDates, shortDay, writtenByDay } from './writing.js';
import typed from '../../data/typed-activity.json';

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
    const dates = entryDates(first, [
      ...[...days.keys()].filter(day => day > first && (!post.data.writer || day < typed.from)),
      ...(post.data.continued ?? []),
    ]);
    const href = `/science/${post.id}/`;
    const title = post.data.title ?? '';
    entries.push({ key: post.id, ...dates, title, href });
    for (const [day, n] of days) counts[day] = (counts[day] ?? 0) + n;
    continuedBy[post.id] = dates.days.slice(1);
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
      continued = [
        ...continued,
        ...[...days.keys()].filter(day => day > first && (!piece.data.writer || day < typed.from)),
      ];
      for (const [day, n] of days) webCounts[day] = (webCounts[day] ?? 0) + n;
    }
    const dates = entryDates(first, continued);
    continuedBy[piece.id] = dates.days.slice(1);
    const base = sealed ? { reason: sealed } : { href: `/fiction/${piece.id}/` };
    entries.push({ key: piece.id, ...dates, title, ...base });
  }
  return { pieces, entries, webCounts, continuedBy };
}
