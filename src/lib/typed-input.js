import { countWritten, writingDay } from './writing.js';

// Counts committed insertions, with enough context to count one Latin word
// when the browser delivers it character by character.
export function typedInput(report, now = Date.now) {
  let day = '';
  let tail = '';
  return {
    reset() { tail = ''; },
    insert(text) {
      if (!text) return;
      const nextDay = writingDay(now());
      if (nextDay !== day) tail = '';
      day = nextDay;
      const combined = tail + text;
      const units = countWritten(combined) - countWritten(tail);
      tail = combined.match(/[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*['’\-]?$/)?.[0] ?? '';
      if (units > 0) report(day, units);
    },
  };
}

export function observeTypedInput(root, report, countsHere) {
  const counter = typedInput(report);
  let composition = null;
  let paste = false;
  let ignored = false;
  const inVoiceTarget = event => event.target instanceof Element && event.target.closest('.voice-target');

  const reset = () => counter.reset();
  const fromClipboard = () => {
    reset();
    paste = true;
    queueMicrotask(() => { paste = false; });
  };
  root.addEventListener('paste', fromClipboard, true);
  root.addEventListener('drop', fromClipboard, true);
  root.addEventListener('pointerdown', reset, true);
  root.addEventListener('focusout', reset, true);
  root.addEventListener('keydown', (event) => {
    if (!event.isComposing && (event.key.startsWith('Arrow') || ['Home', 'End', 'PageUp', 'PageDown'].includes(event.key))) reset();
  }, true);
  root.addEventListener('beforeinput', (event) => { ignored = inVoiceTarget(event) || !countsHere(); }, true);
  root.addEventListener('compositionstart', (event) => {
    if (event.isTrusted && !inVoiceTarget(event)) composition = { count: countsHere(), lastInput: null };
  }, true);
  root.addEventListener('compositionend', (event) => {
    if (!composition || (!event.isTrusted && (composition.lastInput === null || composition.lastInput !== event.data))) return;
    if (composition.count) counter.insert(event.data);
    const finished = composition;
    setTimeout(() => { if (composition === finished) composition = null; }, 0);
  }, true);
  root.addEventListener('input', (event) => {
    if (inVoiceTarget(event)) return;
    if (composition && event.isTrusted && event.inputType === 'insertCompositionText') {
      composition.lastInput = event.data;
    }
    if (!event.isTrusted || event.isComposing || composition || paste) return;
    if (event.inputType === 'insertText' && !ignored) counter.insert(event.data);
    else reset();
  }, true);
  return reset;
}
