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
    video.after(start);
    video.setAttribute('data-enhanced', '');
    video.controls = false;

    function reveal() {
      const keyboard = start.matches(':focus-visible');
      start.hidden = true;
      video.controls = true;
      if (keyboard) video.focus({ preventScroll: true });
    }

    function reset() {
      if (document.fullscreenElement || video.webkitDisplayingFullscreen) return;
      const focused = document.activeElement === video;
      video.controls = false;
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
