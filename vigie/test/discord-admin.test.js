// Webhooks Discord saisis dans l'admin : validation, stockage côté serveur, envoi réel des alertes et du test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNetlifyRuntime } from '../src/netlify.js';
import { memoryBlobStore } from '../src/persist.js';

const ADMIN = 'discord-admin-test-token-123456';
const HOOK = 'https://discord.com/api/webhooks/123456789/abcDEF_ghi-JKL';
const posts = [];
const fetchImpl = async (url, opts = {}) => {
  if (String(url).startsWith(HOOK)) { posts.push(JSON.parse(opts.body)); return new Response('{}', { status: 200 }); }
  return new Response('nope', { status: 404 });
};
const blobs = memoryBlobStore();
const rt = createNetlifyRuntime({ getStore: () => blobs, env: { ADMIN_TOKEN: ADMIN, PUBLIC_BASE_URL: 'https://vigie.example' }, fetchImpl });
const call = async (method, path, body) => {
  const res = await rt.api(new Request(`https://vigie.example${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN}` }, body: body ? JSON.stringify(body) : undefined }), { ip: '9.9.9.9' });
  return { status: res.status, data: await res.json() };
};

test('branchement en une étape : un seul lien reçoit tout (y compris les alertes en ligne)', async () => {
  assert.equal((await call('POST', '/api/admin/discord/connect', { url: 'https://evil.example/x' })).status, 400);
  assert.equal((await call('POST', '/api/admin/discord/connect', { url: 'https://discord.com/api/webhooks/1/mauvais' })).status, 400, 'lien refusé par Discord');
  const before = posts.length;
  assert.equal((await call('POST', '/api/admin/discord/connect', { url: HOOK })).status, 200);
  assert.match(posts.at(-1).content, /VIGIE est branché/);
  assert.equal(posts.length, before + 1);
  const shop = (await call('POST', '/api/admin/stores', { name: 'Boutique en ligne (fixture)', scope: 'online' })).data;
  await call('POST', '/api/admin/signals', { store_id: shop.id, product_name: 'Display Pokémon 30th Celebration', alert_type: 'SORTIE', source: { kind: 'official_verified', label: 'Annonce (fixture)', url: 'https://shop.example/a' } });
  assert.match(posts.at(-1).content, /EN LIGNE[\s\S]*Display Pokémon 30th Celebration/, 'alerte en ligne livrée dans le salon unique');
  const o = (await call('GET', '/api/admin/overview')).data;
  assert.equal(o.channels[0].configured, true);
  assert.ok(o.sourcesSummary);
  await call('POST', '/api/admin/discord', { channel: '🗺️-bas-rhin-67', url: '' });
});

test('webhook invalide refusé, salon inconnu refusé', async () => {
  assert.equal((await call('POST', '/api/admin/discord', { channel: '🗺️-bas-rhin-67', url: 'https://evil.example/x' })).status, 400);
  assert.equal((await call('POST', '/api/admin/discord', { channel: '#nimporte', url: HOOK })).status, 400);
});

test('webhook enregistré, jamais renvoyé, test envoyé, alertes livrées sur Discord', async () => {
  assert.equal((await call('POST', '/api/admin/discord', { channel: '🗺️-bas-rhin-67', url: HOOK })).status, 200);
  const o = (await call('GET', '/api/admin/overview')).data;
  const ch = o.channels.find((c) => c.channel === '🗺️-bas-rhin-67');
  assert.equal(ch.configured, true);
  assert.equal(ch.via, 'admin');
  assert.ok(!JSON.stringify(o).includes('abcDEF'), 'l’adresse secrète ne sort jamais');

  assert.equal((await call('POST', '/api/admin/discord/test', { channel: '🗺️-bas-rhin-67' })).status, 200);
  assert.match(posts.at(-1).content, /VIGIE est connecté/);
  assert.deepEqual(posts.at(-1).allowed_mentions, { parse: [] });

  const store = (await call('POST', '/api/admin/stores', { name: 'Magasin test (fixture)', city: 'Strasbourg', insee: '67482' })).data;
  const s = await call('POST', '/api/admin/signals', { store_id: store.id, product_name: 'ETB Pokémon 30 ans', alert_type: 'ARRIVAGE', source: { kind: 'press', label: 'Test', url: 'https://media.example/a' } });
  assert.equal(s.status, 200);
  assert.match(posts.at(-1).content, /DROP MAGASIN — BAS-RHIN[\s\S]*ETB Pokémon 30 ans/);

  assert.equal((await call('POST', '/api/admin/discord', { channel: '🗺️-bas-rhin-67', url: '' })).status, 200);
  assert.equal((await call('GET', '/api/admin/overview')).data.channels.find((c) => c.channel === '🗺️-bas-rhin-67').configured, false);
});
