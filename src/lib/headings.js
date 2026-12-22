// The article, the live editor and the WeChat exporter share the same
// boundaries. Keep offsets in UTF-16, as used by both DOM and ProseMirror.
const han = '零一二三四五六七八九';
export const boxLabel = /^(box)(?:(\s*)([0-9０-９]+))?(?=$|[\s:：.．、，,。)）—–-]|\p{Script=Han})/iu;
export const headingMarker = /^(#{2,3})[ \t]+(?=\S)/;

function ordinal(n) {
  if (n < 10) return han[n];
  return (n < 20 ? '' : han[Math.floor(n / 10)]) + '十' + (n % 10 ? han[n % 10] : '');
}

export function headingLead(text, tag) {
  const part = tag === 'h2' && /^pt[.．]?\s*[0-9０-９]+(?![0-9０-９]|[.．][0-9０-９])[.．、:：]?/i.exec(text);
  const match = part || /^([0-9０-９]{1,2})(?:[.．、:：)）](?![0-9０-９])|(?=\s|$))/.exec(text);
  if (!match) return null;
  const label = tag === 'h2' ? match[0] : '（' + ordinal(Number(match[1].normalize('NFKC'))) + '）';
  return { label, rest:text.slice(match[0].length).trimStart() };
}

// These spans only describe appearance. Keeping the underlying text also
// keeps heading anchors, selections, clipboard text and Markdown stable.
export function headingRuns(text, tag, first, more) {
  const chapter = tag === 'h2';
  const lead = first && headingLead(text, tag);
  const box = first && !chapter && boxLabel.exec(text);
  const runs = [];
  function add(from, to, kind, extra) {
    if (to > from) runs.push({ from, to, attrs:{ 'data-heading':kind, ...extra } });
  }
  let start = 0;
  if (lead) {
    start = text.length - lead.rest.length;
    if (chapter) {
      const digit = lead.label.search(/[0-9０-９]/);
      add(0, digit, 'part');
      add(digit, start, 'part-digit', lead.rest || more ? { 'data-break':'after' } : {});
    } else {
      add(0, start, 'ordinal', { 'data-ordinal':lead.label });
    }
  } else if (box) {
    start = box[0].length;
    const number = start - (box[3]?.length ?? 0);
    add(0, number, 'box');
    add(number, start, 'box-digit', box[2] ? {} : { 'data-gap':'before' });
  }
  for (const match of text.slice(start).matchAll(/[0-9０-９]+|\p{Script=Latin}+/gu)) {
    const digit = /^[0-9０-９]/.test(match[0]);
    if (!chapter && !digit) continue;
    const from = start + match.index;
    add(from, from + match[0].length, digit ? 'digit' : 'letter');
  }
  return runs;
}
