// Serveur HTTP VIGIE : API publique, espace admin, flux temps réel (SSE), fichiers statiques.
import { createServer as createHttpServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize as normPath } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { openDb } from './db.js';
import { createEngine, httpError } from './alerts.js';
import { matchSubscription, subscriptionCenter } from './matcher.js';
import { storeStatus, ALERT_TYPES, RELIABILITY, STORE_STATUS, RADII_KM, SOURCE_KINDS, RELIABILITY_ORDER } from './model.js';
import { haversineKm, storePoint, roundKm } from './geo.js';
import { matchEvent, classifyProduct, inferAlertType, CATEGORY_LABELS, slugify } from './text.js';
import { isDiscordWebhook, channelEnvName, deliverToChannel } from './notify/discord.js';
import { runDue, runSource, SOURCE_TYPES } from './collectors/run.js';
import { fetchStoresFromOSM } from './osm.js';
import { politeFetch } from './collectors/http.js';
import { inspectHtml } from './collectors/parse.js';

import { ROOT, readJson } from './paths.js';

const PUBLIC = join(ROOT, 'public');
const LEAFLET = join(ROOT, 'node_modules', 'leaflet', 'dist');
const zonesCfg = readJson('config/zones.json');
const brand = { name: 'VIGIE', tagline: 'Alertes Pokémon TCG · en ligne & Bas-Rhin (67)' };

const LIB = new Set(['model.js', 'geo.js', 'matcher.js']); // modules purs partagés avec le navigateur
const MIME = { '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org https://*.tile.openstreetmap.org; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');

