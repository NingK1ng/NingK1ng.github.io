import { closeHistory } from '@milkdown/kit/prose/history';
import { NodeSelection } from '@milkdown/kit/prose/state';
import { imageSize, resizedTitle } from '../lib/writer-format.js';

const clamp = value => Math.min(100, Math.max(5, Math.round(value)));

export function paperImage(imageURL, schedule) {
  return (node, view, getPos) => {
    const dom = document.createElement('span');
    dom.className = 'paper-image';
    const image = document.createElement('img');
    image.draggable = false;
    const grip = document.createElement('span');
    grip.className = 'image-size';
    grip.tabIndex = 0;
    grip.setAttribute('role', 'slider');
    grip.setAttribute('aria-label', '图片宽度');
    grip.setAttribute('aria-valuemin', '5');
    grip.setAttribute('aria-valuemax', '100');
    dom.append(image, grip);
    let drag;

    const column = () => dom.parentElement?.clientWidth || view.dom.clientWidth;
    const visibleWidth = () => clamp(100 * dom.getBoundingClientRect().width / (column() || 1));
    function preview(width) {
      dom.style.width = width ? width + '%' : '';
      const percent = width || visibleWidth();
      grip.setAttribute('aria-valuenow', percent);
      grip.setAttribute('aria-valuetext', percent + '%');
    }
    function restore() {
      const { title, width } = imageSize(node.attrs.title);
      image.alt = node.attrs.alt;
      image.title = title;
      preview(width);
    }

    image.addEventListener('load', () => {
      dom.style.setProperty('--image-ratio', image.naturalWidth / image.naturalHeight);
      dom.style.setProperty('--image-width', image.naturalWidth + 'px');
      restore();
      schedule(true);
    });
    image.src = imageURL(node.attrs.src);
    restore();

    // Preview in the DOM, then record just one undoable change per gesture.
    function commit(width) {
      const pos = getPos();
      if (!view.editable || pos == null || view.state.doc.nodeAt(pos) !== node) return restore();
      // Portrait images can reach the page's height limit before they
      // reach the requested width. Save only what the author could see.
      if (width != null) {
        preview(width);
        width = Math.min(width, visibleWidth());
      }
      const title = resizedTitle(node.attrs.title, width);
      if (title === node.attrs.title) return restore();
      const tr = closeHistory(view.state.tr).setNodeAttribute(pos, 'title', title);
      tr.setSelection(NodeSelection.create(tr.doc, pos));
      view.dispatch(tr.scrollIntoView());
      view.dispatch(closeHistory(view.state.tr));
    }

    grip.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary || !view.editable) return;
      event.preventDefault();
      grip.setPointerCapture(event.pointerId);
      const rect = dom.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY,
        width: rect.width, ratio: rect.width / rect.height, column: column() };
    });
    grip.addEventListener('pointermove', event => {
      if (event.pointerId !== drag?.id) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 2 && !drag.next) return;
      const change = Math.abs(dx) >= Math.abs(dy) ? dx : dy * drag.ratio;
      drag.next = clamp(100 * (drag.width + change) / drag.column);
      preview(drag.next);
    });
    grip.addEventListener('pointerup', event => {
      if (event.pointerId !== drag?.id) return;
      const { next } = drag;
      drag = null;
      if (next) commit(next);
    });
    grip.addEventListener('lostpointercapture', () => {
      if (drag) { drag = null; restore(); }
    });
    grip.addEventListener('dblclick', event => { event.preventDefault(); commit(null); });
    grip.addEventListener('keydown', event => {
      const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
      if (!step) return;
      event.preventDefault();
      commit(clamp(visibleWidth() + step * (event.shiftKey ? 10 : 1)));
    });

    return {
      dom,
      stopEvent: event => grip.contains(event.target),
      update(next) {
        if (next.type !== node.type || next.attrs.src !== node.attrs.src) return false;
        node = next;
        if (!drag) restore();
        return true;
      },
    };
  };
}
