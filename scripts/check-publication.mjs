// Inspect the actual artifact before Pages can deploy it. Only local files
// are needed, including when a column is empty or all its entries are sealed.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { parse } from 'parse5';
import { splitFrontMatter } from '../src/lib/github.js';
import { articleRevision, publicationDates, versions } from '../src/lib/history.js';
import { videoSource } from '../src/lib/video-storage.js';
import { shortDay, writingRange } from '../src/lib/writing.js';

const output = process.argv[2] ?? 'dist';
const page = path => parse(readFileSync(output + path + 'index.html', 'utf8'));
const attr = (node, name) => node?.attrs?.find(a => a.name === name)?.value;
const text = node => node.value ?? (node.childNodes ?? []).map(text).join('');
function find(node, tag, matches = () => true) {
  const found = [];
  function visit(current) {
    if (current.tagName === tag && matches(current)) found.push(current);
    for (const child of current.childNodes ?? []) visit(child);
  }
  visit(node);
  return found;
}

for (const section of ['science', 'fiction']) {
  const folder = 'content/' + section;
  const writer = section === 'science' ? '/write/' : '/write/fiction/';
  const column = page('/' + section + '/');
  const editor = page(writer);
  const copies = doc => find(doc, 'button', n => attr(n, 'id') === 'wechat-copy' && attr(n, 'type') === 'button');
  assert.equal(copies(editor).length, 1, writer + ' copy button');
  const slugs = existsSync(folder) ? readdirSync(folder).filter(s => !s.startsWith('.') && existsSync(folder + '/' + s + '/index.md')) : [];
  const links = find(column, 'a', n => attr(n.parentNode, 'data-day') != null);
  let visible = 0;
  for (const slug of slugs) {
    const path = '/' + section + '/' + slug + '/';
    const file = 'content' + path + 'index.md';
    const { fields, body } = splitFrontMatter(readFileSync(file, 'utf8'));
    const rows = links.filter(n => attr(n, 'href') === path);
    const buttons = find(editor, 'button', n => attr(n, 'data-target') === slug);
    if (fields.sealed) {
      assert(!body.trim() && !fields.videos?.length, file + ' contains private material');
      assert(!existsSync(output + path + 'index.html') && !rows.length && !buttons.length, path + ' must stay sealed');
      continue;
    }
    visible++;
    const article = page(path);
    assert.equal(copies(article).length, 1, path + ' copy button');
    const dates = publicationDates(versions(file), fields.date ?? slug.slice(0, 10), fields.continued);
    const range = writingRange(dates.days[0], dates.days.at(-1));
    assert.equal(rows.length, 1, path + ' must have one public link');
    assert.equal(attr(rows[0].parentNode, 'data-day'), dates.day, path + ' list date');
    assert(text(rows[0]).includes(shortDay(dates.day)) && text(rows[0]).includes(range), path + ' list byline');
    assert.equal(buttons.length, 1, path + ' missing editor entry');
    assert.equal(attr(buttons[0], 'data-published'), dates.day, path + ' editor date');
    assert.equal(attr(find(article, 'article')[0], 'data-revision'), articleRevision(file), path + ' stale content');
    assert.equal(attr(find(article, 'time')[0], 'datetime'), dates.day, path + ' reading date');
    assert(find(article, 'span', n => attr(n, 'class') === 'caption').some(n => text(n).includes(range)), path + ' writing range');
    assert.equal(find(article, 'a', n => attr(n, 'href') === writer + '?open=' + slug).length, 1, path + ' edit link');
    for (const video of fields.videos ?? []) {
      const source = videoSource(video);
      assert(source && find(article, 'video', n => attr(n, 'src') === source.src && attr(n, 'poster') === source.poster).length === 1, path + ' video');
    }
  }
  assert.equal(links.length, visible, section + ' extra links');
  console.log(section, visible, 'public,', slugs.length - visible, 'sealed');
}
