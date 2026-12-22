import { createRepo } from '../lib/github.js';
import { chain, dayLabel, saveNote } from '../lib/update-log.js';
import { writingDay } from '../lib/writing.js';

const list = document.getElementById('update-days');
const template = document.getElementById('update-day-template').content.firstElementChild;
const activity = document.querySelector('.activity');
let token;
try { token = localStorage.getItem('write:token'); } catch { /* Public view. */ }
let opened; // the past day the author is about to write for

function dayRow(day) {
  let row = list.querySelector(`[data-day="${day}"]`);
  if (!row) {
    row = template.cloneNode(true);
    row.dataset.day = day;
    row.querySelector('time').dateTime = day;
    row.querySelector('time').textContent = dayLabel(day, writingDay(Date.now()));
    list.insertBefore(row, [...list.children].find(item => item.dataset.day < day) ?? null);
  }
  return row;
}

// The chain covers the same days as the calendars; their longest span brings back every sentence ever written.
function arrange() {
  const { range } = activity.dataset;
  const from = range === 'year' ? '' : activity.querySelector(`[data-span="${range}"] .c`).dataset.day;
  const today = writingDay(Date.now());
  if (token) dayRow(today);
  const days = [];
  for (const row of list.children) {
    const { day } = row.dataset;
    const said = [...row.querySelectorAll('p')].some(p => p.textContent) || (!!token && [today, opened].includes(day));
    row.classList.toggle('said', said);
    row.ariaHidden = !said; // a dot repeats what its day in the calendar already tells
    row.toggleAttribute('data-today', day === today);
    if (said || row.querySelector('[data-count]:not([data-count="0"])')) days.push({ day, said });
  }
  const shown = chain(days, from);
  for (const row of list.children) {
    row.hidden = !shown.has(row.dataset.day);
    row.style.setProperty('--fade', shown.get(row.dataset.day) ?? 1);
  }
  hang();
}

const plain = p => { if (p.firstElementChild) p.textContent = p.textContent; };

// A full-width mark carries half a character of air. Where one ends a line set to the right, or begins
// a line set to the left, that line moves by as much, so the ink itself keeps to the calendar's edge.
function hang() {
  const range = document.createRange();
  for (const p of list.querySelectorAll('.said:not([hidden]) p:not(:empty)')) {
    if (p === document.activeElement) continue;
    plain(p);
    const text = p.firstChild;
    const lines = [];
    let last;
    for (let i = 0; i < text.length; i++) {
      range.setStart(text, i);
      range.setEnd(text, i + 1);
      // Safari gives the first character of a line a second, empty box at the end of the line above. The last box is its own.
      const top = [...range.getClientRects()].at(-1)?.top ?? last;
      if (lines.length && Math.abs(top - last) < 10) lines.at(-1)[1] = i + 1;
      else lines.push([i, i + 1]);
      last = top;
    }
    const [mark, shift] = p.className === 'science' ? [/[，。、；：！？）》」』】]\s*$/, '.5em'] : [/^[（《「『【]/, '-.5em'];
    for (const [from, to] of lines.reverse()) {
      if (!mark.test(text.data.slice(from, to))) continue;
      const line = document.createElement('span');
      line.style.cssText = `position: relative; left: ${shift}`;
      range.setStart(text, from);
      range.setEnd(text, to);
      range.surroundContents(line);
    }
  }
}

let resizing;
addEventListener('resize', () => { clearTimeout(resizing); resizing = setTimeout(hang, 100); });
activity.querySelector('.range-toggle').addEventListener('click', () => {
  arrange();
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) list.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 525, easing: 'ease' });
});

// Pointing at a dot rings its day in the calendar above.
for (const type of ['pointerover', 'pointerout']) list.addEventListener(type, ({ target }) => {
  if (!target.matches('.dot')) return;
  const cells = `.heatmap.${target.parentElement.className} [data-day="${target.closest('li').dataset.day}"]`;
  for (const cell of document.querySelectorAll(cells)) cell.classList.toggle('marked', type === 'pointerover');
});

