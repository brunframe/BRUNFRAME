// VIGIE — espace admin (jeton gardé en sessionStorage, jamais dans le code).
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ss = { get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* */ } } };
const fmt = (iso) => (iso ? new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)) : '—');
const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* */ } } };
const fromLink = new URLSearchParams(location.hash.slice(1)).get('token');
if (fromLink) { ls.set('vigie.admin', fromLink); history.replaceState(null, '', location.pathname); }
let TOKEN = fromLink || ss.get('vigie.admin') || ls.get('vigie.admin') || '';
let META, COMMUNES = [], STORES = [];

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
  return data;
}
function toast(msg) { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.append(t); setTimeout(() => t.remove(), 3500); }
const opt = (v, l, sel) => `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(l)}</option>`;
const communeByName = (n) => COMMUNES.find((c) => c.name.toLowerCase() === String(n || '').trim().toLowerCase());
const storeName = (id) => STORES.find((s) => s.id === id)?.name || (id ? `#${id}` : '🌐 en ligne / général');

function show(view) {
  $$('#admin-tabs .tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === view)));
  $$('main > .view').forEach((v) => { v.hidden = v.id !== `view-${view}`; });
  ({ home: loadHome, mod: loadMod, stores: loadStores, communes: loadCommunes, events: loadEvents, sources: loadSources, discord: loadDiscord }[view] || (() => {}))();
}

function signalRow(s, actions) {
  const t = META.alertTypes[s.alert_type]; const r = META.reliability[s.reliability];
  return `<article class="alert"><div class="meta"><span class="badge t-${s.alert_type}">${t.emoji} ${esc(t.label)}</span>
    <span class="badge r-${s.reliability}">${r.emoji} ${esc(r.label)}</span>${s.demo ? '<span class="badge demo">DÉMO</span>' : ''}<span class="badge">${esc(s.status)}</span>
    <span class="when">#${s.id} · ${fmt(s.detected_at)}</span></div>
    <h3>${esc(s.product_name)}</h3><div class="where">🏪 ${esc(storeName(s.store_id))} · ${esc(s.reliability_reason || '')}</div>
    <div class="src">${s.sources.map((x) => `📢 ${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener nofollow">${esc(x.label || x.url)}</a>` : esc(x.label)} <span class="muted">(${esc(META.sourceKinds[x.kind]?.label || x.kind)}${x.published_at ? `, ${fmt(x.published_at)}` : ''})</span>`).join('<br>')}</div>
    ${s.notes ? `<div class="src">${esc(s.notes)}</div>` : ''}
    <div class="row">${actions}</div></article>`;
}

async function loadMod() {
  const o = await api('/api/admin/overview');
  $('#pending-count').hidden = !o.pending.length; $('#pending-count').textContent = o.pending.length;
  const act = (s) => `<button class="btn sm" data-act="verify" data-id="${s.id}">✅ Confirmer (vérifié)</button>
    <button class="btn sm" data-act="publish" data-id="${s.id}">Publier tel quel (${esc(META.reliability[s.reliability].label)})</button>
    <button class="btn sm" data-act="source" data-id="${s.id}">+ Source</button>
    <button class="btn sm danger" data-act="retract" data-id="${s.id}">Rejeter</button>`;
  $('#pending').innerHTML = o.pending.map((s) => signalRow(s, act(s))).join('') || '<p class="muted">Rien en attente.</p>';
  const pub = await api('/api/admin/signals?status=published');
  $('#published').innerHTML = pub.slice(0, 40).map((s) => signalRow(s, `${s.reliability !== 'CONFIRME' ? `<button class="btn sm" data-act="verify" data-id="${s.id}">✅ Confirmer</button>` : ''}
    <button class="btn sm" data-act="source" data-id="${s.id}">+ Source</button><button class="btn sm danger" data-act="retract" data-id="${s.id}">Retirer</button>`)).join('') || '<p class="muted">Aucun.</p>';
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const id = b.dataset.id;
  try {
    if (b.dataset.act === 'verify') {
      if (!confirm('Confirmer = information vérifiée sur une source officielle. Continuer ?')) return;
      const type = prompt('Type après vérification (ARRIVAGE, SORTIE, REASSORT, STOCK_CONFIRME, INFORMATION) — vide = inchangé', '') || undefined;
      await api(`/api/admin/signals/${id}/verify`, { method: 'POST', body: { by: 'admin', alert_type: type } });
    } else if (b.dataset.act === 'publish') await api(`/api/admin/signals/${id}/publish`, { method: 'POST' });
    else if (b.dataset.act === 'retract') await api(`/api/admin/signals/${id}/retract`, { method: 'POST', body: { reason: prompt('Motif', 'Information non confirmée') || undefined } });
    else if (b.dataset.act === 'source') {
      const url = prompt('Lien de la source publique'); if (!url) return;
      const kind = prompt(`Nature : ${Object.keys(META.sourceKinds).join(', ')}`, 'press');
      await api(`/api/admin/signals/${id}/sources`, { method: 'POST', body: { kind, url, label: new URL(url).hostname } });
    } else if (b.dataset.act === 'run-source') {
      b.disabled = true; const r = await api(`/api/admin/sources/${id}/run`, { method: 'POST' });
      toast(r.error ? `Erreur : ${r.error}` : `${r.created.length} signal(s) créé(s)`); loadSources(); return;
    } else if (b.dataset.act === 'save-hook') {
      const input = document.querySelector(`[data-hook="${CSS.escape(id)}"]`);
      await api('/api/admin/discord', { method: 'POST', body: { channel: id, url: input.value.trim() } });
      toast(input.value.trim() ? 'Webhook enregistré.' : 'Webhook retiré.'); loadDiscord(); return;
    } else if (b.dataset.act === 'test-hook') {
      await api('/api/admin/discord/test', { method: 'POST', body: { channel: id } }); toast('Message de test envoyé sur Discord ✓'); return;
    } else if (b.dataset.act === 'inspect-source') {
      b.disabled = true; const r = await api(`/api/admin/sources/${id}/inspect`, { method: 'POST' }); b.disabled = false;
      alert(r.error ? `Erreur : ${r.error}` : `HTTP ${r.status} · ${r.bytes} octets\nTitre : ${r.title}\nJSON-LD : ${r.jsonLdBlocks} bloc(s)\nProduit lu : ${r.products.length ? r.products.map((p) => `${p.name} → ${p.availability || 'disponibilité non publiée'}${p.price ? ` (${p.price})` : ''}`).join(' | ') : 'aucun'}\n\nTexte principal : ${r.textSample}`);
      return;
    } else if (b.dataset.act === 'toggle-source') {
      const s = (await api('/api/admin/sources')).find((x) => x.id === Number(id));
      await api('/api/admin/sources', { method: 'POST', body: { ...s, active: !s.active } }); loadSources(); return;
    } else if (b.dataset.act === 'edit-store') { editStore(Number(id)); return; }
    else if (b.dataset.act === 'edit-event') { editEvent(id); return; }
    toast('Fait.'); loadMod();
  } catch (err) { toast(err.message); }
});

function fillSelects() {
  const storeOpts = STORES.map((s) => opt(s.id, `${s.scope === 'online' ? '🌐' : '🏪'} ${s.name}${s.city ? ` — ${s.city}` : ''}`)).join('');
  $('#ns-store').innerHTML = opt('', '— (en ligne / général)') + storeOpts;
  $('#src-store').innerHTML = opt('', '— aucun') + storeOpts;
  const evOpts = META.events.map((e) => opt(e.slug, `${e.emoji} ${e.name}${e.active ? '' : ' (inactif)'}`)).join('');
  $('#ns-event').innerHTML = opt('', 'Détection automatique') + evOpts;
  $('#src-event').innerHTML = opt('', 'Tous les événements actifs') + evOpts;
  $('#ns-type').innerHTML = Object.entries(META.alertTypes).map(([k, t]) => opt(k, `${t.emoji} ${t.label}`)).join('');
  const kinds = Object.entries(META.sourceKinds).map(([k, v]) => opt(k, `${v.label} → ${META.reliability[v.base].label}`)).join('');
  $('#ns-kind').innerHTML = kinds; $('#src-source-kind').innerHTML = kinds;
  $('#src-kind').innerHTML = Object.entries(META.sourceTypes).map(([k, v]) => opt(k, v)).join('');
  $('#admin-communes').innerHTML = COMMUNES.map((c) => `<option value="${esc(c.name)}">`).join('');
}

$('#new-signal').onsubmit = async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  try {
    const s = await api('/api/admin/signals', { method: 'POST', body: {
      store_id: f.store_id ? Number(f.store_id) : null, product_name: f.product_name, alert_type: f.alert_type, event_slug: f.event_slug || undefined,
      availability_text: f.availability_text || undefined, time_text: f.time_text || undefined, quantity_text: f.quantity_text || undefined, verify: f.verify === 'on',
      source: { kind: f.source_kind, url: f.source_url || null, label: f.source_label || (f.source_url ? new URL(f.source_url).hostname : null), published_at: f.published_at ? new Date(f.published_at).toISOString() : null },
    } });
    $('#ns-msg').textContent = `Signal #${s.id} : ${META.alertTypes[s.alert_type].label} · ${META.reliability[s.reliability].label} · ${s.status}`;
    e.target.reset();
  } catch (err) { $('#ns-msg').textContent = err.message; }
};

async function loadOsmStatus() {
  const o = await api('/api/admin/overview');
  const i = o.osmImport;
  $('#osm-status').innerHTML = `<strong>${o.realStores}</strong> magasins issus d’OpenStreetMap en base.`
    + (i ? (i.ok ? ` Dernier import : ${fmt(i.at)} — ${i.found} trouvés, ${i.added} ajoutés (${esc(i.endpoint)}).` : ` Dernier import en échec (${fmt(i.at)}) : ${esc(i.error)}`) : ' Aucun import pour l’instant.');
}
$('#osm-import').onclick = async () => {
  const b = $('#osm-import'); b.disabled = true; $('#osm-msg').textContent = 'Import en cours…';
  try { const r = await api('/api/admin/import-stores', { method: 'POST' }); $('#osm-msg').textContent = r.message || `${r.found} trouvés, ${r.added} ajoutés.`; loadStores(); }
  catch (err) { $('#osm-msg').textContent = err.message; } finally { b.disabled = false; }
};

async function loadStores() {
  loadOsmStatus().catch(() => {});
  STORES = await api('/api/admin/stores'); fillSelects();
  const q = $('#store-filter').value.toLowerCase();
  const list = STORES.filter((s) => !q || `${s.name} ${s.city} ${s.brand}`.toLowerCase().includes(q));
  $('#store-total').textContent = STORES.length;
  $('#store-table').innerHTML = list.slice(0, 300).map((s) => `<tr><td>${esc(s.name)} ${s.demo ? '<span class="badge demo">DÉMO</span>' : ''}${s.active ? '' : ' <span class="muted">(inactif)</span>'}</td>
    <td>${esc(s.city || (s.scope === 'online' ? '🌐' : ''))}</td><td>${esc(s.store_type || '')}</td><td class="small muted">${esc(s.source_ref || s.source || '')}</td>
    <td><button class="btn sm" data-act="edit-store" data-id="${s.id}">Modifier</button></td></tr>`).join('');
}
$('#store-filter').oninput = loadStores;
function editStore(id) {
  const s = STORES.find((x) => x.id === id); const f = $('#store-form');
  for (const k of ['id', 'name', 'brand', 'store_type', 'scope', 'address', 'lat', 'lon', 'phone', 'opening_hours', 'url']) f[k].value = s[k] ?? '';
  f.commune.value = s.city || ''; f.products.value = (s.products || []).join(', ');
  $('#store-form-title').textContent = `Modifier : ${s.name}`; f.scrollIntoView({ behavior: 'smooth' });
}
$('#store-reset').onclick = () => { $('#store-form-title').textContent = 'Ajouter un magasin'; $('#store-form').id.value = ''; };
$('#store-form').onsubmit = async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  const c = communeByName(f.commune);
  if (f.scope === 'physical' && !c) { $('#store-msg').textContent = 'Commune du 67 introuvable.'; return; }
  const body = { ...f, city: c?.name || null, insee: c?.code || null, postcode: c?.postcodes?.[0] || null, products: f.products.split(',').map((x) => x.trim()).filter(Boolean) };
  try {
    await api(f.id ? `/api/admin/stores/${f.id}` : '/api/admin/stores', { method: f.id ? 'PUT' : 'POST', body });
    $('#store-msg').textContent = 'Enregistré ✓'; e.target.reset(); loadStores();
  } catch (err) { $('#store-msg').textContent = err.message; }
};

