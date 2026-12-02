// Correspondance abonnement ↔ signal (villes, tout le 67, rayon, événements, types, fiabilité minimale).
import { haversineKm, storePoint } from './geo.js';
import { rankOf, ALERT_TYPES } from './model.js';

export function subscriptionCenter(sub, communesByCode) {
  if (sub.center_lat != null && sub.center_lon != null) return { lat: sub.center_lat, lon: sub.center_lon };
  const c = sub.center_code && communesByCode.get(sub.center_code);
  return c && c.lat != null ? { lat: c.lat, lon: c.lon } : null;
}

/** @returns {{ok:boolean, why?:string, distanceKm?:number}} */
export function matchSubscription(sub, signal, store, communesByCode) {
  if (!sub.active) return { ok: false, why: 'inactive' };
  if (signal.status !== 'published') return { ok: false, why: 'non publié' };
  if (ALERT_TYPES[signal.alert_type]?.silent) return { ok: false, why: 'silencieux' };
  if (sub.events?.length && !sub.events.includes(signal.event_slug)) return { ok: false, why: 'événement' };
  if (sub.types?.length && !sub.types.includes(signal.alert_type)) return { ok: false, why: 'type' };
  if (rankOf(signal.reliability) < rankOf(sub.min_reliability || 'RUMEUR')) return { ok: false, why: 'fiabilité' };

  if (signal.scope === 'online') return sub.online ? { ok: true } : { ok: false, why: 'en ligne désactivé' };
  if (!store) return { ok: false, why: 'magasin inconnu' };

  const center = subscriptionCenter(sub, communesByCode);
  const pt = storePoint(store, communesByCode);
  const distanceKm = center && pt ? haversineKm(center, pt) : undefined;

  if (sub.all_department && String(store.insee || '').startsWith('67')) return { ok: true, distanceKm };
  if (sub.cities?.includes(store.insee)) return { ok: true, distanceKm };
  if (sub.radius_km && distanceKm != null && distanceKm <= sub.radius_km) return { ok: true, distanceKm };
  return { ok: false, why: 'zone' };
}
