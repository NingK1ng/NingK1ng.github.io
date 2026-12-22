import { addDays, longDate, monthName, shadeScale, weekday } from './writing.js';

export const dayTip = (day, n) => `${longDate(day)} · ${n === 0 ? 'nothing written' : `${n.toLocaleString('en-US')} ${n === 1 ? 'character' : 'characters'}`}`;

/** The Monday on which a span of weeks up to today begins. */
export const spanStart = (weeks, today) => addDays(today, -weekday(today) - (weeks - 1) * 7);

/** One scale for all spans, from the past year, so a day keeps its shade when the span changes. */
export function yearShade(counts, today) {
  const start = spanStart(53, today);
  return shadeScale(Object.keys(counts).filter((day) => day >= start && day <= today).map((day) => counts[day]));
}

export function heatmapGrid(span, today, counts, listed, shade) {
  const start = spanStart(span.weeks, today);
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
