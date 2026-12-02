// Génère data/stores-67.json à partir d'OpenStreetMap (Overpass API, données publiques ODbL).
// Enseignes : config/retailers.json. Plusieurs serveurs Overpass publics sont essayés (OVERPASS_URL en priorité).
import { writeFileSync } from 'node:fs';
import { fetchStoresFromOSM } from '../src/osm.js';
import { readJson, fromRoot } from '../src/paths.js';

const OUT = fromRoot('data', 'stores-67.json');
try {
  const { stores, osm_base: osmBase, examined, endpoint } = await fetchStoresFromOSM({ communes: readJson('data/communes-67.json').communes, log: console.log });
  writeFileSync(OUT, `${JSON.stringify({ generated_at: new Date().toISOString(), source: 'OpenStreetMap contributors (ODbL 1.0)', osm_base: osmBase, stores }, null, 1)}\n`);
  console.log(`→ ${OUT} : ${stores.length} magasins (${examined} éléments OSM examinés, via ${endpoint})`);
  console.log(stores.reduce((m, s) => ((m[s.brand] = (m[s.brand] || 0) + 1), m), {}));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
