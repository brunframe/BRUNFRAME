// Extraction : disponibilité produit (schema.org JSON-LD / OpenGraph), flux RSS/Atom, texte visible.

const AVAIL = {
  instock: 'in_stock', limitedavailability: 'in_stock', onlineonly: 'in_stock', instoreonly: 'in_stock',
  outofstock: 'out_of_stock', soldout: 'out_of_stock', discontinued: 'out_of_stock',
  preorder: 'preorder', presale: 'preorder', backorder: 'backorder',
};

function decodeEntities(s) {
  return String(s ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

export function visibleText(html) {
  return decodeEntities(String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function* walk(node) {
  if (Array.isArray(node)) { for (const n of node) yield* walk(n); return; }
  if (!node || typeof node !== 'object') return;
  yield node;
  if (node['@graph']) yield* walk(node['@graph']);
  for (const k of ['mainEntity', 'itemOffered']) if (node[k]) yield* walk(node[k]);
}

const isType = (n, t) => [].concat(n['@type'] || []).some((x) => String(x).toLowerCase() === t);

function availabilityOf(offers) {
  const list = [].concat(offers || []).flatMap((o) => (isType(o, 'aggregateoffer') && o.offers ? [].concat(o.offers) : [o]));
  const states = list.map((o) => AVAIL[String(o.availability || '').split('/').pop().toLowerCase()]).filter(Boolean);
  const state = states.includes('in_stock') ? 'in_stock' : states.includes('preorder') ? 'preorder' : states.includes('backorder') ? 'backorder' : states[0] || null;
  const priced = list.find((o) => o.price != null || o.lowPrice != null);
  const price = priced ? `${priced.price ?? priced.lowPrice} ${priced.priceCurrency || ''}`.trim() : null;
  return { state, price };
}

/** Produits décrits dans la page (JSON-LD), avec repli OpenGraph product:availability. */
export function extractProducts(html) {
  const out = [];
  for (const m of String(html).matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch { continue; }
    for (const n of walk(data)) {
      if (!isType(n, 'product')) continue;
      const { state, price } = availabilityOf(n.offers);
      out.push({ name: decodeEntities(n.name || ''), sku: n.sku || n.gtin13 || n.gtin || null, availability: state, price, url: n.url || null });
    }
  }
  if (!out.length) {
    const meta = (p) => String(html).match(new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]+content=["']([^"']*)["']`, 'i'))?.[1];
    const av = meta('product:availability') || meta('og:availability');
    const title = meta('og:title');
    if (av && title) {
      const k = av.toLowerCase().replace(/[^a-z]/g, '');
      out.push({ name: decodeEntities(title), sku: null, availability: AVAIL[k] || (k === 'oos' ? 'out_of_stock' : null), price: meta('product:price:amount') || null, url: null });
    }
  }
  return out;
}

/** Items d'un flux RSS 2.0 ou Atom. */
export function parseFeed(xml) {
  const items = [];
  const tag = (block, name) => block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'))?.[1];
  for (const m of String(xml).matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)) {
    const b = m[2];
    const link = tag(b, 'link') || b.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1] || '';
    const title = visibleText(decodeEntities(tag(b, 'title') || ''));
    const desc = visibleText(decodeEntities(tag(b, 'description') || tag(b, 'summary') || tag(b, 'content') || ''));
    const date = tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date') || null;
    const id = (tag(b, 'guid') || tag(b, 'id') || link || title).trim();
    const iso = date && !Number.isNaN(Date.parse(date)) ? new Date(date).toISOString() : null;
    items.push({ id: decodeEntities(id), title, link: decodeEntities(link.trim()), description: desc, published_at: iso });
  }
  return items;
}