export function createApp({ repo = openDb(), env = process.env, fetchImpl, hooks = {} } = {}) {
  const engine = createEngine({ repo, env, fetchImpl });
  const hits = new Map();
  const statusWindow = Number(env.STATUS_WINDOW_DAYS || 7);

  function rateLimit(req, key, max, perMs) {
    const ip = clientIp(req);
    const k = `${key}:${ip}`;
    const arr = (hits.get(k) || []).filter((t) => Date.now() - t < perMs);
    if (arr.length >= max) throw httpError(429, 'Trop de requêtes, réessayez plus tard.');
    arr.push(Date.now()); hits.set(k, arr);
  }
  function clientIp(req) {
    return (env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';
  }
  function requireAdmin(req) {
    const token = env.ADMIN_TOKEN;
    if (!token || token.length < 16) throw httpError(503, 'Espace admin désactivé : définir ADMIN_TOKEN (≥ 16 caractères) dans .env.');
    const got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const a = Buffer.from(sha(got)); const b = Buffer.from(sha(token));
    if (!timingSafeEqual(a, b)) throw httpError(401, 'Jeton admin invalide.');
  }
  function requireSub(req, id, url) {
    const sub = repo.subscription(id);
    const token = req.headers['x-sub-token'] || url.searchParams.get('token');
    if (!sub || !sub.active || !token || sha(token) !== sub.token_hash) throw httpError(404, 'Abonnement introuvable.');
    return sub;
  }

  // ---------- Sérialisation ----------
  function fromPoint(url) {
    const from = url.searchParams.get('from');
    if (!from) return null;
    const m = from.match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
    if (m) return { lat: Number(m[1]), lon: Number(m[2]) };
    const c = repo.communesByCode().get(from);
    return c?.lat != null ? { lat: c.lat, lon: c.lon } : null;
  }
  function publicStore(s, { latest, from, communes }) {
    const pt = storePoint(s, communes);
    return {
      id: s.id, name: s.name, brand: s.brand, store_type: s.store_type, address: s.address, postcode: s.postcode, city: s.city, insee: s.insee,
      lat: pt?.lat ?? null, lon: pt?.lon ?? null, geo_precision: pt?.precision ?? null, phone: s.phone, opening_hours: s.opening_hours, url: s.url,
      products: s.products, scope: s.scope, source: s.source, source_ref: s.source_ref, source_date: s.source_date, demo: s.demo,
      status: storeStatus(latest, { windowDays: statusWindow }),
      latest: latest ? { id: latest.id, alert_type: latest.alert_type, reliability: latest.reliability, product_name: latest.product_name, detected_at: latest.detected_at } : null,
      distance_km: from && pt ? roundKm(haversineKm(from, pt)) : null,
    };
  }
  function publicSignal(s, storesById) {
    const st = s.store_id ? storesById.get(s.store_id) : null;
    return { ...s, dedupe_key: undefined, source_id: undefined, store: st ? { id: st.id, name: st.name, city: st.city, insee: st.insee, brand: st.brand } : null };
  }
  function publicSub(sub) {
    const { token_hash, discord_webhook, ...rest } = sub;
    return { ...rest, discord_webhook_set: !!discord_webhook };
  }
  function subFromBody(b, existing = {}) {
    const radius = b.radius_km == null || b.radius_km === '' ? null : Number(b.radius_km);
    if (radius != null && !RADII_KM.includes(radius)) throw httpError(400, `Rayon autorisé : ${RADII_KM.join(', ')} km.`);
    if (radius != null && !b.center_code && (b.center_lat == null || b.center_lon == null)) throw httpError(400, 'Un rayon nécessite un point de départ (commune ou position).');
    if (b.discord_webhook && !isDiscordWebhook(b.discord_webhook)) throw httpError(400, 'Webhook Discord invalide (https://discord.com/api/webhooks/…).');
    const communes = repo.communesByCode();
    const cities = [...new Set((b.cities || []).map(String))].filter((c) => communes.has(c)).slice(0, 200);
    if (!b.all_department && !cities.length && radius == null && !b.online) throw httpError(400, 'Choisir au moins une zone : villes, rayon, tout le Bas-Rhin ou en ligne.');
    const events = repo.events().map((e) => e.slug);
    return {
      ...existing, name: String(b.name || existing.name || '').slice(0, 60) || null, all_department: !!b.all_department, cities,
      radius_km: radius, center_code: b.center_code || null, center_lat: b.center_lat ?? null, center_lon: b.center_lon ?? null,
      events: (b.events || []).filter((e) => events.includes(e)), types: (b.types || []).filter((t) => ALERT_TYPES[t] && !ALERT_TYPES[t].silent),
      min_reliability: RELIABILITY[b.min_reliability] ? b.min_reliability : 'A_SURVEILLER', online: !!b.online,
      discord_webhook: b.discord_webhook === undefined ? existing.discord_webhook : (b.discord_webhook || null),
    };
  }

  // ---------- Routes ----------
  const routes = [];
  const on = (method, pattern, handler) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), handler });

  on('GET', '/healthz', () => ({ ok: true }));
  on('GET', '/api/meta', () => ({
    brand, department: zonesCfg.department, onlineChannel: zonesCfg.onlineChannel,
    events: repo.events().map(({ slug, name, label, emoji, active, aliases }) => ({ slug, name, label, emoji, active, aliases })),
    alertTypes: ALERT_TYPES, reliability: RELIABILITY, reliabilityOrder: RELIABILITY_ORDER, storeStatus: STORE_STATUS, radii: RADII_KM,
    zones: repo.zones(), categories: CATEGORY_LABELS, sourceKinds: SOURCE_KINDS, sourceTypes: SOURCE_TYPES, statusWindowDays: statusWindow,
    communesWithCoords: repo.communes().filter((c) => c.lat != null).length,
  }));
  on('GET', '/api/communes', ({ url }) => repo.communes({ q: url.searchParams.get('q'), priority: url.searchParams.get('priority') === '1' })
    .slice(0, Number(url.searchParams.get('limit') || 600)));

  on('GET', '/api/stores', ({ url }) => {
    const latest = repo.latestSignalByStore({ event: url.searchParams.get('event') || null });
    const communes = repo.communesByCode(); const from = fromPoint(url);
    let list = repo.stores({ scope: url.searchParams.get('scope') || 'physical' }).map((s) => publicStore(s, { latest: latest.get(s.id), from, communes }));
    const radius = Number(url.searchParams.get('radius'));
    if (from && radius) list = list.filter((s) => s.distance_km != null && s.distance_km <= radius);
    if (from) list.sort((a, b) => (a.distance_km ?? 1e9) - (b.distance_km ?? 1e9));
    return list;
  });
  on('GET', '/api/stores/:id', ({ params, url }) => {
    const s = repo.store(Number(params.id));
    if (!s) throw httpError(404, 'Magasin introuvable.');
    const signals = repo.signals({ storeId: s.id, limit: 60 });
    const latest = signals.find((x) => !url.searchParams.get('event') || x.event_slug === url.searchParams.get('event'));
    const communes = repo.communesByCode();
    const sources = new Map();
    for (const sig of signals) for (const src of sig.sources) if (src.url || src.label) sources.set(src.url || src.label, src);
    const watched = repo.sources().filter((x) => x.store_id === s.id).map(({ id, kind, label, url: u, source_kind, last_checked, last_status }) => ({ id, kind, label, url: u, source_kind, last_checked, last_status }));
    return { ...publicStore(s, { latest, from: fromPoint(url), communes }), signals, sources: [...sources.values()], watched };
  });

  on('GET', '/api/signals', ({ url }) => {
    const storesById = new Map(repo.stores({ includeInactive: true }).map((s) => [s.id, s]));
    return repo.signals({ scope: url.searchParams.get('scope') || null, event: url.searchParams.get('event') || null, limit: Math.min(200, Number(url.searchParams.get('limit') || 50)), includeSilent: false })
      .map((s) => publicSignal(s, storesById));
  });
  on('GET', '/api/signals/:id', ({ params }) => {
    const s = repo.signal(Number(params.id));
    if (!s || s.status !== 'published') throw httpError(404, 'Signal introuvable.');
    return publicSignal(s, new Map(repo.stores({ includeInactive: true }).map((x) => [x.id, x])));
  });

  // Signalement communautaire : toujours RUMEUR, en file de modération.
  on('POST', '/api/reports', async ({ req, body }) => {
    rateLimit(req, 'report', 5, 3600e3);
    if (body.website) return { ok: true }; // pot de miel anti-spam
    const store = repo.store(Number(body.store_id));
    if (!store) throw httpError(400, 'Magasin requis.');
    if (body.url && !/^https?:\/\//.test(body.url)) throw httpError(400, 'Lien invalide.');
    const s = await engine.recordSignal({
      store_id: store.id, product_name: String(body.product_name || '').slice(0, 160), alert_type: body.alert_type,
      availability_text: body.availability_text?.slice(0, 120), time_text: body.time_text?.slice(0, 60), notes: body.details?.slice(0, 500),
      status: 'pending',
      source: { kind: 'community', label: 'Signalement communautaire', url: body.url || null, author: sha(clientIp(req)).slice(0, 12) },
    });
    return { ok: true, id: s.id, status: s.status, reliability: s.reliability };
  });

  // Abonnements (sans compte : identifiant + jeton secret conservé côté navigateur).
  on('POST', '/api/subscriptions', ({ req, body }) => {
    rateLimit(req, 'sub', 20, 3600e3);
    const token = randomBytes(24).toString('base64url');
    const sub = repo.saveSubscription({ ...subFromBody(body), id: randomBytes(9).toString('base64url'), token_hash: sha(token) });
    return { id: sub.id, token, subscription: publicSub(sub) };
  });
  on('GET', '/api/subscriptions/:id', ({ req, params, url }) => publicSub(requireSub(req, params.id, url)));
  on('PUT', '/api/subscriptions/:id', ({ req, params, url, body }) => {
    const sub = requireSub(req, params.id, url);
    return publicSub(repo.saveSubscription(subFromBody(body, sub)));
  });
  on('DELETE', '/api/subscriptions/:id', ({ req, params, url }) => { requireSub(req, params.id, url); repo.deleteSubscription(params.id); return { ok: true }; });
  on('GET', '/api/subscriptions/:id/alerts', ({ req, params, url }) => {
    const sub = requireSub(req, params.id, url);
    const communes = repo.communesByCode();
    const storesById = new Map(repo.stores({ includeInactive: true }).map((s) => [s.id, s]));
    const out = [];
    for (const s of repo.signals({ limit: 400, includeSilent: false })) {
      const m = matchSubscription(sub, s, storesById.get(s.store_id), communes);
      if (m.ok) out.push({ ...publicSignal(s, storesById), distance_km: m.distanceKm != null ? roundKm(m.distanceKm) : null });
      if (out.length >= 100) break;
    }
    return { center: subscriptionCenter(sub, communes), alerts: out };
  });

  // ---------- Admin ----------
  on('GET', '/api/admin/overview', ({ req }) => {
    requireAdmin(req);
    const channels = [zonesCfg.department.channel, zonesCfg.onlineChannel, ...repo.zones().map((z) => z.channel)];
    return {
      counts: { stores: repo.stores({ includeInactive: true }).length, communes: repo.communes().length, communesWithCoords: repo.communes().filter((c) => c.lat != null).length,
        signals: repo.signals({ status: null, limit: 100000 }).length, subscriptions: repo.subscriptions().length },
      pending: repo.signals({ status: 'pending', limit: 100 }),
      channels: channels.map((c) => { const fromEnv = !!env[channelEnvName(c)]; const fromAdmin = !!repo.getSetting('discord_webhooks', {})[c];
        return { channel: c, env: channelEnvName(c), configured: fromEnv || fromAdmin, via: fromEnv ? 'variable Netlify' : fromAdmin ? 'admin' : null }; }),
      thresholds: { autoPublish: env.AUTO_PUBLISH_MIN_RELIABILITY || 'A_SURVEILLER', channel: env.CHANNEL_MIN_RELIABILITY || 'A_SURVEILLER' },
      watchers: env.WATCHERS !== 'off' || !!hooks.triggerImport,
      osmImport: repo.getSetting('osm_import'), lastWatch: repo.getSetting('last_watch'),
      sourcesSummary: (() => { const all = repo.sources(); const active = all.filter((s) => s.active); return { total: all.length, active: active.length, ok: active.filter((s) => /^ok/.test(s.last_status || '')).length }; })(),
      realStores: repo.stores({ includeInactive: true }).filter((s) => !s.demo && s.source_ref?.startsWith('osm:')).length,
    };
  });
  on('GET', '/api/admin/signals', ({ req, url }) => { requireAdmin(req); return repo.signals({ status: url.searchParams.get('status') || null, limit: 200 }); });
  on('POST', '/api/admin/signals', async ({ req, body }) => {
    requireAdmin(req);
    if (!body.source?.url && !body.source?.label) throw httpError(400, 'Indiquer la source (lien ou description).');
    return engine.recordSignal({ ...body, verified_by: body.verify ? (body.verified_by || 'admin') : undefined });
  });
  on('POST', '/api/admin/signals/:id/sources', async ({ req, params, body }) => {
    requireAdmin(req);
    if (!SOURCE_KINDS[body.kind]) throw httpError(400, 'Type de source invalide.');
    repo.addSignalSource(Number(params.id), body);
    return engine.reassess(Number(params.id));
  });
  on('POST', '/api/admin/signals/:id/verify', ({ req, params, body }) => { requireAdmin(req); return engine.verifySignal(Number(params.id), body); });
  on('POST', '/api/admin/signals/:id/publish', async ({ req, params }) => {
    requireAdmin(req);
    const s = repo.updateSignal(Number(params.id), { status: 'published' });
    await engine.publish(s); return repo.signal(s.id);
  });
  on('POST', '/api/admin/signals/:id/retract', ({ req, params, body }) => { requireAdmin(req); return engine.retractSignal(Number(params.id), body); });

  // Import des magasins OpenStreetMap (fonction de fond sur Netlify, en direct en local).
  on('POST', '/api/admin/import-stores', async ({ req }) => {
    requireAdmin(req);
    if (hooks.triggerImport) {
      const r = await hooks.triggerImport(env.PUBLIC_BASE_URL);
      if (!r.ok) throw httpError(502, `Déclenchement refusé (HTTP ${r.status}).`);
      return { started: true, message: 'Import lancé en arrière-plan (1 à 3 minutes). Rechargez ensuite.' };
    }
    const communes = repo.communes().map((c) => ({ ...c, nom: c.name, codesPostaux: c.postcodes }));
    const { stores, endpoint, examined } = await fetchStoresFromOSM({ communes, fetchImpl });
    const added = repo.importStores(stores);
    const res = { at: new Date().toISOString(), ok: true, endpoint, examined, found: stores.length, added };
    repo.setSetting('osm_import', res);
    return res;
  });
  // Discord : webhook d'un salon saisi dans l'admin (jamais renvoyé au navigateur), test d'envoi réel.
  const knownChannels = () => [zonesCfg.department.channel, zonesCfg.onlineChannel, ...repo.zones().map((z) => z.channel)];
  on('POST', '/api/admin/discord', ({ req, body }) => {
    requireAdmin(req);
    if (!knownChannels().includes(body.channel)) throw httpError(400, 'Salon inconnu.');
    const url = String(body.url || '').trim();
    if (url && !isDiscordWebhook(url)) throw httpError(400, 'Adresse invalide : copiez l’URL du webhook Discord (https://discord.com/api/webhooks/…).');
    const hooks = repo.getSetting('discord_webhooks', {});
    if (url) hooks[body.channel] = url; else delete hooks[body.channel];
    repo.setSetting('discord_webhooks', hooks);
    return { ok: true, channel: body.channel, configured: !!url };
  });
  // Branchement en une étape : un seul lien, testé avant d'être enregistré. Toutes les alertes arrivent dans ce salon.
  on('POST', '/api/admin/discord/connect', async ({ req, body }) => {
    requireAdmin(req);
    const url = String(body.url || '').trim();
    if (!isDiscordWebhook(url)) throw httpError(400, 'Ce n’est pas le bon lien. Il doit commencer par https://discord.com/api/webhooks/');
    const main = zonesCfg.department.channel;
    const r = await deliverToChannel(main, '✅ VIGIE est branché ! Les alertes Pokémon arriveront ici.', { env: { [channelEnvName(main)]: url }, fetchImpl });
    if (!r.ok) throw httpError(400, 'Discord refuse ce lien. Recopie-le depuis Discord avec « Copier l’URL du webhook ».');
    const hooks = repo.getSetting('discord_webhooks', {});
    hooks[main] = url;
    repo.setSetting('discord_webhooks', hooks);
    return { ok: true };
  });
  on('POST', '/api/admin/discord/test', async ({ req, body }) => {
    requireAdmin(req);
    if (!knownChannels().includes(body.channel)) throw httpError(400, 'Salon inconnu.');
    const all = engine.channelEnv();
    if (!all[channelEnvName(body.channel)]) throw httpError(400, 'Aucun webhook pour ce salon.');
    const r = await deliverToChannel(body.channel, `✅ VIGIE est connecté à ${body.channel}.\nLes alertes Pokémon arriveront ici (source, date et fiabilité indiquées).`, { env: all, fetchImpl });
    if (!r.ok) throw httpError(502, `Discord a refusé l’envoi (${r.error}).`);
    return { ok: true };
  });
  on('GET', '/api/admin/stores', ({ req }) => { requireAdmin(req); return repo.stores({ includeInactive: true, scope: null }); });
  on('POST', '/api/admin/stores', ({ req, body }) => { requireAdmin(req); if (!body.name) throw httpError(400, 'Nom requis.'); return repo.saveStore({ ...body, id: undefined }); });
  on('PUT', '/api/admin/stores/:id', ({ req, params, body }) => {
    requireAdmin(req);
    const cur = repo.store(Number(params.id)); if (!cur) throw httpError(404, 'Magasin introuvable.');
    return repo.saveStore({ ...cur, ...body, id: cur.id });
  });
  on('PUT', '/api/admin/communes/:code', ({ req, params, body }) => { requireAdmin(req); return repo.updateCommune(params.code, body); });
  on('POST', '/api/admin/zones', ({ req, body }) => {
    requireAdmin(req);
    if (!body.name || !body.channel) throw httpError(400, 'Nom et salon requis.');
    repo.upsertZone({ ...body, slug: body.slug || slugify(body.name) }); return repo.zones();
  });
  on('GET', '/api/admin/events', ({ req }) => { requireAdmin(req); return repo.events(); });
  on('POST', '/api/admin/events', ({ req, body }) => {
    requireAdmin(req);
    if (!body.name) throw httpError(400, 'Nom requis.');
    for (const p of [...(body.patterns || []), ...(body.requireAll || [])]) { try { new RegExp(p); } catch { throw httpError(400, `Motif invalide : ${p}`); } }
    return repo.upsertEvent({ ...body, slug: body.slug || slugify(body.name) });
  });
  on('POST', '/api/admin/events/test', ({ req, body }) => {
    requireAdmin(req);
    const ev = matchEvent(body.text, repo.events(), { includeInactive: true });
    return { event: ev ? { slug: ev.slug, name: ev.name, active: ev.active } : null, ...classifyProduct(body.text), alert_type: inferAlertType(body.text) };
  });
  on('GET', '/api/admin/sources', ({ req }) => { requireAdmin(req); return repo.sources(); });
  on('POST', '/api/admin/sources', ({ req, body }) => {
    requireAdmin(req);
    if (!SOURCE_TYPES[body.kind]) throw httpError(400, 'Type de surveillance invalide.');
    if (!SOURCE_KINDS[body.source_kind]) throw httpError(400, 'Nature de source invalide.');
    if (!/^https?:\/\//.test(body.url || '')) throw httpError(400, 'URL invalide.');
    return repo.saveSource({ ...body, id: body.id || undefined });
  });
  on('POST', '/api/admin/inspect', async ({ req, body }) => {
    requireAdmin(req);
    if (!/^https?:\/\//.test(body.url || '')) throw httpError(400, 'URL invalide.');
    try { const page = await politeFetch(body.url, { fetchImpl }); return { status: page.status, url: page.url, ...inspectHtml(page.body) }; }
    catch (e) { return { error: e.message }; }
  });
  on('POST', '/api/admin/sources/:id/inspect', async ({ req, params }) => {
    requireAdmin(req);
    const s = repo.source(params.id); if (!s) throw httpError(404, 'Source introuvable.');
    try { const page = await politeFetch(s.url, { fetchImpl }); return { status: page.status, url: page.url, ...inspectHtml(page.body) }; }
    catch (e) { return { error: e.message }; }
  });
  on('POST', '/api/admin/sources/:id/run', async ({ req, params }) => {
    requireAdmin(req);
    const s = repo.source(params.id); if (!s) throw httpError(404, 'Source introuvable.');
    const r = await runSource(s, { repo, engine, fetchImpl });
    return { ...r, source: repo.source(s.id) };
  });

  // ---------- SSE ----------
  function stream(req, res, url) {
    const subId = url.searchParams.get('sub');
    const sub = subId ? requireSub(req, subId, url) : null;
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', ...SECURITY_HEADERS });
    res.write('retry: 5000\n\n');
    const send = (type) => (signal) => {
      if (signal.status !== 'published' && type !== 'retracted') return;
      if (sub) {
        const fresh = repo.subscription(sub.id);
        const m = fresh && matchSubscription(fresh, signal, signal.store_id ? repo.store(signal.store_id) : null, repo.communesByCode());
        if (type === 'signal' && !m?.ok) return;
      }
      const storesById = new Map(signal.store_id ? [[signal.store_id, repo.store(signal.store_id)]] : []);
      res.write(`event: ${type}\ndata: ${JSON.stringify(publicSignal(signal, storesById))}\n\n`);
    };
    const onSignal = send('signal'); const onRetract = send('retracted');
    engine.bus.on('signal', onSignal); engine.bus.on('retracted', onRetract);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { clearInterval(ping); engine.bus.off('signal', onSignal); engine.bus.off('retracted', onRetract); });
  }

  // ---------- Statique ----------
  async function serveStatic(res, pathname) {
    let base = PUBLIC; let p = pathname;
    if (p.startsWith('/vendor/leaflet/')) { base = LEAFLET; p = p.slice('/vendor/leaflet'.length); }
    else if (p.startsWith('/lib/') && LIB.has(p.slice(5))) { base = join(ROOT, 'src'); p = p.slice(4); }
    if (p === '/') p = '/index.html';
    if (p === '/admin') p = '/admin.html';
    const file = normPath(join(base, p));
    if (!file.startsWith(base)) return false;
    try {
      if (!(await stat(file)).isFile()) return false;
      res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': /\.(html|js|css|webmanifest)$/.test(p) ? 'no-cache' : 'public, max-age=86400', ...SECURITY_HEADERS });
      res.end(await readFile(file));
      return true;
    } catch { return false; }
  }

  async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (req.method === 'GET' && url.pathname === '/api/stream') return stream(req, res, url);
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = url.pathname.match(r.re);
        if (!m) continue;
        const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {};
        const data = await r.handler({ req, res, url, params: m.groups || {}, body });
        return json(res, 200, data);
      }
      if (req.method === 'GET' && await serveStatic(res, decodeURIComponent(url.pathname))) return;
      json(res, 404, { error: 'Introuvable.' });
    } catch (e) {
      if (!e.status) console.error(e);
      json(res, e.status || 500, { error: e.status ? e.message : 'Erreur serveur.' });
    }
  }

  let timer = null;
  function startWatchers() {
    if (env.WATCHERS === 'off' || timer) return;
    let busy = false;
    timer = setInterval(async () => {
      if (busy) return; busy = true;
      try { await runDue({ repo, engine, fetchImpl }); } catch (e) { console.error('[watchers]', e.message); } finally { busy = false; }
    }, 60_000);
    timer.unref();
  }

  return { handler, repo, engine, startWatchers, stop: () => clearInterval(timer) };
}

function json(res, status, data) {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 64 * 1024) { reject(httpError(413, 'Requête trop volumineuse.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(httpError(400, 'JSON invalide.')); }
    });
    req.on('error', reject);
  });
}

export function listen(app, port = Number(process.env.PORT || 8787), host = process.env.HOST || '127.0.0.1') {
  const server = createHttpServer(app.handler);
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try { process.loadEnvFile(join(ROOT, '.env')); } catch { /* .env optionnel */ }
  const app = createApp();
  const server = await listen(app);
  app.startWatchers();
  const { port, address } = server.address();
  console.log(`VIGIE prêt sur http://${address}:${port}  (admin : /admin${process.env.ADMIN_TOKEN ? '' : ' — désactivé, ADMIN_TOKEN manquant'})`);
}
