// Crée (si absents) la catégorie et les salons Discord de VIGIE, puis un webhook par salon.
// Prérequis dans .env : DISCORD_BOT_TOKEN, DISCORD_GUILD_ID (bot avec « Gérer les salons » et « Gérer les webhooks »).
// Affiche les lignes DISCORD_WEBHOOK_… à copier dans .env (rien n'est écrit ni envoyé ailleurs).
// Sans --apply : simulation (liste ce qui serait créé).
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { channelEnvName } from '../src/notify/discord.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
try { process.loadEnvFile(join(ROOT, '.env')); } catch { /* */ }
const zones = JSON.parse(readFileSync(join(ROOT, 'config/zones.json'), 'utf8'));
const apply = process.argv.includes('--apply');
const { DISCORD_BOT_TOKEN: TOKEN, DISCORD_GUILD_ID: GUILD } = process.env;
const CATEGORY = process.env.DISCORD_CATEGORY || 'VIGIE — ALERTES POKÉMON';
const wanted = [zones.department.channel, ...zones.zones.map((z) => z.channel), zones.onlineChannel];

if (!apply) {
  console.log(`Simulation — catégorie « ${CATEGORY} » et salons :`);
  for (const c of wanted) console.log(`  #${c}  → ${channelEnvName(c)}`);
  console.log('\nRelancer avec --apply (DISCORD_BOT_TOKEN et DISCORD_GUILD_ID dans .env) pour créer.');
  process.exit(0);
}
if (!TOKEN || !GUILD) { console.error('DISCORD_BOT_TOKEN et DISCORD_GUILD_ID requis dans .env'); process.exit(1); }

async function d(path, method = 'GET', body) {
  for (;;) {
    const res = await fetch(`https://discord.com/api/v10${path}`, { method, headers: { authorization: `Bot ${TOKEN}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    if (res.status === 429) { const j = await res.json(); await new Promise((r) => setTimeout(r, (j.retry_after || 1) * 1000)); continue; }
    if (!res.ok) throw new Error(`${method} ${path} → HTTP ${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  }
}

const existing = await d(`/guilds/${GUILD}/channels`);
let category = existing.find((c) => c.type === 4 && c.name.toLowerCase() === CATEGORY.toLowerCase());
if (!category) category = await d(`/guilds/${GUILD}/channels`, 'POST', { name: CATEGORY, type: 4 });
const lines = [];
for (const name of wanted) {
  let ch = existing.find((c) => c.type === 0 && c.name === name);
  if (!ch) ch = await d(`/guilds/${GUILD}/channels`, 'POST', { name, type: 0, parent_id: category.id, topic: name === zones.onlineChannel ? 'Alertes Pokémon — boutiques en ligne' : 'Alertes Pokémon — magasins physiques (sources publiques, fiabilité indiquée)' });
  const hooks = await d(`/channels/${ch.id}/webhooks`);
  const hook = hooks.find((h) => h.name === 'VIGIE') || await d(`/channels/${ch.id}/webhooks`, 'POST', { name: 'VIGIE' });
  lines.push(`${channelEnvName(name)}=https://discord.com/api/webhooks/${hook.id}/${hook.token}`);
  console.log(`✓ #${ch.name}`);
}
console.log('\nÀ copier dans vigie/.env (secret, ne pas commiter) :\n');
console.log(lines.join('\n'));
