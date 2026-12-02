// VIGIE — interface publique : carte du 67, fil d'alertes, alertes personnalisées.
import { $, $$, esc, safeUrl, relTime, fullDate, dayKey, dayLabel, km, toast, ICONS } from './js/ui.js';
import { parseHours, openState, weekLines } from './js/hours.js';
import { api, stream, isDemo } from './js/data.js';
import { matchSubscription } from '/lib/matcher.js';

const STATUS_HEX = { confirmed: '#2fd17a', check: '#f6c945', out: '#ff5d5d', none: '#c9d1db' };
const STATUS_ORDER = { confirmed: 0, check: 1, out: 2, none: 3 };
const TYPE_HEX = { ARRIVAGE: '#ff5d5d', SORTIE: '#ff9f43', REASSORT: '#f6c945', STOCK_CONFIRME: '#2fd17a', INFORMATION: '#4aa8ff', RUPTURE: '#8e9fb4' };
const STORE_TYPES = { hypermarche: 'Hyper / supermarché', culture: 'Culture & loisirs', jouets: 'Jouets', 'jeux-video': 'Jeux vidéo', discount: 'Discount', tcg: 'Boutique TCG' };
const EMS = 'Eurométropole de Strasbourg';
const SUB_KEY = isDemo ? 'vigie.demo.subref' : 'vigie.sub';
const store = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* stockage indisponible */ } },
};

const S = {
  meta: null, communes: [], byCode: new Map(), event: '', from: store.get('vigie.from', '67482'), here: null, radius: store.get('vigie.radius', 0),
  statusFilter: '', allStores: [], zoneStores: [], stores: [], listLimit: 40, mode: 'map', selected: null,
  signals: [], scope: '', types: new Set(), hideRumors: store.get('vigie.hideRumors', false),
  map: null, pins: null, markers: new Map(), circle: null, bounds: null,
  sub: store.get(SUB_KEY), subData: null,
  form: { all: false, cities: new Set(), radius: null, center: '67482', centerLat: null, centerLon: null, events: new Set(), types: new Set(), rel: 'A_SURVEILLER', online: true, showAllCities: false, preset: null },
  unseen: { feed: 0, me: 0 }, view: 'map',
};

// =============== Rendu partagé ===============
const typeMeta = (t) => S.meta.alertTypes[t] || S.meta.alertTypes.INFORMATION;
const relPill = (r) => { const m = S.meta.reliability[r]; return m ? `<span class="pill r-${r}" title="${esc(m.desc)}">${m.emoji} ${esc(m.label)}</span>` : ''; };
const eventOf = (slug) => S.meta.events.find((e) => e.slug === slug);
const fold = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** Enseigne affichée seulement si le nom ne la contient pas déjà (« King Jouet » ≠ « King Jouet · King Jouet »). */
const brandLabel = (b, name = '') => (b && b !== 'DÉMO (fictif)' && b !== 'Indépendant' && !fold(name).includes(fold(b).slice(0, 6)) ? b : null);
/** +33388230455 → +33 3 88 23 04 55 ; 0388230455 → 03 88 23 04 55. */
const fmtPhone = (p) => {
  const d = String(p).replace(/[^\d+]/g, '');
  if (/^\+33\d{9}$/.test(d)) return `+33 ${d[3]} ${d.slice(4).match(/\d{2}/g).join(' ')}`;
  if (/^0\d{9}$/.test(d)) return d.match(/\d{2}/g).join(' ');
  return p;
};

function alertCard(s, { distance, inSheet = false } = {}) {
  const t = typeMeta(s.alert_type);
  const src = s.sources?.[0];
  const physical = s.scope === 'physical';
  const ev = eventOf(s.event_slug);
  const facts = [];
  if (s.availability_text) facts.push(`<span class="fact">🗓️ ${esc(s.availability_text)}</span>`);
  if (physical) {
    facts.push(s.time_text ? `<span class="fact">🕐 ${esc(s.time_text)}</span>` : '<span class="fact unknown">🕐 Heure non communiquée</span>');
    facts.push(s.quantity_text ? `<span class="fact">📦 ${esc(s.quantity_text)}</span>` : '<span class="fact unknown">⚠️ Quantité non confirmée</span>');
  }
  if (s.price_text) facts.push(`<span class="fact">💶 ${esc(s.price_text)}</span>`);
  const dist = distance ?? s.distance_km;
  const where = inSheet ? '' : `<div class="where">${s.store ? `<span>${physical ? '🏪' : '🌐'} <strong>${esc(s.store.name)}</strong></span>` : ''}${physical && s.store ? `<span>📍 ${esc(s.store.city || '[ville à fournir]')}</span>` : ''}${dist != null ? `<span class="num">${km(dist)}</span>` : ''}${ev ? `<span>${ev.emoji} ${esc(ev.name)}</span>` : ''}</div>`;
  const srcUrl = safeUrl(src?.url);
  const clickable = !inSheet && s.store && physical;
  return `<article class="alert${clickable ? ' clickable' : ''}${s.status === 'retracted' ? ' retracted' : ''}" id="alert-${s.id}" style="--c:${TYPE_HEX[s.alert_type] || TYPE_HEX.INFORMATION}" ${clickable ? `data-store="${s.store.id}" tabindex="0" role="link" aria-label="${esc(`${t.label} : ${s.product_name}, ${s.store.name}`)}"` : ''}>
    <div class="alert-top"><span class="type">${esc(t.label)}</span>${s.demo ? '<span class="pill demo">DÉMO</span>' : ''}<time class="when" datetime="${esc(s.detected_at)}" title="${esc(fullDate(s.detected_at))}">${esc(relTime(s.detected_at))}</time></div>
    <h3>${esc(s.product_name)}</h3>
    ${where}
    ${facts.length ? `<div class="facts">${facts.join('')}</div>` : ''}
    <div class="src">${relPill(s.reliability)}<span>${src ? (srcUrl ? `<a href="${esc(srcUrl)}" target="_blank" rel="noopener nofollow">${esc(src.label || 'Source')} ${ICONS.ext}</a>` : esc(src.label || 'Source')) : '[source à fournir]'}${src?.published_at ? ` · ${esc(relTime(src.published_at))}` : ''}</span>${s.sources?.length > 1 ? `<span>+${s.sources.length - 1} source(s)</span>` : ''}</div>
    ${s.reliability === 'RUMEUR' ? '<div class="warn">⚠️ Rumeur non vérifiée : ne vous déplacez pas sur cette seule base.</div>' : ''}
  </article>`;
}

