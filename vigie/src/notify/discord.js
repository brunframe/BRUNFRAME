// Mise en forme et envoi Discord (webhooks). Sans webhook configuré : écriture dans var/outbox.jsonl (mode test).
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALERT_TYPES, RELIABILITY } from '../model.js';
import { CATEGORY_LABELS } from '../text.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TZ = 'Europe/Paris';

export function frTime(iso) {
  return new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}
export function frDate(iso) {
  return new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}

const clean = (s) => String(s ?? '').replace(/@(everyone|here)/gi, '@​$1').trim();

/** Texte de l'alerte, au format validé (magasin physique ou en ligne). */
export function formatAlert({ signal, store, event, baseUrl = '' }) {
  const t = ALERT_TYPES[signal.alert_type] || ALERT_TYPES.INFORMATION;
  const r = RELIABILITY[signal.reliability] || RELIABILITY.RUMEUR;
  const physical = signal.scope === 'physical';
  const src = signal.sources?.[0];
  const lines = [];
  lines.push(physical ? `🚨 ${t.headline} — BAS-RHIN` : `🚨 ${t.headline} — EN LIGNE`);
  if (event) lines.push(`${event.emoji || '🎴'} ${event.name}`);
  if (signal.demo) lines.push('🧪 DÉMO — signal fictif de test');
  lines.push('');
  if (store) {
    lines.push(`🏪 ${clean(store.name)}`);
    if (physical) lines.push(`📍 ${clean(store.city || '[ville à fournir]')} (67)`);
    lines.push('');
  }
  lines.push('📦 Produit :', clean(signal.product_name));
  if (signal.category && signal.category !== 'autre') lines.push(`🏷️ ${CATEGORY_LABELS[signal.category] || signal.category}`);
  lines.push('', `${t.emoji} Statut :`, t.label);
  lines.push('', '⭐ Fiabilité :', `${r.emoji} ${r.label}`);
  if (signal.reliability === 'RUMEUR') lines.push('⚠️ Rumeur non vérifiée : ne pas se déplacer sur cette seule base.');
  if (physical) {
    lines.push('', '🗓️ Disponibilité :', clean(signal.availability_text) || 'Non communiquée');
    lines.push('', '🕐 Heure estimée :', clean(signal.time_text) || 'Non communiquée');
    lines.push('', '⚠️ Quantité :', clean(signal.quantity_text) || 'Information non confirmée');
  } else if (signal.price_text) {
    lines.push('', '💶 Prix affiché :', clean(signal.price_text));
  }
  lines.push('', '📢 Source :');
  if (src) {
    lines.push(`${clean(src.label || src.kind)}${src.published_at ? ` — publiée le ${frDate(src.published_at)}` : ''}`);
    if (src.url) lines.push(`<${src.url}>`);
  } else lines.push('[source à fournir]');
  lines.push('', `🕐 Détection : ${frTime(signal.detected_at)}`);
  if (baseUrl) lines.push('', `👉 Voir les informations : ${baseUrl}/#signal-${signal.id}`);
  let text = lines.join('\n');
  if (text.length > 1990) text = `${text.slice(0, 1985)}…`;
  return text;
}

export function webhookPayload(content) {
  return { content, username: 'VIGIE', allowed_mentions: { parse: [] } };
}

export function isDiscordWebhook(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /^(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)$/.test(u.hostname)
      && /^\/api\/webhooks\/\d+\/[\w-]+$/.test(u.pathname);
  } catch { return false; }
}

/** Nom de variable d'environnement du webhook d'un salon : « 📍-strasbourg » → DISCORD_WEBHOOK_STRASBOURG. */
export function channelEnvName(channel) {
  const slug = String(channel).normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase();
  return `DISCORD_WEBHOOK_${slug}`;
}

export async function sendWebhook(url, content, { fetchImpl = fetch, retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(`${url}?wait=true`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(webhookPayload(content)),
    });
    if (res.ok) return { ok: true };
    if (res.status === 429 && attempt < retries) {
      const body = await res.json().catch(() => ({}));
      await new Promise((r) => setTimeout(r, Math.min(10_000, (body.retry_after ?? 1) * 1000)));
      continue;
    }
    return { ok: false, error: `HTTP ${res.status}` };
  }
}

/** Envoie vers un salon (webhook en variable d'env) ; sinon dépose dans l'outbox locale. */
export async function deliverToChannel(channel, content, { env = process.env, outbox = env.VIGIE_OUTBOX || join(ROOT, 'var', 'outbox.jsonl'), fetchImpl } = {}) {
  const url = env[channelEnvName(channel)];
  if (!url) {
    mkdirSync(dirname(outbox), { recursive: true });
    appendFileSync(outbox, `${JSON.stringify({ at: new Date().toISOString(), channel, content })}\n`);
    return { ok: true, mode: 'outbox' };
  }
  if (!isDiscordWebhook(url)) return { ok: false, error: `${channelEnvName(channel)} n’est pas un webhook Discord valide` };
  return { ...(await sendWebhook(url, content, { fetchImpl })), mode: 'discord' };
}
