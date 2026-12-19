// Unlocking the write page with a device code from 白 on the Mac, so no token is ever typed into a browser.
// 白 encrypts its token with a key derived from a one-time code and leaves it on the repository's
// `devices` branch for ten minutes; the browser that knows the code decrypts it and removes the file.

export const BRANCH = 'devices';
const ITERATIONS = 600000;
const LABEL = 'bai-device-v1';
const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** Crockford base32: case and dashes do not matter, and O, I, L read as 0, 1, 1. */
export const normalizeCode = (input) => input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

/** Decrypts one device file with a code; throws if the code does not fit it. */
export async function openDeviceFile(code, file) {
  const encoder = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', encoder.encode(normalizeCode(code)), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: bytes(file.salt), iterations: ITERATIONS, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(file.iv), additionalData: encoder.encode(LABEL) }, key, bytes(file.data));
  return JSON.parse(new TextDecoder().decode(plain));
}

/**
 * Finds the file the code opens, removes it, and returns the token.
 * Reading the public repository needs no token; removing the file uses the one just recovered.
 */
export async function redeem(code, { repo, api = 'https://api.github.com', fetch: request = globalThis.fetch.bind(globalThis), now = Date.now() }) {
  if (normalizeCode(code).length !== 12) throw new Error('code');
  const base = `${api}/repos/${repo}/contents`;
  const get = url => request(url, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store', signal: AbortSignal.timeout(15000) });
  const listing = await get(`${base}/devices?ref=${BRANCH}`);
  const items = listing.ok ? await listing.json() : [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item.name?.endsWith('.json')) continue;
    const path = base + '/devices/' + encodeURIComponent(item.name);
    const reply = await get(path + '?ref=' + BRANCH);
    if (!reply.ok) continue;
    const meta = await reply.json();
    let secret;
    try {
      const file = JSON.parse(new TextDecoder().decode(bytes(meta.content.replace(/\s/g, ''))));
      if (!Number.isFinite(file.expires) || file.expires <= now) continue;
      secret = await openDeviceFile(code, file);
    } catch { continue; }
    const claimed = await request(path, {
      method: 'DELETE', signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${secret.token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Device code used', sha: meta.sha, branch: BRANCH }),
    });
    if (!claimed.ok) throw new Error('code');
    return secret.token;
  }
  throw new Error('code');
}
