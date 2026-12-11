export function bindWriterVoice(button, { editor, command, canStart, status, label, failed }) {
  let session;
  let timer;
  let busy = false;

  function reset(text = '') {
    clearTimeout(timer);
    editor()?.endVoice(text);
    const finished = session;
    session = undefined;
    busy = false;
    button.disabled = false;
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-label', label);
    finished?.resolve();
  }

  async function read() {
    const current = session;
    if (!current) return;
    try {
      const result = await command('result', current.id);
      if (session !== current) return;
      if (result.status === 'completed') {
        reset(result.text || editor()?.voiceBuffer() || '');
        return;
      }
      if (result.status === 'failed') throw new Error(result.error);
      if (typeof result.partial === 'string') editor()?.updateVoice(result.partial);
      timer = setTimeout(read, current.stopping ? 650 : 300);
    } catch (error) {
      if (session !== current) return;
      reset(editor()?.voiceBuffer());
      status(failed(error));
    }
  }

  async function finish() {
    if (!session) return;
    const current = session;
    if (current.stopping) return current.done;
    current.stopping = true;
    button.disabled = true;
    try {
      await current.start;
      if (session === current) await command('stop', current.id);
    } catch (error) {
      if (session === current) {
        reset(editor()?.voiceBuffer());
        status(failed(error));
      }
    }
    return current.done;
  }

  button.addEventListener('pointerdown', event => event.preventDefault());
  button.addEventListener('click', async () => {
    if (session) { await finish(); return; }
    if (busy || !editor() || !canStart()) return;
    status('');
    if (!editor().beginVoice()) return;
    busy = true;
    button.setAttribute('aria-pressed', 'true');
    button.setAttribute('aria-label', button.dataset.stopLabel);
    const id = crypto.randomUUID();
    let resolve;
    const done = new Promise(finish => { resolve = finish; });
    const start = Promise.resolve().then(() => command('start', id));
    session = { id, resolve, done, start };
    try {
      await start;
      await read();
    } catch (error) {
      reset();
      status(failed(error));
    }
  });

  return { get active() { return Boolean(session); }, finish };
}

export async function localVoiceCommand(action, id, token) {
  if (!token) throw new Error('unauthorized');
  const data = new TextEncoder().encode('bai-writer-voice-v1\n' + token);
  const key = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  const proof = Array.from(key, byte => byte.toString(16).padStart(2, '0')).join('');
  const response = await fetch('http://127.0.0.1:19183/voice', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + proof, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, id }),
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(9000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'unavailable');
  return result;
}
