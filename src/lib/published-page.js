// Pages may serve a successful response for the previous deployment.
// Compare the Markdown digest from this save with the one in the generated article.
export async function waitForArticle(path, revision, current, {
  request = fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  if (!/^[a-f0-9]{64}$/.test(revision)) return;
  // Most deployments finish in the first two minutes. Keep the View link
  // responsive then, but allow a slow video rollout to finish in the background.
  const deadline = Date.now() + 300000;
  for (let attempt = 0; attempt < 36 && current(); attempt++) {
    if (attempt) await sleep(attempt <= 24 ? 5000 : 15000);
    if (!current() || Date.now() >= deadline) return;
    const url = path + '?v=' + revision.slice(0, 12) + '-' + Date.now();
    try {
      const response = await request(url, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
      if (!response.ok) continue;
      const html = await response.text();
      if (current() && html.includes('data-revision="' + revision + '"')) return url;
    } catch { /* Retry until the publication is available or the author moves on. */ }
  }
}

// A tab opened before saving, including a history snapshot, can still show
// the old article. Keep only the last public revision, never draft data.
export const publicationKey = 'write:published';
export function rememberPublication(path, revision) {
  try {
    localStorage.setItem(publicationKey, JSON.stringify({ path, revision, time: Date.now() }));
  } catch { /* The editor can still verify the public page. */ }
}
