// Base SQLite (module natif node:sqlite) : schéma, chargement initial et accès aux données.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { normalize } from './text.js';
import { ROOT, readJson } from './paths.js';
const now = () => new Date().toISOString();
const J = (v) => JSON.stringify(v ?? []);
const P = (s, d = []) => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS communes (
  code TEXT PRIMARY KEY, name TEXT NOT NULL, postcodes TEXT NOT NULL DEFAULT '[]', population INTEGER,
  epci TEXT, lat REAL, lon REAL, priority INTEGER NOT NULL DEFAULT 0, zone TEXT, source TEXT
);
CREATE TABLE IF NOT EXISTS zones (
  slug TEXT PRIMARY KEY, name TEXT NOT NULL, channel TEXT NOT NULL, hub_code TEXT, fallback_radius_km REAL, sort INTEGER
);
CREATE TABLE IF NOT EXISTS events (
  slug TEXT PRIMARY KEY, name TEXT NOT NULL, label TEXT, emoji TEXT, active INTEGER NOT NULL DEFAULT 1,
  aliases TEXT NOT NULL DEFAULT '[]', patterns TEXT NOT NULL DEFAULT '[]', require_all TEXT NOT NULL DEFAULT '[]', note TEXT, sort INTEGER
);
CREATE TABLE IF NOT EXISTS stores (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, brand TEXT, store_type TEXT, address TEXT, postcode TEXT, city TEXT, insee TEXT,
  lat REAL, lon REAL, phone TEXT, opening_hours TEXT, url TEXT, products TEXT NOT NULL DEFAULT '[]',
  scope TEXT NOT NULL DEFAULT 'physical', source TEXT, source_ref TEXT UNIQUE, source_date TEXT,
  active INTEGER NOT NULL DEFAULT 1, demo INTEGER NOT NULL DEFAULT 0, notes TEXT, created_at TEXT, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, url TEXT NOT NULL, label TEXT, store_id INTEGER, event_slug TEXT,
  source_kind TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'online', interval_min INTEGER NOT NULL DEFAULT 30,
  active INTEGER NOT NULL DEFAULT 1, last_checked TEXT, last_status TEXT, last_state TEXT, seen TEXT NOT NULL DEFAULT '[]', created_at TEXT
);
CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY, detected_at TEXT NOT NULL, event_slug TEXT, product_name TEXT NOT NULL, category TEXT,
  flags TEXT NOT NULL DEFAULT '[]', scope TEXT NOT NULL, store_id INTEGER, alert_type TEXT NOT NULL, stock_status TEXT,
  reliability TEXT NOT NULL, reliability_reason TEXT, availability_text TEXT, time_text TEXT, quantity_text TEXT, price_text TEXT,
  status TEXT NOT NULL DEFAULT 'published', verified_by TEXT, verified_at TEXT, demo INTEGER NOT NULL DEFAULT 0, notes TEXT,
  source_id INTEGER, dedupe_key TEXT, dispatched_at TEXT
);
CREATE TABLE IF NOT EXISTS signal_sources (
  id INTEGER PRIMARY KEY, signal_id INTEGER NOT NULL, kind TEXT NOT NULL, label TEXT, url TEXT, author TEXT, published_at TEXT, added_at TEXT
);
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, name TEXT, all_department INTEGER NOT NULL DEFAULT 0, cities TEXT NOT NULL DEFAULT '[]',
  radius_km REAL, center_code TEXT, center_lat REAL, center_lon REAL, events TEXT NOT NULL DEFAULT '[]', types TEXT NOT NULL DEFAULT '[]',
  min_reliability TEXT NOT NULL DEFAULT 'A_SURVEILLER', online INTEGER NOT NULL DEFAULT 1, discord_webhook TEXT,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY, signal_id INTEGER NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL, error TEXT, created_at TEXT
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
CREATE INDEX IF NOT EXISTS idx_signals_store ON signals(store_id, detected_at);
CREATE INDEX IF NOT EXISTS idx_signals_time ON signals(detected_at);
CREATE INDEX IF NOT EXISTS idx_signals_dedupe ON signals(dedupe_key);
CREATE INDEX IF NOT EXISTS idx_sigsrc ON signal_sources(signal_id);
CREATE INDEX IF NOT EXISTS idx_stores_insee ON stores(insee);
`;

/** wal=false : fichier unique (nécessaire quand la base est sauvegardée telle quelle dans Netlify Blobs). */
export function openDb(file = process.env.VIGIE_DB || join(ROOT, 'var', 'vigie.db'), { wal = true } = {}) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = ${wal ? 'WAL' : 'DELETE'}; PRAGMA foreign_keys = ON;`);
  db.exec(SCHEMA);
  const repo = makeRepo(db);
  repo.bootstrap();
  return repo;
}

