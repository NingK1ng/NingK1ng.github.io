import { installMathSwitch } from './math-switch.js';
import { addPaperFormats, bindPaperFormats } from './paper-format.js';
import { CrepeBuilder } from '@milkdown/crepe/builder';
import { codeMirror } from '@milkdown/crepe/feature/code-mirror';
import { latex } from '@milkdown/crepe/feature/latex';
import { editorViewCtx, editorViewOptionsCtx, parserCtx } from '@milkdown/kit/core';
import { imageSchema } from '@milkdown/kit/preset/commonmark';
import { Slice } from '@milkdown/kit/prose/model';
import { closeHistory } from '@milkdown/kit/prose/history';
import { Plugin, PluginKey, Selection } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view';
import { replaceAll, $prose, $remark, $view } from '@milkdown/kit/utils';
import '@milkdown/crepe/theme/common/prosemirror.css';
import '@milkdown/crepe/theme/common/code-mirror.css';
import '@milkdown/crepe/theme/common/latex.css';
import { observeTypedInput } from '../lib/typed-input.js';
import { countWritten, writingDay } from '../lib/writing.js';
import { layoutMath } from '../lib/math-layout.js';
import { captureVoice, matchVoiceToDocument, restoreVoice, tagDictation, voiceOriginEdits, voiceOriginMark } from './voice-origin.js';

const GAP = 24;
const A4 = 297 / 210;
const MIN_SPREAD_WIDTH = 980;
const MAX_PAGE_WIDTH = 790;
const ZOOM_KEY = 'write:paper-zoom';
const MIN_ZOOM = 30;
const MAX_ZOOM = 200;
const ZOOM_STEP = 10;

