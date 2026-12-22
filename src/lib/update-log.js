import { addDays, shortDay } from './writing.js';

const fading = [0.8, 0.55, 0.35, 0.18];

/**
 * The days shown under the calendars and how strongly: of those the calendars cover, all down to the oldest
 * sentence, then a few that fade out, so that a page with little on it stays short.
 * @param {{ day: string, said: boolean }[]} days newest first
 * @param {string} from the first day of the calendars
 * @returns {Map<string, number>}
 */
export function chain(days, from) {
  const inside = days.filter(({ day }) => day >= from);
  const oldest = inside.findLastIndex(({ said }) => said);
  return new Map(inside.slice(0, oldest + 1 + fading.length).map(({ day }, i) => [day, fading[i - oldest - 1] ?? 1]));
}

/** 12.18; a day more than a year back also names its year. */
export const dayLabel = (day, today) => day > addDays(today, -365) ? shortDay(day) : day.replaceAll('-', '.');

/** One sentence of one day, committed. `before` is the sentence the author was looking at. */
export async function saveNote(client, day, channel, before, text) {
  const path = `data/updates/${day}.json`;
  await client.commit(`Updates ${day}`, async ({ commit }) => {
    const notes = JSON.parse(await client.read(path, commit) ?? '{}');
    const current = notes[channel] ?? '';
    if (current === text) return [];
    if (current !== before) throw new Error('conflict');
    if (text) notes[channel] = text;
    else delete notes[channel];
    return Object.keys(notes).length
      ? [{ path, content: JSON.stringify(notes, null, 2) + '\n' }]
      : [{ path, remove: true }];
  });
}
