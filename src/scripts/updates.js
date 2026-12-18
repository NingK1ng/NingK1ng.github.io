import { createRepo } from '../lib/github.js';
import { shortDay, writingDay } from '../lib/writing.js';

const form = document.getElementById('update-editor');
const list = document.getElementById('update-days');
const date = document.getElementById('update-date');
const status = document.getElementById('update-status');
const button = form.querySelector('button');
const fields = [form.elements.science, form.elements.fiction];
const today = writingDay(Date.now());
const path = `data/updates/${today}.json`;
const token = localStorage.getItem('write:token');
const read = (text) => text === null ? {} : JSON.parse(text);
const value = (notes, field) => notes[field.name] ?? '';
const show = (message, failed = false) => {
  status.textContent = message;
  status.toggleAttribute('data-error', failed);
};

function dayRow(day) {
  let row = list.querySelector(`[data-day="${day}"]`);
  if (!row) {
    row = document.getElementById('update-day-template').content.firstElementChild.cloneNode(true);
    row.dataset.day = day;
    row.querySelector('time').dateTime = day;
    row.querySelector('time').textContent = day.slice(0, 4) === today.slice(0, 4) ? shortDay(day) : day.replaceAll('-', '.');
    list.insertBefore(row, [...list.children].find(item => item.dataset.day < day) ?? null);
  }
  return row;
}

function showToday(notes) {
  const row = dayRow(today);
  const hasNotes = fields.some((field) => value(notes, field));
  const hasCounts = [...row.querySelectorAll('[data-count]')].some((stat) => Number(stat.dataset.count) > 0);
  if (!hasNotes && !hasCounts) { row.remove(); return; }
  for (const field of fields) {
    const summary = row.querySelector(`[data-summary="${field.name}"]`);
    summary.textContent = value(notes, field);
    summary.hidden = !summary.textContent;
  }
}

if (token) {
  import('./draft-index.js').then(({ refreshDrafts }) => refreshDrafts(token)).catch(() => {});
  import('./live-counts.js').then(({ startCounts }) => startCounts(list, dayRow));
  const client = createRepo({ token });
  let saved = {};
  date.dateTime = today;
  date.textContent = shortDay(today);
  const prefill = (notes) => {
    saved = notes;
    for (const field of fields) field.value = value(saved, field);
    showToday(notes);
  };
  const enableSave = () => {
    button.disabled = !fields.some((field) => field.value.trim() !== value(saved, field));
  };
  fields.forEach((field) => { field.disabled = true; });
  client.read(path, 'main').then((text) => {
    prefill(read(text));
    fields.forEach((field) => { field.disabled = false; });
    form.addEventListener('input', enableSave);
  }).catch(() => show('Could not open today’s update. Refresh to retry.', true));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    if (writingDay(Date.now()) !== today) {
      show('A new writing day has started. Refresh before saving.', true);
      return;
    }
    const edits = fields.filter((field) => field.value.trim() !== value(saved, field));
    const values = Object.fromEntries(edits.map((field) => [field.name, field.value.trim()]));
    const noChange = new Error();
    let next;
    button.disabled = true;
    fields.forEach((field) => { field.disabled = true; });
    show('Saving…');
    try {
      try {
        await client.commit(`Updates ${today}`, async ({ commit }) => {
          const current = read(await client.read(path, commit));
          next = { ...current };
          for (const field of edits) {
            if (value(current, field) !== value(saved, field) && value(current, field) !== values[field.name]) {
              throw new Error('conflict');
            }
            if (values[field.name]) next[field.name] = values[field.name];
            else delete next[field.name];
          }
          if (edits.every((field) => value(next, field) === value(current, field))) throw noChange;
          return fields.some((field) => value(next, field))
            ? [{ path, content: JSON.stringify(next, null, 2) + '\n' }]
            : [{ path, remove: true }];
        });
      } catch (error) {
        if (error !== noChange) throw error;
      }
      prefill(next);
      show('Saved');
    } catch (error) {
      show(error.message === 'conflict' ? 'This update changed in another browser. Refresh before editing.' : 'Could not save. Try again.', true);
    } finally {
      fields.forEach((field) => { field.disabled = false; });
      enableSave();
    }
  });
}
