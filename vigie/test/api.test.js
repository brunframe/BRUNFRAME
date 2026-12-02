import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { openDb } from '../src/db.js';
import { createApp, listen } from '../src/server.js';
import { runSource } from '../src/collectors/run.js';
import { _resetHttpState } from '../src/collectors/http.js';

const dir = mkdtempSync(join(tmpdir(), 'vigie-'));
const OUTBOX = join(dir, 'outbox.jsonl');
const ADMIN = 'test-admin-token-1234567890';
const env = { ADMIN_TOKEN: ADMIN, VIGIE_OUTBOX: OUTBOX, WATCHERS: 'off', PUBLIC_BASE_URL: 'https://vigie.example' };
let server, base, app;

const outbox = () => (existsSync(OUTBOX) ? readFileSync(OUTBOX, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
async function call(method, path, body, headers = {}) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}
const admin = (m, p, b) => call(m, p, b, { authorization: `Bearer ${ADMIN}` });

before(async () => {
  app = createApp({ repo: openDb(':memory:'), env });
  server = await listen(app, 0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('données de base : communes officielles, priorités, zones, événements', async () => {
  const { data: meta } = await call('GET', '/api/meta');
  assert.equal(meta.events.find((e) => e.active).slug, 'pokemon-30-ans');
  assert.equal(meta.zones.length, 6);
  const { data: prio } = await call('GET', '/api/communes?priority=1');
  const names = prio.map((c) => c.name);
  for (const n of ['Strasbourg', 'Hœnheim', 'Illkirch-Graffenstaden', 'Sélestat', 'Obernai']) assert.ok(names.includes(n), n);
  assert.ok(prio.every((c) => c.lat != null));
});

test('admin protégé', async () => {
  assert.equal((await call('GET', '/api/admin/overview')).status, 401);
  assert.equal((await admin('GET', '/api/admin/overview')).status, 200);
});

let store, paul;
test('parcours complet : magasin → abonnement → alerte → concordance → vérification → retrait', async () => {
  store = (await admin('POST', '/api/admin/stores', { name: 'Magasin test (fixture)', brand: 'Test', city: 'Illkirch-Graffenstaden', insee: '67218', store_type: 'hypermarche' })).data;
  assert.ok(store.id);

  const r = await call('POST', '/api/subscriptions', { name: 'Paul', cities: ['67482', '67218', '67152', '67267'], online: false });
  assert.equal(r.status, 200);
  paul = r.data;
  assert.equal(paul.subscription.discord_webhook_set, false);
  assert.equal((await call('POST', '/api/subscriptions', { radius_km: 15, center_code: '67482' })).status, 400, 'rayon hors liste');
  assert.equal((await call('POST', '/api/subscriptions', { all_department: true, discord_webhook: 'https://evil.example/hook' })).status, 400);

  // 1. Information d'un média : À SURVEILLER, publiée, envoyée sur #bas-rhin-67 et #illkirch.
  const s1 = (await admin('POST', '/api/admin/signals', {
    store_id: store.id, product_name: 'ETB Pokémon 30 ans', alert_type: 'STOCK_CONFIRME', availability_text: 'Samedi',
    source: { kind: 'press', label: 'Article test', url: 'https://media-a.example/article' },
  })).data;
  assert.equal(s1.reliability, 'A_SURVEILLER');
  assert.equal(s1.alert_type, 'ARRIVAGE', 'stock confirmé refusé sans confirmation');
  assert.equal(s1.event_slug, 'pokemon-30-ans');
  let box = outbox();
  assert.deepEqual(box.map((m) => m.channel), ['🗺️-bas-rhin-67', '📍-illkirch']);
  const msg = box[0].content;
  for (const part of ['🚨 DROP MAGASIN — BAS-RHIN', '🎉 Pokémon 30 ans', '🏪 Magasin test (fixture)', '📍 Illkirch-Graffenstaden (67)',
    'ETB Pokémon 30 ans', 'Samedi', 'Information non confirmée', '🟠 À surveiller', 'https://media-a.example/article', '👉 Voir les informations']) {
    assert.ok(msg.includes(part), `message sans « ${part} »\n${msg}`);
  }
  assert.ok(msg.includes('Heure estimée :\nNon communiquée'), 'aucune heure inventée');

  // 2. Deuxième source indépendante → PROBABLE, mise à jour diffusée.
  const s2 = (await admin('POST', '/api/admin/signals', {
    store_id: store.id, product_name: 'Coffret Dresseur d’Élite Pokémon 30th Anniversary', alert_type: 'ARRIVAGE',
    source: { kind: 'press', label: 'Autre média', url: 'https://media-b.example/post' },
  })).data;
  assert.equal(s2.id, s1.id, 'même signal (concordance)');
  assert.equal(s2.reliability, 'PROBABLE');
  assert.equal(s2.sources.length, 2);
  assert.ok(outbox().at(-1).content.startsWith('🔁 MISE À JOUR'));

  // 3. Fil personnel de Paul.
  const feed = (await call('GET', `/api/subscriptions/${paul.id}/alerts`, null, { 'x-sub-token': paul.token })).data;
  assert.equal(feed.alerts.length, 1);
  assert.equal((await call('GET', `/api/subscriptions/${paul.id}/alerts`, null, { 'x-sub-token': 'faux' })).status, 404);

  // 4. Vérification modérateur → CONFIRMÉ + stock confirmé.
  const v = (await admin('POST', `/api/admin/signals/${s1.id}/verify`, { by: 'modo', alert_type: 'STOCK_CONFIRME' })).data;
  assert.equal(v.reliability, 'CONFIRME');
  assert.equal(v.alert_type, 'STOCK_CONFIRME');
  const st = (await call('GET', `/api/stores/${store.id}?from=67482`)).data;
  assert.equal(st.status, 'confirmed');
  assert.ok(st.distance_km > 0 && st.distance_km < 15);
  assert.equal(st.geo_precision, 'commune');

  // 5. Retrait → message de correction.
  await admin('POST', `/api/admin/signals/${s1.id}/retract`, { reason: 'test' });
  assert.match(outbox().at(-1).content, /INFORMATION RETIRÉE/);
  assert.equal((await call('GET', `/api/signals/${s1.id}`)).status, 404);
});

test('signalement communautaire : RUMEUR, en modération, jamais diffusé', async () => {
  const before = outbox().length;
  const r = (await call('POST', '/api/reports', { store_id: store.id, product_name: 'Display Pokémon 30 ans', alert_type: 'ARRIVAGE', details: 'vu en rayon' })).data;
  assert.equal(r.status, 'pending');
  assert.equal(r.reliability, 'RUMEUR');
  assert.equal(outbox().length, before);
  const pending = (await admin('GET', '/api/admin/overview')).data.pending;
  assert.ok(pending.some((p) => p.id === r.id));
});

test('flux temps réel (SSE) filtré pour l’abonné', async () => {
  const got = new Promise((resolve, reject) => {
    const req = http.get(`${base}/api/stream?sub=${paul.id}&token=${paul.token}`, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; if (buf.includes('event: signal')) { req.destroy(); resolve(buf); } });
    });
    req.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
    setTimeout(() => reject(new Error('timeout SSE')), 4000);
  });
  await new Promise((r) => setTimeout(r, 100));
  await admin('POST', '/api/admin/signals', { store_id: store.id, product_name: 'Bundle Pokémon 30 ans', alert_type: 'SORTIE',
    source: { kind: 'official_verified', label: 'Annonce officielle du magasin (test)', url: 'https://magasin.example/annonce' } });
  const buf = await got;
  assert.match(buf, /Bundle Pokémon 30 ans/);
});

test('surveillance page produit : précommande → SORTIE, puis en stock → STOCK CONFIRMÉ (source officielle)', async () => {
  process.env.HOST_MIN_INTERVAL_MS = '0';
  _resetHttpState();
  const repo = app.repo;
  const shop = repo.saveStore({ name: 'Boutique en ligne test (fixture)', scope: 'online' });
  let page = readFileSync(new URL('./fixtures/product-preorder.html', import.meta.url), 'utf8');
  const fetchImpl = async (u) => {
    const s = String(u);
    if (s.endsWith('/robots.txt')) return new Response('User-agent: *\nDisallow: /panier', { status: 200 });
    return new Response(page, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  const src = repo.saveSource({ kind: 'product', url: 'https://shop.example/p/etb-30', label: 'Boutique test', store_id: shop.id, source_kind: 'official_structured' });
  let r = await runSource(repo.source(src.id), { repo, engine: app.engine, fetchImpl, skipGuards: true });
  assert.equal(r.created[0].alert_type, 'SORTIE');
  assert.equal(r.created[0].reliability, 'CONFIRME');
  assert.equal(r.created[0].price_text, '59.99 EUR');
  page = page.replace('PreOrder', 'InStock');
  r = await runSource(repo.source(src.id), { repo, engine: app.engine, fetchImpl, skipGuards: true });
  assert.equal(r.created[0].alert_type, 'STOCK_CONFIRME');
  assert.equal(outbox().at(-1).channel, '🌐-en-ligne');
  r = await runSource(repo.source(src.id), { repo, engine: app.engine, fetchImpl, skipGuards: true });
  assert.equal(r.created.length, 0, 'pas de doublon sans changement');
});
