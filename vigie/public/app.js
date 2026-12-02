// VIGIE — interface publique : carte du 67, fil d'alertes, préférences d'alertes.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* stockage indisponible */ } },
};
async function api(path, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
  return data;
}
const fmt = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const fmtDate = (iso) => (iso ? fmt.format(new Date(iso)).replace(' ', ' · ') : '');
const STATUS_COLORS = { confirmed: 'var(--ok)', check: 'var(--warn)', out: 'var(--bad)', none: 'var(--none)' };
const STATUS_HEX = { confirmed: '#2fd17a', check: '#f6c945', out: '#ff5d5d', none: '#d5dbe3' };
const STORE_TYPES = { hypermarche: 'Hyper / supermarché', culture: 'Culture & loisirs', jouets: 'Jouets', 'jeux-video': 'Jeux vidéo', discount: 'Discount', tcg: 'Boutique spécialisée TCG' };

const S = {
  meta: null, communes: [], byCode: new Map(), event: '', from: store.get('vigie.from') ?? '67482', radius: 0, scope: '',
  stores: [], map: null, storeLayer: null, circle: null, markers: new Map(), sub: store.get('vigie.sub'), subData: null,
  form: { cities: new Set(), radius: null, events: new Set(), types: new Set(), center_lat: null, center_lon: null },
};

// ---------- Rendu commun ----------
function badgeType(t) { const m = S.meta.alertTypes[t]; return m ? `<span class="badge t-${t}">${m.emoji} ${esc(m.label)}</span>` : ''; }
function badgeRel(r) { const m = S.meta.reliability[r]; return m ? `<span class="badge r-${r}" title="${esc(m.desc)}">${m.emoji} ${esc(m.label)}</span>` : ''; }
function eventName(slug) { const e = S.meta.events.find((x) => x.slug === slug); return e ? `${e.emoji} ${e.name}` : ''; }

function alertCard(s, { distance } = {}) {
  const src = s.sources?.[0];
  const where = s.store
    ? `<a href="#magasin-${s.store.id}" data-open-store="${s.store.id}">🏪 ${esc(s.store.name)}</a>${s.scope === 'physical' ? ` · 📍 ${esc(s.store.city || '[ville à fournir]')} (67)` : ' · 🌐 en ligne'}`
    : (s.scope === 'online' ? '🌐 En ligne' : '');
  const details = [
    s.availability_text && `🗓️ ${esc(s.availability_text)}`,
    s.scope === 'physical' && `🕐 ${esc(s.time_text || 'Heure non communiquée')}`,
    s.scope === 'physical' && `⚠️ ${esc(s.quantity_text || 'Quantité : information non confirmée')}`,
    s.price_text && `💶 ${esc(s.price_text)}`,
    distance != null && `📏 ${distance} km`,
  ].filter(Boolean).join(' · ');
  return `<article class="alert${s.status === 'retracted' ? ' retracted' : ''}" id="signal-${s.id}">
    <div class="meta">${badgeType(s.alert_type)} ${badgeRel(s.reliability)} ${s.demo ? '<span class="badge demo">DÉMO</span>' : ''}
      <span class="when">${fmtDate(s.detected_at)}</span></div>
    <h3>${esc(s.product_name)}</h3>
    <div class="where">${eventName(s.event_slug)}${where ? ` · ${where}` : ''}</div>
    ${details ? `<div class="where">${details}</div>` : ''}
    <div class="src">📢 ${src ? `${src.url ? `<a href="${esc(src.url)}" target="_blank" rel="noopener nofollow">${esc(src.label || 'Source')}</a>` : esc(src.label || 'Source')}${src.published_at ? ` — publiée le ${fmtDate(src.published_at)}` : ''}` : '[source à fournir]'}${s.sources?.length > 1 ? ` · +${s.sources.length - 1} source(s)` : ''}${s.reliability_reason ? ` · <span title="Pourquoi ce niveau">${esc(s.reliability_reason)}</span>` : ''}</div>
    ${s.reliability === 'RUMEUR' ? '<div class="notice">Rumeur non vérifiée : ne vous déplacez pas sur cette seule base.</div>' : ''}
  </article>`;
}

function toast(msg) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; t.setAttribute('role', 'status');
  document.body.append(t); setTimeout(() => t.remove(), 3500);
}

