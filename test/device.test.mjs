import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDeviceFile, normalizeCode, redeem } from '../src/lib/device.js';

const vector = JSON.parse(readFileSync(new URL('./fixtures/device.json', import.meta.url), 'utf8'));

test('a file sealed by 白 on the Mac opens with its code, typed loosely', async () => {
  assert.equal(normalizeCode(' k7q2-m9xd-4tpa '), 'K7Q2M9XD4TPA');
  const secret = await openDeviceFile(vector.code, vector.file);
  assert.equal(secret.token, vector.token);
  await assert.rejects(() => openDeviceFile('K7Q2-M9XD-4TPB', vector.file));
});

test('redeeming finds the right file, skips others and removes it with the recovered token', async () => {
  const content = (file) => Buffer.from(JSON.stringify(file)).toString('base64');
  const files = { 'broken.json': {content:'eA=='}, 'a.json': { content: content({ ...vector.file, data: vector.file.data.replace('W', 'X') }), sha: 'sa' }, 'b.json': { content: content(vector.file), sha: 'sb' } };
  const deleted = [];
  const fetch = async (url, options = {}) => {
    if (options.method === 'DELETE') { deleted.push({ url, auth: options.headers.Authorization, body: JSON.parse(options.body) }); return { ok: true }; }
    if (url.includes('/contents/devices?')) return { ok: true, json: async () => Object.keys(files).map((name) => ({ name })) };
    const name = url.split('/contents/devices/')[1].split('?')[0];
    return { ok: true, json: async () => files[name] };
  };
  const token = await redeem(vector.code, { repo: 'NingK1ng/NingK1ng.github.io', fetch, now: 1796500000000 });
  assert.equal(token, vector.token);
  assert.equal(deleted.length, 1);
  assert.match(deleted[0].url, /devices\/b\.json$/);
  assert.equal(deleted[0].auth, 'Bearer test-token-1');
  assert.deepEqual(deleted[0].body, { message: 'Device code used', sha: 'sb', branch: 'devices' });
  await assert.rejects(() => redeem(vector.code, { repo: 'x/y', fetch, now: 1796700000000 }), /code/);
});

test('a second redemption cannot claim a device code already consumed elsewhere', async () => {
  const fetch = async (url, options) => {
    if (options.method === 'DELETE') return {ok:false,status:409};
    return {ok:true,json:async()=>url.includes('/devices?') ? [{name:'a.json'}] :
      {content:Buffer.from(JSON.stringify(vector.file)).toString('base64'),sha:'a'}};
  };
  await assert.rejects(redeem(vector.code, {repo:'fixture',fetch,now:1796500000000}));
});
