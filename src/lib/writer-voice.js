// A recording owns the editor and the callbacks which began it. Never let a
// late poll, a second stop, or a start failure settle the next recording.
export function bindWriterVoice(button, { editor, command, canStart, status, label, failed,
    pollMs = 300, processingMs = 180000, commandMs = 20000 }) {
  let session;
  const phase = name => { if (button.dataset.phase !== name) button.dataset.phase = name; };

  async function call(current, action) {
    let clock;
    try {
      const timeout = new Promise((_, reject) => {
        clock = setTimeout(() => reject(new Error('dictation')), commandMs);
      });
      return await Promise.race([command(action, current.id), timeout]);
    } finally { clearTimeout(clock); }
  }

  function settle(current, text, error) {
    if (current !== session) return;
    clearTimeout(current.poll);
    clearTimeout(current.deadline);
    session = undefined;
    try {
      current.target.endVoice(text ?? current.target.voiceBuffer() ?? '');
    } catch (cause) {
      error = cause;
    } finally {
      phase('idle');
      button.disabled = false;
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', label);
      current.resolve(!error);
    }
    if (error) status(failed(error));
  }

  function processing(current) {
    phase('processing');
    button.disabled = true;
    current.deadline ??= setTimeout(() => {
      settle(current, undefined, new Error('dictation'));
    }, processingMs);
  }

  function consume(current, result) {
    if (session !== current) return true;
    if (result?.status === 'failed') {
      settle(current, undefined, new Error(result.error || 'dictation'));
      return true;
    }
    if (result?.status === 'completed') {
      settle(current, result.text?.trim() ? result.text : undefined);
      return true;
    }
    if (typeof result?.partial === 'string' && result.partial.trim()) current.target.updateVoice(result.partial);
    if (current.stopping || result?.status === 'processing' || current.deadline) processing(current);
    else phase('recording');
    return false;
  }

  async function read(current) {
    if (session !== current) return;
    try {
      const result = await call(current, 'result');
      if (!['recording','processing','completed','failed'].includes(result?.status)) throw new Error('dictation');
      if (consume(current, result)) return;
      current.errors = 0;
    } catch (error) {
      if (session !== current) return;
      // A dropped read is recoverable. Never resubmit start or stop.
      if (['dictation', 'workflow', 'unauthorized'].includes(error?.message) || ++current.errors > 2) {
        settle(current, undefined, error);
        return;
      }
    }
    current.poll = setTimeout(() => read(current), current.deadline ? Math.min(650, pollMs * 2) : pollMs);
  }

  function finish() {
    const current = session;
    if (!current) return Promise.resolve(true);
    if (!current.stopping && !current.deadline) {
      current.stopping = true;
      processing(current);
      current.start.then(async () => {
        if (session === current) consume(current, await call(current, 'stop'));
      }).catch(error => settle(current, undefined, error));
    }
    return current.done;
  }

  button.addEventListener('pointerdown', event => event.preventDefault());
  button.addEventListener('click', async () => {
    if (session) { await finish(); return; }
    const target = editor();
    if (!target || !canStart()) return;
    status('');
    const id = crypto.randomUUID();
    if (!target.beginVoice()) return;
    let resolve;
    const done = new Promise(callback => { resolve = callback; });
    const current = session = { target, id, done, resolve, errors: 0 };
    phase('starting');
    button.setAttribute('aria-pressed', 'true');
    button.setAttribute('aria-label', button.dataset.stopLabel);
    try {
      current.start = call(current, 'start');
      if (!consume(current, await current.start)) await read(current);
    } catch (error) {
      settle(current, '', error);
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
