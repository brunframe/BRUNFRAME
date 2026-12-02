// Hébergement Netlify : API via fonction, base SQLite persistée dans Blobs (simulé en mémoire), veille, import OSM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNetlifyRuntime, internalKey } from '../src/netlify.js';
import { memoryBlobStore } from '../src/persist.js';

const ADMIN = 'netlify-test-admin-token-123456';
const blobs = memoryBlobStore();
const calls = [];
const overpass = {
  osm3s: { timestamp_osm_base: '2026-12-01T00:00:00Z' },
  elements: [
    { type: 'node', id: 1, lat: 48.53, lon: 7.71, tags: { shop: 'supermarket', brand: 'Auchan', name: 'Auchan Test (fixture)', 'addr:city': 'Illkirch-Graffenstaden', 'addr:postcode': '67400' } },
    { type: 'way', id: 2, center: { lat: 48.58, lon: 7.75 }, tags: { shop: 'games', name: 'Boutique TCG (fixture)', 'addr:city': 'Strasbourg', 'addr:postcode': '67000', opening_hours: 'Tu-Sa 10:00-19:00' } },
    { type: 'node', id: 3, lat: 48.58, lon: 7.75, tags: { shop: 'convenience', brand: 'Carrefour City', name: 'Carrefour City' } },
  ],
};
const fetchImpl = async (url, opts = {}) => {
  calls.push(String(url));
  if (String(url).includes('/internal/import-stores')) return new Response(null, { status: opts.headers?.['x-vigie-key'] === internalKey({ ADMIN_TOKEN: ADMIN }) ? 202 : 403 });
  if (String(url).includes('interpreter')) return Response.json(overpass);
  return new Response('not found', { status: 404 });
};
const runtime = () => createNetlifyRuntime({ getStore: () => blobs, env: { ADMIN_TOKEN: ADMIN, PUBLIC_BASE_URL: 'https://vigie.example' }, fetchImpl });
const req = (method, path, body, headers = {}) => new Request(`https://vigie.example${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
const json = async (res) => ({ status: res.status, data: await res.json() });

test('API servie par la fonction, données de base créées au premier appel', async () => {
  const a = runtime();
  const { status, data } = await json(await a.api(req('GET', '/api/meta'), { ip: '1.2.3.4' }));
  assert.equal(status, 200);
  assert.equal(data.communesWithCoords, 514);
  assert.equal((await a.api(req('GET', '/healthz'))).status, 200);
});

test('écriture persistée et relue par une autre instance', async () => {
  const a = runtime(); const b = runtime();
  const created = await json(await a.api(req('POST', '/api/subscriptions', { name: 'Paul', cities: ['67482', '67218'] }), { ip: '1.1.1.1' }));
  assert.equal(created.status, 200);
  const read = await json(await b.api(req('GET', `/api/subscriptions/${created.data.id}`, null, { 'x-sub-token': created.data.token })));
  assert.equal(read.status, 200);
  assert.deepEqual(read.data.cities, ['67482', '67218']);
});

test('écritures concurrentes : aucune perte (rejeu sur conflit)', async () => {
  const a = runtime(); const b = runtime();
  await a.api(req('GET', '/api/meta')); await b.api(req('GET', '/api/meta')); // deux instances chaudes sur la même version
  const [r1, r2] = await Promise.all([
    a.api(req('POST', '/api/subscriptions', { name: 'A', all_department: true }), { ip: '2.2.2.2' }),
    b.api(req('POST', '/api/subscriptions', { name: 'B', all_department: true }), { ip: '3.3.3.3' }),
  ].map((p) => p.then(json)));
  const c = runtime();
  for (const r of [r1, r2]) assert.equal((await c.api(req('GET', `/api/subscriptions/${r.data.id}`, null, { 'x-sub-token': r.data.token }))).status, 200);
});

test('erreur client : pas de réécriture de la base', async () => {
  const before = (await blobs.getMetadata('vigie.sqlite')).etag;
  const r = await runtime().api(req('POST', '/api/subscriptions', {}), { ip: '4.4.4.4' });
  assert.equal(r.status, 400);
  assert.equal((await blobs.getMetadata('vigie.sqlite')).etag, before);
});

test('veille planifiée : base magasins vide → import OSM déclenché (une fois)', async () => {
  calls.length = 0;
  await runtime().watch({ baseUrl: 'https://vigie.example' });
  assert.ok(calls.some((u) => u.endsWith('/internal/import-stores')));
  calls.length = 0;
  await runtime().watch({ baseUrl: 'https://vigie.example' });
  assert.ok(!calls.some((u) => u.endsWith('/internal/import-stores')), 'pas de second déclenchement avant 6 h');
});

test('import OSM : classement des enseignes, exclusion des formats de proximité, persistance', async () => {
  const res = await runtime().importStores();
  assert.equal(res.found, 2);
  assert.equal(res.added, 2);
  const stores = (await json(await runtime().api(req('GET', '/api/stores?from=67482')))).data;
  const tcg = stores.find((s) => s.name === 'Boutique TCG (fixture) Strasbourg'); // ville ajoutée au nom
  assert.equal(tcg.store_type, 'tcg');
  assert.equal(tcg.insee, '67482');
  assert.equal(tcg.opening_hours, 'Tu-Sa 10:00-19:00');
  assert.ok(!stores.some((s) => /Carrefour City/.test(s.name)));
  const again = await runtime().importStores();
  assert.equal(again.added, 0, 'réimport sans doublon');
});

test('veille : une source lente ne fait jamais dépasser le budget du passage', async () => {
  const slow = async (url, opts = {}) => {
    if (String(url).endsWith('/robots.txt')) return new Response('', { status: 404 });
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve(new Response('<p>Pokémon 30 ans : arrivage samedi</p>')), 60_000);
      opts.signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); });
    });
  };
  const rt2 = createNetlifyRuntime({ getStore: () => blobs, env: { ADMIN_TOKEN: ADMIN, PUBLIC_BASE_URL: 'https://vigie.example' }, fetchImpl: slow, skipGuards: true });
  await rt2.db.write(({ repo }) => repo.saveSource({ kind: 'page', url: 'https://lent.example/', source_kind: 'press', scope: 'online', interval_min: 5 }));
  const t0 = Date.now();
  await rt2.watch({ budgetMs: 6000 });
  assert.ok(Date.now() - t0 < 8000, `passage terminé en ${Date.now() - t0} ms`);
});

test('déclenchement admin de l’import via la fonction de fond', async () => {
  const r = await json(await runtime().api(req('POST', '/api/admin/import-stores', {}, { authorization: `Bearer ${ADMIN}` })));
  assert.equal(r.status, 200);
  assert.equal(r.data.started, true);
});
