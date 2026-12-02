// Extraction : disponibilité produit (schema.org JSON-LD / OpenGraph), flux RSS/Atom, texte visible.

const AVAIL = {
  instock: 'in_stock', limitedavailability: 'in_stock', onlineonly: 'in_stock', instoreonly: 'in_stock',
  outofstock: 'out_of_stock', soldout: 'out_of_stock', discontinued: 'out_of_stock',
  preorder: 'preorder', presale: 'preorder', backorder: 'backorder',
};

/** Valeur d'attribut entre guillemets doubles OU simples (une apostrophe peut figurer dans la valeur : « d'Élite »). */
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)')`, 'i')); return m ? (m[1] ?? m[2]) : undefined; };

function decodeEntities(s) {
  return String(s ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** Texte du contenu principal : sans menus, en-têtes, pieds de page ni formulaires (évite les faux positifs de navigation). */
export function mainText(html) {
  let h = String(html).replace(/<(nav|header|footer|aside|menu|form|noscript|svg|select)\b[\s\S]*?<\/\1>/gi, ' ');
  const main = h.match(/<main\b[\s\S]*?<\/main>/i)?.[0] || h.match(/<article\b[\s\S]*?<\/article>/i)?.[0];
  if (main && visibleText(main).length > 200) h = main;
  return visibleText(h);
}

/** « Produit X pas cher - Enseigne.fr » → « Produit X » (segment le plus long, sans mention commerciale). */
export function cleanTitle(t) {
  const parts = String(t || '').split(/\s+[|–—-]\s+/).map((x) => x.trim()).filter(Boolean);
  const best = parts.sort((a, b) => b.length - a.length)[0] || '';
  return best.replace(/\s+(pas cher|au meilleur prix|en promo)$/i, '').trim();
}

export function pageTitle(html) {
  const ogTag = String(html).match(/<meta[^>]+property=["']og:title["'][^>]*>/i)?.[0];
  const og = ogTag && attr(ogTag, 'content');
  const t = og || String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
  return decodeEntities(t).replace(/\s+/g, ' ').trim();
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
  if (!out.length) out.push(...microdataProducts(html));
  if (!out.length) {
    const meta = (p) => { const t = String(html).match(new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]*>`, 'i'))?.[0]; return t ? attr(t, 'content') : undefined; };
    const av = meta('product:availability') || meta('og:availability');
    const title = meta('og:title');
    if (av && title) {
      const k = av.toLowerCase().replace(/[^a-z]/g, '');
      out.push({ name: decodeEntities(title), sku: null, availability: AVAIL[k] || (k === 'oos' ? 'out_of_stock' : null), price: meta('product:price:amount') || null, url: null });
    }
  }
  return out;
}


/** Microdonnées schema.org (itemprop) et disponibilité publiée dans le JSON de la page (« availability »). */
function microdataProducts(html) {
  const h = String(html);
  const states = [];
  for (const m of h.matchAll(/<[^>]+itemprop=["']availability["'][^>]*>/gi)) {
    const v = attr(m[0], 'href') || attr(m[0], 'content') || '';
    const k = AVAIL[v.split('/').pop().toLowerCase()];
    if (k) states.push(k);
  }
  if (!states.length) {
    for (const m of h.matchAll(/["']availability["']\s*:\s*["'](?:https?:\/\/schema\.org\/)?([A-Za-z]+)["']/g)) {
      const k = AVAIL[m[1].toLowerCase()];
      if (k) states.push(k);
      if (states.length >= 20) break;
    }
  }
  if (!states.length) return [];
  const state = states.includes('in_stock') ? 'in_stock' : states.includes('preorder') ? 'preorder' : states.includes('backorder') ? 'backorder' : states[0];
  // Nom : titre de la page, sinon itemprop « name » hors menus et fil d'Ariane, sinon <h1>.
  const body = h.replace(/<(nav|header|footer)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<(ol|ul|div)[^>]+BreadcrumbList[\s\S]*?<\/\1>/gi, ' ');
  const nameTag = body.match(/<[^>]+itemprop=["']name["'][^>]*>/i)?.[0];
  const h1 = body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  const name = cleanTitle(pageTitle(h)) || (nameTag && attr(nameTag, 'content')) || (h1 && visibleText(h1)) || '';
  const priceTag = h.match(/<[^>]+itemprop=["']price["'][^>]*>/i)?.[0];
  const currency = h.match(/<[^>]+itemprop=["']priceCurrency["'][^>]*>/i)?.[0];
  const price = priceTag ? `${attr(priceTag, 'content') || ''} ${currency ? attr(currency, 'content') || '' : ''}`.trim() || null : null;
  return [{ name: decodeEntities(name), sku: null, availability: state, price, url: null, via: 'microdata' }];
}

/** Diagnostic d'une page (admin) : ce que VIGIE y trouve, sans rien enregistrer. */
export function inspectHtml(html) {
  const h = String(html);
  return {
    bytes: h.length,
    title: pageTitle(h).slice(0, 160),
    jsonLdBlocks: (h.match(/application\/ld\+json/gi) || []).length,
    products: extractProducts(h).slice(0, 3),
    itempropAvailability: [...h.matchAll(/<[^>]+itemprop=["']availability["'][^>]*>/gi)].slice(0, 3).map((m) => m[0].slice(0, 160)),
    availabilityInJson: [...h.matchAll(/["']availability["']\s*:\s*["'][^"']{0,60}["']/g)].slice(0, 3).map((m) => m[0]),
    feeds: [...h.matchAll(/<link[^>]+type=["']application\/(?:rss|atom)\+xml["'][^>]*>/gi)].map((m) => attr(m[0], 'href')).filter(Boolean).slice(0, 5),
    textSample: mainText(h).slice(0, 400),
  };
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
