const speeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75];

function speedPicker(video) {
  const picker = document.createElement('select');
  picker.className = 'video-speed';
  picker.setAttribute('aria-label', '播放速度');
  picker.hidden = true;
  for (const rate of speeds) picker.add(new Option(rate + '×', String(rate)));

  // Native fullscreen controls can also change the rate, even to a value
  // outside this menu. Reflect it without adding another selectable speed.
  const external = new Option();
  external.hidden = true;
  function sync() {
    const rate = video.playbackRate;
    if (speeds.includes(rate)) {
      external.remove();
    } else {
      external.value = String(rate);
      external.text = rate + '×';
      if (!external.parentElement) picker.add(external);
    }
    picker.value = String(rate);
  }
  sync();
  video.addEventListener('ratechange', sync);
  picker.addEventListener('change', () => {
    video.playbackRate = Number(picker.value);
    video.defaultPlaybackRate = video.playbackRate;
    sync();
  });

  let idle;
  function wake() {
    clearTimeout(idle);
    picker.removeAttribute('data-idle');
    if (!video.paused) {
      idle = setTimeout(() => picker.setAttribute('data-idle', ''), 2500);
    }
  }
  video.parentElement.addEventListener('pointermove', wake);
  video.parentElement.addEventListener('pointerdown', wake);
  video.addEventListener('play', wake);
  video.addEventListener('pause', wake);
  picker.addEventListener('change', wake);
  return picker;
}

// Only the poster and play mark are visible until the first gesture. Once
// playing, leave scrubbing, volume, captions and fullscreen to the platform.
export function enhanceVideos(root) {
  for (const video of root.querySelectorAll('.video-frame > video')) {
    if (video.hasAttribute('data-enhanced')) continue;
    const start = document.createElement('button');
    start.type = 'button';
    start.className = 'video-start';
    start.setAttribute('aria-label', '播放视频');
    start.innerHTML = '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M11 5.5 34.5 20 11 34.5Z"/></svg>';
    const speed = speedPicker(video);
    video.after(start, speed);
    video.setAttribute('data-enhanced', '');
    video.controls = false;

    function reveal() {
      const keyboard = start.matches(':focus-visible');
      start.hidden = true;
      video.controls = true;
      speed.hidden = Boolean(video.error);
      if (keyboard) video.focus({ preventScroll: true });
    }

    function reset() {
      if (document.fullscreenElement || video.webkitDisplayingFullscreen) return;
      const focused = document.activeElement === video || document.activeElement === speed;
      video.controls = false;
      speed.hidden = true;
      start.hidden = false;
      if (focused) start.focus({ preventScroll: true });
    }

    // Keep the native affordances on failure (e.g. an unavailable source).
    start.addEventListener('click', () => {
      reveal();
      video.play().catch(() => { if (!video.error) reset(); });
    });
    video.addEventListener('play', () => {
      if (!start.hidden) reveal();
      for (const other of video.ownerDocument.querySelectorAll('.video-frame > video')) {
        if (other !== video && !other.paused) other.pause();
      }
    });
    video.addEventListener('ended', reset);
    video.addEventListener('error', reveal);
  }
}
