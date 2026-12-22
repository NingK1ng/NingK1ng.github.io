const kai = '"Kaiti SC", STKaiti, KaiTi, "Songti SC", STSong, SimSun, serif';
const hand = '"Apple Chancery", "Palatino Linotype", Palatino, Georgia, serif';
const figures = 'Didot, "Bodoni 72", "Times New Roman", serif';
const han = '零一二三四五六七八九';
// A standalone Box label, never the start of a word such as "Boxplot".
const boxLabel = /^(box)(?:(\s*)([0-9０-９]+))?(?=$|[\s:：.．、，,。)）—–-]|\p{Script=Han})/iu;

function ordinal(n) {
  if (n < 10) return han[n];
  return (n < 20 ? '' : han[Math.floor(n / 10)]) + '十' + (n % 10 ? han[n % 10] : '');
}

// Only consume an explicit chapter marker or a separated, short ordinal.
// A year, a decimal, 3D and Box 1 all belong to the title.
export function headingLead(text, tag) {
  const part = tag === 'h2' && /^pt[.．]?\s*[0-9０-９]+(?![0-9０-９]|[.．][0-9０-９])[.．、:：]?/i.exec(text);
  const match = part || /^([0-9０-９]{1,2})(?:[.．、:：)）](?![0-9０-９])|(?=\s|$))/.exec(text);
  if (!match) return null;
  const label = tag === 'h2' ? match[0] : '（' + ordinal(Number(match[1].normalize('NFKC'))) + '）';
  return { label, rest:text.slice(match[0].length).trimStart() };
}

// Work only on the sanitized clipboard tree. Use a real line break and
// inline font declarations so the paste needs no site CSS or web fonts.
export function styleWechatHeading(heading) {
  const doc = heading.ownerDocument;
  const chapter = heading.localName === 'h2';
  const color = chapter ? '#8C3037' : '#A84A51';
  Object.assign(heading.style, {
    color, fontFamily:kai, fontSize:chapter ? '24px' : '19px',
    lineHeight:chapter ? '1.38' : '1.55', textAlign:chapter ? 'center' : 'left',
    letterSpacing:chapter ? '.11em' : 'normal',
  });

  function run(text, family, size) {
    const span = doc.createElement('span');
    Object.assign(span.style, { fontFamily:family, fontSize:size, color, letterSpacing:'normal' });
    span.textContent = text;
    return span;
  }

  function typeset(text, size) {
    const parts = doc.createDocumentFragment();
    for (const word of text.split(/([0-9０-９]+|\p{Script=Latin}+)/u)) {
      if (!word) continue;
      if (/^[0-9０-９]/.test(word)) parts.append(run(word, figures, size));
      else if (chapter && /^\p{Script=Latin}/u.test(word)) parts.append(run(word, hand, size));
      else parts.append(word);
    }
    return parts;
  }

  let first = true;
  function format(parent) {
    for (const child of [...parent.childNodes]) {
      if (child.nodeType === 1) {
        if (child.matches('code, [role="math"], img, br')) {
          first = false;
          continue;
        }
        if (child.style.color) child.style.color = color;
        format(child);
        continue;
      }
      if (child.nodeType !== 3 || !child.data.trim()) continue;
      const lead = first && headingLead(child.data, heading.localName);
      const box = first && !chapter && boxLabel.exec(child.data);
      first = false;
      const parts = doc.createDocumentFragment();
      let title = lead ? lead.rest : child.data;
      if (box) {
        const [prefix, word, gap, number] = box;
        const mark = run(word, hand, '21px');
        Object.assign(mark.style, { whiteSpace:'nowrap', lineHeight:'1', paddingRight:'.04em' });
        if (number) {
          const digit = run(number, figures, '20px');
          if (!gap) digit.style.marginLeft = '.21em';
          mark.append(gap, digit);
        }
        parts.append(mark);
        title = child.data.slice(prefix.length);
      } else if (lead && chapter) {
        const mark = run('', hand, '19px');
        mark.append(typeset(lead.label, '22px'));
        parts.append(mark);
        if (lead.rest || heading.textContent.trim() !== lead.label) parts.append(doc.createElement('br'));
      } else if (lead) {
        parts.append(run(lead.label, kai, '18px'));
      }
      parts.append(typeset(title, chapter ? '27px' : '19px'));
      child.replaceWith(parts);
    }
  }
  format(heading);
}