// =============== Navigation ===============
function setView(view) {
  S.view = view;
  $$('.nav a').forEach((a) => (a.dataset.view === view ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  $$('main > .view').forEach((v) => { v.hidden = v.id !== `view-${view}`; });
  if (view === 'feed') { S.unseen.feed = 0; badge('#feed-count', 0); }
  if (view === 'me') { S.unseen.me = 0; badge('#me-count', 0); }
  if (view === 'map') requestAnimationFrame(() => S.map?.invalidateSize());
  else closeSheet(false);
}
function badge(sel, n) { const b = $(sel); b.hidden = !n; b.textContent = n > 9 ? '9+' : n; }

async function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  let m;
  if ((m = h.match(/^\/?magasin[-/](\d+)$/))) { setView('map'); openStore(Number(m[1])); return; }
  if ((m = h.match(/^\/?(?:signal|alerte)[-/](\d+)$/))) {
    try {
      const s = await api(`/api/signals/${m[1]}`);
      if (s.store && s.scope === 'physical') { setView('map'); openStore(s.store.id); }
      else { setView('feed'); requestAnimationFrame(() => $(`#alert-${s.id}`)?.scrollIntoView({ block: 'center' })); }
    } catch { setView('feed'); toast('Alerte introuvable ou retirée.'); }
    return;
  }
  setView(h.startsWith('/alertes') ? 'feed' : h.startsWith('/mes-alertes') ? 'me' : 'map');
}

// =============== Carte ===============
function initMap() {
  if (!window.L) { $('#map').innerHTML = '<div class="empty" style="margin:16px"><strong>Carte indisponible</strong>La liste reste utilisable.</div>'; return; }
  const map = L.map('map', { zoomSnap: 0.25, zoomControl: true, attributionControl: true });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  const dots = L.canvas({ padding: 0.5 });
  const pts = S.communes.filter((c) => c.lat != null);
  for (const c of pts) L.circleMarker([c.lat, c.lon], { renderer: dots, radius: c.priority ? 2.2 : 1.5, weight: 0, fillColor: c.priority ? '#36506d' : '#223245', fillOpacity: 1, interactive: false }).addTo(map);
  S.bounds = pts.length ? L.latLngBounds(pts.map((c) => [c.lat, c.lon])).pad(0.02) : L.latLngBounds([[48.12, 6.94], [49.08, 8.23]]);
  map.fitBounds(S.bounds);
  S.pins = L.layerGroup().addTo(map);
  map.on('click', () => closeSheet());
  S.map = map;
}

function fromPoint() {
  if (S.from === 'here') return S.here;
  const c = S.byCode.get(S.from); return c?.lat != null ? c : null;
}
function fromParam() { return S.from === 'here' && S.here ? `${S.here.lat},${S.here.lon}` : S.from; }

async function loadStores() {
  const qs = new URLSearchParams();
  if (S.event) qs.set('event', S.event);
  if (S.from) qs.set('from', fromParam());
  S.allStores = await api(`/api/stores?${qs}`);
  applyStoreFilters();
  renderPulse();
  updatePreview();
}

function applyStoreFilters() {
  const inRadius = (s) => !S.radius || !S.from || (s.distance_km != null && s.distance_km <= S.radius);
  S.zoneStores = S.allStores.filter(inRadius);
  S.stores = S.zoneStores.filter((s) => !S.statusFilter || s.status === S.statusFilter);
  S.stores.sort((a, b) => (S.from ? (a.distance_km ?? 1e9) - (b.distance_km ?? 1e9) : STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.name.localeCompare(b.name, 'fr')));
  renderStatusChips(); renderPins(); renderList();
}

function renderPulse() {
  const ev = eventOf(S.event);
  $('#map-event').textContent = ev ? ev.name : 'Pokémon TCG';
  const recent = S.signals.find((s) => s.scope === 'physical' && s.alert_type !== 'RUPTURE' && (!S.event || s.event_slug === S.event));
  const n = S.allStores.length;
  $('#pulse-sub').innerHTML = n
    ? `<strong>${n}</strong> magasins surveillés dans le 67${recent ? ` · dernière alerte <strong>${esc(relTime(recent.detected_at))}</strong>${recent.store?.city ? ` à ${esc(recent.store.city)}` : ''}` : ' · aucune alerte récente'}.`
    : 'Aucun magasin en base pour l’instant.';
}

function renderStatusChips() {
  const counts = { confirmed: 0, check: 0, out: 0, none: 0 };
  for (const s of S.zoneStores) counts[s.status]++;
  const chip = (key, label, n, c) => `<button type="button" class="chip" data-status="${key}" aria-pressed="${S.statusFilter === key}">${c ? `<span class="dot" style="--c:${c}"></span>` : ''}${esc(label)} <span class="n">${n}</span></button>`;
  $('#status-chips').innerHTML = chip('', 'Tous', S.zoneStores.length)
    + chip('confirmed', 'Stock confirmé', counts.confirmed, STATUS_HEX.confirmed) + chip('check', 'À vérifier', counts.check, STATUS_HEX.check)
    + chip('out', 'Rupture', counts.out, STATUS_HEX.out) + chip('none', 'Sans signal', counts.none, STATUS_HEX.none);
}

function pinIcon(s) {
  const live = s.latest && s.status !== 'none' && Date.now() - Date.parse(s.latest.detected_at) < 6 * 3600e3;
  return L.divIcon({ className: 'pin-wrap', iconSize: [30, 30], html: `<span class="pin is-${s.status}${live ? ' is-live' : ''}${S.selected === s.id ? ' is-selected' : ''}" style="--c:${STATUS_HEX[s.status]}"></span>` });
}
function renderPins() {
  if (!S.map) return;
  S.pins.clearLayers(); S.markers.clear();
  if (S.circle) { S.circle.remove(); S.circle = null; }
  const c = fromPoint();
  if (c && S.radius) S.circle = L.circle([c.lat, c.lon], { radius: S.radius * 1000, color: '#5ad1ff', weight: 1.5, dashArray: '4 6', fillColor: '#5ad1ff', fillOpacity: 0.05, interactive: false }).addTo(S.map);
  for (const s of S.stores) {
    if (s.lat == null) continue;
    const mk = L.marker([s.lat, s.lon], { icon: pinIcon(s), keyboard: true, title: s.name, riseOnHover: true, zIndexOffset: (3 - STATUS_ORDER[s.status]) * 100 })
      .bindTooltip(`${esc(s.name)}${s.demo ? ' · DÉMO' : ''}`, { direction: 'top', offset: [0, -10] })
      .on('click', (e) => { L.DomEvent.stopPropagation(e); openStore(s.id); });
    mk.addTo(S.pins); S.markers.set(s.id, mk);
  }
}

function renderList() {
  const list = $('#store-list');
  if (!S.stores.length) {
    list.innerHTML = `<div class="empty"><strong>Aucun magasin ici</strong>${S.allStores.length ? 'Élargissez le rayon ou retirez le filtre de statut.' : 'La base magasins est vide : lancer l’import OpenStreetMap.'}</div>`;
    return;
  }
  list.innerHTML = S.stores.slice(0, S.listLimit).map((s) => `<button type="button" class="store-item" data-store="${s.id}" aria-current="${S.selected === s.id}">
      <span class="sdot" style="--c:${STATUS_HEX[s.status]}"></span>
      <span class="name">${esc(s.name)}</span>
      <span class="dist">${s.distance_km != null ? km(s.distance_km) : ''}</span>
      <span class="meta">${esc([brandLabel(s.brand, s.name), STORE_TYPES[s.store_type], s.city].filter(Boolean).join(' · '))}${s.demo ? ' <span class="pill demo">DÉMO</span>' : ''}</span>
      <span class="last">${s.latest ? `<span style="color:${TYPE_HEX[s.latest.alert_type]};font-weight:700">${esc(typeMeta(s.latest.alert_type).label)}</span><span>${esc(s.latest.product_name)}</span><span class="faint">${esc(relTime(s.latest.detected_at))}</span>` : `<span class="faint">${esc(S.meta.storeStatus[s.status].label)}</span>`}</span>
    </button>`).join('')
    + (S.stores.length > S.listLimit ? `<button type="button" class="btn sm list-more" id="list-more">Afficher plus (${S.stores.length - S.listLimit} restants)</button>` : '');
}

function selectPin(id) {
  const prev = S.selected; S.selected = id;
  for (const sid of [prev, id]) {
    const mk = S.markers.get(sid); const st = S.stores.find((x) => x.id === sid);
    if (mk && st) mk.setIcon(pinIcon(st));
  }
  $$('.store-item').forEach((b) => b.setAttribute('aria-current', String(Number(b.dataset.store) === id)));
}

async function openStore(id) {
  const qs = new URLSearchParams();
  if (S.from) qs.set('from', fromParam());
  if (S.event) qs.set('event', S.event);
  let s;
  try { s = await api(`/api/stores/${id}?${qs}`); } catch (e) { toast(e.message); return; }
  if (S.view !== 'map') setView('map');
  selectPin(id);
  const week = parseHours(s.opening_hours);
  const open = openState(week);
  const lines = weekLines(week);
  const recent = s.signals.filter((x) => x.alert_type !== 'RUPTURE' && x.status === 'published').slice(0, 2);
  const phone = s.phone ? s.phone.replace(/[^\d+]/g, '') : null;
  const site = safeUrl(s.url);
  const dest = s.lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}` : null;
  const cats = S.meta.categories;
  const sheet = $('#sheet');
  sheet.innerHTML = `
    <button class="grab" type="button" aria-label="Fermer la fiche"></button>
    <div class="sheet-head">
      <div><h2>${esc(s.name)}</h2><div class="sub">${esc([brandLabel(s.brand, s.name), STORE_TYPES[s.store_type], s.city].filter(Boolean).join(' · '))}${s.demo ? '<span class="pill demo">DÉMO — magasin fictif</span>' : ''}</div></div>
      <button class="icon-btn" type="button" data-close aria-label="Fermer">${ICONS.close}</button>
    </div>
    <div class="statusbar">
      <span class="status" style="--c:${STATUS_HEX[s.status]}">${esc(S.meta.storeStatus[s.status].label)}</span>
      ${open ? `<span class="open-state ${open.open ? 'open' : 'closed'}">${esc(open.label)}</span>` : ''}
      ${s.distance_km != null ? `<span class="muted num">${km(s.distance_km)}${s.geo_precision === 'commune' ? ' (approx.)' : ''}</span>` : ''}
    </div>
    <div class="actions">
      <a class="action" ${dest ? `href="${dest}" target="_blank" rel="noopener"` : 'aria-disabled="true"'}>${ICONS.route}Itinéraire</a>
      <a class="action" ${phone ? `href="tel:${esc(phone)}"` : 'aria-disabled="true"'}>${ICONS.phone}Appeler</a>
      <a class="action" ${site ? `href="${esc(site)}" target="_blank" rel="noopener"` : 'aria-disabled="true"'}>${ICONS.web}Site</a>
      <button class="action" type="button" data-share>${ICONS.share}Partager</button>
    </div>
    <section class="first" style="margin-top:14px"><h3>Dernières alertes</h3>${recent.length ? `<div class="feed">${recent.map((x) => alertCard({ ...x, scope: 'physical' }, { inSheet: true })).join('')}</div>` : '<p class="muted small" style="margin:0">Aucune alerte publiée pour ce magasin.</p>'}</section>
    <section><h3>Infos pratiques</h3><dl class="kv">
      <dt>Adresse</dt><dd>${esc([s.address, [s.postcode, s.city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || '[à fournir]')}</dd>
      <dt>Horaires</dt><dd>${lines.length ? `<ul class="hours">${lines.map((l) => `<li class="${l.today ? 'today' : ''}"><span>${esc(l.days)}</span><span>${esc(l.text)}</span></li>`).join('')}</ul>` : s.opening_hours ? esc(s.opening_hours) : '<span class="muted">non publiés</span>'}${s.opening_hours && !s.demo ? '<div class="faint small">Source : OpenStreetMap — à vérifier</div>' : ''}</dd>
      ${s.phone ? `<dt>Téléphone</dt><dd><a href="tel:${esc(phone)}">${esc(fmtPhone(s.phone))}</a></dd>` : ''}
    </dl></section>
    <section><h3>Produits potentiellement vendus</h3><div class="chips">${(s.products || []).map((p) => `<span class="pill" style="background:var(--surface-2)">${esc(cats[p] || p)}</span>`).join('') || '<span class="muted small">—</span>'}</div>
      <p class="faint small" style="margin:8px 0 0">Estimation selon le type de magasin, jamais une garantie de stock.</p></section>
    <section><h3>Historique des stocks</h3>${s.signals.length ? `<ol class="timeline">${s.signals.slice(0, 12).map((x) => `<li style="--c:${TYPE_HEX[x.alert_type]}"><time datetime="${esc(x.detected_at)}">${esc(fullDate(x.detected_at))}</time><span><strong>${esc(typeMeta(x.alert_type).label)}</strong> · ${esc(x.product_name)}</span><span>${relPill(x.reliability)}</span></li>`).join('')}</ol>` : '<p class="muted small" style="margin:0">Pas encore d’historique.</p>'}</section>
    <section><h3>Sources</h3>${s.sources.length ? `<ul class="timeline">${s.sources.map((x) => { const u = safeUrl(x.url); return `<li><time>${esc(fullDate(x.published_at || x.added_at))}</time><span>${u ? `<a href="${esc(u)}" target="_blank" rel="noopener nofollow">${esc(x.label || u)} ${ICONS.ext}</a>` : esc(x.label || '')}</span><span class="muted">${esc(S.meta.sourceKinds[x.kind]?.label || x.kind)}</span></li>`; }).join('')}</ul>` : '<p class="muted small" style="margin:0">Aucune source enregistrée.</p>'}
      <p class="faint small" style="margin:10px 0 0">Fiche : ${esc(s.source || 'saisie admin')}${s.source_ref?.startsWith('osm:') ? ` · <a href="https://www.openstreetmap.org/${esc(s.source_ref.slice(4))}" target="_blank" rel="noopener">${esc(s.source_ref)}</a>` : ''}</p></section>
    <section><details><summary class="btn sm" style="display:inline-flex">Signaler une information</summary>
      <form id="report-form" class="form-grid" style="margin-top:12px">
        <label class="field">Produit<input type="text" name="product_name" required maxlength="160" placeholder="ETB Pokémon 30 ans"></label>
        <label class="field">Type<select name="alert_type">${['ARRIVAGE', 'SORTIE', 'REASSORT', 'INFORMATION', 'RUPTURE'].map((k) => `<option value="${k}">${typeMeta(k).emoji} ${esc(typeMeta(k).label)}</option>`).join('')}</select></label>
        <label class="field">Lien vers la source publique (optionnel)<input type="url" name="url" placeholder="https://…"></label>
        <label class="field">Ce que vous avez vu<textarea name="details" maxlength="500" placeholder="Quoi, quand, où dans le magasin"></textarea></label>
        <input type="text" name="website" tabindex="-1" autocomplete="off" hidden>
        <button class="btn" type="submit">Envoyer en modération</button>
        <p class="faint small" style="margin:0">Publié comme « rumeur » seulement après relecture.</p>
      </form></details></section>`;
  sheet.hidden = false;
  sheet.scrollTop = 0;
  sheet.querySelector('[data-close]').onclick = () => closeSheet();
  sheet.querySelector('.grab').onclick = () => closeSheet();
  sheet.querySelector('[data-share]').onclick = () => share(s);
  $('#report-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try { await api('/api/reports', { method: 'POST', body: { ...f, store_id: s.id } }); e.target.reset(); toast('Merci ! Signalement envoyé en modération.'); } catch (err) { toast(err.message); }
  };
  if (location.hash !== `#/magasin/${id}`) history.replaceState(null, '', `#/magasin/${id}`);
  if (S.map && s.lat != null && S.mode === 'map') {
    const z = Math.max(S.map.getZoom(), 12);
    const desktop = matchMedia('(min-width: 1000px)').matches;
    const target = S.map.project([s.lat, s.lon], z).add(desktop ? [200, 0] : [0, Math.min(200, innerHeight * 0.22)]);
    S.map.flyTo(S.map.unproject(target, z), z, { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 0.6 });
  }
}

function closeSheet(updateHash = true) {
  const sheet = $('#sheet');
  if (sheet.hidden) return;
  sheet.hidden = true;
  selectPin(null);
  if (updateHash && location.hash.startsWith('#/magasin')) history.replaceState(null, '', '#/carte');
}

async function share(s) {
  const url = `${location.origin}${location.pathname}#/magasin/${s.id}`;
  try {
    if (navigator.share) await navigator.share({ title: 'VIGIE', text: `${s.name} — ${S.meta.storeStatus[s.status].label}`, url });
    else { await navigator.clipboard.writeText(url); toast('Lien copié.'); }
  } catch { /* partage annulé */ }
}

// Recherche magasins + communes
function bindSearch() {
  const input = $('#search'); const box = $('#suggest');
  const close = () => { box.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    if (q.length < 2) return close();
    const stores = S.allStores.filter((s) => `${s.name} ${s.brand || ''} ${s.city || ''}`.toLowerCase().includes(q)).slice(0, 6);
    const towns = S.communes.filter((c) => c.name.toLowerCase().includes(q) || c.postcodes.some((p) => p.startsWith(q))).slice(0, 5);
    box.innerHTML = [
      ...stores.map((s) => `<button type="button" role="option" data-store="${s.id}"><span class="sdot" style="--c:${STATUS_HEX[s.status]};margin:0"></span><span>${esc(s.name)}<small>${esc(s.city || '')} · ${esc(S.meta.storeStatus[s.status].label)}</small></span></button>`),
      ...towns.map((c) => `<button type="button" role="option" data-town="${c.code}"><span aria-hidden="true">📍</span><span>${esc(c.name)}<small>${esc(c.postcodes.join(', '))} · magasins autour</small></span></button>`),
    ].join('') || '<p class="muted small" style="margin:10px">Aucun résultat dans le 67.</p>';
    box.hidden = false; input.setAttribute('aria-expanded', 'true');
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); if (e.key === 'ArrowDown') { e.preventDefault(); box.querySelector('button')?.focus(); } });
  box.addEventListener('keydown', (e) => {
    const items = $$('button', box); const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[Math.min(i + 1, items.length - 1)]?.focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); (i <= 0 ? input : items[i - 1]).focus(); }
    if (e.key === 'Escape') { close(); input.focus(); }
  });
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    close(); input.value = '';
    if (b.dataset.store) openStore(Number(b.dataset.store));
    else { setFrom(b.dataset.town); if (!S.radius) setRadius(10); else { const c = S.byCode.get(b.dataset.town); S.map?.flyTo([c.lat, c.lon], 12); } }
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.search-row')) { close(); $('#city-suggest').hidden = true; } });
}

