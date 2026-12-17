import { addDays, longDate, monthName, weekday } from './writing.js';

export const dayTip = (day, n) => `${longDate(day)} · ${n === 0 ? 'nothing written' : `${n.toLocaleString('en-US')} ${n === 1 ? 'character' : 'characters'}`}`;

export function heatmapGrid(span, today, counts, listed, shade) {
  const lastMonday = addDays(today, -weekday(today));
  const start = addDays(lastMonday, -(span.weeks - 1) * 7);
  const cells = [];
  const months = [];
  for (let c = 0; c < span.weeks; c++) {
    for (let r = 0; r < 7; r++) {
      const day = addDays(start, c * 7 + r);
      if (day > today) break;
      if (day.endsWith('-01')) months.push({ c, name: monthName(day) });
      const n = counts[day] ?? 0;
      // The month reads as a calendar, a row per week, so it reveals day by day; longer spans column by column.
      cells.push({ day, c: span.key === 'month' ? c * 7 + r : c, n, level: shade(n), link: listed.has(day) });
    }
  }
  // Name the opening month too, unless the next one begins within two columns.
  if (!months.length || months[0].c > 2) months.unshift({ c: 0, name: monthName(start) });
  return { ...span, cells, months };
}