// ---------- Onglets / routage ----------
function show(view) {
  $$('.tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === view)));
  $$('main > .view').forEach((v) => { v.hidden = v.id !== `view-${view}`; });
  if (view === 'map' && S.map) setTimeout(() => S.map.invalidateSize(), 50);
}
async function route() {
  const h = location.hash.slice(1);
  let m;
  if ((m = h.match(/^magasin-(\d+)$/))) { show('map'); openStore(Number(m[1])); }
  else if ((m = h.match(/^signal-(\d+)$/))) {
    try {
      const s = await api(`/api/signals/${m[1]}`);
      if (s.store && s.scope === 'physical') { show('map'); openStore(s.store.id); }
      else { show('feed'); setTimeout(() => $(`#signal-${s.id}`)?.scrollIntoView({ block: 'center' }), 200); }
    } catch { toast('Alerte introuvable ou retirée.'); }
  }
}

// ---------- Carte ----------
function initMap() {
  if (!window.L) { $('#map').innerHTML = '<p class="empty">Carte indisponible (Leaflet non chargé).</p>'; return; }
  const map = L.map('map', { preferCanvas: true, zoomSnap: 0.5 });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
  const pts = S.communes.filter((c) => c.lat != null);
  for (const c of pts) L.circleMarker([c.lat, c.lon], { radius: c.priority ? 2.4 : 1.6, color: c.priority ? '#3b5878' : '#26364a', weight: 0, fillOpacity: 0.9, interactive: false }).addTo(map);
  if (pts.length) map.fitBounds(L.latLngBounds(pts.map((c) => [c.lat, c.lon])).pad(0.03));
  else map.setView([48.58, 7.75], 9);
  S.storeLayer = L.layerGroup().addTo(map);
  S.map = map;
}

function fromPoint() { const c = S.byCode.get(S.from); return c && c.lat != null ? c : null; }

async function loadStores() {
  const qs = new URLSearchParams();
  if (S.event) qs.set('event', S.event);
  if (S.from) qs.set('from', S.from);
  if (S.from && S.radius) qs.set('radius', S.radius);
  S.stores = await api(`/api/stores?${qs}`);
  renderStores();
}

function renderStores() {
  const counts = { confirmed: 0, check: 0, out: 0, none: 0 };
  S.stores.forEach((s) => { counts[s.status]++; });
  $('#store-count').innerHTML = S.stores.length
    ? `${S.stores.length} magasin(s) · ${Object.entries(counts).filter(([, n]) => n).map(([k, n]) => `${S.meta.storeStatus[k].emoji} ${n}`).join(' · ')}`
    : 'Aucun magasin dans cette zone. <span class="muted">(Base vide ? lancer <code>npm run import:stores</code>.)</span>';
  if (S.map) {
    S.storeLayer.clearLayers(); S.markers.clear();
    if (S.circle) { S.circle.remove(); S.circle = null; }
    const c = fromPoint();
    if (c && S.radius) S.circle = L.circle([c.lat, c.lon], { radius: S.radius * 1000, color: '#5ad1ff', weight: 1, fillOpacity: 0.04, interactive: false }).addTo(S.map);
    const order = { none: 0, check: 1, out: 2, confirmed: 3 };
    for (const s of [...S.stores].sort((a, b) => order[a.status] - order[b.status])) {
      if (s.lat == null) continue;
      const mk = L.circleMarker([s.lat, s.lon], { radius: s.status === 'none' ? 6 : 9, color: '#0a0e13', weight: 2, fillColor: STATUS_HEX[s.status], fillOpacity: 1 })
        .bindTooltip(`${s.name}${s.demo ? ' (DÉMO)' : ''}`, { direction: 'top' }).on('click', () => openStore(s.id));
      mk.addTo(S.storeLayer); S.markers.set(s.id, mk);
    }
  }
  const rows = [...S.stores].sort((a, b) => (b.status !== 'none') - (a.status !== 'none') || (a.distance_km ?? 1e9) - (b.distance_km ?? 1e9)).slice(0, 80);
  $('#store-rows').innerHTML = rows.map((s) => `<tr>
    <td><span class="status" style="--c:${STATUS_COLORS[s.status]}">${esc(S.meta.storeStatus[s.status].label)}</span></td>
    <td><a href="#magasin-${s.id}" data-open-store="${s.id}">${esc(s.name)}</a> ${s.demo ? '<span class="badge demo">DÉMO</span>' : ''}</td>
    <td>${esc(s.city || '')}</td><td class="mono">${s.distance_km != null ? `${s.distance_km} km${s.geo_precision === 'commune' ? '*' : ''}` : '—'}</td>
    <td>${s.latest ? `${badgeType(s.latest.alert_type)} <span class="muted small">${fmtDate(s.latest.detected_at)}</span>` : '<span class="muted">—</span>'}</td></tr>`).join('')
    || '<tr><td colspan="5" class="muted">Aucun magasin.</td></tr>';
}

function humanHours(oh) {
  if (!oh) return null;
  const d = { Mo: 'lun', Tu: 'mar', We: 'mer', Th: 'jeu', Fr: 'ven', Sa: 'sam', Su: 'dim', PH: 'fériés', off: 'fermé' };
  return oh.replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su|PH|off)\b/g, (m) => d[m]).split(/;\s*/).map(esc).join('<br>');
}