export async function createPaperEditor(area, { initial, initialVoice, onChange, onTyped, onFiles, imageURL, onRefused, desktop = false }) {
  const viewport = area.querySelector('.paper-viewport');
  const surface = area.querySelector('.paper-surface');
  const desk = area.closest('.desk');
  const track = area.querySelector('.paper-track');
  const frames = area.querySelector('.paper-frames');
  const root = area.querySelector('#editor');
  const back = area.querySelector('.page-back');
  const forward = area.querySelector('.page-forward');
  const counter = area.querySelector('.page-count');
  const controls = area.querySelector('.paper-navigation');

  let markdown = initial;
  let replacing = false;
  let view;
  let width = 0;
  let inset = 0;
  let zoom = 100;
  let step = 0;
  let areaWidth = 0;
  let visible = 1;
  let pages = 1;
  let pendingFrame = 0;
  let revealCaret = false;
  let voiceInput;
  let voicePreview;
  let voiceDay;
  let parsingDictation = false;
  const voiceKey = new PluginKey('voiceInput');

  // The native editor shares the pagination code but has its own toolbar.
  if (surface && desk) {
    const zoomOut = desk.querySelector('#zoom-out');
    const zoomIn = desk.querySelector('#zoom-in');
    function setZoom(value) {
      zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
      zoomOut.disabled = zoom <= MIN_ZOOM;
      zoomIn.disabled = zoom >= MAX_ZOOM;
      zoomOut.title = `Zoom out · ${zoom}%`;
      zoomIn.title = `Zoom in · ${zoom}%`;
      area.classList.toggle('compact', zoom < 90);
    }
    const saved = Number(localStorage.getItem(ZOOM_KEY));
    setZoom(saved >= MIN_ZOOM && saved <= MAX_ZOOM && saved % ZOOM_STEP === 0 ? saved : 100);
    for (const [button, delta] of [[zoomOut, -ZOOM_STEP], [zoomIn, ZOOM_STEP]]) {
      button.addEventListener('mousedown', event => event.preventDefault());
      button.addEventListener('click', () => {
        setZoom(zoom + delta);
        schedule();
        try { localStorage.setItem(ZOOM_KEY, String(zoom)); } catch { /* Session only. */ }
      });
    }
  }

  function firstPage() {
    if (!step) return 0;
    // An enlarged page can be wider than the viewport. Panning to its
    // right edge should not advance the page number.
    const index = visible === 1
      ? Math.floor((viewport.scrollLeft + viewport.clientWidth / 2) / step)
      : Math.round(viewport.scrollLeft / step);
    return Math.max(0, Math.min(index, pages - visible));
  }

  function schedule(follow = false) {
    revealCaret ||= follow;
    if (!pendingFrame) pendingFrame = desktop ? setTimeout(measure, 16) : requestAnimationFrame(measure);
  }

  function measure() {
    pendingFrame = 0;
    const follow = revealCaret;
    revealCaret = false;
    if (!view || !area.clientWidth) return;
    areaWidth = area.clientWidth;
    const capacity = areaWidth >= (desktop ? 790 : MIN_SPREAD_WIDTH) ? 2 : 1;
    const target = Math.floor(Math.min(MAX_PAGE_WIDTH, (areaWidth - GAP * (capacity - 1)) / capacity));
    // Give the former web footer to the writing surface.
    const height = Math.round(target * A4) + (desktop ? 0 : 44);
    if (target !== width) {
      width = target;
      inset = Math.round(Math.max(20, Math.min(48, width * 0.065)));
      area.style.setProperty('--paper-width', width + 'px');
      area.style.setProperty('--paper-height', height + 'px');
      area.style.setProperty('--paper-inset', inset + 'px');
      area.style.setProperty('--paper-gap', GAP + 'px');
    }

    // One contenteditable flows through CSS columns. Cursor, undo and IME stay in one document.
    const stride = width + GAP;
    const columnWidth = width - 2 * inset;
    pages = Math.max(1, 1 + Math.round((view.dom.scrollWidth - columnWidth) / stride));
    const first = firstPage();
    const previousVisible = visible;
    const scale = zoom / 100;
    const resized = step !== stride * scale;
    step = stride * scale;
    visible = pages > 1 && (2 * width + GAP) * scale <= areaWidth ? 2 : 1;
    const trackWidth = pages * stride - GAP;
    track.style.width = trackWidth + 'px';
    viewport.style.width = (visible * stride - GAP) * scale + 'px';
    if (surface) {
      // Scale after column layout, including math, images and the title.
      track.style.transform = zoom === 100 ? '' : `scale(${scale})`;
      surface.style.width = trackWidth * scale + 'px';
      surface.style.height = height * scale + 'px';
      desk?.style.setProperty('--span', (Math.min(capacity, pages) * stride - GAP) + 'px');
    }
    while (frames.children.length < pages) frames.append(document.createElement('div'));
    while (frames.children.length > pages) frames.lastElementChild.remove();

    if (resized) viewport.scrollLeft = Math.min(first, pages - visible) * step;
    if ((follow || resized) && view.hasFocus() && !view.composing) {
      const caret = view.coordsAtPos(view.state.selection.head);
      const trackLeft = track.getBoundingClientRect().left;
      const page = Math.max(0, Math.min(pages - 1, Math.floor((caret.left - trackLeft) / step)));
      if (follow || (page >= first && page < first + previousVisible)) {
        const bounds = viewport.getBoundingClientRect();
        if (caret.left < bounds.left || caret.right > bounds.right) {
          const offset = Math.max(0, caret.right - trackLeft - page * step - bounds.width + 12);
          viewport.scrollLeft = Math.min(page, pages - visible) * step + offset;
        }
      }
    }
    updateNavigation();
  }

  function updateNavigation() {
    const first = firstPage() + 1;
    const last = Math.min(first + visible - 1, pages);
    controls.hidden = pages <= 1;
    counter.textContent = first === last ? `${first} / ${pages}` : `${first}–${last} / ${pages}`;
    back.disabled = first <= 1;
    forward.disabled = last >= pages;
  }

  function turn(direction) {
    viewport.scrollLeft = Math.max(0, Math.min(firstPage() + direction * visible, pages - visible)) * step;
    updateNavigation();
  }

  // Accept a dropped MP4 on the sheet margins and the attachment area too.
  // The editor itself handles drops at the cursor and consumes the event.
  function outsideEditor(event) {
    if (event.defaultPrevented || !view || root.contains(event.target)) return;
    takeFiles(view, event.dataTransfer?.files ?? event.clipboardData?.files, event);
  }
  area.addEventListener('dragover', event => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  });
  area.addEventListener('drop', outsideEditor);
  area.addEventListener('paste', outsideEditor);

  const crepe = new CrepeBuilder({ root, defaultValue: initial })
    .addFeature(codeMirror, { previewOnlyByDefault: true });

  const takeFiles = (editorView, files, event, drop = false) => {
    const media = [...(files ?? [])].filter(file =>
      file.type.startsWith('image/') || file.type.startsWith('video/') || /\.mp4$/i.test(file.name));
    if (!media.length) return false;
    event.preventDefault();
    if (drop) {
      const target = editorView.posAtCoords({ left: event.clientX, top: event.clientY });
      if (target) editorView.dispatch(editorView.state.tr.setSelection(
        Selection.near(editorView.state.doc.resolve(target.pos)),
      ));
    }
    onFiles(media);
    return true;
  };

  crepe.editor.use($remark('displayMathLayout', () => () =>
    (tree, file) => layoutMath(tree, file, parsingDictation)));
  crepe.addFeature(latex);
  addPaperFormats(crepe.editor);
  crepe.editor
    .config((ctx) => {
      ctx.update(editorViewOptionsCtx, (previous) => ({
        ...previous,
        attributes: { role: 'textbox', 'aria-label': desktop ? '正文' : 'Article body', 'aria-multiline': 'true', spellcheck: 'false' },
        clipboardTextSerializer(slice) {
          return slice.content.textBetween(0, slice.content.size, '\n\n');
        },
        handleDOMEvents: {
          paste(editorView, event) {
            return takeFiles(editorView, event.clipboardData?.files, event);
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
    .use($view(imageSchema.node, () => node => {
      const dom = document.createElement('img');
      dom.src = imageURL(node.attrs.src);
      dom.alt = node.attrs.alt;
      dom.title = node.attrs.title;
      dom.addEventListener('load', () => schedule(true));
      return { dom };
    }))
    .use(voiceOriginMark)
    .use(voiceOriginEdits)
    .use($prose(() => new Plugin({
      key: voiceKey,
      state: {
        init: () => null,
        apply(transaction, bookmark) {
          const next = transaction.getMeta(voiceKey);
          return next === undefined ? bookmark?.map(transaction.mapping) : next;
        },
      },
      props: {
        decorations(state) {
          const bookmark = voiceKey.getState(state);
          if (!bookmark || !voiceInput) return null;
          return DecorationSet.create(state.doc, [
            Decoration.widget(bookmark.resolve(state.doc).from, voiceInput.parentElement, {
              key: 'voice-input', side: -1, stopEvent: () => true, ignoreSelection: true,
            }),
          ]);
        },
      },
    })))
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
  installMathSwitch(view, () => replacing || Boolean(voiceInput));
  const resetFormat = bindPaperFormats(view, desk, () => replacing || Boolean(voiceInput) || area.inert);
  const parse = value => crepe.editor.action(ctx => ctx.get(parserCtx)(value));
  function applyVoice(voice) {
    if (!voice) return;
    const tr = restoreVoice(view.state, voice);
    if (tr.docChanged) view.dispatch(tr);
  }
  replacing = true;
  applyVoice(initialVoice);
  replacing = false;

  const resetTyping = onTyped ? observeTypedInput(root, onTyped, () => {
    const position = view.state.selection.$from;
    return Array.from({ length: position.depth + 1 }, (_, depth) => position.node(depth))
      .every(node => !node.type.spec.code && !node.type.name.includes('math'));
  }) : () => {};

  viewport.addEventListener('scroll', updateNavigation, { passive: true });
  back.addEventListener('click', () => turn(-1));
  forward.addEventListener('click', () => turn(1));
  root.addEventListener('compositionend', () => schedule(true));
  new ResizeObserver(() => {
    if (area.clientWidth !== areaWidth) schedule(true);
  }).observe(area);
  document.fonts.ready.then(() => schedule(true));
  schedule(true);

  return {
    get value() { return markdown; },
    get voice() { return captureVoice(view.state.doc); },
    matchVoice(value, voice) { return voice ? matchVoiceToDocument(parse(value), voice) : null; },
    load(value, voice) {
      resetFormat();
      resetTyping();
      replacing = true;
      try {
        crepe.editor.action(replaceAll(value, true));
        markdown = value;
        applyVoice(voice);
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
    beginVoice() {
      if (voiceInput || view.composing) return false;
      resetTyping();
      const holder = document.createElement('span');
      holder.className = 'voice-target';
      holder.contentEditable = 'false';
      voiceInput = document.createElement('textarea');
      voiceInput.setAttribute('aria-label', desktop ? '听写' : 'Dictation');
      voiceInput.rows = 1;
      voiceInput.spellcheck = false;
      voicePreview = document.createElement('span');
      voicePreview.className = 'voice-preview';
      holder.append(voicePreview, voiceInput);
      const { state } = view;
      view.dispatch(state.tr.setMeta(voiceKey, state.selection.getBookmark()).setMeta('addToHistory', false));
      voiceDay = writingDay(Date.now());
      voiceInput.focus();
      holder.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return true;
    },
    updateVoice(text) {
      if (!voicePreview || voicePreview.textContent === text) return;
      voicePreview.textContent = text;
      schedule(true);
    },
    voiceBuffer() { return voicePreview?.textContent || voiceInput?.value || ''; },
    endVoice(text) {
      const { state } = view;
      const bookmark = voiceKey.getState(state);
      voiceInput = undefined;
      voicePreview = undefined;
      if (!bookmark) return;
      const transaction = state.tr.setMeta(voiceKey, null).setSelection(bookmark.resolve(state.doc));
      if (text) {
        // TypeWhisper returns Markdown. Parse the transcript only, so the
        // rest of the article keeps its structure and its undo history.
        let parsed;
        parsingDictation = true;
        try { parsed = parse(text); }
        catch { parsed = null; }
        finally { parsingDictation = false; }
        // Opening the edges of a code_block flattens a formula-only
        // transcript to plain text when dictating in the middle of prose.
        if (parsed?.childCount) {
          const edge = node => node?.type.name === 'paragraph' ? 1 : 0;
          transaction.replaceSelection(new Slice(parsed.content, edge(parsed.firstChild), edge(parsed.lastChild)));
        } else transaction.insertText(text);
        // Only the native host still needs origin marks for new dictation.
        if (desktop) tagDictation(transaction, voiceDay);
      } else {
        transaction.setMeta('addToHistory', false);
      }
      view.dispatch((text ? closeHistory(transaction) : transaction).scrollIntoView());
      if (text && transaction.docChanged && !desktop && onTyped) {
        const units = countWritten(text);
        if (units) onTyped(writingDay(Date.now()), units);
      }
      if (text) view.dispatch(closeHistory(view.state.tr));
      if (document.hasFocus()) view.focus();
    },
    focus() { view.focus(); },
  };
}
