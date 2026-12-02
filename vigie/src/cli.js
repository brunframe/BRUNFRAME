// Commandes :
//   watch-once [--all]  lance les sources dues (ou toutes)
//   seed-demo           crée des magasins ET signaux fictifs marqués DÉMO (jamais d'enseigne réelle, jamais diffusés sur Discord)
//   clear-demo          supprime tout ce qui est marqué DÉMO
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createEngine } from './alerts.js';
import { runDue } from './collectors/run.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
try { process.loadEnvFile(join(ROOT, '.env')); } catch { /* optionnel */ }
const [cmd, ...args] = process.argv.slice(2);
const repo = openDb();
const engine = createEngine({ repo });

function clearDemo() {
  const db = repo.raw;
  db.exec(`DELETE FROM signal_sources WHERE signal_id IN (SELECT id FROM signals WHERE demo=1 OR store_id IN (SELECT id FROM stores WHERE demo=1));
    DELETE FROM deliveries WHERE signal_id IN (SELECT id FROM signals WHERE demo=1 OR store_id IN (SELECT id FROM stores WHERE demo=1));
    DELETE FROM signals WHERE demo=1 OR store_id IN (SELECT id FROM stores WHERE demo=1);
    DELETE FROM stores WHERE demo=1;`);
}

if (cmd === 'watch-once') {
  const out = await runDue({ repo, engine, all: args.includes('--all') });
  for (const r of out) console.log(`source #${r.id} : ${r.created.length} signal(s)${r.error ? ` — ${r.error}` : ''}`);
  if (!out.length) console.log('Aucune source due (ajouter des sources dans /admin → Sources).');
} else if (cmd === 'clear-demo') {
  clearDemo();
  console.log('Données DÉMO supprimées.');
} else if (cmd === 'seed-demo') {
  clearDemo();
  const communes = repo.communesByCode();
  const at = (code) => communes.get(code);
  const plan = [
    ['67218', 'hypermarche', 'ETB Pokémon 30 ans', 'ARRIVAGE', { availability_text: 'Samedi', time_text: 'À l’ouverture' }, 'press', -2],
    ['67152', 'culture', 'ETB Pokémon 30 ans', 'STOCK_CONFIRME', {}, 'official_verified', -1],
    ['67482', 'tcg', 'Display Pokémon 30th Anniversary', 'SORTIE', { availability_text: 'Précommande ouverte' }, 'official_verified', -5],
    ['67180', 'jouets', 'Booster Pokémon 30e anniversaire', 'RUPTURE', {}, 'official_verified', -26],
    ['67462', 'hypermarche', 'Coffret Pokémon 30th', 'ARRIVAGE', {}, 'community', -3],
    ['67300', 'culture', null, null, {}, null, 0],
  ];
  let i = 0;
  for (const [code, type, product, alert, extra, kind, hours] of plan) {
    const c = at(code);
    const store = repo.saveStore({
      name: `Magasin DÉMO ${String.fromCharCode(65 + i++)} — ${c.name}`, brand: 'DÉMO (fictif)', store_type: type, city: c.name, insee: code,
      postcode: c.postcodes[0], lat: c.lat + (i % 2 ? 0.004 : -0.003), lon: c.lon + (i % 3 ? 0.005 : -0.004), demo: true,
      notes: 'Magasin fictif de démonstration — supprimé par « npm run clear-demo ».', products: ['booster', 'etb', 'coffret'],
    });
    if (!product) continue;
    const s = await engine.recordSignal({
      store_id: store.id, product_name: product, alert_type: alert, demo: true, status: kind === 'community' ? 'pending' : 'published',
      detected_at: new Date(Date.now() + hours * 3600e3).toISOString(), ...extra,
      notes: 'DÉMO — signal fictif pour tester l’interface.', source: { kind, label: 'DÉMO (aucune source réelle)', url: null },
    });
    console.log(`DÉMO · ${store.name} · ${product} · ${s.alert_type} · ${s.reliability} · ${s.status}`);
  }
} else {
  console.log('Usage : node src/cli.js watch-once [--all] | seed-demo | clear-demo');
}
