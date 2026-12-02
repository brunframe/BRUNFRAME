// Données DÉMO : magasins et signaux FICTIFS (jamais d'enseigne réelle, jamais envoyés sur Discord).
export function clearDemo(repo) {
  repo.raw.exec(`DELETE FROM signal_sources WHERE signal_id IN (SELECT id FROM signals WHERE demo=1 OR store_id IN (SELECT id FROM stores WHERE demo=1));
    DELETE FROM deliveries WHERE signal_id IN (SELECT id FROM signals WHERE demo=1 OR store_id IN (SELECT id FROM stores WHERE demo=1));
    DELETE FROM signals WHERE demo=1 OR store_id IN (SELECT id FROM stores WHERE demo=1);
    DELETE FROM stores WHERE demo=1;`);
}

const PLAN = [
  // [commune, type, produit, type d'alerte, champs donnés par la « source », nature de source, âge en heures]
  ['67218', 'hypermarche', 'ETB Pokémon 30 ans', 'ARRIVAGE', { availability_text: 'Samedi', time_text: 'À l’ouverture' }, 'press', 2],
  ['67152', 'culture', 'ETB Pokémon 30 ans', 'STOCK_CONFIRME', {}, 'official_verified', 1],
  ['67482', 'tcg', 'Display Pokémon 30th Anniversary', 'SORTIE', { availability_text: 'Précommande ouverte' }, 'official_verified', 5],
  ['67447', 'jouets', 'Coffret Pokémon 30e anniversaire', 'REASSORT', {}, 'press', 9],
  ['67180', 'jouets', 'Booster Pokémon 30e anniversaire', 'RUPTURE', {}, 'official_verified', 26],
  ['67462', 'hypermarche', 'Coffret Pokémon 30th', 'ARRIVAGE', {}, 'community', 3],
  ['67300', 'culture', null, null, {}, null, 0],
  ['67437', 'jeux-video', null, null, {}, null, 0],
];

export async function seedDemo(repo, engine, { log = () => {} } = {}) {
  clearDemo(repo);
  const communes = repo.communesByCode();
  let i = 0;
  for (const [code, type, product, alert, extra, kind, hours] of PLAN) {
    const c = communes.get(code);
    const k = i++;
    const store = repo.saveStore({
      name: `Magasin DÉMO ${String.fromCharCode(65 + k)} — ${c.name}`, brand: 'DÉMO (fictif)', store_type: type, city: c.name, insee: code,
      postcode: c.postcodes[0], lat: c.lat + (k % 2 ? 0.004 : -0.003), lon: c.lon + (k % 3 ? 0.005 : -0.004), demo: true,
      opening_hours: 'Mo-Sa 09:00-19:00; Su off',
      notes: 'Magasin fictif de démonstration — supprimé par « npm run clear-demo ».', products: ['booster', 'etb', 'coffret', 'display'],
    });
    if (!product) continue;
    const s = await engine.recordSignal({
      store_id: store.id, product_name: product, alert_type: alert, demo: true, status: kind === 'community' ? 'pending' : 'published',
      detected_at: new Date(Date.now() - hours * 3600e3).toISOString(), ...extra,
      notes: 'DÉMO — signal fictif pour tester l’interface.', source: { kind, label: 'DÉMO (aucune source réelle)', url: null },
    });
    log(`DÉMO · ${store.name} · ${product} · ${s.alert_type} · ${s.reliability} · ${s.status}`);
  }
}
