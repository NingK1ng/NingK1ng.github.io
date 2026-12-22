import { fitMathFences, formula } from './wechat-math.js';
import { styleWechatHeading } from './wechat-headings.js';

// Export what the reading column renders, not the paginated editing DOM.
// Rebuild a small allowlist so links, toolbar state and site scripts cannot
// carry arbitrary attributes, CSS or event handlers into the destination.
const blocks = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'hr',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'pre', 'blockquote', 'div', 'section']);
const inline = new Set(['em', 'strong', 'b', 'i', 's', 'del', 'u', 'sup', 'sub', 'br', 'code', 'a', 'mark', 'span']);
const skip = 'script,style,link,template,iframe,video,audio,button,input,textarea,object,embed,svg,[hidden],[aria-hidden="true"]';
// Building a copy must not re-request an external image or resolve a local
// attachment against /write/. Only the destination needs the resulting src.
const output = document.implementation.createHTMLDocument('');

function external(value, image = false) {
  if (!value) return '';
  if (image && /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(value)) return value;
  try {
    const url = new URL(value, document.baseURI);
    if (url.username || url.password) return '';
    if (url.protocol === 'https:' || url.protocol === 'http:' || (!image && url.protocol === 'mailto:')) return url.href;
  } catch { /* No malformed URLs on the clipboard. */ }
  return '';
}

function typography(style) {
  // The site's TNR Latin alias is a local @font-face. Its actual face is
  // Times New Roman, already present in the site's font stack.
  const family = style.fontFamily.replace(/^"?TNR Latin"?,\s*/i, '').replace(/,\s*"?Times New Roman"?,\s*Times,/i, ',');
  const font = style.fontFamily.includes('TNR Latin') ? '"Times New Roman", Times, ' + family : family;
  return { fontFamily: font, fontSize: style.fontSize, lineHeight: style.lineHeight,
    fontWeight: style.fontWeight, fontStyle: style.fontStyle, color: style.color };
}

function picture(node, resolve) {
  const source = node.getAttribute('data-copy-src') ?? node.getAttribute('src');
  const url = external(resolve(source), true);
  if (!url) throw new Error('Image unavailable');
  const result = output.createElement('img');
  result.setAttribute('src', url);
  result.alt = node.alt;
  if (node.title) result.title = node.title;
  const css = getComputedStyle(node);
  const width = /^(?:100|[1-9]\d?)%$/.test(node.style.width) ? node.style.width : 'auto';
  Object.assign(result.style, { display:'block', width, maxWidth:'100%', height:'auto',
    margin: css.marginTop + ' auto ' + css.marginBottom, borderRadius:css.borderRadius });
  return result;
}

function copyNode(source, resolve) {
  if (source.nodeType === 3) return document.createTextNode(source.data);
  if (source.nodeType !== 1 || source.matches(skip)) return null;
  const tag = source.localName;
  if (tag === 'span' && source.hasAttribute('data-heading')) return copyChildren(source, resolve);
  if (tag === 'img') return picture(source, resolve);
  if (source.matches('.katex, .katex-display')) {
    const content = formula(source);
    if (!source.matches('.katex-display')) return content;
    const css = getComputedStyle(source);
    const display = output.createElement('section');
    Object.assign(display.style, { textAlign:'center', overflowX:'auto', maxWidth:'100%',
      margin:css.margin, padding:css.padding, lineHeight:'1.2' });
    display.append(content);
    return display;
  }
  const block = blocks.has(tag);
  if (!block && !inline.has(tag)) return copyChildren(source, resolve);
  const css = getComputedStyle(source);
  const kind = tag === 'div' || tag === 'blockquote' ? 'section' : tag === 'mark' ? 'span' : tag;
  const out = output.createElement(kind);
  const style = out.style;
  if (block) {
    Object.assign(style, typography(css), { boxSizing:'border-box', margin:css.margin, padding:css.padding });
    if (tag === 'blockquote') style.borderLeft = css.borderLeft;
    if (source.classList.contains('writer-box')) style.border = css.border;
    if (tag === 'hr') { style.border = 'none'; style.borderTop = css.borderTop; }
    if (tag === 'ol' && source.hasAttribute('start')) out.start = source.start;
    if (tag === 'table') { style.borderCollapse = 'collapse'; style.maxWidth = '100%'; }
    if (tag === 'th' || tag === 'td') { style.borderBottom = css.borderBottom; style.textAlign = css.textAlign; }
    if (tag === 'pre') Object.assign(style, { whiteSpace:'pre-wrap', overflowWrap:'anywhere',
      backgroundColor:css.backgroundColor, borderRadius:css.borderRadius });
  } else if (tag === 'a') {
    const url = external(source.getAttribute('href'));
    if (url) out.setAttribute('href', url);
    Object.assign(style, { color:css.color, textDecoration:'underline',
      textDecorationColor:getComputedStyle(document.documentElement).getPropertyValue('--faint').trim() });
  } else if (tag === 'mark') {
    style.color = css.color;
    style.backgroundColor = css.backgroundColor;
  } else if (tag === 'code') {
    Object.assign(style, typography(css), { padding:css.padding, borderRadius:css.borderRadius, backgroundColor:css.backgroundColor });
  } else if (tag === 'span' && source.closest('pre')) {
    style.color = css.color;
    style.fontStyle = css.fontStyle;
    style.fontWeight = css.fontWeight;
  }
  if (!['br','hr'].includes(tag)) out.append(copyChildren(source, resolve));
  if (tag === 'h2' || tag === 'h3') styleWechatHeading(out);
  return out;
}

function copyChildren(source, resolve) {
  const fragment = output.createDocumentFragment();
  for (const item of source.childNodes) {
    const copy = copyNode(item, resolve);
    if (copy) fragment.append(copy);
  }
  return fragment;
}

export function wechatArticle(source, resolve = value => value) {
  if (!source || source.querySelector('.katex-error')) throw new Error('Invalid article');
  const root = output.createElement('section');
  Object.assign(root.style, typography(getComputedStyle(source)), {
    backgroundColor:getComputedStyle(document.documentElement).backgroundColor,
    overflowWrap:'break-word', textAlign:'left',
  });
  if (source.classList.contains('text')) {
    root.style.whiteSpace = 'pre-wrap';
    for (const [i, line] of source.textContent.split('\n').entries()) {
      if (i) root.append(document.createElement('br'));
      root.append(line);
    }
  } else {
    root.append(copyChildren(source, resolve));
  }
  if (!root.textContent.trim() && !root.querySelector('img')) throw new Error('Empty article');
  fitMathFences(root);
  // A plain-text paste gets the original TeX exactly once, even for aligned
  // equations. The rich-text paste has only the rendered characters.
  const plain = output.importNode(source, true);
  for (const item of plain.querySelectorAll('.katex-display, .katex')) {
    const delimiter = item.classList.contains('katex-display') ? '$$' : '$';
    item.replaceWith(delimiter + (item.querySelector('annotation')?.textContent ?? '') + delimiter);
  }
  for (const item of plain.querySelectorAll(skip)) item.remove();
  for (const br of plain.querySelectorAll('br')) br.replaceWith('\n');
  return { html:root.outerHTML, text:plain.textContent.trim() };
}