async function openStore(id) {
  const qs = new URLSearchParams();
  if (S.from) qs.set('from', S.from);
  if (S.event) qs.set('event', S.event);
  let s;
  try { s = await api(`/api/stores/${id}?${qs}`); } catch (e) { toast(e.message); return; }
  const panel = $('#store-panel');
  const cats = S.meta.categories;
  const historyHtml = s.signals.map((x) => `<li><span class="mono muted small">${fmtDate(x.detected_at)}</span><span>${badgeType(x.alert_type)} ${esc(x.product_name)} ${badgeRel(x.reliability)}${x.status === 'retracted' ? ' <span class="muted">(retirée)</span>' : ''}</span></li>`).join('');
  const recent = s.signals.filter((x) => x.alert_type !== 'RUPTURE').slice(0, 3);
  panel.innerHTML = `
    <header><div><h2>${esc(s.name)}</h2>
      <div class="muted small">${esc(s.brand || '')}${s.store_type ? ` · ${esc(STORE_TYPES[s.store_type] || s.store_type)}` : ''} ${s.demo ? '<span class="badge demo">DÉMO — magasin fictif</span>' : ''}</div></div>
      <button class="btn small" id="close-panel" aria-label="Fermer">✕</button></header>
    <span class="status" style="--c:${STATUS_COLORS[s.status]}">${esc(S.meta.storeStatus[s.status].label)}</span>
    <dl class="kv">
      <dt>Adresse</dt><dd>${esc([s.address, [s.postcode, s.city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || '[à fournir]')}</dd>
      ${s.distance_km != null ? `<dt>Distance</dt><dd>${s.distance_km} km de ${esc(S.byCode.get(S.from)?.name || 'votre point')}${s.geo_precision === 'commune' ? ' <span class="muted small">(approx. : centre de la commune)</span>' : ''}</dd>` : ''}
      <dt>Horaires</dt><dd>${humanHours(s.opening_hours) || '<span class="muted">non publiés</span>'}${s.opening_hours ? '<br><span class="muted small">Source OpenStreetMap — à vérifier</span>' : ''}</dd>
      ${s.phone ? `<dt>Téléphone</dt><dd><a href="tel:${esc(s.phone.replace(/\s/g, ''))}">${esc(s.phone)}</a></dd>` : ''}
      ${s.url ? `<dt>Site</dt><dd><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 40))}</a></dd>` : ''}
      ${s.lat != null ? `<dt>Itinéraire</dt><dd><a href="https://www.openstreetmap.org/directions?to=${s.lat},${s.lon}" target="_blank" rel="noopener">Ouvrir dans OpenStreetMap</a></dd>` : ''}
    </dl>
    <div><h3>Produits surveillés</h3><div class="chips">${(s.products || []).map((p) => `<span class="badge">${esc(cats[p] || p)}</span>`).join('') || '<span class="muted small">—</span>'}</div>
      <p class="muted small" style="margin:6px 0 0">Estimation selon le type de magasin, pas une garantie de stock.</p></div>
    <div><h3>Dernières alertes</h3>${recent.length ? recent.map((x) => alertCard({ ...x, store: null })).join('') : '<p class="muted small">Aucune alerte publiée.</p>'}</div>
    <div><h3>Historique des stocks</h3>${historyHtml ? `<ul class="timeline">${historyHtml}</ul>` : '<p class="muted small">Pas encore d’historique.</p>'}</div>
    <div><h3>Sources</h3>${s.sources.length ? `<ul class="timeline">${s.sources.map((x) => `<li><span class="mono muted small">${fmtDate(x.published_at || x.added_at)}</span><span>${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener nofollow">${esc(x.label || x.url)}</a>` : esc(x.label)} <span class="muted small">· ${esc(S.meta.sourceKinds[x.kind]?.label || x.kind)}</span></span></li>`).join('')}</ul>` : '<p class="muted small">Aucune source enregistrée.</p>'}
      <p class="muted small">Fiche magasin : ${esc(s.source || 'saisie admin')}${s.source_ref?.startsWith('osm:') ? ` (<a href="https://www.openstreetmap.org/${esc(s.source_ref.slice(4))}" target="_blank" rel="noopener">${esc(s.source_ref)}</a>)` : ''}</p></div>
    <details><summary>Signaler une information</summary>
      <form id="report-form" class="form-grid" style="margin-top:10px">
        <label class="field">Produit<input type="text" name="product_name" required maxlength="160" placeholder="ETB Pokémon 30 ans"></label>
        <label class="field">Type<select name="alert_type">${['ARRIVAGE', 'SORTIE', 'REASSORT', 'INFORMATION', 'RUPTURE'].map((t) => `<option value="${t}">${S.meta.alertTypes[t].emoji} ${S.meta.alertTypes[t].label}</option>`).join('')}</select></label>
        <label class="field">Lien vers la source publique (optionnel)<input type="url" name="url" placeholder="https://…"></label>
        <label class="field">Détails<textarea name="details" maxlength="500" placeholder="Ce que vous avez vu, quand."></textarea></label>
        <input type="text" name="website" tabindex="-1" autocomplete="off" hidden>
        <button class="btn" type="submit">Envoyer en modération</button>
        <p class="muted small">Un signalement est publié comme « rumeur » seulement après relecture.</p>
      </form></details>`;
  panel.hidden = false;
  $('#map-wrap').classList.add('has-panel');
  $('#close-panel').onclick = () => { panel.hidden = true; $('#map-wrap').classList.remove('has-panel'); history.replaceState(null, '', location.pathname); setTimeout(() => S.map?.invalidateSize(), 50); };
  $('#report-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try { await api('/api/reports', { method: 'POST', body: { ...f, store_id: s.id } }); e.target.reset(); toast('Merci : signalement envoyé en modération.'); } catch (err) { toast(err.message); }
  };
  if (location.hash !== `#magasin-${id}`) history.replaceState(null, '', `#magasin-${id}`);
  if (S.map && s.lat != null) { setTimeout(() => { S.map.invalidateSize(); S.map.panTo([s.lat, s.lon]); }, 60); }
  if (window.matchMedia('(max-width: 959px)').matches) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------- Fil ----------
