// Distances et rattachement géographique.

export function haversineKm(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return null;
  const R = 6371.0088;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Position d'un magasin : coordonnées exactes si connues (source publique),
 * sinon centre de la commune (précision « commune », signalée comme approximative).
 */
export function storePoint(store, communesByCode) {
  if (store.lat != null && store.lon != null) return { lat: store.lat, lon: store.lon, precision: 'exact' };
  const c = communesByCode?.get?.(store.insee);
  if (c && c.lat != null) return { lat: c.lat, lon: c.lon, precision: 'commune' };
  return null;
}

export function roundKm(km) {
  if (km == null) return null;
  return km < 10 ? Math.round(km * 10) / 10 : Math.round(km);
}

/**
 * Zone (salon Discord local) d'une commune : rattachement explicite d'abord,
 * sinon zone dont le centre est le plus proche dans son rayon de repli.
 */
export function zoneForCommune(code, { communesByCode, zones }) {
  const c = communesByCode.get(code);
  if (!c) return null;
  if (c.zone) return zones.find((z) => z.slug === c.zone) || null;
  if (c.lat == null) return null;
  let best = null;
  for (const z of zones) {
    const hub = communesByCode.get(z.hub_code);
    const d = haversineKm(c, hub);
    if (d != null && d <= (z.fallback_radius_km ?? 0) && (!best || d < best.d)) best = { z, d };
  }
  return best?.z || null;
}