async function setFrom(code) { S.from = code; if (code !== 'here') store.set('vigie.from', code); $('#from').value = code; await loadStores(); }
function setRadius(r) {
  S.radius = r; store.set('vigie.radius', r);
  $$('#radius-chips .chip').forEach((c) => c.setAttribute('aria-pressed', String(Number(c.dataset.r || 0) === r)));
  $('#radius-select').value = String(r || 0);
  applyStoreFilters();
  if (S.map) { if (S.circle) S.map.flyToBounds(S.circle.getBounds().pad(0.05), { duration: 0.5 }); else if (!r) S.map.flyToBounds(S.bounds, { duration: 0.5 }); }
}

function locate() {
  if (!navigator.geolocation) return toast('Géolocalisation indisponible sur cet appareil.');
  toast('Localisation…');
  navigator.geolocation.getCurrentPosition(async (p) => {
    S.here = { lat: Math.round(p.coords.latitude * 1000) / 1000, lon: Math.round(p.coords.longitude * 1000) / 1000 };
    if (!$('#from option[value="here"]')) $('#from').insertAdjacentHTML('afterbegin', '<option value="here">◎ Ma position</option>');
    await setFrom('here');
    setRadius(S.radius || 20);
    toast('Magasins triés par distance depuis votre position.');
  }, () => toast('Position refusée : choisissez une ville.'), { timeout: 10000, maximumAge: 600000 });
}

