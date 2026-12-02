// Moteur d'alertes : enregistrement d'un signal, concordance des sources, fiabilité, modération, diffusion.
import { EventEmitter } from 'node:events';
import { assessReliability, coherentType, stockStatusFor, rankOf, ALERT_TYPES, SOURCE_KINDS } from './model.js';
import { matchEvent, classifyProduct } from './text.js';
import { zoneForCommune } from './geo.js';
import { matchSubscription } from './matcher.js';
import { formatAlert, deliverToChannel, sendWebhook, isDiscordWebhook, channelEnvName } from './notify/discord.js';
import { readJson } from './paths.js';

const zonesCfg = readJson('config/zones.json');

export function createEngine({ repo, env = process.env, baseUrl = env.PUBLIC_BASE_URL || env.URL || '', fetchImpl } = {}) {
  const bus = new EventEmitter();
  bus.setMaxListeners(1000);
  const autoPublishMin = env.AUTO_PUBLISH_MIN_RELIABILITY || 'A_SURVEILLER';
  const channelMin = env.CHANNEL_MIN_RELIABILITY || 'A_SURVEILLER';

  /** Variables d'environnement + webhooks enregistrés dans l'admin (les variables Netlify restent prioritaires). */
  function channelEnv() {
    const saved = repo.getSetting('discord_webhooks', {});
    return { ...Object.fromEntries(Object.entries(saved).map(([ch, url]) => [channelEnvName(ch), url])), ...env };
  }

  function eventFor(slug) { return repo.events().find((e) => e.slug === slug) || null; }

  /**
   * Enregistre une information. `source` = { kind, label, url, author?, published_at? } — obligatoire.
   * Ne crée jamais de quantité, d'horaire ou de prix : seuls les champs fournis par la source sont stockés.
   */
  async function recordSignal(input) {
    const { source } = input;
    if (!source || !SOURCE_KINDS[source.kind]) throw httpError(400, 'Source obligatoire (kind valide).');
    if (!input.product_name?.trim()) throw httpError(400, 'Nom du produit obligatoire.');
    const store = input.store_id ? repo.store(input.store_id) : null;
    if (input.store_id && !store) throw httpError(404, 'Magasin inconnu.');
    const scope = store?.scope || input.scope || 'online';

    const events = repo.events();
    const ev = input.event_slug ? events.find((e) => e.slug === input.event_slug)
      : matchEvent(`${input.product_name} ${input.context_text || ''}`, events);
    const { category, flags } = classifyProduct(input.product_name);
    const requestedType = ALERT_TYPES[input.alert_type] ? input.alert_type : 'INFORMATION';

    const base = {
      scope, store_id: store?.id ?? null, event_slug: ev?.slug ?? null, product_name: input.product_name.trim(),
      category: input.category || category, alert_type: requestedType,
    };

    // Concordance : même magasin + produit + type dans les 48 h → nouvelle source sur le même signal.
    const existing = repo.findConcordant(base);
    if (existing) {
      const dup = existing.sources.some((s) => s.url && s.url === source.url);
      if (!dup) repo.addSignalSource(existing.id, source);
      return reassess(existing.id);
    }

    const { level, reason } = assessReliability([source], { verified: !!input.verified_by });
    const alert_type = coherentType(requestedType, level);
    const published = input.verified_by || rankOf(level) >= rankOf(autoPublishMin);
    const id = repo.insertSignal({
      ...base, alert_type, flags: input.flags || flags,
      stock_status: input.stock_status || stockStatusFor(alert_type), reliability: level, reliability_reason: reason,
      availability_text: input.availability_text, time_text: input.time_text, quantity_text: input.quantity_text, price_text: input.price_text,
      status: input.status || (published ? 'published' : 'pending'), demo: input.demo, notes: input.notes, source_id: input.source_id,
      verified_by: input.verified_by, verified_at: input.verified_by ? new Date().toISOString() : null, detected_at: input.detected_at,
    });
    repo.addSignalSource(id, source);
    const signal = repo.signal(id);
    if (signal.status === 'published') await publish(signal);
    else bus.emit('pending', signal);
    return repo.signal(id);
  }

  async function reassess(id) {
    const s = repo.signal(id);
    const { level, reason } = assessReliability(s.sources, { verified: !!s.verified_by });
    const prevRank = rankOf(s.reliability);
    const patch = { reliability: level, reliability_reason: reason, alert_type: coherentType(s.alert_type, level) };
    if (s.status === 'pending' && rankOf(level) >= rankOf(autoPublishMin)) patch.status = 'published';
    const updated = repo.updateSignal(id, patch);
    if (updated.status === 'published' && (!s.dispatched_at || rankOf(level) > prevRank)) await publish(updated, { update: !!s.dispatched_at });
    return repo.signal(id);
  }

  async function verifySignal(id, { by, alert_type, availability_text, time_text, quantity_text } = {}) {
    const s = repo.signal(id);
    if (!s) throw httpError(404, 'Signal inconnu.');
    const wasDispatched = !!s.dispatched_at;
    const type = coherentType(alert_type || s.alert_type, 'CONFIRME');
    const updated = repo.updateSignal(id, {
      verified_by: by || 'modération', verified_at: new Date().toISOString(), reliability: 'CONFIRME',
      reliability_reason: 'Vérifié par un modérateur', status: 'published', alert_type: type, stock_status: stockStatusFor(type),
      ...(availability_text !== undefined && { availability_text }), ...(time_text !== undefined && { time_text }),
      ...(quantity_text !== undefined && { quantity_text }),
    });
    await publish(updated, { update: wasDispatched });
    return repo.signal(id);
  }

  async function retractSignal(id, { reason } = {}) {
    const s = repo.signal(id);
    if (!s) throw httpError(404, 'Signal inconnu.');
    repo.updateSignal(id, { status: 'retracted', notes: [s.notes, `Retiré : ${reason || 'information non confirmée'}`].filter(Boolean).join(' · ') });
    if (s.dispatched_at && !s.demo) {
      const msg = `❌ INFORMATION RETIRÉE\n📦 ${s.product_name}\nMotif : ${reason || 'information non confirmée'}`;
      for (const ch of channelsFor(s)) repo.logDelivery(id, `channel:${ch}`, (await deliverToChannel(ch, msg, { env: channelEnv(), fetchImpl })).ok ? 'sent' : 'error');
    }
    bus.emit('retracted', repo.signal(id));
    return repo.signal(id);
  }

  function channelsFor(signal) {
    if (signal.scope === 'online') {
      const e = channelEnv();
      const hasOnline = !!e[channelEnvName(zonesCfg.onlineChannel)];
      const hasMain = !!e[channelEnvName(zonesCfg.department.channel)];
      return [!hasOnline && hasMain ? zonesCfg.department.channel : zonesCfg.onlineChannel];
    }
    const store = repo.store(signal.store_id);
    const list = [zonesCfg.department.channel];
    if (store?.insee) {
      const zone = zoneForCommune(store.insee, { communesByCode: repo.communesByCode(), zones: repo.zones() });
      if (zone) list.push(zone.channel);
    }
    return list;
  }

  async function publish(signal, { update = false } = {}) {
    if (ALERT_TYPES[signal.alert_type]?.silent) { bus.emit('signal', signal); return; }
    const store = signal.store_id ? repo.store(signal.store_id) : null;
    const event = eventFor(signal.event_slug);
    const text = (update ? '🔁 MISE À JOUR\n' : '') + formatAlert({ signal, store, event, baseUrl });
    const results = [];

    // Salons Discord publics (département + zone), seuil de fiabilité propre. Jamais pour un signal démo.
    if (!signal.demo && rankOf(signal.reliability) >= rankOf(channelMin)) {
      for (const ch of channelsFor(signal)) {
        const r = await deliverToChannel(ch, text, { env: channelEnv(), fetchImpl });
        repo.logDelivery(signal.id, `channel:${ch}`, r.ok ? (r.mode === 'outbox' ? 'outbox' : 'sent') : 'error', r.error);
        results.push(r);
      }
    }
    // Abonnés : webhook Discord personnel éventuel (le fil web passe par le bus SSE).
    const communes = repo.communesByCode();
    for (const sub of repo.subscriptions()) {
      const m = matchSubscription(sub, signal, store, communes);
      if (!m.ok || signal.demo || !sub.discord_webhook || !isDiscordWebhook(sub.discord_webhook)) continue;
      const r = await sendWebhook(sub.discord_webhook, text, { fetchImpl }).catch((e) => ({ ok: false, error: e.message }));
      repo.logDelivery(signal.id, `sub:${sub.id}`, r.ok ? 'sent' : 'error', r.error);
    }
    repo.updateSignal(signal.id, { dispatched_at: new Date().toISOString() });
    bus.emit('signal', repo.signal(signal.id));
    return results;
  }

  return { bus, recordSignal, verifySignal, retractSignal, reassess, channelsFor, publish, channelEnv };
}

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}