async function loadFeed() {
  const qs = new URLSearchParams({ limit: '80' });
  if (S.scope) qs.set('scope', S.scope);
  if (S.event) qs.set('event', S.event);
  const list = await api(`/api/signals?${qs}`);
  $('#feed').innerHTML = list.map((s) => alertCard(s)).join('') || '<p class="empty">Aucune alerte publiée pour l’instant.</p>';
}

function connectLive() {
  if (!window.EventSource) return;
  const es = new EventSource('/api/stream');
  es.addEventListener('open', () => { $('#live-state').textContent = '● direct'; $('#live-state').style.color = 'var(--ok)'; });
  es.addEventListener('error', () => { $('#live-state').textContent = '○ reconnexion…'; $('#live-state').style.color = 'var(--muted)'; });
  let t;
  es.addEventListener('signal', (e) => {
    const s = JSON.parse(e.data);
    if ((!S.scope || S.scope === s.scope) && (!S.event || S.event === s.event_slug) && s.alert_type !== 'RUPTURE') {
      $(`#signal-${s.id}`, $('#feed'))?.remove();
      $('#feed .empty')?.remove();
      $('#feed').insertAdjacentHTML('afterbegin', alertCard(s));
      $('#feed').firstElementChild.classList.add('flash');
    }
    clearTimeout(t); t = setTimeout(loadStores, 800);
  });
  es.addEventListener('retracted', (e) => { const s = JSON.parse(e.data); $(`#feed #signal-${s.id}`)?.classList.add('retracted'); loadStores(); });
}

