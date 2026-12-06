import { CrepeBuilder } from '@milkdown/crepe/builder';
import { codeMirror } from '@milkdown/crepe/feature/code-mirror';
import { latex } from '@milkdown/crepe/feature/latex';
import { placeholder } from '@milkdown/crepe/feature/placeholder';
import { editorViewCtx, editorViewOptionsCtx } from '@milkdown/kit/core';
import { Plugin, Selection } from '@milkdown/kit/prose/state';
import { replaceAll, $prose } from '@milkdown/kit/utils';
import '@milkdown/crepe/theme/common/prosemirror.css';
import '@milkdown/crepe/theme/common/code-mirror.css';
import '@milkdown/crepe/theme/common/latex.css';
import '@milkdown/crepe/theme/common/placeholder.css';

const GAP = 24;
const A4 = 297 / 210;
const MIN_SPREAD_WIDTH = 980;
const MAX_PAGE_WIDTH = 790;

export async function createPaperEditor(area, { initial, onChange, onFiles, imageURL, onRefused }) {
  const viewport = area.querySelector('.paper-viewport');
  const track = area.querySelector('.paper-track');
  const frames = area.querySelector('.paper-frames');
  const root = area.querySelector('#editor');
  const back = area.querySelector('.page-back');
  const forward = area.querySelector('.page-forward');
  const counter = area.querySelector('.page-count');
  const controls = area.querySelector('.paper-navigation');

  let markdown = initial;
  let replacing = false;
  let copied = null;
  let view;
  let width = 0;
  let inset = 0;
  let visible = 1;
  let pages = 1;
  let pendingFrame = 0;
  let revealCaret = false;

  function schedule(follow = false) {
    revealCaret ||= follow;
    if (!pendingFrame) pendingFrame = requestAnimationFrame(measure);
  }

  function measure() {
    pendingFrame = 0;
    const follow = revealCaret;
    revealCaret = false;
    if (!view || !area.clientWidth) return;
    const capacity = area.clientWidth >= MIN_SPREAD_WIDTH ? 2 : 1;
    const target = Math.floor(Math.min(MAX_PAGE_WIDTH, (area.clientWidth - GAP * (capacity - 1)) / capacity));
    if (target !== width) {
      width = target;
      inset = Math.round(Math.max(20, Math.min(48, width * 0.065)));
      area.style.setProperty('--paper-width', width + 'px');
      area.style.setProperty('--paper-height', Math.round(width * A4) + 'px');
      area.style.setProperty('--paper-inset', inset + 'px');
      area.style.setProperty('--paper-gap', GAP + 'px');
    }

    // One contenteditable flows through CSS columns. Cursor, undo and IME stay in one document.
    const step = width + GAP;
    const columnWidth = width - 2 * inset;
    pages = Math.max(1, 1 + Math.round((view.dom.scrollWidth - columnWidth) / step));
    visible = Math.min(capacity, pages);
    track.style.width = (pages * step - GAP) + 'px';
    viewport.style.width = (visible * step - GAP) + 'px';
    while (frames.children.length < pages) frames.append(document.createElement('div'));
    while (frames.children.length > pages) frames.lastElementChild.remove();

    if (follow && view.hasFocus() && !view.composing) {
      const caret = view.coordsAtPos(view.state.selection.head);
      const page = Math.max(0, Math.min(pages - 1,
        Math.floor((caret.left - track.getBoundingClientRect().left) / step)));
      const first = Math.floor(viewport.scrollLeft / step + 0.01);
      if (page < first || page >= first + visible) {
        viewport.scrollLeft = Math.max(0, Math.min(page, pages - visible)) * step;
      }
    }
    updateNavigation();
  }

  function updateNavigation() {
    const first = Math.round(viewport.scrollLeft / (width + GAP)) + 1;
    const last = Math.min(first + visible - 1, pages);
    controls.hidden = pages <= 1;
    counter.textContent = first === last ? `${first} / ${pages}` : `${first}–${last} / ${pages}`;
    back.disabled = first <= 1;
    forward.disabled = last >= pages;
  }

  function turn(direction) {
    const step = width + GAP;
    const first = Math.round(viewport.scrollLeft / step);
    viewport.scrollLeft = Math.max(0, Math.min(first + direction * visible, pages - visible)) * step;
    updateNavigation();
  }

  const crepe = new CrepeBuilder({ root, defaultValue: initial })
    .addFeature(codeMirror)
    .addFeature(latex)
    .addFeature(placeholder, { text: 'Start writing…', mode: 'doc' });

  const takeFiles = (editorView, files, event, drop = false) => {
    const images = [...(files ?? [])].filter((file) => file.type.startsWith('image/'));
    if (!images.length) return false;
    event.preventDefault();
    if (drop) {
      const target = editorView.posAtCoords({ left: event.clientX, top: event.clientY });
      if (target) editorView.dispatch(editorView.state.tr.setSelection(
        Selection.near(editorView.state.doc.resolve(target.pos)),
      ));
    }
    onFiles(images);
    return true;
  };

  crepe.editor
    .config((ctx) => {
      ctx.update(editorViewOptionsCtx, (previous) => ({
        ...previous,
        attributes: { role: 'textbox', 'aria-label': 'Article body', 'aria-multiline': 'true', spellcheck: 'false' },
        nodeViews: {
          ...previous.nodeViews,
          image(node) {
            const dom = document.createElement('img');
            dom.src = imageURL(node.attrs.src);
            dom.alt = node.attrs.alt;
            dom.title = node.attrs.title;
            dom.addEventListener('load', () => schedule(true));
            return { dom };
          },
        },
        clipboardTextSerializer(slice) {
          return slice.content.textBetween(0, slice.content.size, '\n\n');
        },
        handleDOMEvents: {
          copy(editorView) {
            const { from, to } = editorView.state.selection;
            copied = editorView.state.doc.textBetween(from, to, '\n\n');
            return false;
          },
          cut(editorView) {
            const { from, to } = editorView.state.selection;
            copied = editorView.state.doc.textBetween(from, to, '\n\n');
            return false;
          },
          paste(editorView, event) {
            if (takeFiles(editorView, event.clipboardData?.files, event)) return true;
            if (copied && event.clipboardData?.getData('text/plain') === copied) return false;
            event.preventDefault();
            onRefused();
            return true;
          },
          drop(editorView, event) {
            if (takeFiles(editorView, event.dataTransfer?.files, event, true)) return true;
            if (editorView.dragging) return false;
            event.preventDefault();
            onRefused();
            return true;
          },
        },
      }));
    })
    .use($prose(() => new Plugin({
      view() {
        return {
          update(next, previous) {
            if (view && !replacing && !next.state.doc.eq(previous.doc)) {
              markdown = crepe.getMarkdown();
              onChange();
            }
            schedule(true);
          },
        };
      },
    })));
  await crepe.create();
  view = crepe.editor.action((ctx) => ctx.get(editorViewCtx));

  viewport.addEventListener('scroll', updateNavigation, { passive: true });
  back.addEventListener('click', () => turn(-1));
  forward.addEventListener('click', () => turn(1));
  root.addEventListener('compositionend', () => schedule(true));
  new ResizeObserver(() => schedule(true)).observe(area);
  document.fonts.ready.then(() => schedule(true));
  schedule(true);

  return {
    get value() { return markdown; },
    load(value) {
      replacing = true;
      try {
        crepe.editor.action(replaceAll(value, true));
        markdown = value;
        viewport.scrollLeft = 0;
      } finally {
        replacing = false;
      }
      schedule(true);
    },
    insertImage(src) {
      const { state } = view;
      view.dispatch(state.tr.replaceSelectionWith(state.schema.nodes.image.create({ src })).scrollIntoView());
      view.focus();
    },
    focus() { view.focus(); },
  };
}