// =============== Fil d'alertes ===============
async function loadSignals() {
  S.signals = await api('/api/signals?limit=200');
  renderFeed(); renderPulse(); updatePreview();
}
function feedFilter(s) {
  return s.alert_type !== 'RUPTURE' && (!S.scope || s.scope === S.scope) && (!S.event || s.event_slug === S.event)
    && (!S.types.size || S.types.has(s.alert_type)) && (!S.hideRumors || s.reliability !== 'RUMEUR');
}
function renderFeed() {
  const list = S.signals.filter(feedFilter);
  if (!list.length) { $('#feed').innerHTML = '<div class="empty"><strong>Rien pour l’instant</strong>Aucune alerte ne correspond à ces filtres. Les nouvelles apparaissent ici en direct.</div>'; return; }
  let html = ''; let day = null;
  for (const s of list) {
    const k = dayKey(s.detected_at);
    if (k !== day) { day = k; html += `<h2 class="day">${esc(dayLabel(s.detected_at))}</h2>`; }
    html += alertCard(s);
  }
  $('#feed').innerHTML = html;
}
function renderTypeChips() {
  $('#type-chips').innerHTML = Object.entries(S.meta.alertTypes).filter(([, t]) => !t.silent)
    .map(([k, t]) => `<button type="button" class="chip" data-type="${k}" aria-pressed="${S.types.has(k)}"><span class="dot" style="--c:${TYPE_HEX[k]}"></span>${esc(t.label)}</button>`).join('');
}

