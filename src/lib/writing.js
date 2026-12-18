// Counting and dates shared by the site, the write page and scripts.
// 白 (Java and Swift) implements the same rules; test/fixtures/counting.json holds the cases all three must agree on.

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
/** A writing day runs from 04:00 to 04:00 Beijing time, so late-night writing counts for the evening it belongs to. */
const DAY_STARTS_AT = 4 * HOUR;
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });

/** @param {number} ms */
export const writingDay = (ms) => dayFormat.format(new Date(ms - DAY_STARTS_AT));

/** Entry folders are named by writing day, with -2, -3 for later pieces of the same day. */
export const dayOf = (id) => id.slice(0, 10);

/** @param {string} day @param {number} n */
export function addDays(day, n) {
  return new Date(Date.parse(day + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
}

/** 0 for Monday ... 6 for Sunday. */
export const weekday = (day) => (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7;

const long = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
const month = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short' });
export const longDate = (day) => long.format(new Date(day + 'T00:00:00Z'));
export const monthName = (day) => month.format(new Date(day + 'T00:00:00Z'));
/** 11.22: the year is shown once, as the heading above. */
export const shortDay = (day) => day.slice(5).replace('-', '.');

/** One list row per piece, still reachable from every day it was worked on. */
export function entryDates(first, continued = []) {
  const days = [first, ...new Set(continued.filter(day => day > first))].sort();
  return { day: days.at(-1), days };
}

export function writingRange(first, last) {
  if (first === last) return '';
  const format = first.slice(0, 4) === last.slice(0, 4) ? shortDay : day => day.replaceAll('-', '.');
  return format(first) + '–' + format(last);
}

/** Markdown reduced to the words a person wrote: code, formulas, images and link targets removed. */
function prose(markdown) {
  return markdown
    .replace(/<\/?mark>/g, '')
    .replace(/^[ \t]*(?:>[ \t]*)+\[!box\][ \t]*$/gm, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\$[^$\n]+\$/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    // Markdown writers escape leading spaces after a display, and digits
    // immediately after inline math. Count the visible text, not the entity.
    .replace(/&#(?:x([0-9a-f]{1,6})|([0-9]{1,7}));/gi, (raw, hex, dec) => {
      const value = hex ? parseInt(hex, 16) : Number(dec);
      return value <= 0x10ffff ? String.fromCodePoint(value) : raw;
    });
}

/** The units counted: each Chinese character, and each Latin word or number. */
export function tokens(markdown) {
  return prose(markdown).match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]|[A-Za-z0-9]+(?:['\u2019-][A-Za-z0-9]+)*/g) ?? [];
}

export const countWritten = (markdown) => tokens(markdown).length;

/**
 * Characters typed between two versions: units of the later text that are not part of
 * their longest common subsequence with the earlier one. Old text is never counted again,
 * a rewritten passage counts as new, and text typed and deleted in between leaves no trace.
 */
export function inserted(before, after) {
  const a = tokens(before);
  const b = tokens(after);
  return b.length - commonLength(a, b);
}

/** Length of the longest common subsequence, by Myers' O((N+M)D) difference algorithm. */
function commonLength(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const shared = start + (a.length - endA);
  const n = endA - start;
  const m = endB - start;
  if (n === 0 || m === 0) return shared;
  const max = n + m;
  const v = new Int32Array(2 * max + 2);
  const offset = max + 1;
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) return shared + (n + m - d) / 2;
    }
  }
  return shared;
}

/**
 * Characters written on each writing day, from a piece's versions in time order.
 * A day's count is what its last version adds to the last version of the day before;
 * the first day's count goes to `firstDay`, the date the piece is filed under.
 * @param {{ time: number, text: string }[]} versions
 * @param {string} firstDay
 */
export function writtenByDay(versions, firstDay) {
  const ends = new Map();
  for (const version of versions) ends.set(writingDay(version.time), version.text);
  const days = new Map();
  let previous = '';
  [...ends].forEach(([day, text], i) => {
    const key = i === 0 || day < firstDay ? firstDay : day;
    const n = inserted(previous, text);
    if (n > 0) days.set(key, (days.get(key) ?? 0) + n);
    previous = text;
  });
  return days;
}

/** The first one or two sentences of the first paragraph, as plain text. */
export function opening(markdown, limit = 140) {
  const paragraph = prose(markdown)
    .split(/\n\s*\n/)
    .map((block) => block
      .split('\n')
      .filter((line) => !/^\s*(#|>|[-*+] |\d+\. |\||<)/.test(line) || /^\s*>/.test(line))
      .map((line) => line.replace(/^\s*>\s?/, ''))
      .join(' ')
      .replace(/[*_~]+/g, '')
      .replace(/\s+/g, ' ')
      .trim())
    .find((block) => block.length > 0) ?? '';
  const sentences = paragraph.match(/[^。！？!?.]+[。！？!?.]?/g) ?? [];
  let text = '';
  for (const sentence of sentences.slice(0, 2)) {
    if (text && (text + sentence).length > limit) break;
    text += sentence;
  }
  text = text.trim() || paragraph;
  return text.length > limit ? text.slice(0, limit).trimEnd() + '…' : text;
}

/**
 * Four shades as on GitHub: the quartiles of one's own non-zero days decide the steps,
 * so no threshold is set by hand.
 * @param {number[]} counts
 */
export function shadeScale(counts) {
  const sorted = counts.filter((n) => n > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return () => 0;
  const at = (p) => sorted[Math.floor(p * (sorted.length - 1))];
  const [q1, q2, q3] = [at(0.25), at(0.5), at(0.75)];
  return (n) => (n <= 0 ? 0 : n <= q1 ? 1 : n <= q2 ? 2 : n <= q3 ? 3 : 4);
}
