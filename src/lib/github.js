// Commits several files at once through GitHub's Git Data API, so text and images land together.
// Works in the browser (the write page) and in Node (tests).

export const REPO = 'NingK1ng/NingK1ng.github.io';

export class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const utf8 = new TextEncoder();

export function toBase64(content) {
  const bytes = typeof content === 'string' ? utf8.encode(content) : content;
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function base64Bytes(text) {
  return Uint8Array.from(atob(text.replace(/\s/g, '')), (c) => c.charCodeAt(0));
}

function rateDelay(response) {
  if (![403, 429].includes(response.status)) return;
  const retry = response.headers?.get('retry-after');
  if (retry && /^\d+$/.test(retry)) return Math.max(1000, Number(retry) * 1000);
  if (response.headers?.get('x-ratelimit-remaining') === '0') {
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    return reset ? Math.max(1000, reset * 1000 - Date.now() + 1000) : 60000;
  }
  if (response.status === 429) return 60000;
}

export function createRepo({ token, repo = REPO, branch = 'main', api = 'https://api.github.com',
  fetch: request = globalThis.fetch.bind(globalThis), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  async function attempt(method, path, body) {
    const response = await request(`${api}/repos/${repo}${path ? '/' + path : ''}`, {
      method,
      signal: AbortSignal.timeout(method === 'POST' && path === 'git/blobs' ? 120000 : 25000),
      ...(method === 'GET' && { cache: 'no-store' }),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (method === 'GET' && response.status === 404) return null;
    if (!response.ok) {
      const error = new GitHubError(response.status, `${method} ${path} ${response.status}`);
      const delay = rateDelay(response);
      if (delay) Object.assign(error, { code: 'GITHUB_RATE_LIMIT', retryAfter: delay });
      throw error;
    }
    return response.status === 204 ? null : response.json();
  }

  async function call(method, path, body) {
    // An identical Git blob has the same object ID. Other writes, especially
    // dispatches and ref updates, cannot be replayed after a lost response.
    const repeatable = method === 'GET' || (method === 'POST' && path === 'git/blobs');
    for (let n = 0; ; n++) {
      try {
        return await attempt(method, path, body);
      } catch (error) {
        if (!repeatable || n >= 2) throw error;
        if (error.code === 'GITHUB_RATE_LIMIT') {
          if (n || error.retryAfter > 65000) throw error;
          await sleep(error.retryAfter);
          continue;
        }
        if (!(error instanceof TypeError || error.name === 'TimeoutError' ||
            [408, 500, 502, 503, 504].includes(error.status))) throw error;
        await sleep(n ? 1400 : 350);
      }
    }
  }

  async function head() {
    const ref = await call('GET', `git/ref/heads/${branch}`);
    if (!ref) throw new GitHubError(404, `branch ${branch} not found`);
    const commit = await call('GET', `git/commits/${ref.object.sha}`);
    return { commit: ref.object.sha, tree: commit.tree.sha };
  }

  /** Names in a folder at a commit; none when the folder does not exist. */
  async function list(folder, ref) {
    const items = await call('GET', `contents/${folder}?ref=${ref}`);
    return Array.isArray(items) ? items.map((item) => item.name) : [];
  }

  /** A text file at a commit, or null. */
  async function read(path, ref) {
    let item = await call('GET', `contents/${path}?ref=${ref}`);
    if (!item) return null;
    if (item.encoding === 'none' && item.sha) item = await call('GET', `git/blobs/${item.sha}`);
    if (typeof item?.content !== 'string') throw new GitHubError(422, 'Unreadable file');
    return new TextDecoder().decode(base64Bytes(item.content));
  }

  /**
   * One commit on top of the branch. `prepare(head)` returns the changes, each { path, content } or { path, remove: true };
   * if someone else moved the branch meanwhile, it is called again on the new head.
   */
  async function commit(message, prepare, attempts = 4, beforeAdvance) {
    for (let attempt = 1; ; attempt++) {
      const base = await head();
      const changes = await prepare(base);
      if (!changes.length) return base.commit;
      const entries = [];
      for (const change of changes) {
        if (change.remove) { entries.push({ path: change.path, mode: '100644', type: 'blob', sha: null }); continue; }
        const blob = await call('POST', 'git/blobs', { content: toBase64(change.content), encoding: 'base64' });
        entries.push({ path: change.path, mode: '100644', type: 'blob', sha: blob.sha });
      }
      const tree = await call('POST', 'git/trees', { base_tree: base.tree, tree: entries });
      const made = await call('POST', 'git/commits', { message, tree: tree.sha, parents: [base.commit] });
      await beforeAdvance?.();
      try {
        await call('PATCH', `git/refs/heads/${branch}`, { sha: made.sha });
        return made.sha;
      } catch (error) {
        const conflict = [409, 422].includes(error.status);
        if (conflict || !error.status || error.status >= 500) {
          // A lost PATCH response may mean the ref already advanced. Verify
          // before reporting failure, without blindly resending a write.
          const current = await head().catch(() => null);
          if (!current) throw error;
          if (current.commit === made.sha) return made.sha;
          if (conflict && attempt < attempts && current.commit !== base.commit) continue;
        }
        throw error;
      }
    }
  }

  return { call, head, list, read, commit };
}

/** The first free folder for a day: 2026-12-06, then 2026-12-06-2, -3 ... */
export function freeFolder(names, day) {
  const taken = new Set(names);
  if (!taken.has(day)) return day;
  for (let n = 2; ; n++) if (!taken.has(`${day}-${n}`)) return `${day}-${n}`;
}

/** Front matter with JSON values, which YAML reads as they are; empty values are left out. */
export function withFrontMatter(fields, body) {
  const lines = Object.entries(fields)
    .filter(([, value]) => value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && value.length === 0))
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return (lines.length ? `---\n${lines.join('\n')}\n---\n\n` : '') + body;
}

/** The reverse, for files this site wrote: { fields, body }. */
export function splitFrontMatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { fields: {}, body: text };
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at < 1) continue;
    const raw = line.slice(at + 1).trim();
    try { fields[line.slice(0, at).trim()] = JSON.parse(raw); } catch { fields[line.slice(0, at).trim()] = raw.replace(/^['"]|['"]$/g, ''); }
  }
  return { fields, body: text.slice(match[0].length).replace(/^\r?\n/, '') };
}
