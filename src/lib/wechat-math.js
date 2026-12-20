// Use KaTeX's presentation tree once. Its HTML contains a second, visual
// copy which relies on a stylesheet, positioned spans and downloaded fonts.
// Only real characters and ordinary inline formatting go on the clipboard.
const span = (style, ...content) => {
  const node = document.createElement('span');
  if (style) node.setAttribute('style', style);
  node.append(...content);
  return node;
};
const row = (...children) => {
  const group = document.createDocumentFragment();
  group.append(...children);
  return group;
};
const stack = 'display:inline-block;vertical-align:middle;text-align:center;';
const line = 'display:block;line-height:1.15;';
const small = 'font-size:70%;';
const spaces = /^[+-]?(?:\d*\.)?\d+(?:em|ex|px|pt|%)$/;
const operators = /^[=≡≠≈≃≅≤≥<>∈∉⊂⊃⊆⊇∼∝≔→←⇒↦⇔]$/u;
const binary = /^[+−±∓×÷·⋅∗⊕∪∩∧∨]$/u;

function identifier(value, variant) {
  if (variant === 'double-struck') {
    const special = { C:'ℂ', H:'ℍ', N:'ℕ', P:'ℙ', Q:'ℚ', R:'ℝ', Z:'ℤ' };
    return value.replace(/[A-Za-z0-9]/g, c => special[c] ??
      String.fromCodePoint(c.charCodeAt(0) + (c <= '9' ? 0x1d7d8 - 48 : c <= 'Z' ? 0x1d538 - 65 : 0x1d552 - 97)));
  }
  if (variant === 'script' || variant === 'fraktur') {
    const script = variant === 'script';
    const exceptions = script
      ? { B:'ℬ', E:'ℰ', F:'ℱ', H:'ℋ', I:'ℐ', L:'ℒ', M:'ℳ', R:'ℛ', e:'ℯ', g:'ℊ', o:'ℴ' }
      : { C:'ℭ', H:'ℌ', I:'ℑ', R:'ℜ', Z:'ℨ' };
    return value.replace(/[A-Za-z]/g, c => exceptions[c] ??
      String.fromCodePoint((script ? 0x1d49c : 0x1d504) + c.charCodeAt(0) - (c <= 'Z' ? 65 : 71)));
  }
  const italic = variant?.includes('italic') || (!variant && [...value].length === 1 && /\p{Letter}/u.test(value));
  const weight = variant?.includes('bold');
  return italic || weight ? span((italic ? 'font-style:italic;' : '') + (weight ? 'font-weight:bold;' : ''), value) : value;
}

function matrix(table, level) {
  const align = (table.getAttribute('columnalign') || 'center').split(/\s+/);
  const spacing = (table.getAttribute('columnspacing') || '0.8em').split(/\s+/);
  const rows = Array.from(table.children, tr => {
    const cells = Array.from(tr.children, (td, i) => {
      const a = align[i] ?? align.at(-1);
      const gap = spacing[i - 1] ?? spacing.at(-1);
      return span('display:table-cell;vertical-align:middle;padding:.06em 0;' +
        'text-align:' + (['left','right'].includes(a) ? a : 'center') + ';' +
        (i && spaces.test(gap) ? 'padding-left:' + gap + ';' : ''), typeset(td, level));
    });
    return span('display:table-row;', ...cells);
  });
  return span('display:inline-table;vertical-align:middle;border-collapse:collapse;', ...rows);
}

// Brackets are the height of the content, including subscripts. Scaling a
// bracket glyph by the number of rows clips tall entries and thickens its tips.
function fenced(left, inner, right) {
  function side(token, edge) {
    if (!token) return '';
    const square = token === '[' || token === ']';
    const round = token === '(' || token === ')';
    const width = square ? '.23em' : round ? '.38em' : '.1em';
    const stroke = /[∥‖]/.test(token) ? '3px double' : '1px solid';
    return span('display:table-cell;width:' + width + ';border-' + edge + ':' + stroke + ' currentColor;' +
      (square ? 'border-top:1px solid currentColor;border-bottom:1px solid currentColor;' : '') +
      (round ? 'border-radius:100%;' : ''), '\u200b');
  }
  return span('display:inline-table;vertical-align:middle;border-spacing:0;',
    span('display:table-row;', side(left,'left'), span('display:table-cell;vertical-align:middle;padding:0 .07em;', inner), side(right,'right')));
}

