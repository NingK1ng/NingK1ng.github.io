import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { splitFrontMatter } from '../src/lib/github.js';
import { videoLive, videoSource } from '../src/lib/video-storage.js';

// Use the checkout that produced the artifact. A later push (e.g. a daily
// counter update) must not let a still-pending video bypass this check.
export function publicVideos() {
  const paths = execFileSync('git', ['ls-files', '-z', '--',
    'content/science/*/index.md', 'content/fiction/*/index.md'], { encoding: 'utf8' });
  const videos = new Map();
  for (const file of paths.split('\0').filter(Boolean)) {
    const { fields } = splitFrontMatter(readFileSync(file, 'utf8'));
    if (fields.sealed) continue;
    for (const asset of fields.videos ?? []) {
      const url = videoSource(asset)?.src;
      if (!url || !Number.isSafeInteger(asset.size) || asset.size < 16 ||
          (videos.has(url) && videos.get(url).size !== asset.size)) throw new Error('Invalid video in ' + file);
      videos.set(url, asset);
    }
  }
  return [...videos.values()];
}

export async function waitForVideos(assets, {
  request, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), attempts = 36,
} = {}) {
  const pending = new Set(assets);
  for (let n = 0; pending.size && n < attempts; n++) {
    if (n) await sleep(5000);
    const batch = [...pending];
    for (let offset = 0; offset < batch.length; offset += 4) {
      await Promise.all(batch.slice(offset, offset + 4).map(async asset => {
        if (await videoLive(asset, request, true)) pending.delete(asset);
      }));
    }
  }
  if (pending.size) throw new Error('Media not ready: ' + [...pending].map(v => v.id.slice(0, 12)).join(', '));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const videos = publicVideos();
  await waitForVideos(videos);
  console.log('Verified videos and posters:', videos.length);
}