function rowStore(r) { return r && { ...r, products: P(r.products), active: !!r.active, demo: !!r.demo }; }
function rowEvent(r) {
  return r && { ...r, active: !!r.active, aliases: P(r.aliases), patterns: P(r.patterns), requireAll: P(r.require_all) };
}
function rowSignal(r) { return r && { ...r, flags: P(r.flags), demo: !!r.demo }; }
function rowSub(r) {
  return r && {
    ...r, all_department: !!r.all_department, online: !!r.online, active: !!r.active,
    cities: P(r.cities), events: P(r.events), types: P(r.types),
  };
}

function makeRepo(db) {
  const q = (sql) => db.prepare(sql);
  const tx = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

  const repo = {
    raw: db,
    tx,

    // ---------- Amorçage depuis config/ et data/ ----------
    bootstrap() {
      const zonesCfg = readJson('config/zones.json');
      if (!q('SELECT 1 FROM communes LIMIT 1').get() && existsSync(join(ROOT, 'data/communes-67.json'))) {
        repo.importCommunes(readJson('data/communes-67.json').communes);
        repo.applyZoneConfig(zonesCfg);
      }
      if (!q('SELECT 1 FROM zones LIMIT 1').get()) repo.applyZoneConfig(zonesCfg, { zonesOnly: true });
      if (!q('SELECT 1 FROM events LIMIT 1').get()) {
        readJson('config/events.json').events.forEach((e, i) => repo.upsertEvent({ ...e, sort: i }));
      }
      if (existsSync(join(ROOT, 'data/stores-67.json'))) repo.importStores(readJson('data/stores-67.json').stores);
    },

    importCommunes(list) {
      const st = q(`INSERT INTO communes (code,name,postcodes,population,epci,lat,lon,source)
        VALUES (:code,:name,:postcodes,:population,:epci,:lat,:lon,:source)
        ON CONFLICT(code) DO UPDATE SET name=excluded.name, postcodes=excluded.postcodes, population=excluded.population,
          epci=excluded.epci, lat=COALESCE(excluded.lat, communes.lat), lon=COALESCE(excluded.lon, communes.lon), source=excluded.source`);
      tx(() => list.forEach((c) => st.run({
        code: c.code, name: c.nom ?? c.name, postcodes: J(c.codesPostaux ?? c.postcodes), population: c.population ?? null,
        epci: c.epci ?? null, lat: c.lat ?? c.centre?.coordinates?.[1] ?? null, lon: c.lon ?? c.centre?.coordinates?.[0] ?? null,
        source: c.source ?? null,
      })));
    },

    applyZoneConfig(cfg, { zonesOnly = false } = {}) {
      const byName = new Map(repo.communes().map((c) => [normalize(c.name), c.code]));
      const code = (name) => byName.get(normalize(name)) || null;
      tx(() => {
        cfg.zones.forEach((z, i) => q(`INSERT INTO zones (slug,name,channel,hub_code,fallback_radius_km,sort) VALUES (?,?,?,?,?,?)
          ON CONFLICT(slug) DO UPDATE SET name=excluded.name, channel=excluded.channel, hub_code=excluded.hub_code,
          fallback_radius_km=excluded.fallback_radius_km, sort=excluded.sort`).run(z.slug, z.name, z.channel, code(z.hub), z.fallbackRadiusKm ?? 0, i));
        if (zonesOnly) return;
        for (const n of cfg.priority) { const c = code(n); if (c) q('UPDATE communes SET priority=1 WHERE code=?').run(c); }
        for (const e of cfg.priorityEpci || []) q('UPDATE communes SET priority=1 WHERE epci=?').run(e);
        for (const z of cfg.zones) for (const n of z.communes) { const c = code(n); if (c) q('UPDATE communes SET zone=? WHERE code=?').run(z.slug, c); }
      });
    },

    importStores(list) {
      const st = q(`INSERT INTO stores (name,brand,store_type,address,postcode,city,insee,lat,lon,phone,opening_hours,url,products,scope,source,source_ref,source_date,created_at,updated_at)
        VALUES (:name,:brand,:store_type,:address,:postcode,:city,:insee,:lat,:lon,:phone,:opening_hours,:url,:products,:scope,:source,:source_ref,:source_date,:t,:t)
        ON CONFLICT(source_ref) DO NOTHING`);
      let n = 0;
      tx(() => list.forEach((s) => { n += Number(st.run(storeParams(s)).changes); }));
      return n;
    },

    // ---------- Communes / zones ----------
    communes({ q: search, priority } = {}) {
      let rows = q('SELECT * FROM communes ORDER BY priority DESC, population DESC').all();
      if (priority) rows = rows.filter((c) => c.priority);
      if (search) { const s = normalize(search); rows = rows.filter((c) => normalize(c.name).includes(s) || c.postcodes.includes(search)); }
      return rows.map((c) => ({ ...c, postcodes: P(c.postcodes), priority: !!c.priority }));
    },
    communesByCode() { return new Map(repo.communes().map((c) => [c.code, c])); },
    updateCommune(code, { priority, zone }) {
      if (priority !== undefined) q('UPDATE communes SET priority=? WHERE code=?').run(priority ? 1 : 0, code);
      if (zone !== undefined) q('UPDATE communes SET zone=? WHERE code=?').run(zone || null, code);
      return q('SELECT * FROM communes WHERE code=?').get(code);
    },
    zones() { return q('SELECT * FROM zones ORDER BY sort').all(); },
    upsertZone(z) {
      q(`INSERT INTO zones (slug,name,channel,hub_code,fallback_radius_km,sort) VALUES (:slug,:name,:channel,:hub_code,:fallback_radius_km,:sort)
        ON CONFLICT(slug) DO UPDATE SET name=excluded.name, channel=excluded.channel, hub_code=excluded.hub_code, fallback_radius_km=excluded.fallback_radius_km`)
        .run({ slug: z.slug, name: z.name, channel: z.channel, hub_code: z.hub_code ?? null, fallback_radius_km: z.fallback_radius_km ?? 0, sort: z.sort ?? 99 });
    },

    // ---------- Événements ----------
    events({ activeOnly = false } = {}) {
      return q(`SELECT * FROM events ${activeOnly ? 'WHERE active=1' : ''} ORDER BY sort, name`).all().map(rowEvent);
    },
    upsertEvent(e) {
      q(`INSERT INTO events (slug,name,label,emoji,active,aliases,patterns,require_all,note,sort)
        VALUES (:slug,:name,:label,:emoji,:active,:aliases,:patterns,:require_all,:note,:sort)
        ON CONFLICT(slug) DO UPDATE SET name=excluded.name, label=excluded.label, emoji=excluded.emoji, active=excluded.active,
          aliases=excluded.aliases, patterns=excluded.patterns, require_all=excluded.require_all, note=excluded.note`).run({
        slug: e.slug, name: e.name, label: e.label ?? e.name.toUpperCase(), emoji: e.emoji ?? '🎴', active: e.active === false ? 0 : 1,
        aliases: J(e.aliases), patterns: J(e.patterns), require_all: J(e.requireAll ?? e.require_all), note: e.note ?? null, sort: e.sort ?? 99,
      });
      return rowEvent(q('SELECT * FROM events WHERE slug=?').get(e.slug));
    },

    // ---------- Magasins ----------
    stores({ scope, includeInactive = false } = {}) {
      const rows = q(`SELECT * FROM stores WHERE (:scope IS NULL OR scope=:scope) ${includeInactive ? '' : 'AND active=1'} ORDER BY city, name`)
        .all({ scope: scope ?? null });
      return rows.map(rowStore);
    },
    store(id) { return rowStore(q('SELECT * FROM stores WHERE id=?').get(id)); },
    saveStore(s) {
      const p = storeParams(s);
      if (s.id) {
        q(`UPDATE stores SET name=:name, brand=:brand, store_type=:store_type, address=:address, postcode=:postcode, city=:city, insee=:insee,
          lat=:lat, lon=:lon, phone=:phone, opening_hours=:opening_hours, url=:url, products=:products, scope=:scope, notes=:notes,
          active=:active, updated_at=:t WHERE id=:id`).run({ ...p, id: s.id, notes: s.notes ?? null, active: s.active === false ? 0 : 1 });
        return repo.store(s.id);
      }
      const r = q(`INSERT INTO stores (name,brand,store_type,address,postcode,city,insee,lat,lon,phone,opening_hours,url,products,scope,source,source_ref,source_date,demo,notes,created_at,updated_at)
        VALUES (:name,:brand,:store_type,:address,:postcode,:city,:insee,:lat,:lon,:phone,:opening_hours,:url,:products,:scope,:source,:source_ref,:source_date,:demo,:notes,:t,:t)`)
        .run({ ...p, demo: s.demo ? 1 : 0, notes: s.notes ?? null });
      return repo.store(Number(r.lastInsertRowid));
    },

    // ---------- Sources surveillées ----------
    sources() { return q('SELECT * FROM sources ORDER BY id').all().map((s) => ({ ...s, active: !!s.active, last_state: P(s.last_state, null), seen: P(s.seen) })); },
    source(id) { return repo.sources().find((s) => s.id === Number(id)); },
    saveSource(s) {
      const p = { kind: s.kind, url: s.url, label: s.label ?? null, store_id: s.store_id ?? null, event_slug: s.event_slug || null,
        source_kind: s.source_kind, scope: s.store_id ? (repo.store(s.store_id)?.scope || 'physical') : (s.scope || 'online'),
        interval_min: Math.max(5, Number(s.interval_min) || 30), active: s.active === false ? 0 : 1 };
      if (s.id) {
        q(`UPDATE sources SET kind=:kind,url=:url,label=:label,store_id=:store_id,event_slug=:event_slug,source_kind=:source_kind,
          scope=:scope,interval_min=:interval_min,active=:active WHERE id=:id`).run({ ...p, id: s.id });
        if (s.reset) q("UPDATE sources SET seen='[]', last_state=NULL WHERE id=?").run(s.id);
        return repo.source(s.id);
      }
      const r = q(`INSERT INTO sources (kind,url,label,store_id,event_slug,source_kind,scope,interval_min,active,created_at)
        VALUES (:kind,:url,:label,:store_id,:event_slug,:source_kind,:scope,:interval_min,:active,:t)`).run({ ...p, t: now() });
      return repo.source(Number(r.lastInsertRowid));
    },
    markSource(id, { status, state, seen }) {
      q(`UPDATE sources SET last_checked=?, last_status=?, last_state=COALESCE(?, last_state), seen=COALESCE(?, seen) WHERE id=?`)
        .run(now(), status, state === undefined ? null : JSON.stringify(state), seen ? JSON.stringify(seen.slice(-500)) : null, id);
    },
    dueSources(at = Date.now()) {
      return repo.sources().filter((s) => s.active && (!s.last_checked || at - Date.parse(s.last_checked) >= s.interval_min * 60e3));
    },

    // ---------- Signaux ----------
    signal(id) {
      const s = rowSignal(q('SELECT * FROM signals WHERE id=?').get(id));
      if (s) s.sources = q('SELECT * FROM signal_sources WHERE signal_id=? ORDER BY id').all(id);
      return s;
    },
    signals({ storeId, scope, event, status = 'published', since, limit = 100, includeSilent = true } = {}) {
      const rows = q(`SELECT * FROM signals WHERE (:store IS NULL OR store_id=:store) AND (:scope IS NULL OR scope=:scope)
        AND (:event IS NULL OR event_slug=:event) AND (:status IS NULL OR status=:status) AND (:since IS NULL OR detected_at>=:since)
        ${includeSilent ? '' : "AND alert_type<>'RUPTURE'"}
        ORDER BY detected_at DESC, id DESC LIMIT :limit`)
        .all({ store: storeId ?? null, scope: scope ?? null, event: event ?? null, status: status ?? null, since: since ?? null, limit });
      const srcs = q('SELECT * FROM signal_sources WHERE signal_id=? ORDER BY id');
      return rows.map((r) => ({ ...rowSignal(r), sources: srcs.all(r.id) }));
    },
    findConcordant({ store_id, event_slug, product_name, category, alert_type, scope }, hours = 48) {
      const since = new Date(Date.now() - hours * 3600e3).toISOString();
      const key = dedupeKey({ store_id, event_slug, product_name, category, alert_type, scope });
      const r = q(`SELECT id FROM signals WHERE dedupe_key=? AND detected_at>=? AND status<>'retracted' ORDER BY detected_at DESC LIMIT 1`).get(key, since);
      return r ? repo.signal(r.id) : null;
    },
    insertSignal(s) {
      const r = q(`INSERT INTO signals (detected_at,event_slug,product_name,category,flags,scope,store_id,alert_type,stock_status,reliability,
        reliability_reason,availability_text,time_text,quantity_text,price_text,status,verified_by,verified_at,demo,notes,source_id,dedupe_key)
        VALUES (:detected_at,:event_slug,:product_name,:category,:flags,:scope,:store_id,:alert_type,:stock_status,:reliability,
        :reliability_reason,:availability_text,:time_text,:quantity_text,:price_text,:status,:verified_by,:verified_at,:demo,:notes,:source_id,:dedupe_key)`).run({
        detected_at: s.detected_at ?? now(), event_slug: s.event_slug ?? null, product_name: s.product_name, category: s.category ?? null,
        flags: J(s.flags), scope: s.scope, store_id: s.store_id ?? null, alert_type: s.alert_type, stock_status: s.stock_status ?? null,
        reliability: s.reliability, reliability_reason: s.reliability_reason ?? null, availability_text: s.availability_text ?? null,
        time_text: s.time_text ?? null, quantity_text: s.quantity_text ?? null, price_text: s.price_text ?? null, status: s.status ?? 'published',
        verified_by: s.verified_by ?? null, verified_at: s.verified_at ?? null, demo: s.demo ? 1 : 0, notes: s.notes ?? null,
        source_id: s.source_id ?? null, dedupe_key: dedupeKey(s),
      });
      return Number(r.lastInsertRowid);
    },
    addSignalSource(signalId, src) {
      q(`INSERT INTO signal_sources (signal_id,kind,label,url,author,published_at,added_at) VALUES (?,?,?,?,?,?,?)`)
        .run(signalId, src.kind, src.label ?? null, src.url ?? null, src.author ?? null, src.published_at ?? null, now());
    },
    updateSignal(id, fields) {
      const allowed = ['alert_type', 'stock_status', 'reliability', 'reliability_reason', 'status', 'verified_by', 'verified_at',
        'availability_text', 'time_text', 'quantity_text', 'notes', 'dispatched_at', 'product_name'];
      const keys = Object.keys(fields).filter((k) => allowed.includes(k));
      if (!keys.length) return repo.signal(id);
      q(`UPDATE signals SET ${keys.map((k) => `${k}=:${k}`).join(', ')} WHERE id=:id`).run({ ...Object.fromEntries(keys.map((k) => [k, fields[k] ?? null])), id });
      return repo.signal(id);
    },
    latestSignalByStore({ event } = {}) {
      const rows = q(`SELECT s.* FROM signals s JOIN (SELECT store_id, MAX(detected_at) m FROM signals
        WHERE status='published' AND store_id IS NOT NULL AND (:event IS NULL OR event_slug=:event) GROUP BY store_id) x
        ON x.store_id=s.store_id AND x.m=s.detected_at WHERE s.status='published'`).all({ event: event ?? null });
      return new Map(rows.map((r) => [r.store_id, rowSignal(r)]));
    },

    // ---------- Abonnements ----------
    subscriptions() { return q('SELECT * FROM subscriptions WHERE active=1').all().map(rowSub); },
    subscription(id) { return rowSub(q('SELECT * FROM subscriptions WHERE id=?').get(id)); },
    saveSubscription(s) {
      const p = { id: s.id, token_hash: s.token_hash, name: s.name ?? null, all_department: s.all_department ? 1 : 0, cities: J(s.cities),
        radius_km: s.radius_km ?? null, center_code: s.center_code ?? null, center_lat: s.center_lat ?? null, center_lon: s.center_lon ?? null,
        events: J(s.events), types: J(s.types), min_reliability: s.min_reliability ?? 'A_SURVEILLER', online: s.online ? 1 : 0,
        discord_webhook: s.discord_webhook ?? null, t: now() };
      q(`INSERT INTO subscriptions (id,token_hash,name,all_department,cities,radius_km,center_code,center_lat,center_lon,events,types,min_reliability,online,discord_webhook,created_at,updated_at)
        VALUES (:id,:token_hash,:name,:all_department,:cities,:radius_km,:center_code,:center_lat,:center_lon,:events,:types,:min_reliability,:online,:discord_webhook,:t,:t)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, all_department=excluded.all_department, cities=excluded.cities, radius_km=excluded.radius_km,
          center_code=excluded.center_code, center_lat=excluded.center_lat, center_lon=excluded.center_lon, events=excluded.events, types=excluded.types,
          min_reliability=excluded.min_reliability, online=excluded.online, discord_webhook=excluded.discord_webhook, updated_at=excluded.updated_at`).run(p);
      return repo.subscription(s.id);
    },
    deleteSubscription(id) { q('UPDATE subscriptions SET active=0, discord_webhook=NULL WHERE id=?').run(id); },

    // ---------- Réglages / état technique ----------
    getSetting(key, fallback = null) { const r = q('SELECT value FROM settings WHERE key=?').get(key); return r ? P(r.value, fallback) : fallback; },
    setSetting(key, value) { q('INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at').run(key, JSON.stringify(value), now()); },

    // ---------- Livraisons ----------
    logDelivery(signalId, target, status, error = null) {
      q('INSERT INTO deliveries (signal_id,target,status,error,created_at) VALUES (?,?,?,?,?)').run(signalId, target, status, error, now());
    },
    deliveries(signalId) { return q('SELECT * FROM deliveries WHERE signal_id=? ORDER BY id').all(signalId); },
  };
  return repo;
}

function storeParams(s) {
  return {
    name: s.name, brand: s.brand ?? null, store_type: s.store_type ?? null, address: s.address ?? null, postcode: s.postcode ?? null,
    city: s.city ?? null, insee: s.insee ?? null, lat: numOrNull(s.lat), lon: numOrNull(s.lon), phone: s.phone ?? null,
    opening_hours: s.opening_hours ?? null, url: s.url ?? null, products: J(s.products), scope: s.scope ?? 'physical',
    source: s.source ?? 'admin', source_ref: s.source_ref ?? null, source_date: s.source_date ?? null, t: now(),
  };
}
function numOrNull(v) { const n = v === '' || v == null ? NaN : Number(v); return Number.isFinite(n) ? n : null; }

/** Clé de concordance : même magasin, même événement, même type de produit (ETB, display…) et même type d'alerte.
 * Le nom exact du produit ne sert que si l'événement ou la catégorie sont inconnus. */
export function dedupeKey(s) {
  const product = s.event_slug && s.category && s.category !== 'autre' ? `cat:${s.category}` : normalize(s.product_name);
  return [s.scope, s.store_id ?? '-', s.event_slug ?? '-', product, s.alert_type].join('|');
}