// =============== Mes alertes ===============
const PRESETS = [
  { id: 'stras10', ico: '🏙️', title: 'Strasbourg + 10 km', desc: 'Magasins à moins de 10 km du centre', apply: (F) => { F.all = false; F.cities = new Set(); F.radius = 10; F.center = '67482'; F.centerLat = F.centerLon = null; } },
  { id: 'ems', ico: '🚋', title: 'Eurométropole', desc: 'Les 33 communes de l’agglomération', apply: (F) => { F.all = false; F.radius = null; F.cities = new Set(S.communes.filter((c) => c.epci === EMS).map((c) => c.code)); } },
  { id: 'all', ico: '🗺️', title: 'Tout le Bas-Rhin', desc: 'Toutes les alertes du 67', apply: (F) => { F.all = true; F.cities = new Set(); F.radius = null; } },
  { id: 'online', ico: '🌐', title: 'En ligne seulement', desc: 'Précommandes et réassorts web', apply: (F) => { F.all = false; F.cities = new Set(); F.radius = null; F.online = true; } },
];

function subFromForm() {
  const F = S.form; const f = $('#sub-form');
  return {
    name: f.name.value || null, all_department: F.all, cities: F.all ? [] : [...F.cities], radius_km: F.radius,
    center_code: F.radius && F.centerLat == null ? F.center : null, center_lat: F.radius ? F.centerLat : null, center_lon: F.radius ? F.centerLon : null,
    events: [...F.events], types: [...F.types], min_reliability: F.rel, online: F.online,
  };
}

function renderSubForm() {
  const F = S.form; const f = $('#sub-form');
  $('#presets').innerHTML = PRESETS.map((p) => `<button type="button" class="preset" data-preset="${p.id}" aria-pressed="${F.preset === p.id}"><span class="ico" aria-hidden="true">${p.ico}</span><strong>${esc(p.title)}</strong><span>${esc(p.desc)}</span></button>`).join('');
  f.all_department.checked = F.all;
  $('#cities-block').style.opacity = F.all ? '.45' : '';
  const prio = S.communes.filter((c) => c.priority);
  const selected = [...F.cities].map((c) => S.byCode.get(c)).filter(Boolean);
  const others = prio.filter((c) => !F.cities.has(c.code));
  const shown = F.showAllCities ? others : others.slice(0, 12);
  $('#city-chips').innerHTML = [...selected, ...shown].map((c) => `<button type="button" class="chip" data-city="${c.code}" aria-pressed="${F.cities.has(c.code)}" ${F.all ? 'disabled' : ''}>${F.cities.has(c.code) ? '✓ ' : ''}${esc(c.name)}</button>`).join('')
    + (others.length > shown.length ? `<button type="button" class="chip add" data-more>+ ${others.length - shown.length} communes</button>` : '');
  $('#sub-radius').innerHTML = [`<button type="button" class="chip" data-r="" aria-pressed="${!F.radius}">Aucun</button>`, ...S.meta.radii.map((r) => `<button type="button" class="chip" data-r="${r}" aria-pressed="${F.radius === r}">${r} km</button>`)].join('');
  $('#center-row').hidden = !F.radius;
  $('#center-code').value = F.center;
  $('#sub-events').innerHTML = S.meta.events.map((e) => `<button type="button" class="chip" data-ev="${e.slug}" aria-pressed="${F.events.has(e.slug)}" ${e.active ? '' : 'disabled title="Bientôt"'}>${e.emoji} ${esc(e.name)}${e.active ? '' : ' · bientôt'}</button>`).join('');
  $('#sub-types').innerHTML = Object.entries(S.meta.alertTypes).filter(([, t]) => !t.silent).map(([k, t]) => `<button type="button" class="chip" data-type="${k}" aria-pressed="${F.types.has(k)}"><span class="dot" style="--c:${TYPE_HEX[k]}"></span>${esc(t.label)}</button>`).join('');
  $('#rel-list').innerHTML = [...S.meta.reliabilityOrder].reverse().map((r) => { const m = S.meta.reliability[r]; return `<label class="rel-opt"><input type="radio" name="rel" value="${r}" ${F.rel === r ? 'checked' : ''}><strong>${m.emoji} ${r === 'RUMEUR' ? 'Tout, rumeurs comprises' : `${esc(m.label)}${r === 'CONFIRME' ? ' uniquement' : ' et plus fiable'}`}</strong><span>${esc(m.desc)}</span></label>`; }).join('');
  f.online.checked = F.online;
  if (isDemo) { f.discord_webhook.disabled = true; f.discord_webhook.placeholder = 'Disponible sur la version serveur'; }
  updatePreview();
}

