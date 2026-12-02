// Génère data/stores-67.json à partir d'OpenStreetMap (Overpass API, données publiques ODbL).
// Récupère les magasins des enseignes listées dans config/retailers.json + boutiques spécialisées (jeux, jouets, collection)
// du Bas-Rhin. Adresse, GPS, téléphone, horaires, site : uniquement ce qui est publié dans OSM (rien n'est inventé).
import { writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(readFileSync(join(ROOT, 'config/retailers.json'), 'utf8'));
const communes = JSON.parse(readFileSync(join(ROOT, 'data/communes-67.json'), 'utf8')).communes;
const OUT = join(ROOT, 'data', 'stores-67.json');
const ENDPOINT = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter';

// Filtre large côté Overpass (regex POSIX simple) ; la classification précise se fait ensuite en JS.
const brandRe = 'auchan|leclerc|carrefour|cultura|king jouet|jou.?club|grande r.cr|fnac|micromania|cora|hyper u|super u|intermarch|^action$';
const query = `[out:json][timeout:120];
area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="67"]->.a;
(
  nwr["shop"]["brand"~"${brandRe}",i](area.a);
  nwr["shop"]["name"~"${brandRe}",i](area.a);
  nwr["shop"~"^(${cfg.specialistShopTags.join('|')})$"](area.a);
);
out center tags;`;

const norm = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

function classify(tags) {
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

function communeOf(tags) {
  const city = norm(tags['addr:city']); const pc = tags['addr:postcode'];
  const byName = communes.filter((c) => norm(c.nom) === city);
  if (byName.length === 1) return byName[0];
  const byPc = communes.filter((c) => c.codesPostaux.includes(pc));
  if (byPc.length === 1) return byPc[0];
  return byName.find((c) => c.codesPostaux.includes(pc)) || null;
}

/** Commune la plus proche du point (centres de communes), utilisée si l'adresse OSM est incomplète. */
function nearestCommune(lat, lon) {
  let best = null;
  for (const c of communes) {
    if (c.lat == null) continue;
    const d = (c.lat - lat) ** 2 + ((c.lon - lon) * Math.cos((lat * Math.PI) / 180)) ** 2;
    if (!best || d < best.d) best = { c, d };
  }
  return best?.c || null;
}

const res = await fetch(ENDPOINT, {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'VigieTCG/0.1 (import magasins 67)' },
  body: `data=${encodeURIComponent(query)}`, signal: AbortSignal.timeout(180_000),
});
if (!res.ok) { console.error(`Overpass HTTP ${res.status}`); process.exit(1); }
const { elements, osm3s } = await res.json();
const date = osm3s?.timestamp_osm_base || new Date().toISOString();

const stores = [];
for (const el of elements) {
  const t = el.tags || {};
  const kind = classify(t);
  if (!kind) continue;
  const lat = el.lat ?? el.center?.lat; const lon = el.lon ?? el.center?.lon;
  const c = communeOf(t) || (lat != null ? nearestCommune(lat, lon) : null);
  const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ') || t['addr:place'] || null;
  stores.push({
    name: t.name ? (t.brand && !norm(t.name).includes(norm(t.brand).split(' ')[0]) ? `${t.brand} ${t.name}` : t.name) : `${kind.brand}${c ? ` ${c.nom}` : ''}`,
    brand: kind.brand, store_type: kind.type, address: street, postcode: t['addr:postcode'] || c?.codesPostaux?.[0] || null,
    city: c?.nom || t['addr:city'] || null, insee: c?.code || null, lat, lon,
    phone: t.phone || t['contact:phone'] || null, opening_hours: t.opening_hours || null, url: t.website || t['contact:website'] || t.url || null,
    products: cfg.productsByType[kind.type] || [], scope: 'physical',
    source: 'OpenStreetMap (ODbL) via Overpass', source_ref: `osm:${el.type}/${el.id}`, source_date: date,
  });
}
stores.sort((a, b) => (a.city || '').localeCompare(b.city || '') || a.name.localeCompare(b.name));
writeFileSync(OUT, `${JSON.stringify({ generated_at: new Date().toISOString(), source: 'OpenStreetMap contributors (ODbL 1.0)', osm_base: date, stores }, null, 1)}\n`);
console.log(`→ ${OUT} : ${stores.length} magasins (${elements.length} éléments OSM examinés)`);
const byBrand = stores.reduce((m, s) => ((m[s.brand] = (m[s.brand] || 0) + 1), m), {});
console.log(byBrand);