async function loadCommunes() {
  const q = $('#commune-filter').value;
  const [list, zones] = [await (await fetch(`/api/communes${q ? `?q=${encodeURIComponent(q)}` : '?priority=1'}`)).json(), META.zones];
  $('#commune-table').innerHTML = list.slice(0, 200).map((c) => `<tr><td>${esc(c.name)} <span class="muted small">${c.code}</span></td><td>${esc(c.postcodes.join(', '))}</td>
    <td><input type="checkbox" data-prio="${c.code}" ${c.priority ? 'checked' : ''} aria-label="Prioritaire"></td>
    <td><select data-zone="${c.code}">${opt('', '— (département seul)')}${zones.map((z) => opt(z.slug, z.channel, z.slug === c.zone)).join('')}</select></td></tr>`).join('');
}
$('#commune-filter').oninput = () => loadCommunes();
$('#commune-table').onchange = async (e) => {
  const t = e.target;
  try {
    if (t.dataset.prio) await api(`/api/admin/communes/${t.dataset.prio}`, { method: 'PUT', body: { priority: t.checked } });
    if (t.dataset.zone) await api(`/api/admin/communes/${t.dataset.zone}`, { method: 'PUT', body: { zone: t.value } });
    toast('Commune mise à jour.');
  } catch (err) { toast(err.message); }
};
$('#zone-form').onsubmit = async (e) => {
  e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
  try { META.zones = await api('/api/admin/zones', { method: 'POST', body: { name: f.name, channel: f.channel, hub_code: communeByName(f.hub)?.code, fallback_radius_km: Number(f.fallback_radius_km) || 0 } }); toast('Salon enregistré.'); loadCommunes(); } catch (err) { toast(err.message); }
};