function updatePreview() {
  if (!S.meta || !$('#preview')) return;
  const sub = { ...subFromForm(), active: true };
  const geoOnly = { ...sub, events: [], types: [], min_reliability: 'RUMEUR' };
  const probe = { status: 'published', scope: 'physical', alert_type: 'ARRIVAGE', reliability: 'CONFIRME' };
  const covered = S.allStores.filter((st) => matchSubscription(geoOnly, probe, st, S.byCode).ok).length;
  const week = Date.now() - 7 * 86400e3;
  const storesById = new Map(S.allStores.map((x) => [x.id, x]));
  const hits = S.signals.filter((s) => Date.parse(s.detected_at) >= week && matchSubscription(sub, s, storesById.get(s.store?.id), S.byCode).ok).length;
  const hasZone = sub.all_department || sub.cities.length || sub.radius_km || sub.online;
  $('#preview').innerHTML = hasZone
    ? `<strong>${covered}</strong> magasin${covered > 1 ? 's' : ''} couvert${covered > 1 ? 's' : ''}${sub.online ? ' + en ligne' : ''}<br><strong>${hits}</strong> alerte${hits > 1 ? 's' : ''} ces 7 derniers jours`
    : 'Choisissez une zone';
  $('#sub-save').disabled = !hasZone;
  $('#sub-save').textContent = S.sub ? 'Mettre à jour' : 'Activer';
}

function bindSubForm() {
  const F = S.form; const f = $('#sub-form');
  const rerender = () => { F.preset = null; renderSubForm(); };
  $('#presets').onclick = (e) => { const b = e.target.closest('[data-preset]'); if (!b) return; const p = PRESETS.find((x) => x.id === b.dataset.preset); p.apply(F); F.preset = p.id; renderSubForm(); };
  f.all_department.onchange = (e) => { F.all = e.target.checked; rerender(); };
  $('#city-chips').onclick = (e) => {
    const b = e.target.closest('.chip'); if (!b || b.disabled) return;
    if (b.dataset.more !== undefined) { F.showAllCities = true; renderSubForm(); return; }
    F.cities.has(b.dataset.city) ? F.cities.delete(b.dataset.city) : F.cities.add(b.dataset.city); rerender();
  };
  $('#sub-radius').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; F.radius = b.dataset.r ? Number(b.dataset.r) : null; rerender(); };
  $('#center-code').onchange = (e) => { F.center = e.target.value; F.centerLat = F.centerLon = null; $('#geo-note').hidden = true; rerender(); };
  $('#sub-events').onclick = (e) => { const b = e.target.closest('.chip'); if (!b || b.disabled) return; F.events.has(b.dataset.ev) ? F.events.delete(b.dataset.ev) : F.events.add(b.dataset.ev); rerender(); };
  $('#sub-types').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; F.types.has(b.dataset.type) ? F.types.delete(b.dataset.type) : F.types.add(b.dataset.type); if (!F.types.size) toast('Aucun type coché = tous les types.'); rerender(); };
  $('#rel-list').onchange = (e) => { F.rel = e.target.value; updatePreview(); };
  f.online.onchange = (e) => { F.online = e.target.checked; rerender(); };
  f.name.oninput = () => updatePreview();
  $('#use-geo').onclick = () => {
    if (!navigator.geolocation) return toast('Géolocalisation indisponible.');
    navigator.geolocation.getCurrentPosition((p) => {
      F.centerLat = Math.round(p.coords.latitude * 1000) / 1000; F.centerLon = Math.round(p.coords.longitude * 1000) / 1000;
      if (!F.radius) F.radius = 20;
      $('#geo-note').hidden = false; $('#geo-note').textContent = `Centre : votre position à ~100 m près (${F.centerLat}, ${F.centerLon}).`;
      rerender();
    }, () => toast('Position refusée.'), { timeout: 10000, maximumAge: 600000 });
  };
  const cs = $('#city-search'); const box = $('#city-suggest');
  cs.oninput = () => {
    const q = cs.value.trim().toLowerCase();
    if (q.length < 2) { box.hidden = true; return; }
    const res = S.communes.filter((c) => c.name.toLowerCase().includes(q) || c.postcodes.some((p) => p.startsWith(q))).slice(0, 8);
    box.innerHTML = res.map((c) => `<button type="button" data-city="${c.code}"><span aria-hidden="true">📍</span><span>${esc(c.name)}<small>${esc(c.postcodes.join(', '))}</small></span></button>`).join('') || '<p class="muted small" style="margin:10px">Commune du 67 introuvable.</p>';
    box.hidden = false;
  };
  box.onclick = (e) => { const b = e.target.closest('[data-city]'); if (!b) return; F.cities.add(b.dataset.city); F.all = false; cs.value = ''; box.hidden = true; rerender(); };
  const nt = $('#notif-toggle');
  const notifState = () => {
    if (!('Notification' in window)) { nt.disabled = true; $('#notif-state').textContent = 'Non pris en charge par ce navigateur'; return; }
    nt.checked = Notification.permission === 'granted' && store.get('vigie.notif', false);
    $('#notif-state').textContent = Notification.permission === 'denied' ? 'Bloquées dans les réglages du navigateur' : nt.checked ? 'Activées sur cet appareil (VIGIE ouvert)' : 'Pendant que VIGIE est ouvert';
  };
  nt.onchange = async () => {
    if (nt.checked && Notification.permission !== 'granted') { const p = await Notification.requestPermission(); if (p !== 'granted') nt.checked = false; }
    store.set('vigie.notif', nt.checked); notifState();
  };
  notifState();
  f.onsubmit = saveSub;
}

