// Accès web « poli » : robots.txt respecté, user-agent identifié, cadence limitée par hôte,
// pas de contournement (captcha / anti-bot = arrêt de la source), refus des adresses privées.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const UA = () => process.env.CRAWLER_USER_AGENT || `VigieTCG/0.1 (+${process.env.PUBLIC_BASE_URL || 'contact: voir le site'})`;
const HOST_MIN_INTERVAL_MS = () => Number(process.env.HOST_MIN_INTERVAL_MS || 60_000);
const lastHit = new Map();
const robotsCache = new Map();

export class BlockedError extends Error {}

function privateIp(ip) {
  if (isIP(ip) === 6) return ip === '::1' || /^f[cd]/i.test(ip) || /^fe80/i.test(ip) || ip.startsWith('::ffff:') && privateIp(ip.slice(7));
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

export async function assertPublicUrl(raw) {
  const u = new URL(raw);
  if (!/^https?:$/.test(u.protocol)) throw new BlockedError('Seuls http/https sont autorisés.');
  if (u.username || u.password) throw new BlockedError('URL avec identifiants refusée.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) throw new BlockedError('Hôte local refusé.');
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true })).map((r) => r.address);
  if (ips.some(privateIp)) throw new BlockedError('Adresse privée refusée.');
  return u;
}

/** Interprète robots.txt pour notre user-agent (groupe spécifique sinon « * »), règle la plus longue gagnante. */
export function parseRobots(txt, ua = 'VigieTCG') {
  const groups = [];
  let cur = null;
  for (const line of String(txt).split(/\r?\n/)) {
    const m = line.replace(/#.*/, '').match(/^\s*([A-Za-z-]+)\s*:\s*(.*?)\s*$/);
    if (!m) continue;
    const [, k, v] = m; const key = k.toLowerCase();
    if (key === 'user-agent') {
      if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase());
    } else if ((key === 'allow' || key === 'disallow') && cur) cur.rules.push({ allow: key === 'allow', path: v });
  }
  const name = ua.toLowerCase().split('/')[0];
  const g = groups.find((x) => x.agents.some((a) => a !== '*' && name.includes(a))) || groups.find((x) => x.agents.includes('*'));
  const rules = g ? g.rules.filter((r) => r.path !== '' || r.allow) : [];
  return (path) => {
    let best = null;
    for (const r of rules) {
      const rx = new RegExp(`^${r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')}`);
      if (rx.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
    }
    return !best || best.allow;
  };
}

async function robotsAllows(u, fetchImpl, timeoutMs = 15_000) {
  const key = u.origin;
  const cached = robotsCache.get(key);
  if (!cached || Date.now() - cached.at > 12 * 3600e3) {
    let allow;
    try {
      const res = await fetchImpl(`${u.origin}/robots.txt`, { headers: { 'user-agent': UA() }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status >= 500) allow = () => false; // serveur en erreur : on s'abstient
      else if (!res.ok) allow = () => true; // pas de robots.txt
      else allow = parseRobots(await res.text(), UA());
    } catch { allow = () => false; }
    robotsCache.set(key, { at: Date.now(), allow });
  }
  return robotsCache.get(key).allow(u.pathname + u.search);
}

const ANTI_BOT = /captcha|cf-challenge|challenge-platform|datadome|px-captcha|access denied|are you a robot|perimeterx|pardon our interruption|think you were a bot|incapsula|just a moment\.\.\.|attention required|enable javascript and cookies/i;

export async function politeFetch(url, { fetchImpl = fetch, accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', skipGuards = false, deadline = Infinity } = {}) {
  const left = (cap) => { const ms = Math.min(cap, deadline - Date.now() - 1500); if (ms < 1000) throw new Error('Temps du passage écoulé : reprise au prochain cycle'); return ms; };
  const u = skipGuards ? new URL(url) : await assertPublicUrl(url);
  if (!(await robotsAllows(u, fetchImpl, left(8_000)))) throw new BlockedError(`robots.txt interdit ${u.pathname}`);
  const wait = (lastHit.get(u.host) || 0) + HOST_MIN_INTERVAL_MS() - Date.now();
  if (wait > 0) { if (Date.now() + wait > deadline - 3000) throw new Error('Temps du passage écoulé : reprise au prochain cycle'); await new Promise((r) => setTimeout(r, wait)); }
  lastHit.set(u.host, Date.now());
  let res; let current = u;
  for (let hop = 0; ; hop++) {
    res = await fetchImpl(current, { headers: { 'user-agent': UA(), accept, 'accept-language': 'fr-FR,fr;q=0.9' }, redirect: 'manual', signal: AbortSignal.timeout(left(25_000)) });
    const loc = res.status >= 300 && res.status < 400 && res.headers.get('location');
    if (!loc) break;
    if (hop >= 5) throw new Error('Trop de redirections');
    current = skipGuards ? new URL(loc, current) : await assertPublicUrl(new URL(loc, current).href); // jamais vers une adresse interne
    if (!(await robotsAllows(current, fetchImpl, left(8_000)))) throw new BlockedError(`robots.txt interdit ${current.pathname}`);
  }
  const body = await res.text();
  if (res.status === 403 || res.status === 429 || (res.status === 503 && ANTI_BOT.test(body))) {
    throw new BlockedError(`HTTP ${res.status} : accès refusé ou limité par le site (pas de contournement).`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (ANTI_BOT.test(body.slice(0, 5000)) && !/<script[^>]+ld\+json/i.test(body)) throw new BlockedError('Protection anti-robot détectée : source suspendue.');
  if (body.length < 1500 && /<script/i.test(body) && !/ld\+json|itemprop/i.test(body) && !/<(p|h1|article|main)\b/i.test(body)) throw new BlockedError('Page vide sans JavaScript (contenu chargé par script ou défi anti-robot) : source suspendue.');
  return { url: String(current), status: res.status, body, contentType: res.headers.get('content-type') || '' };
}

export function _resetHttpState() { lastHit.clear(); robotsCache.clear(); }
