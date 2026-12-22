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

// Some TeX editors put a whole derivation into one column of an rl array.
// Only realign continuation rows with a top-level equality. Leave ordinary
// matrices, explicit alignment points and nested equations untouched.
function derivation(table, level) {
  const rows = [];
  for (const tr of table.children) {
    const cells = [...tr.children].filter(td => td.textContent.trim());
    if (!cells.length) continue;
    if (cells.length !== 1) return;
    let group = cells[0];
    while (group.childElementCount === 1 && ['mstyle', 'mrow'].includes(group.firstElementChild.localName)) {
      group = group.firstElementChild;
    }
    const terms = [...group.children];
    const eq = terms.findIndex(t => t.localName === 'mo' && t.textContent === '=');
    if (eq < 0 || eq === terms.length - 1) return;
    const lhs = terms.slice(0, eq);
    const hasLeft = lhs.some(t => t.localName !== 'mspace' && t.textContent.trim());
    if (hasLeft !== (rows.length === 0)) return;
    rows.push({ lhs:hasLeft ? lhs : [], rhs:terms.slice(eq + 1) });
  }
  if (rows.length < 2) return;
  const cell = 'display:table-cell;vertical-align:middle;padding:.24em 0;';
  const render = node => typeset(node, level);
  return span('display:inline-table;vertical-align:middle;border-spacing:0;',
    ...rows.map(({ lhs, rhs }) => span('display:table-row;',
      span(cell + 'text-align:right;', ...lhs.map(render), span('padding:0 .24em;', '=')),
      span(cell + 'text-align:left;', ...rhs.map(render)))));
}

function matrix(table, level) {
  const align = (table.getAttribute('columnalign') || 'center').split(/\s+/);
  if (align.join(' ') === 'right left') {
    const aligned = derivation(table, level);
    if (aligned) return aligned;
  }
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

function tallOperand(node) {
  while (node && ['mrow', 'mstyle'].includes(node.localName) && node.childElementCount === 1) {
    node = node.firstElementChild;
  }
  return node?.localName === 'mtable' || node?.localName === 'mfrac';
}

// An empty, bordered cell is lost when a rich text editor removes invisible
// characters. Keep the actual delimiter even if the paste strips transforms.
function delimiter(token, side) {
  const glyph = span('display:inline-block;vertical-align:middle;line-height:1;font-style:normal;padding:0 .055em;', token);
  glyph.dataset.fence = side;
  return glyph;
}

// Measure only self-contained math copies, never the article or its images.
// Fractions, empty rows and subscripts make a row count a poor height estimate.
export function fitMathFences(root) {
  const glyphs = [...root.querySelectorAll('[data-fence]')];
  if (!glyphs.length) return;
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;contain:strict;';
  const formulas = new Set(glyphs.map(el => el.closest('[role="math"]')));
  for (const formula of formulas) probe.append(formula.cloneNode(true));
  document.body.append(probe);
  try {
    probe.querySelectorAll('[data-fence]').forEach((sample, i) => {
      const rootSign = sample.dataset.fence === 'root';
      const operand = sample.dataset.fence === 'right' ? sample.previousElementSibling : sample.nextElementSibling;
      const em = parseFloat(getComputedStyle(sample).fontSize);
      const height = operand?.getBoundingClientRect().height / em;
      const glyph = glyphs[i];
      delete glyph.dataset.fence;
      if (!(height > 1) || !Number.isFinite(height)) return;
      // Keep a readable native size if transforms are filtered. The math
      // bars use less of the em square than brackets in the article face.
      const size = Math.min(1.38, height);
      glyph.style.fontSize = size.toFixed(3) + 'em';
      if (rootSign) {
        // In Times, the top of the radical extends above the em box.
        glyph.style.transform = 'scaleY(' + (height / (size * .95)).toFixed(3) + ') translateY(.14em)';
        return;
      }
      const bar = /[∣∥]/.test(glyph.textContent);
      const scale = height / (size * (bar ? .63 : .88));
      glyph.style.transform = 'scaleY(' + scale.toFixed(3) + ') translateY(' + (bar ? '-.045em' : '-.08em') + ')';
    });
  } finally { probe.remove(); }
}

function typeset(node, level = 0) {
  const tag = node.localName;
  const children = [...node.children];
  const [base, lower, upper] = children;
  const value = node.textContent;
  const script = (child, placement) => span((level < 2 ? small : '') + 'vertical-align:' + placement + ';', typeset(child, level + 1));
  const stacked = (child, style = '') => span(line + (level < 2 ? small : '') + style, typeset(child, level + 1));
  switch (tag) {
    case 'mrow': return row(...children.map(c => typeset(c, level)));
    case 'semantics': return typeset(base, level);
    case 'annotation': case 'mphantom': return '';
    case 'mi': return identifier(value, node.getAttribute('mathvariant'));
    case 'mtext': case 'mn': case 'ms': return value;
    case 'mo': {
      if (value && node.getAttribute('fence') === 'true') {
        if (tallOperand(node.nextElementSibling)) return delimiter(value, 'left');
        if (tallOperand(node.previousElementSibling)) return delimiter(value, 'right');
      }
      // Explicit spaces survive a paste that discards margins on inline text.
      if (operators.test(value)) return '\u2005' + value + '\u2005';
      if (binary.test(value) && node.previousElementSibling) return '\u2009' + value + '\u2009';
      return value === '\u2061' ? '\u2009' : value;
    }
    case 'mspace': {
      const w = node.getAttribute('width');
      if (!w || !spaces.test(w) || !(parseFloat(w) > 0)) return '';
      // Keep \quad between digits even when the destination removes empty spans.
      if (w.endsWith('em')) {
        const width = parseFloat(w);
        return width < .2 ? '\u2009' : '\u00a0'.repeat(Math.min(32, Math.round(width * 4)));
      }
      return span('display:inline-block;width:' + w + ';', '\u00a0');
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
      const sign = delimiter('√', 'root');
      sign.style.padding = '0';
      const content = span('display:inline-block;vertical-align:middle;border-top:1px solid currentColor;' +
        'padding:.2em .1em .04em;margin-left:-.055em;', ...terms.map(c => typeset(c, level)));
      return span('display:inline-block;vertical-align:middle;white-space:nowrap;',
        tag === 'mroot' ? script(lower, 'super') : '', sign, content);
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