// ---------- Mes alertes ----------
function chip(label, pressed, data = {}) {
  const attrs = Object.entries(data).map(([k, v]) => `data-${k}="${esc(v)}"`).join(' ');
  return `<button type="button" class="chip" aria-pressed="${pressed}" ${attrs}>${label}</button>`;
}
function renderSubForm() {
  const F = S.form;
  const prio = S.communes.filter((c) => c.priority);
  const extra = [...F.cities].filter((c) => !prio.some((p) => p.code === c)).map((c) => S.byCode.get(c)).filter(Boolean);
  const visible = S.showAllCities ? prio : prio.filter((c, i) => i < 18 || F.cities.has(c.code));
  const hidden = prio.length - visible.length;
  $('#city-chips').innerHTML = [...visible, ...extra].map((c) => chip(`📍 ${esc(c.name)}`, F.cities.has(c.code), { code: c.code })).join('')
    + (hidden > 0 ? `<button type="button" class="chip" data-more="1">+ ${hidden} autres communes prioritaires</button>` : '');
  $('#sub-radius').innerHTML = [chip('Aucun', F.radius == null, { r: '' }), ...S.meta.radii.map((r) => chip(`${r} km`, F.radius === r, { r }))].join('');
  $('#sub-events').innerHTML = S.meta.events.map((e) => chip(`${e.emoji} ${esc(e.name)}${e.active ? '' : ' <span class="muted small">(à venir)</span>'}`, F.events.has(e.slug), { ev: e.slug })).join('');
  $('#sub-types').innerHTML = Object.entries(S.meta.alertTypes).filter(([, t]) => !t.silent).map(([k, t]) => chip(`${t.emoji} ${esc(t.label)}`, F.types.has(k), { type: k })).join('');
}
function bindSubForm() {
  const F = S.form;
  $('#city-chips').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; if (b.dataset.more) { S.showAllCities = true; renderSubForm(); return; } F.cities.has(b.dataset.code) ? F.cities.delete(b.dataset.code) : F.cities.add(b.dataset.code); renderSubForm(); };
  $('#sub-radius').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; F.radius = b.dataset.r ? Number(b.dataset.r) : null; renderSubForm(); };
  $('#sub-events').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; F.events.has(b.dataset.ev) ? F.events.delete(b.dataset.ev) : F.events.add(b.dataset.ev); renderSubForm(); };
  $('#sub-types').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; F.types.has(b.dataset.type) ? F.types.delete(b.dataset.type) : F.types.add(b.dataset.type); renderSubForm(); };
  $('#city-search').onchange = (e) => {
    const v = e.target.value.trim().toLowerCase();
    const c = S.communes.find((x) => `${x.name} (${x.postcodes[0]})`.toLowerCase() === v || x.name.toLowerCase() === v || x.postcodes.includes(v));
    if (c) { F.cities.add(c.code); e.target.value = ''; renderSubForm(); } else toast('Commune du 67 introuvable.');
  };
  $('#use-geo').onclick = () => {
    if (!navigator.geolocation) return toast('Géolocalisation indisponible.');
    navigator.geolocation.getCurrentPosition((p) => {
      F.center_lat = Math.round(p.coords.latitude * 1000) / 1000; F.center_lon = Math.round(p.coords.longitude * 1000) / 1000;
      $('#geo-note').hidden = false; $('#geo-note').textContent = `Position enregistrée à ~100 m près (${F.center_lat}, ${F.center_lon}). Elle remplace la commune choisie.`;
    }, () => toast('Position refusée.'), { maximumAge: 600000, timeout: 10000 });
  };
  $('#notif-btn').onclick = async () => {
    if (!('Notification' in window)) return toast('Notifications non prises en charge.');
    const p = await Notification.requestPermission();
    toast(p === 'granted' ? 'Notifications activées (onglet ouvert).' : 'Notifications refusées.');
  };
  $('#sub-form').onsubmit = saveSub;
  $('#sub-delete').onclick = async () => {
    if (!S.sub || !confirm('Supprimer vos préférences d’alertes ?')) return;
    try { await api(`/api/subscriptions/${S.sub.id}`, { method: 'DELETE', headers: { 'x-sub-token': S.sub.token } }); } catch { /* déjà supprimé */ }
    S.sub = null; store.set('vigie.sub', null); location.reload();
  };
}
async function saveSub(e) {
  e.preventDefault();
  const fd = new FormData(e.target); const F = S.form;
  const body = {
    name: fd.get('name'), all_department: fd.get('all_department') === 'on', cities: [...F.cities], radius_km: F.radius,
    center_code: F.center_lat != null ? null : fd.get('center_code'), center_lat: F.center_lat, center_lon: F.center_lon,
    events: [...F.events], types: [...F.types], min_reliability: fd.get('min_reliability'), online: fd.get('online') === 'on',
  };
  const hook = fd.get('discord_webhook');
  if (hook) body.discord_webhook = hook;
  try {
    if (S.sub) S.subData = await api(`/api/subscriptions/${S.sub.id}`, { method: 'PUT', body, headers: { 'x-sub-token': S.sub.token } });
    else { const r = await api('/api/subscriptions', { method: 'POST', body }); S.sub = { id: r.id, token: r.token }; store.set('vigie.sub', S.sub); S.subData = r.subscription; connectSubLive(); }
    $('#sub-msg').textContent = 'Enregistré ✓';
    $('#sub-delete').hidden = false;
    e.target.discord_webhook.value = '';
    renderSummary(); loadMyFeed();
  } catch (err) { $('#sub-msg').textContent = err.message; }
}
function renderSummary() {
  const d = S.subData; if (!d) return;
  const zones = [];
  if (d.all_department) zones.push('📍 Tout le Bas-Rhin');
  for (const c of d.cities) zones.push(`📍 ${esc(S.byCode.get(c)?.name || c)}`);
  if (d.radius_km) zones.push(`📏 ${d.radius_km} km autour de ${d.center_lat != null ? 'ma position' : esc(S.byCode.get(d.center_code)?.name || '?')}`);
  if (d.online) zones.push('🌐 En ligne');
  $('#sub-summary').hidden = false;
  $('#sub-summary').innerHTML = `<h2>${esc(d.name || 'Mes alertes')}</h2><div class="chips">${zones.map((z) => `<span class="badge">${z}</span>`).join('')}</div>
    <p class="muted small">Fiabilité minimale : ${badgeRel(d.min_reliability)} · ${d.events.length ? d.events.map(eventName).join(', ') : 'tous les événements actifs'}${d.discord_webhook_set ? ' · Discord perso ✓' : ''}</p>`;
}
function fillSubForm(d) {
  const f = $('#sub-form'); const F = S.form;
  f.name.value = d.name || ''; f.all_department.checked = d.all_department; f.online.checked = d.online; f.min_reliability.value = d.min_reliability;
  if (d.center_code) f.center_code.value = d.center_code;
  F.cities = new Set(d.cities); F.radius = d.radius_km; F.events = new Set(d.events); F.types = new Set(d.types.length ? d.types : F.types);
  F.center_lat = d.center_lat; F.center_lon = d.center_lon;
  $('#sub-delete').hidden = false;
}
async function loadMyFeed() {
  if (!S.sub) return;
  try {
    const { alerts } = await api(`/api/subscriptions/${S.sub.id}/alerts`, { headers: { 'x-sub-token': S.sub.token } });
    $('#my-feed').innerHTML = alerts.map((a) => alertCard(a, { distance: a.distance_km })).join('') || '<p class="empty">Aucune alerte dans vos zones pour l’instant. Elles arriveront ici en direct.</p>';
  } catch (e) { $('#my-feed').innerHTML = `<p class="empty">${esc(e.message)}</p>`; }
}
let subES = null; let unseen = 0;
function connectSubLive() {
  if (!S.sub || !window.EventSource) return;
  subES?.close();
  subES = new EventSource(`/api/stream?sub=${encodeURIComponent(S.sub.id)}&token=${encodeURIComponent(S.sub.token)}`);
  subES.addEventListener('signal', (e) => {
    const s = JSON.parse(e.data);
    $('#my-feed .empty')?.remove();
    $(`#my-feed #signal-${s.id}`)?.remove();
    $('#my-feed').insertAdjacentHTML('afterbegin', alertCard(s));
    $('#my-feed').firstElementChild.classList.add('flash');
    if ($('#view-me').hidden) { unseen++; $('#me-count').hidden = false; $('#me-count').textContent = unseen; }
    if ('Notification' in window && Notification.permission === 'granted') {
      const t = S.meta.alertTypes[s.alert_type];
      new Notification(`${t.emoji} ${t.headline} — ${s.store?.city || 'en ligne'}`, { body: `${s.product_name}\nFiabilité : ${S.meta.reliability[s.reliability].label}`, tag: `vigie-${s.id}`, icon: '/icon.svg' });
    }
  });
}

