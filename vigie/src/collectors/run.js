// Exécution des sources surveillées : page produit (JSON-LD), flux RSS/Atom, page publique (mention d'un événement).
import { politeFetch, BlockedError } from './http.js';
import { extractProducts, parseFeed, mainText, pageTitle } from './parse.js';
import { matchEvent, classifyProduct, inferAlertType, normalize, CATEGORY_LABELS } from '../text.js';
import { createHash } from 'node:crypto';

export const SOURCE_TYPES = {
  product: 'Page produit (disponibilité schema.org)',
  feed: 'Flux RSS / Atom public',
  page: 'Page publique (mention d’un événement)',
};

const hostLabel = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

/** Transition de disponibilité → type d'alerte (null = rien à signaler). */
export function transitionType(prev, now) {
  if (!now || prev === now) return null;
  if (now === 'in_stock') return prev === 'out_of_stock' || prev === 'backorder' ? 'REASSORT' : 'STOCK_CONFIRME';
  if (now === 'preorder') return 'SORTIE';
  if (now === 'out_of_stock' || now === 'backorder') return prev ? 'RUPTURE' : null;
  return null;
}

export async function runSource(source, { repo, engine, fetchImpl, skipGuards = false, deadline = Infinity }) {
  const events = repo.events();
  const label = source.label || hostLabel(source.url);
  const created = [];
  try {
    const page = await politeFetch(source.url, { fetchImpl, skipGuards, deadline, accept: source.kind === 'feed' ? 'application/rss+xml,application/atom+xml,application/xml,text/xml' : undefined });

    if (source.kind === 'product') {
      const products = extractProducts(page.body);
      const ev0 = source.event_slug && events.find((e) => e.slug === source.event_slug);
      const p = products.find((x) => (ev0 ? true : matchEvent(x.name, events))) || products[0];
      if (!p) { repo.markSource(source.id, { status: 'aucun produit structuré sur la page' }); return { created }; }
      const ev = ev0 || matchEvent(p.name, events);
      const prev = source.last_state?.availability ?? null;
      const type = transitionType(prev, p.availability);
      repo.markSource(source.id, { status: `ok · ${p.availability || 'disponibilité non publiée'}`, state: { availability: p.availability, price: p.price, name: p.name } });
      if (!ev || !type) return { created };
      created.push(await engine.recordSignal({
        store_id: source.store_id, scope: source.scope, event_slug: ev.slug, product_name: p.name, alert_type: type,
        stock_status: { in_stock: 'in_stock', out_of_stock: 'out_of_stock', backorder: 'out_of_stock', preorder: 'upcoming' }[p.availability],
        availability_text: p.availability === 'preorder' ? 'Précommande ouverte (page de l’enseigne)' : p.availability === 'in_stock' ? 'En stock (page de l’enseigne)' : null,
        price_text: p.price, source_id: source.id,
        source: { kind: source.source_kind, label, url: p.url || page.url },
      }));
      return { created };
    }

    if (source.kind === 'feed') {
      const items = parseFeed(page.body);
      const seen = new Set(source.seen);
      const firstRun = !source.last_checked;
      for (const it of items) {
        if (seen.has(it.id)) continue;
        seen.add(it.id);
        if (firstRun && (!it.published_at || Date.now() - Date.parse(it.published_at) > 7 * 86400e3)) continue;
        const text = `${it.title} ${it.description}`;
        const ev = matchEvent(text, events);
        if (!ev || (source.event_slug && ev.slug !== source.event_slug)) continue;
        created.push(await engine.recordSignal({
          store_id: source.store_id, scope: source.scope, event_slug: ev.slug, product_name: it.title.slice(0, 160),
          alert_type: inferAlertType(text), source_id: source.id, notes: it.description ? `Extrait : « ${it.description.slice(0, 280)} »` : null,
          source: { kind: source.source_kind, label, url: it.link || source.url, published_at: it.published_at },
        }));
      }
      repo.markSource(source.id, { status: `ok · ${items.length} éléments`, seen: [...seen] });
      return { created };
    }

    if (source.kind === 'page') {
      const text = mainText(page.body);
      const title = pageTitle(page.body);
      const chunks = text.split(/(?<=[.!?])\s+|\s{2,}|\s[|•·]\s/).flatMap((c) => (c.length > 400 ? c.match(/.{1,400}(\s|$)/g) : [c]));
      const seen = new Set(source.seen);
      for (const chunk of chunks) {
        const ev = matchEvent(chunk, events);
        if (!ev || (source.event_slug && ev.slug !== source.event_slug)) continue;
        const h = createHash('sha1').update(normalize(chunk)).digest('hex').slice(0, 16);
        if (seen.has(h)) continue;
        seen.add(h);
        const type = inferAlertType(chunk);
        // Page d'un magasin : uniquement une annonce (arrivage, sortie, réassort, rupture), jamais une simple mention.
        if (source.store_id && type === 'INFORMATION' && source.scope !== 'online' && !/annonce|actualit|news|blog/i.test(page.url)) continue;
        if (chunk.trim().length < 40) continue; // fragments de menu
        const { category } = classifyProduct(chunk);
        const titled = matchEvent(title, events) && title.length <= 140 ? title : null;
        created.push(await engine.recordSignal({
          store_id: source.store_id, scope: source.scope, event_slug: ev.slug,
          product_name: category !== 'autre' ? `${CATEGORY_LABELS[category]} ${ev.name}` : titled || `${ev.name} — annonce`,
          alert_type: type, source_id: source.id, notes: `Extrait : « ${chunk.trim().slice(0, 280)} »`,
          source: { kind: source.source_kind, label, url: page.url },
        }));
      }
      repo.markSource(source.id, { status: `ok · ${created.length} nouvelle(s) mention(s)`, seen: [...seen] });
      return { created };
    }
    repo.markSource(source.id, { status: `type inconnu : ${source.kind}` });
    return { created };
  } catch (e) {
    const blocked = e instanceof BlockedError;
    repo.markSource(source.id, { status: `${blocked ? 'bloqué' : 'erreur'} : ${e.message}` });
    if (blocked && /anti-robot|accès refusé/.test(e.message)) repo.saveSource({ ...source, active: false });
    return { created, error: e.message };
  }
}

export async function runDue({ repo, engine, fetchImpl, all = false, deadline = Infinity, skipGuards = false }) {
  const list = (all ? repo.sources().filter((s) => s.active) : repo.dueSources())
    .sort((a, b) => Date.parse(a.last_checked || 0) - Date.parse(b.last_checked || 0)); // les plus anciennes d'abord
  const out = [];
  for (const s of list) {
    if (Date.now() > deadline - 6000) break; // le reste passera au prochain cycle
    out.push({ id: s.id, ...(await runSource(s, { repo, engine, fetchImpl, deadline, skipGuards })) });
  }
  return out;
}
