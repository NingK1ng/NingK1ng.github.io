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
  const listing = await request(`${base}/devices?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
  const items = listing.ok ? await listing.json() : [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item.name?.endsWith('.json')) continue;
    const reply = await request(`${base}/devices/${item.name}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
    if (!reply.ok) continue;
    const meta = await reply.json();
    const file = JSON.parse(new TextDecoder().decode(bytes(meta.content.replace(/\s/g, ''))));
    if (file.expires && file.expires < now) continue;
    let secret;
    try { secret = await openDeviceFile(code, file); } catch { continue; }
    await request(`${base}/devices/${item.name}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${secret.token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Device code used', sha: meta.sha, branch: BRANCH }),
    }).catch(() => {});
    return secret.token;
  }
  throw new Error('code');
}
