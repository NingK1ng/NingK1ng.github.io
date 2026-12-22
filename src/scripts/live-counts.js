import { writingDay } from '../lib/writing.js';
import { dayTip, heatmapGrid, yearShade } from '../lib/heatmap.js';
import { readActivity, watchActivity } from './checkins.js';
import typed from '../../data/typed-activity.json';

// A previously opened tab (or a cached build) can still show yesterday's grid.
function rollGrid(grid, today, counts, shade, section, links) {
  const key = grid.dataset.span;
  const weeks = Number(grid.style.getPropertyValue('--weeks'));
  const { cells, months } = heatmapGrid({ key, weeks }, today, counts, links, shade);
  grid.querySelector('.hm-months')?.replaceChildren(...months.map(({ name, c }) => {
    const label = document.createElement('span');
    label.style.gridColumn = c + 1;
    label.textContent = name;
    return label;
  }));
  grid.querySelector('.hm-cells').replaceChildren(...cells.map(({ day, c, link }) => {
    const cell = document.createElement(link ? 'a' : 'span');
    if (link) cell.href = `/${section}/#${day}`;
    cell.setAttribute('role', 'listitem');
    cell.dataset.day = day;
    cell.style.setProperty('--c', c);
    return cell;
  }));
  grid.dataset.today = today;
}

function renderMap(section, today, counts, previous) {
  const map = document.querySelector('.heatmap.' + section);
  const figure = map.querySelector('.today .n');
  const number = (counts[today] ?? 0).toLocaleString('en-US');
  if (figure.textContent !== number) figure.textContent = number;
  const shade = yearShade(counts, today);
  const links = new Set([...map.querySelectorAll('a.c')].map(a => a.dataset.day));
  for (const grid of map.querySelectorAll('.hm')) {
    const shifted = grid.dataset.today !== today;
    if (shifted) rollGrid(grid, today, counts, shade, section, links);
    for (const cell of grid.querySelectorAll('[data-day]')) {
      const day = cell.dataset.day;
      const n = counts[day] ?? 0;
      const level = shade(n);
      const name = level ? 'c l' + level : 'c';
      if (cell.className !== name) cell.className = name;
      if (shifted || n !== (previous[day] ?? 0)) {
        cell.dataset.tip = dayTip(day, n);
        cell.setAttribute('aria-label', cell.dataset.tip);
      }
    }
  }
  for (const dot of document.querySelectorAll(`#update-days .${section} [data-count]`)) {
    const n = Number(dot.dataset.count);
    dot.className = 'dot l' + shade(n);
    dot.dataset.tip = dayTip(dot.closest('[data-day]').dataset.day, n);
  }
}

export function startCounts(list, dayRow, arrange) {
  const columns = ['science', 'fiction'];
  const base = { science: {}, fiction: {} };
  for (const row of list.children) {
    for (const section of columns) {
      base[section][row.dataset.day] = Number(row.querySelector('.' + section + ' [data-count]').dataset.count);
    }
  }
  const last = { ...base };
  let timer;
  async function refresh() {
    const { counts, voice } = await readActivity();
    const today = writingDay(Date.now());
    for (const section of columns) {
      const next = { ...base[section] };
      // Preserve historic counts from before web input tracking and existing
      // dictation credits. New keyboard and microphone input share one counter.
      for (const day of new Set([...Object.keys(counts[section]), ...Object.keys(voice?.[section] ?? {})])) {
        const legacy = voice?.[section]?.[day] ?? Math.max(0, (base[section][day] ?? 0) - (typed[section][day] ?? 0));
        next[day] = (counts[section][day] ?? 0) + legacy;
      }
      for (const [day, n] of Object.entries(next)) {
        if (last[section][day] === n) continue;
        dayRow(day).querySelector('.' + section + ' [data-count]').dataset.count = n;
      }
      renderMap(section, today, next, last[section]);
      last[section] = next;
    }
    arrange();
  }
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      refresh().catch(() => {}); // Static totals remain available without storage.
    }, 120);
  }
  watchActivity(schedule, true);
  schedule();
}