async function loadEvents() {
  META = await (await fetch('/api/meta')).json();
  $('#event-list').innerHTML = META.events.map((e) => `<div class="card"><div class="row"><strong>${e.emoji} ${esc(e.name)}</strong>
    <span class="badge">${e.active ? '🟢 actif' : '⚪ inactif'}</span><span class="muted small">${esc(e.slug)}</span>
    <button class="btn sm" data-act="edit-event" data-id="${esc(e.slug)}" style="margin-left:auto">Modifier</button></div>
    <p class="small muted">${e.aliases.map(esc).join(' · ')}</p></div>`).join('');
}
async function editEvent(slug) {
  const e = (await api('/api/admin/events')).find((x) => x.slug === slug); const f = $('#event-form');
  f.slug.value = e.slug; f.name.value = e.name; f.emoji.value = e.emoji; f.active.checked = e.active;
  f.aliases.value = e.aliases.join('\n'); f.patterns.value = e.patterns.join('\n'); f.requireAll.value = e.requireAll.join('\n');
  f.scrollIntoView({ behavior: 'smooth' });
}
$('#event-form').onsubmit = async (e) => {
  e.preventDefault(); const f = new FormData(e.target);
  const lines = (k) => String(f.get(k) || '').split('\n').map((x) => x.trim()).filter(Boolean);
  try { await api('/api/admin/events', { method: 'POST', body: { slug: f.get('slug') || undefined, name: f.get('name'), emoji: f.get('emoji') || '🎴', active: f.get('active') === 'on', aliases: lines('aliases'), patterns: lines('patterns'), requireAll: lines('requireAll') } }); toast('Événement enregistré.'); loadEvents(); } catch (err) { toast(err.message); }
};
$('#test-btn').onclick = async () => {
  try {
    const r = await api('/api/admin/events/test', { method: 'POST', body: { text: $('#test-text').value } });
    $('#test-out').innerHTML = `Événement : <strong>${r.event ? `${esc(r.event.name)}${r.event.active ? '' : ' (inactif)'}` : 'aucun'}</strong> · Catégorie : <strong>${esc(META.categories[r.category] || r.category)}</strong> · Type déduit : <strong>${esc(META.alertTypes[r.alert_type].label)}</strong>${r.flags.length ? ` · Drapeaux : ${r.flags.map((x) => esc(META.categories[x] || x)).join(', ')}` : ''}`;
  } catch (err) { toast(err.message); }
};

