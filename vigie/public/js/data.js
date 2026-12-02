// Accès aux données : API du serveur VIGIE (mode « live ») ou instantané statique (mode « demo », site sans serveur).
import { storeStatus } from '/lib/model.js';
import { haversineKm, storePoint, roundKm } from '/lib/geo.js';
import { matchSubscription, subscriptionCenter } from '/lib/matcher.js';

export const MODE = window.VIGIE_CONFIG?.mode === 'demo' ? 'demo' : 'live';
export const isDemo = MODE === 'demo';

export class ApiError extends Error {}

export async function api(path, { method = 'GET', body, headers = {} } = {}) {
  if (isDemo) return demoApi(path, { method, body });
  const res = await fetch(path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `Erreur ${res.status}`);
  return data;
}

export const realtime = window.VIGIE_CONFIG?.realtime === 'poll' ? 'poll' : 'sse';

/** Actualisation périodique (hébergement serverless) : émet les alertes nouvelles ou modifiées. */
function poll(params, handlers) {
  const url = params?.sub ? `/api/subscriptions/${encodeURIComponent(params.sub)}/alerts` : '/api/signals?limit=60';
  const headers = params?.sub ? { 'x-sub-token': params.token } : {};
  const seen = new Map(); let first = true; let stopped = false; let timer;
  const tick = async () => {
    try {
      const data = await api(url, { headers });
      const list = params?.sub ? data.alerts : data;
      handlers.open?.();
      for (const s of [...list].reverse()) {
        const sig = `${s.status}|${s.reliability}|${s.alert_type}|${(s.sources || []).length}`;
        const prev = seen.get(s.id); seen.set(s.id, sig);
        if (!first && prev !== sig) handlers.signal?.(s);
      }
      first = false;
    } catch (e) { handlers.error?.(e); }
    if (!stopped) timer = setTimeout(tick, document.hidden ? 120_000 : 30_000);
  };
  tick();
  const wake = () => { if (!document.hidden && !stopped) { clearTimeout(timer); tick(); } };
  document.addEventListener('visibilitychange', wake);
  return { close() { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', wake); } };
}

/** Flux temps réel : SSE (serveur Node) ou actualisation toutes les 30 s (Netlify) ; rien en démo. */
export function stream(params, handlers) {
  if (isDemo) return null;
  if (realtime === 'poll') return poll(params, handlers);
  if (!window.EventSource) return null;
  const es = new EventSource(`/api/stream${params ? `?${new URLSearchParams(params)}` : ''}`);
  for (const [ev, fn] of Object.entries(handlers)) es.addEventListener(ev, (e) => fn(e.data ? JSON.parse(e.data) : e));
  return es;
}

// ---------------- Mode démo ----------------
let snapPromise;
function loadSnapshot() {
  snapPromise ??= fetch('/data/snapshot.json').then((r) => r.json()).then((s) => {
    // Les horodatages DÉMO sont recalés sur l'heure de consultation (âges relatifs conservés).
    const shift = Date.now() - Date.parse(s.generated_at);
    const move = (iso) => (iso ? new Date(Date.parse(iso) + shift).toISOString() : iso);
    const fix = (sig) => { sig.detected_at = move(sig.detected_at); for (const src of sig.sources || []) { src.added_at = move(src.added_at); src.published_at = move(src.published_at); } };
    s.signals.forEach(fix);
    Object.values(s.storeDetails).forEach((d) => d.signals.forEach(fix));
    s.communesByCode = new Map(s.communes.map((c) => [c.code, c]));
    s.storesById = new Map(s.stores.map((x) => [x.id, x]));
    return s;
  });
  return snapPromise;
}

const LS_KEY = 'vigie.demo.sub';
const ls = {
  get() { try { return JSON.parse(localStorage.getItem(LS_KEY)); } catch { return null; } },
  set(v) { try { v ? localStorage.setItem(LS_KEY, JSON.stringify(v)) : localStorage.removeItem(LS_KEY); } catch { /* stockage indisponible */ } },
};

function fromPoint(S, from) {
  if (!from) return null;
  const m = String(from).match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
  if (m) return { lat: Number(m[1]), lon: Number(m[2]) };
  const c = S.communesByCode.get(from);
  return c?.lat != null ? { lat: c.lat, lon: c.lon } : null;
}

function latestFor(S, storeId, event) {
  return S.storeDetails[storeId]?.signals.find((x) => x.status === 'published' && (!event || x.event_slug === event)) || null;
}

async function demoApi(path, { method, body }) {
  const S = await loadSnapshot();
  const url = new URL(path, location.origin);
  const q = (k) => url.searchParams.get(k);
  const p = url.pathname;
  const windowDays = S.meta.statusWindowDays;
  let m;

  if (p === '/api/meta') return S.meta;
  if (p === '/api/communes') {
    let list = S.communes;
    if (q('priority') === '1') list = list.filter((c) => c.priority);
    if (q('q')) { const s = q('q').toLowerCase(); list = list.filter((c) => c.name.toLowerCase().includes(s) || c.postcodes.includes(q('q'))); }
    return list;
  }
  if (p === '/api/stores') {
    const from = fromPoint(S, q('from')); const radius = Number(q('radius'));
    let list = S.stores.map((st) => {
      const latest = latestFor(S, st.id, q('event'));
      const pt = storePoint(st, S.communesByCode);
      return { ...st, status: storeStatus(latest, { windowDays }), latest: latest && { id: latest.id, alert_type: latest.alert_type, reliability: latest.reliability, product_name: latest.product_name, detected_at: latest.detected_at },
        distance_km: from && pt ? roundKm(haversineKm(from, pt)) : null };
    });
    if (from && radius) list = list.filter((s) => s.distance_km != null && s.distance_km <= radius);
    if (from) list.sort((a, b) => (a.distance_km ?? 1e9) - (b.distance_km ?? 1e9));
    return list;
  }
  if ((m = p.match(/^\/api\/stores\/(\d+)$/))) {
    const d = S.storeDetails[m[1]]; if (!d) throw new ApiError('Magasin introuvable.');
    const latest = latestFor(S, d.id, q('event'));
    const from = fromPoint(S, q('from')); const pt = storePoint(d, S.communesByCode);
    return { ...d, status: storeStatus(latest, { windowDays }), distance_km: from && pt ? roundKm(haversineKm(from, pt)) : null };
  }
  if (p === '/api/signals') {
    return S.signals.filter((s) => (!q('scope') || s.scope === q('scope')) && (!q('event') || s.event_slug === q('event'))).slice(0, Number(q('limit') || 50));
  }
  if ((m = p.match(/^\/api\/signals\/(\d+)$/))) {
    const s = S.signals.find((x) => String(x.id) === m[1]); if (!s) throw new ApiError('Alerte introuvable.'); return s;
  }
  if (p === '/api/reports') throw new ApiError('Démo : les signalements sont envoyés en modération sur la version serveur.');

  // Abonnement local (démo) : mêmes règles de correspondance que le serveur.
  if (p === '/api/subscriptions' && method === 'POST') {
    const sub = { ...body, id: 'demo', active: true, discord_webhook: undefined, discord_webhook_set: false, cities: body.cities || [], events: body.events || [], types: body.types || [] };
    ls.set(sub);
    return { id: 'demo', token: 'demo', subscription: sub };
  }
  if ((m = p.match(/^\/api\/subscriptions\/demo(\/alerts)?$/))) {
    if (method === 'DELETE') { ls.set(null); return { ok: true }; }
    if (method === 'PUT') { const sub = { ...ls.get(), ...body, discord_webhook: undefined, discord_webhook_set: false }; ls.set(sub); return sub; }
    const sub = ls.get(); if (!sub) throw new ApiError('Abonnement introuvable.');
    if (!m[1]) return sub;
    const alerts = [];
    for (const s of S.signals) {
      const r = matchSubscription(sub, s, S.storesById.get(s.store?.id), S.communesByCode);
      if (r.ok) alerts.push({ ...s, distance_km: r.distanceKm != null ? roundKm(r.distanceKm) : null });
    }
    return { center: subscriptionCenter(sub, S.communesByCode), alerts };
  }
  throw new ApiError(`Démo : ${p} indisponible.`);
}
