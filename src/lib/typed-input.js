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

const inVoiceTarget = event => event.target.closest?.('.voice-target');
const recent = (now, then, limit) => now >= then && now - then <= limit;

// Chatterfly on macOS sends a native Cmd+V without a separate Command
// keydown. In Chrome it first inserts and clears a one-character IME
// placeholder. Global dictation can skip that step, so require both an
// immediate V release and the clipboard restore in that case.
function observeDictationPaste(root, report, countsHere, captureInsertion) {
  let command = false;
  let placeholder = -Infinity;
  let cleared = -Infinity;
  let stroke;
  const cancel = () => {
    stroke?.watch?.abort();
    stroke = undefined;
    placeholder = cleared = -Infinity;
  };

  root.addEventListener('compositionstart', cancel, true);
  root.addEventListener('compositionupdate', event => {
    if (!event.isTrusted || inVoiceTarget(event)) return;
    const { data, timeStamp } = event;
    cleared = data === '' && recent(timeStamp, placeholder, 100) ? timeStamp : -Infinity;
    placeholder = data?.length === 1 && !countWritten(data) ? timeStamp : -Infinity;
  }, true);
  root.addEventListener('keydown', event => {
    if (!event.isTrusted) return;
    const marked = recent(event.timeStamp, cleared, 200);
    cancel();
    if (event.key === 'Meta') command = true;
    else if (!event.metaKey) command = false;
    if (event.code === 'KeyV' && event.metaKey && !command && !event.repeat &&
        !event.ctrlKey && !event.shiftKey && !event.altKey && !inVoiceTarget(event)) {
      stroke = { at: event.timeStamp, marked };
    }
  }, true);
  root.addEventListener('keyup', event => {
    if (!event.isTrusted) return;
    if (event.key === 'Meta') command = false;
    if (stroke && event.code === 'KeyV' && event.metaKey && recent(event.timeStamp, stroke.at, 30)) {
      stroke.released = true;
    }
  }, true);

  // Capture the selection before Milkdown processes the paste. Its synchronous
  // transaction prevents the default paste, so there may be no DOM input event.
  root.addEventListener('paste', event => {
    const types = event.clipboardData?.types;
    if (!stroke || stroke.read || stroke.watch || !recent(event.timeStamp, stroke.at, 150) ||
        !event.isTrusted || inVoiceTarget(event) || !countsHere() ||
        types?.length !== 1 || types[0] !== 'text/plain') return cancel();
    stroke.event = event;
    stroke.read = captureInsertion();
  }, true);
  root.addEventListener('paste', event => {
    if (stroke?.event !== event) return;
    const units = countWritten(stroke.read());
    const day = writingDay(Date.now());
    stroke.read = stroke.event = undefined;
    if (!units || stroke.marked) {
      cancel();
      if (units) report(day, units);
      return;
    }
    // Listen for a change only during a possible automatic paste. Never
    // request clipboard access or read its contents.
    const clipboard = root.ownerDocument.defaultView.navigator.clipboard;
    if (!clipboard?.addEventListener) return cancel();
    const pending = stroke;
    pending.watch = new AbortController();
    clipboard.addEventListener('clipboardchange', change => {
      // Ignore a late notification of the initial clipboard write itself.
      if (!change.isTrusted || change.timeStamp - pending.at < 80) return;
      const accepted = pending.released && recent(change.timeStamp, pending.at, 900);
      cancel();
      if (accepted) report(day, units);
    }, { signal: pending.watch.signal });
    setTimeout(() => { if (pending === stroke) cancel(); }, 900);
  });
  for (const name of ['drop', 'pointerdown', 'contextmenu', 'copy', 'cut']) root.addEventListener(name, cancel, true);
  root.addEventListener('focusout', () => { command = false; cancel(); }, true);
  return cancel;
}

export function observeTypedInput(root, report, countsHere, captureInsertion) {
  const counter = typedInput(report);
  let composition = null;
  let paste = false;
  let ignored = false;
  const cancelPaste = captureInsertion && observeDictationPaste(root, report, countsHere, captureInsertion);

  const reset = () => counter.reset();
  const fromClipboard = () => {
    reset();
    composition = null;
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
    if (!composition || inVoiceTarget(event)) return;
    // Chrome may send an untrusted empty end after removing the placeholder.
    if (event.data === '') { composition = null; return; }
    if (!event.isTrusted && (composition.lastInput === null || composition.lastInput !== event.data)) return;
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
  return () => {
    reset();
    cancelPaste?.();
    composition = null;
    ignored = paste = false;
  };
}