async function saveSub(e) {
  e.preventDefault();
  const body = subFromForm();
  const hook = $('#sub-form').discord_webhook.value.trim();
  if (hook) body.discord_webhook = hook;
  const btn = $('#sub-save'); btn.disabled = true;
  try {
    if (S.sub) S.subData = await api(`/api/subscriptions/${S.sub.id}`, { method: 'PUT', body, headers: { 'x-sub-token': S.sub.token } });
    else {
      const r = await api('/api/subscriptions', { method: 'POST', body });
      S.sub = { id: r.id, token: r.token }; store.set(SUB_KEY, S.sub); S.subData = r.subscription; connectSubStream();
    }
    $('#sub-form').discord_webhook.value = '';
    toast('Alertes enregistrées ✓');
    renderSummary(); loadMyFeed();
    if (!matchMedia('(min-width: 1100px)').matches) $('#sub-summary').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) { toast(err.message); } finally { btn.disabled = false; updatePreview(); }
}

function renderSummary() {
  const d = S.subData; const box = $('#sub-summary');
  if (!d) { box.hidden = true; return; }
  const zones = [];
  if (d.all_department) zones.push('🗺️ Tout le Bas-Rhin');
  for (const c of d.cities.slice(0, 8)) zones.push(`📍 ${esc(S.byCode.get(c)?.name || c)}`);
  if (d.cities.length > 8) zones.push(`+ ${d.cities.length - 8} communes`);
  if (d.radius_km) zones.push(`📏 ${d.radius_km} km autour de ${d.center_lat != null ? 'ma position' : esc(S.byCode.get(d.center_code)?.name || '?')}`);
  if (d.online) zones.push('🌐 En ligne');
  box.hidden = false;
  box.innerHTML = `<div class="eyebrow">Alertes actives${isDemo ? ' · démo' : ''}</div><h2>${esc(d.name || 'Mes alertes')}</h2>
    <div class="chips">${zones.map((z) => `<span class="pill" style="background:var(--surface-2);font-weight:600">${z}</span>`).join('')}</div>
    <p class="muted small" style="margin:0">Fiabilité minimale : ${relPill(d.min_reliability)} · ${d.events.length ? d.events.map((e) => esc(eventOf(e)?.name || e)).join(', ') : 'tous les événements actifs'}${d.discord_webhook_set ? ' · Discord ✓' : ''}</p>
    <div class="row"><button class="btn sm danger" type="button" id="sub-delete">Désactiver mes alertes</button></div>`;
  $('#sub-delete').onclick = async () => {
    if (!confirm('Désactiver et supprimer vos préférences d’alertes ?')) return;
    try { await api(`/api/subscriptions/${S.sub.id}`, { method: 'DELETE', headers: { 'x-sub-token': S.sub.token } }); } catch { /* déjà supprimé */ }
    S.sub = null; S.subData = null; store.set(SUB_KEY, null); subES?.close();
    renderSummary(); $('#my-feed').innerHTML = '<div class="empty"><strong>Alertes désactivées</strong>Vous pouvez en recréer à tout moment.</div>'; updatePreview();
  };
}

function fillForm(d) {
  const F = S.form;
  Object.assign(F, { all: d.all_department, cities: new Set(d.cities), radius: d.radius_km, center: d.center_code || '67482', centerLat: d.center_lat, centerLon: d.center_lon,
    events: new Set(d.events), types: new Set(d.types.length ? d.types : F.types), rel: d.min_reliability, online: d.online });
  $('#sub-form').name.value = d.name || '';
}