if (token) {
  const client = createRepo({ token });
  const saved = new WeakMap(); // what the repository holds, as far as this page knows
  for (const p of [...template.querySelectorAll('p'), ...list.querySelectorAll('p')]) {
    saved.set(p, p.textContent);
    p.contentEditable = 'plaintext-only';
    p.spellcheck = false;
  }
  const before = p => saved.get(p) ?? '';
  arrange();
  import('./draft-index.js').then(({ refreshDrafts }) => refreshDrafts(token)).catch(() => {});
  import('./live-counts.js').then(({ startCounts }) => startCounts(list, dayRow, arrange));

  // The public page lags a save by some minutes. Fetch the days changed since it was built.
  async function refreshNotes(commit) {
    const { files } = await client.call('GET', `compare/${commit}...main`);
    for (const { filename } of files) {
      const day = /^data\/updates\/(\d{4}-\d{2}-\d{2})\.json$/.exec(filename)?.[1];
      if (!day) continue;
      const notes = JSON.parse(await client.read(filename, 'main') ?? '{}');
      for (const p of dayRow(day).querySelectorAll('p')) {
        if (p === document.activeElement || p.textContent !== before(p)) continue;
        p.textContent = notes[p.className] ?? '';
        saved.set(p, p.textContent);
      }
    }
    arrange();
  }
  const { commit } = document.getElementById('updates').dataset;
  if (commit) refreshNotes(commit).catch(() => {}); // Saving still checks what the repository holds.

  function open(day, channel) {
    opened = day;
    const p = dayRow(day).querySelector('p.' + channel);
    arrange();
    p.focus();
    getSelection().selectAllChildren(p);
    getSelection().collapseToEnd();
  }

  async function save(p) {
    const text = p.innerText.replace(/\s+/g, ' ').trim(); // a pasted line break becomes a space
    p.textContent = text;
    if (text === before(p)) return hang();
    p.contentEditable = 'false';
    p.ariaBusy = 'true';
    try {
      await saveNote(client, p.closest('li').dataset.day, p.className, before(p), text);
      saved.set(p, text);
    } catch (error) {
      if (!text) p.textContent = before(p);
      p.dataset.error = error.message === 'conflict' ? 'This update changed in another browser. Refresh before editing.' : 'Could not save. Try again.';
    }
    p.ariaBusy = null;
    p.contentEditable = 'plaintext-only';
    arrange();
  }

  list.addEventListener('pointerdown', ({ target }) => { const p = target.closest('p'); if (p) plain(p); });
  list.addEventListener('focusin', ({ target: p }) => { plain(p); delete p.dataset.error; });
  // Leaving a sentence saves it. Switching to another window does not leave it.
  list.addEventListener('focusout', ({ target: p }) => { if (p !== document.activeElement) save(p); });
  list.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || !['Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Escape') event.target.textContent = before(event.target);
    event.target.blur();
  });
  addEventListener('beforeunload', event => {
    if ([...list.querySelectorAll('p')].some(p => p.textContent.trim() !== before(p))) event.preventDefault();
  });

  // A dot opens its day for a sentence, and the chain then reaches further back. The tooltip and the ring go with the dot.
  list.addEventListener('click', event => {
    if (!event.target.matches('.dot')) return;
    event.stopPropagation();
    event.target.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
    open(event.target.closest('li').dataset.day, event.target.parentElement.className);
  });
  // So does a day in the calendar. On a phone the first tap still only names the day, and a second one opens it.
  let named;
  activity.querySelector('.maps').addEventListener('click', ({ target }) => {
    if (!target.matches('span.c')) return;
    if (target !== named && !matchMedia('(hover: hover)').matches) {
      named = target;
      setTimeout(() => { named = null; }, 1600);
      return;
    }
    open(target.dataset.day, target.closest('.science') ? 'science' : 'fiction');
  });
  // A day opened and left empty closes again, after the click that left it has landed.
  for (const type of ['click', 'keyup']) document.addEventListener(type, () => {
    if (!opened || dayRow(opened).contains(document.activeElement)) return;
    opened = null;
    arrange();
  });
} else hang();