async function loadSources() {
  STORES = await api('/api/admin/stores'); fillSelects();
  const list = await api('/api/admin/sources');
  $('#source-table').innerHTML = list.map((s) => `<tr><td><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label || s.url)}</a><br><span class="muted small">${esc(storeName(s.store_id))} · ${esc(META.sourceKinds[s.source_kind]?.label || '')}</span></td>
    <td>${esc(META.sourceTypes[s.kind] || s.kind)}<br><span class="muted small">toutes les ${s.interval_min} min</span></td><td class="small">${fmt(s.last_checked)}</td>
    <td class="small">${s.active ? '' : '⏸️ '}${esc(s.last_status || '—')}</td>
    <td><button class="btn sm" data-act="run-source" data-id="${s.id}">Lancer</button> <button class="btn sm" data-act="inspect-source" data-id="${s.id}">Diagnostic</button> <button class="btn sm" data-act="toggle-source" data-id="${s.id}">${s.active ? 'Pause' : 'Activer'}</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">Aucune source.</td></tr>';
}
$('#source-form').onsubmit = async (e) => {
  e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
  try { await api('/api/admin/sources', { method: 'POST', body: { ...f, store_id: f.store_id ? Number(f.store_id) : null, interval_min: Number(f.interval_min) } }); e.target.reset(); toast('Source ajoutée.'); loadSources(); } catch (err) { toast(err.message); }
};

async function loadDiscord() {
  const o = await api('/api/admin/overview');
  $('#discord-table').innerHTML = o.channels.map((c) => `<tr><td><strong>${esc(c.channel)}</strong></td>
    <td class="small">${c.configured ? `🟢 configuré <span class="muted">(${esc(c.via)})</span>` : '⚪ non configuré'}</td>
    <td><div class="row"><input type="password" data-hook="${esc(c.channel)}" placeholder="${c.configured ? '•••• (enregistré)' : 'https://discord.com/api/webhooks/…'}" autocomplete="off" style="min-width:220px;flex:1">
      <button class="btn sm" data-act="save-hook" data-id="${esc(c.channel)}">Enregistrer</button>
      ${c.configured ? `<button class="btn sm" data-act="test-hook" data-id="${esc(c.channel)}">Tester</button>` : ''}</div></td></tr>`).join('');
  $('#watch-status').textContent = o.lastWatch ? `Dernière veille automatique : ${fmt(o.lastWatch.at)} — ${o.lastWatch.sources} source(s), ${o.lastWatch.signals} signal(s).` : 'Veille automatique : pas encore exécutée.';
  $('#thresholds').innerHTML = `Publication automatique à partir de : <strong>${esc(META.reliability[o.thresholds.autoPublish].label)}</strong> · Envoi dans les salons à partir de : <strong>${esc(META.reliability[o.thresholds.channel].label)}</strong> · Surveillance automatique : ${o.watchers ? 'active' : 'désactivée'}.`;
}

// ---------- Écran simple ----------
const ago = (iso) => { if (!iso) return null; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? 'à l’instant' : m < 60 ? `il y a ${m} min` : `il y a ${Math.round(m / 60)} h`; };
async function loadHome() {
  const o = await api('/api/admin/overview');
  const main = o.channels[0];
  const discordOk = !!main?.configured;
  const watchOk = o.lastWatch && Date.now() - Date.parse(o.lastWatch.at) < 40 * 60e3;
  $('#home-status').innerHTML = discordOk && watchOk
    ? '<span class="dot ok"></span><div><strong>Tout marche.</strong><span>Tu n’as rien à faire.</span></div>'
    : discordOk ? '<span class="dot warn"></span><div><strong>Discord est branché.</strong><span>La surveillance redémarre toute seule dans quelques minutes.</span></div>'
      : '<span class="dot todo"></span><div><strong>Il reste une seule chose à faire :</strong><span>brancher Discord (étape 1, 1 minute).</span></div>';
  $('#discord-state').innerHTML = discordOk ? '<span class="ok-txt">🟢 Branché</span>' : '<span class="todo-txt">À faire</span>';
  $('#discord-todo').hidden = discordOk; $('#discord-done').hidden = !discordOk;
  const s = o.sourcesSummary;
  $('#watch-state').innerHTML = watchOk ? '<span class="ok-txt">🟢 Active</span>' : '<span class="muted">En route</span>';
  $('#watch-text').textContent = `VIGIE regarde ${s.active} sites toutes les 10 minutes (${o.realStores} magasins du 67 sur la carte). Dernier passage : ${ago(o.lastWatch?.at) || 'bientôt'}.`;
  $('#pending-text').textContent = o.pending.length ? `${o.pending.length} info${o.pending.length > 1 ? 's' : ''} envoyée${o.pending.length > 1 ? 's' : ''} par des visiteurs. Tu peux les vérifier si tu veux, sinon elles restent cachées.` : 'Rien à vérifier.';
  $('#home-mod').hidden = !o.pending.length;
}
$('#connect-form').onsubmit = async (e) => {
  e.preventDefault();
  const btn = $('#connect-btn'); btn.disabled = true; btn.textContent = 'Branchement…'; $('#connect-msg').className = 'simple-msg'; $('#connect-msg').textContent = '';
  try {
    await api('/api/admin/discord/connect', { method: 'POST', body: { url: $('#connect-url').value } });
    $('#connect-url').value = '';
    await loadHome();
    $('#test-msg').className = 'simple-msg ok'; $('#test-msg').textContent = '✅ C’est branché ! Regarde ton salon Discord : un message de VIGIE vient d’arriver.';
  } catch (err) { $('#connect-msg').className = 'simple-msg bad'; $('#connect-msg').textContent = `❌ ${err.message}`; }
  finally { btn.disabled = false; btn.textContent = 'Brancher'; }
};
$('#home-test').onclick = async () => {
  try { const o = await api('/api/admin/overview'); await api('/api/admin/discord/test', { method: 'POST', body: { channel: o.channels[0].channel } }); $('#test-msg').className = 'simple-msg ok'; $('#test-msg').textContent = '✅ Message envoyé. Regarde ton salon Discord.'; }
  catch (err) { $('#test-msg').className = 'simple-msg bad'; $('#test-msg').textContent = `❌ ${err.message} — appuie sur « Changer de lien » et recolle-le.`; }
};
$('#home-change').onclick = () => { $('#discord-done').hidden = true; $('#discord-todo').hidden = false; $('#connect-url').focus(); };
$('#home-mod').onclick = () => setMode('expert', 'mod');

function setMode(mode, view) {
  ls.set('vigie.admin.mode', mode);
  $('#admin-tabs').hidden = mode !== 'expert';
  $('#mode-toggle').hidden = false;
  $('#mode-toggle').textContent = mode === 'expert' ? 'Mode simple' : 'Mode expert';
  show(view || (mode === 'expert' ? 'mod' : 'home'));
}
$('#mode-toggle').onclick = () => setMode(ls.get('vigie.admin.mode') === 'expert' ? 'simple' : 'expert');

async function start() {
  try { await api('/api/admin/overview'); } catch (e) { ls.set('vigie.admin', null); $('#locked').hidden = false; $('#locked').textContent = e.message; return; }
  $('#login').hidden = true;
  $('#locked').hidden = true;
  META = await (await fetch('/api/meta')).json();
  COMMUNES = await (await fetch('/api/communes')).json();
  STORES = await api('/api/admin/stores');
  fillSelects();
  $$('#admin-tabs .tab').forEach((b) => { b.onclick = () => show(b.dataset.view); });
  setMode(ls.get('vigie.admin.mode') === 'expert' ? 'expert' : 'simple');
}
$('#login').onsubmit = (e) => { e.preventDefault(); TOKEN = $('#token').value.trim(); ss.set('vigie.admin', TOKEN); ls.set('vigie.admin', TOKEN); start(); };
if (TOKEN) start();
