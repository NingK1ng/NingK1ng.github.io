// Start the write inside the click. Safari needs the user gesture even when
// the Markdown renderer or an IndexedDB image is still being loaded.
async function copy(render) {
  const ready = Promise.resolve().then(render);
  if (navigator.clipboard?.write && typeof ClipboardItem === 'function') {
    const part = (key, type) => ready.then(data => new Blob([data[key]], { type }));
    const html = part('html', 'text/html');
    const text = part('text', 'text/plain');
    try {
      const item = new ClipboardItem({ 'text/html': html, 'text/plain': text });
      await Promise.all([navigator.clipboard.write([item]), html, text]);
      return;
    } catch {
      await Promise.allSettled([html, text]);
    }
  }
  const { html, text } = await ready;
  let copied = false;
  function override(event) {
    if (!event.clipboardData) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    event.clipboardData.setData('text/html', html);
    event.clipboardData.setData('text/plain', text);
    copied = true;
  }
  document.addEventListener('copy', override, { capture: true, once: true });
  try {
    if (!document.execCommand('copy') || !copied) throw new Error('Clipboard unavailable');
  } finally { document.removeEventListener('copy', override, true); }
}

export function bindWechatCopy(button, render) {
  const label = button.title;
  let reset;
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    clearTimeout(reset);
    delete button.dataset.copy;
    button.disabled = true;
    try {
      await copy(render);
      button.dataset.copy = 'done';
      button.title = '已复制';
    } catch (e) {
      button.dataset.copy = 'error';
      button.title = ({
        'Empty article': '正文为空', 'Invalid article': '请检查公式',
        'Invalid formula': '请检查公式', 'Image unavailable': '请检查插图',
      })[e.message] ?? '复制失败';
    } finally {
      button.disabled = false;
      button.setAttribute('aria-label', button.title);
      reset = setTimeout(() => {
        delete button.dataset.copy;
        button.title = label;
        button.setAttribute('aria-label', label);
      }, button.dataset.copy === 'error' ? 4000 : 1600);
    }
  });
}