async function loadMyFeed() {
  if (!S.sub) return;
  try {
    const { alerts } = await api(`/api/subscriptions/${S.sub.id}/alerts`, { headers: { 'x-sub-token': S.sub.token } });
    $('#my-feed').innerHTML = alerts.length
      ? `<h2 class="day" style="margin-top:0">Vos alertes</h2>${alerts.slice(0, 50).map((a) => alertCard(a, { distance: a.distance_km })).join('')}`
      : '<div class="empty"><strong>Tout est calme dans vos zones</strong>Les prochaines alertes arriveront ici en direct.</div>';
  } catch (e) { $('#my-feed').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

let subES = null;
function connectSubStream() {
  if (!S.sub) return;
  subES?.close();
  subES = stream({ sub: S.sub.id, token: S.sub.token }, {
    signal: (s) => {
      $('#my-feed .empty')?.remove();
      $(`#my-feed #alert-${s.id}`)?.remove();
      const head = $('#my-feed .day');
      if (head) head.insertAdjacentHTML('afterend', alertCard(s)); else $('#my-feed').insertAdjacentHTML('afterbegin', alertCard(s));
      $(`#my-feed #alert-${s.id}`)?.classList.add('flash');
      if (S.view !== 'me') badge('#me-count', ++S.unseen.me);
      if ('Notification' in window && Notification.permission === 'granted' && store.get('vigie.notif', false)) {
        const t = typeMeta(s.alert_type);
        const n = new Notification(`${t.emoji} ${t.headline} — ${s.store?.city || 'en ligne'}`, { body: `${s.product_name}\nFiabilité : ${S.meta.reliability[s.reliability].label}`, tag: `vigie-${s.id}`, icon: '/icons/icon-192.png' });
        n.onclick = () => { window.focus(); location.hash = `#/alerte/${s.id}`; };
      }
    },
  });
}

function connectLive() {
  const live = $('#live'); const label = live.querySelector('.live-text');
  if (isDemo) { live.className = 'live demo'; label.textContent = 'Démo'; return; }
  let t;
  stream(null, {
    open: () => { live.className = 'live on'; label.textContent = 'En direct'; },
    error: () => { live.className = 'live'; label.textContent = 'Reconnexion…'; },
    signal: (s) => {
      S.signals = [s, ...S.signals.filter((x) => x.id !== s.id)];
      if (feedFilter(s)) {
        renderFeed();
        $(`#alert-${s.id}`)?.classList.add('flash');
        if (S.view !== 'feed') badge('#feed-count', ++S.unseen.feed);
      }
      clearTimeout(t); t = setTimeout(loadStores, 700);
    },
    retracted: (s) => { S.signals = S.signals.map((x) => (x.id === s.id ? { ...x, status: 'retracted' } : x)); renderFeed(); loadStores(); },
  });
}

// =============== Démarrage ===============
async function init() {
  if (isDemo) $('#demo-banner').hidden = false;
  [S.meta, S.communes] = await Promise.all([api('/api/meta'), api('/api/communes')]);
  S.byCode = new Map(S.communes.map((c) => [c.code, c]));
  const active = S.meta.events.filter((e) => e.active);
  S.event = store.get('vigie.event', active[0]?.slug ?? '');
  if (S.event && !active.some((e) => e.slug === S.event)) S.event = active[0]?.slug ?? '';
  $('#event-filter').innerHTML = `${active.map((e) => `<option value="${esc(e.slug)}">${e.emoji} ${esc(e.name)}</option>`).join('')}<option value="">Tous les événements</option>`;
  $('#event-filter').value = S.event;
  if (S.from && !S.byCode.has(S.from)) S.from = '67482';

  const prio = S.communes.filter((c) => c.priority && c.lat != null);
  const others = S.communes.filter((c) => !c.priority && c.lat != null).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const opts = `<optgroup label="Zones prioritaires">${prio.map((c) => `<option value="${c.code}">${esc(c.name)}</option>`).join('')}</optgroup><optgroup label="Autres communes du 67">${others.map((c) => `<option value="${c.code}">${esc(c.name)}</option>`).join('')}</optgroup>`;
  $('#from').innerHTML = `<option value="">Tout le 67</option>${opts}`;
  $('#from').value = S.from;
  $('#center-code').innerHTML = opts;
  $('#radius-select').innerHTML = `<option value="0">Partout</option>${S.meta.radii.map((r) => `<option value="${r}">à ${r} km</option>`).join('')}`;
  $('#radius-select').value = String(S.radius || 0);
  $('#radius-select').onchange = (e) => { const r = Number(e.target.value); if (r && !S.from) { e.target.value = '0'; toast('Choisissez d’abord un point de départ.'); return; } setRadius(r); };
  $('#radius-chips').innerHTML = [`<button type="button" class="chip" data-r="" aria-pressed="${!S.radius}">Partout</button>`, ...S.meta.radii.map((r) => `<button type="button" class="chip" data-r="${r}" aria-pressed="${S.radius === r}">${r} km</button>`)].join('');
  $('#legend').innerHTML = Object.entries(S.meta.storeStatus).map(([k, v]) => `<span style="--c:${STATUS_HEX[k]}">${esc(v.label)}</span>`).join('') + `<span class="faint">· ${S.meta.statusWindowDays} derniers jours</span>`;
  S.form.types = new Set(Object.keys(S.meta.alertTypes).filter((k) => !S.meta.alertTypes[k].silent));
  $('#hide-rumors').checked = S.hideRumors;
  renderTypeChips();

  window.addEventListener('hashchange', route);
  $('#event-filter').onchange = (e) => { S.event = e.target.value; store.set('vigie.event', S.event); loadStores(); renderFeed(); };
  $('#from').onchange = (e) => { if (!e.target.value) { S.from = ''; store.set('vigie.from', ''); loadStores().then(() => setRadius(0)); } else setFrom(e.target.value); };
  $('#radius-chips').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; const r = Number(b.dataset.r || 0); if (r && !S.from) { toast('Choisissez d’abord un point de départ.'); return; } setRadius(r); };
  $('#status-chips').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; S.statusFilter = b.dataset.status; applyStoreFilters(); };
  $('#locate').onclick = locate;
  $('#fit').onclick = () => S.map?.flyToBounds(S.bounds, { duration: 0.5 });
  $('.view-toggle .seg').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    S.mode = b.dataset.mode;
    $$('.view-toggle .seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $('#store-list').dataset.mobileHidden = String(S.mode !== 'list');
    $('#map-area').dataset.mobileHidden = String(S.mode !== 'map');
    if (S.mode === 'map') requestAnimationFrame(() => S.map?.invalidateSize());
  };
  $('#store-list').onclick = (e) => {
    if (e.target.closest('#list-more')) { S.listLimit += 40; renderList(); return; }
    const b = e.target.closest('[data-store]'); if (b) openStore(Number(b.dataset.store));
  };
  $('#scope-seg').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; S.scope = b.dataset.scope; $$('#scope-seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); renderFeed(); };
  $('#type-chips').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; S.types.has(b.dataset.type) ? S.types.delete(b.dataset.type) : S.types.add(b.dataset.type); renderTypeChips(); renderFeed(); };
  $('#hide-rumors').onchange = (e) => { S.hideRumors = e.target.checked; store.set('vigie.hideRumors', S.hideRumors); renderFeed(); };
  document.addEventListener('click', (e) => {
    const card = e.target.closest('.alert[data-store]');
    if (card && !e.target.closest('a')) openStore(Number(card.dataset.store));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSheet();
    if (e.key === 'Enter' && e.target.matches?.('.alert[data-store]')) openStore(Number(e.target.dataset.store));
  });
  bindSearch();
  initMap();
  bindSubForm();
  if (S.sub) {
    try { S.subData = await api(`/api/subscriptions/${S.sub.id}`, { headers: { 'x-sub-token': S.sub.token } }); fillForm(S.subData); renderSummary(); connectSubStream(); }
    catch { S.sub = null; store.set(SUB_KEY, null); }
  }
  renderSubForm();
  await Promise.all([loadStores(), loadSignals()]);
  loadMyFeed();
  connectLive();
  route();
}

init().catch((e) => {
  console.error(e);
  $('#main').insertAdjacentHTML('afterbegin', `<div class="empty"><strong>Chargement impossible</strong>${esc(e.message)}</div>`);
});