// ---------- Démarrage ----------
async function init() {
  S.meta = await api('/api/meta');
  S.communes = await api('/api/communes');
  S.byCode = new Map(S.communes.map((c) => [c.code, c]));
  const active = S.meta.events.filter((e) => e.active);
  S.event = store.get('vigie.event') ?? active[0]?.slug ?? '';
  $('#event-filter').innerHTML = `<option value="">Tous les événements</option>${active.map((e) => `<option value="${esc(e.slug)}">${e.emoji} ${esc(e.name)}</option>`).join('')}`;
  $('#event-filter').value = S.event;
  const prio = S.communes.filter((c) => c.priority && c.lat != null);
  const others = S.communes.filter((c) => !c.priority && c.lat != null).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const opts = `<optgroup label="Zones prioritaires">${prio.map((c) => `<option value="${c.code}">${esc(c.name)}</option>`).join('')}</optgroup><optgroup label="Autres communes du 67">${others.map((c) => `<option value="${c.code}">${esc(c.name)}</option>`).join('')}</optgroup>`;
  $('#from').innerHTML = `<option value="">— Aucun point —</option>${opts}`;
  $('#from').value = S.from;
  $('#center-code').innerHTML = opts;
  $('#center-code').value = '67482';
  $('#communes-list').innerHTML = S.communes.map((c) => `<option value="${esc(c.name)} (${c.postcodes[0]})"></option>`).join('');
  $('#radius-chips').innerHTML = [chip('Tous', true, { r: '' }), ...S.meta.radii.map((r) => chip(`${r} km`, false, { r }))].join('');
  $('#legend').innerHTML = Object.entries(S.meta.storeStatus).map(([k, v]) => `<span style="--c:${STATUS_COLORS[k]}">${esc(v.label)}</span>`).join('') + `<span class="muted">· fenêtre : ${S.meta.statusWindowDays} jours</span>`;
  $('#min-rel').innerHTML = S.meta.reliabilityOrder.map((r) => `<option value="${r}">${S.meta.reliability[r].emoji} ${S.meta.reliability[r].label}${r === 'RUMEUR' ? ' (tout, rumeurs incluses)' : ''}</option>`).join('');
  $('#min-rel').value = 'A_SURVEILLER';
  S.form.types = new Set(Object.keys(S.meta.alertTypes).filter((k) => !S.meta.alertTypes[k].silent));

  $$('.tab').forEach((b) => { b.onclick = () => { show(b.dataset.view); if (b.dataset.view === 'me') { unseen = 0; $('#me-count').hidden = true; } }; });
  $('#event-filter').onchange = (e) => { S.event = e.target.value; store.set('vigie.event', S.event); loadStores(); loadFeed(); };
  $('#from').onchange = (e) => { S.from = e.target.value; store.set('vigie.from', S.from); loadStores(); };
  $('#radius-chips').onclick = (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    $$('.chip', $('#radius-chips')).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    S.radius = b.dataset.r ? Number(b.dataset.r) : 0;
    if (S.radius && !S.from) toast('Choisissez d’abord un point de départ.');
    loadStores();
  };
  $('#scope-chips').onclick = (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    $$('.chip', $('#scope-chips')).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    S.scope = b.dataset.scope; loadFeed();
  };
  document.addEventListener('click', (e) => { const a = e.target.closest('[data-open-store]'); if (a) { e.preventDefault(); show('map'); openStore(Number(a.dataset.openStore)); } });
  window.addEventListener('hashchange', route);

  initMap();
  renderSubForm(); bindSubForm();
  if (S.sub) {
    try { S.subData = await api(`/api/subscriptions/${S.sub.id}`, { headers: { 'x-sub-token': S.sub.token } }); fillSubForm(S.subData); renderSubForm(); renderSummary(); loadMyFeed(); connectSubLive(); }
    catch { S.sub = null; store.set('vigie.sub', null); }
  }
  await Promise.all([loadStores(), loadFeed()]);
  connectLive();
  route();
}
init().catch((e) => { document.querySelector('main').insertAdjacentHTML('afterbegin', `<p class="empty">Erreur de chargement : ${esc(e.message)}</p>`); });
