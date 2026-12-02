// Magasins du Bas-Rhin depuis OpenStreetMap (Overpass API, données publiques ODbL).
// Adresse, GPS, téléphone, horaires, site : uniquement ce qui est publié dans OSM (rien n'est inventé).
import { readJson } from './paths.js';

export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

// Filtre large côté Overpass (regex POSIX simple) ; la classification précise se fait ensuite.
const BRAND_FILTER = 'auchan|leclerc|carrefour|cultura|king jouet|jou.?club|grande r.cr|fnac|micromania|cora|hyper u|super u|intermarch|^action$';
const norm = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function overpassQuery(cfg = readJson('config/retailers.json')) {
  return `[out:json][timeout:120];
area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="67"]->.a;
(
  nwr["shop"]["brand"~"${BRAND_FILTER}",i](area.a);
  nwr["shop"]["name"~"${BRAND_FILTER}",i](area.a);
  nwr["shop"~"^(${cfg.specialistShopTags.join('|')})$"](area.a);
);
out center tags;`;
}

function classify(tags, cfg) {
  const hay = `${tags.brand || ''} | ${tags.name || ''}`;
  for (const r of cfg.retailers) {
    if (new RegExp(r.pattern, 'i').test(norm(tags.brand)) || new RegExp(r.pattern, 'i').test(norm(tags.name))) {
      if (r.exclude && new RegExp(r.exclude, 'i').test(norm(hay))) return null;
      if (r.type === 'hypermarche' && !/supermarket|department_store|hypermarket/.test(tags.shop || '')) return null;
      return { brand: r.brand, type: r.type };
    }
  }
  if (cfg.specialistShopTags.includes(tags.shop)) {
    const type = tags.shop === 'toys' ? 'jouets' : tags.shop === 'video_games' ? 'jeux-video' : 'tcg';
    return { brand: tags.brand || 'Indépendant', type };
  }
  return null;
}

/** Transforme la réponse Overpass en fiches magasins VIGIE. */
export function storesFromOverpass({ elements, osm3s }, { communes, cfg = readJson('config/retailers.json') }) {
  const date = osm3s?.timestamp_osm_base || new Date().toISOString();
  const byName = new Map(); for (const c of communes) byName.set(norm(c.nom ?? c.name), [...(byName.get(norm(c.nom ?? c.name)) || []), c]);
  const postcodes = (c) => c.codesPostaux ?? c.postcodes ?? [];
  const communeOf = (t) => {
    const named = byName.get(norm(t['addr:city'])) || [];
    if (named.length === 1) return named[0];
    const pc = t['addr:postcode'];
    const byPc = communes.filter((c) => postcodes(c).includes(pc));
    if (byPc.length === 1) return byPc[0];
    return named.find((c) => postcodes(c).includes(pc)) || null;
  };
  const nearest = (lat, lon) => {
    let best = null;
    for (const c of communes) {
      if (c.lat == null) continue;
      const d = (c.lat - lat) ** 2 + ((c.lon - lon) * Math.cos((lat * Math.PI) / 180)) ** 2;
      if (!best || d < best.d) best = { c, d };
    }
    return best?.c || null;
  };
  const out = [];
  for (const el of elements || []) {
    const t = el.tags || {};
    const kind = classify(t, cfg);
    if (!kind) continue;
    const lat = el.lat ?? el.center?.lat; const lon = el.lon ?? el.center?.lon;
    const c = communeOf(t) || (lat != null ? nearest(lat, lon) : null);
    if (c && !String(c.code).startsWith('67')) continue;
    const cityName = c ? (c.nom ?? c.name) : null;
    const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ') || t['addr:place'] || null;
    const brandWord = norm(t.brand).split(' ')[0];
    let name = t.name ? (t.brand && brandWord && !norm(t.name).includes(brandWord) ? `${t.brand} ${t.name}` : t.name) : kind.brand;
    if (cityName && !norm(name).includes(norm(cityName).split(/[ -]/)[0])) name = `${name} ${cityName}`; // « King Jouet » → « King Jouet Strasbourg »
    out.push({
      name,
      brand: kind.brand, store_type: kind.type, address: street, postcode: t['addr:postcode'] || postcodes(c || {})[0] || null,
      city: cityName || t['addr:city'] || null, insee: c?.code || null, lat, lon,
      phone: t.phone || t['contact:phone'] || null, opening_hours: t.opening_hours || null, url: t.website || t['contact:website'] || t.url || null,
      products: cfg.productsByType[kind.type] || [], scope: 'physical',
      source: 'OpenStreetMap (ODbL) via Overpass', source_ref: `osm:${el.type}/${el.id}`, source_date: date,
    });
  }
  out.sort((a, b) => (a.city || '').localeCompare(b.city || '') || a.name.localeCompare(b.name));
  return { stores: out, osm_base: date, examined: (elements || []).length };
}

/** Interroge Overpass (plusieurs serveurs publics, l'un après l'autre). */
export async function fetchStoresFromOSM({ communes, endpoints = [process.env.OVERPASS_URL, ...OVERPASS_ENDPOINTS].filter(Boolean), fetchImpl = fetch, timeoutMs = 150_000, log = () => {} } = {}) {
  const query = overpassQuery();
  const errors = [];
  for (const url of endpoints) {
    try {
      log(`Overpass : ${new URL(url).host}…`);
      const res = await fetchImpl(url, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'VigieTCG/0.1 (import magasins 67)' },
        body: `data=${encodeURIComponent(query)}`, signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const result = storesFromOverpass(await res.json(), { communes });
      return { ...result, endpoint: new URL(url).host };
    } catch (e) { errors.push(`${new URL(url).host} : ${e.cause?.code || e.message}`); }
  }
  throw new Error(`Overpass indisponible (${errors.join(' ; ')})`);
}