function typeset(node, level = 0) {
  const tag = node.localName;
  const children = [...node.children];
  const [base, lower, upper] = children;
  const value = node.textContent;
  const script = (child, placement) => span((level < 2 ? small : '') + 'vertical-align:' + placement + ';', typeset(child, level + 1));
  const stacked = (child, style = '') => span(line + (level < 2 ? small : '') + style, typeset(child, level + 1));
  switch (tag) {
    case 'mrow': {
      if (children.length === 3 && base.getAttribute('fence') === 'true' && upper.getAttribute('fence') === 'true' &&
        ['mtable', 'mfrac'].includes(lower.localName) && ['[]','()','||','∥∥','‖‖'].includes(base.textContent + upper.textContent)) {
        return fenced(base.textContent, typeset(lower, level), upper.textContent);
      }
      return row(...children.map(c => typeset(c, level)));
    }
    case 'semantics': return typeset(base, level);
    case 'annotation': case 'mphantom': return '';
    case 'mi': return identifier(value, node.getAttribute('mathvariant'));
    case 'mtext': case 'mn': case 'ms': return value;
    case 'mo': {
      const table = node.nextElementSibling?.localName === 'mtable' ? node.nextElementSibling : node.previousElementSibling;
      if (table?.localName === 'mtable' && node.getAttribute('fence') === 'true') {
        const scale = Math.max(1, table.childElementCount * 1.36);
        return span('display:inline-block;vertical-align:middle;transform:scaleY(' + scale + ');', value);
      }
      // Explicit spaces survive a paste that discards margins on inline text.
      if (operators.test(value)) return '\u2005' + value + '\u2005';
      if (binary.test(value) && node.previousElementSibling) return '\u2009' + value + '\u2009';
      return value === '\u2061' ? '\u2009' : value;
    }
    case 'mspace': {
      const w = node.getAttribute('width');
      return w && spaces.test(w) && parseFloat(w) > 0 ? span('display:inline-block;width:' + w + ';', '\u200b') : '';
    }
    case 'msub': return row(typeset(base, level), script(lower, 'sub'));
    case 'msup': return row(typeset(base, level), script(lower, 'super'));
    case 'msubsup': return row(typeset(base, level), span(stack + 'text-align:left;', stacked(upper), stacked(lower)));
    case 'mfrac': {
      const rule = node.getAttribute('linethickness') === '0px' ? '' : 'border-bottom:1px solid currentColor;';
      const size = level ? 'font-size:85%;' : '';
      return span(stack + size + 'margin:0 .1em;', span(line + 'padding:0 .12em .08em;' + rule, typeset(base, level + 1)),
        span(line + 'padding:.08em .12em 0;', typeset(lower, level + 1)));
    }
    case 'msqrt': case 'mroot': {
      const terms = tag === 'mroot' ? [base] : children;
      return row(tag === 'mroot' ? script(lower, 'super') : '', '√',
        span('display:inline-block;border-top:1px solid currentColor;padding:0 .06em;', ...terms.map(c => typeset(c, level))));
    }
    case 'mover': case 'munder': case 'munderover': {
      if (tag === 'mover' && node.getAttribute('accent') === 'true') {
        if (['¯', 'ˉ', '‾', '―'].includes(lower.textContent)) return span('text-decoration:overline;', typeset(base, level));
        const mark = { '^':'\u0302', '˙':'\u0307', '¨':'\u0308', '~':'\u0303', '→':'\u20d7', '⃗':'\u20d7' }[lower.textContent];
        if (mark && [...base.textContent].length === 1) return row(typeset(base, level), mark);
      }
      return span(stack, tag === 'munder' ? '' : stacked(upper ?? lower), span(line, typeset(base, level)),
        tag === 'mover' ? '' : stacked(lower));
    }
    case 'mtable': return matrix(node, level);
    case 'menclose': {
      const inner = children.map(c => typeset(c, level));
      if (node.getAttribute('notation') === 'box') return span('display:inline-block;border:1px solid currentColor;padding:.24em .32em;', ...inner);
      return span('text-decoration:line-through;', ...inner);
    }
    default:
      return children.length ? row(...children.map(c => typeset(c, level))) : value;
  }
}

export function formula(element) {
  const math = element.querySelector('math');
  const expression = math?.querySelector('semantics')?.firstElementChild;
  if (!expression) throw new Error('Invalid formula');
  const css = getComputedStyle(element.querySelector('.katex') ?? element);
  const style = 'font-family:' + css.fontFamily + ';font-size:' + css.fontSize +
    ';line-height:1.2;white-space:nowrap;font-style:normal;font-weight:normal;';
  const result = span(style, typeset(expression));
  result.setAttribute('role', 'math');
  return result;
}
