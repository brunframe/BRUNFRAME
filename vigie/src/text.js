// Normalisation de texte, reconnaissance d'événements (alias) et classification produit.

export function normalize(input) {
  return String(input ?? '')
    .replace(/œ/gi, 'oe')
    .replace(/æ/gi, 'ae')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const reCache = new Map();
function re(src) {
  if (!reCache.has(src)) reCache.set(src, new RegExp(src, 'i'));
  return reCache.get(src);
}

/** Compile un événement (config ou DB) pour la reconnaissance. */
export function compileEvent(ev) {
  const aliases = (ev.aliases || []).map(normalize).filter(Boolean);
  return {
    ...ev,
    _aliases: aliases,
    _patterns: (ev.patterns || []).map(re),
    _require: (ev.requireAll || ev.require_all || []).map(re),
  };
}

/** Renvoie l'événement reconnu dans le texte, ou null. */
export function matchEvent(text, events, { includeInactive = false } = {}) {
  const t = ` ${normalize(text)} `;
  for (const raw of events) {
    const ev = raw._aliases ? raw : compileEvent(raw);
    if (!includeInactive && ev.active === false) continue;
    const hit = ev._aliases.some((a) => t.includes(` ${a} `)) || ev._patterns.some((p) => p.test(t));
    if (!hit) continue;
    if (ev._require.length && !ev._require.every((p) => p.test(t))) continue;
    return ev;
  }
  return null;
}

/** Types de produits, dans l'ordre de priorité (ETB avant coffret, display/bundle avant booster). */
export const CATEGORIES = [
  ['etb', 'ETB', ['etb', 'elite trainer box', 'coffret dresseur d elite', 'coffret dresseur elite', 'boite d entrainement elite']],
  ['display', 'Display', ['display', 'booster box', 'boite de 36 boosters', '36 boosters', '18 boosters']],
  ['bundle', 'Bundle', ['bundle', 'lot de 6 boosters', 'pack de 6 boosters']],
  ['promo', 'Carte promo', ['carte promo', 'cartes promo', 'carte promotionnelle', 'cartes promotionnelles', 'promo card']],
  ['collection_speciale', 'Collection spéciale', ['collection speciale', 'special collection', 'collection premium', 'premium collection', 'ultra premium']],
  ['coffret', 'Coffret', ['coffret', 'collection box', 'pokebox', 'tin', 'mini tin', 'boite metal']],
  ['booster', 'Booster', ['booster', 'boosters', 'blister', 'tripack', 'tri pack', 'duopack']],
  ['derive', 'Produit dérivé', ['peluche', 'figurine', 'classeur', 'portfolio', 'sleeves', 'protege cartes', 'pochettes', 'plush', 'binder', 'playmat', 'tapis de jeu']],
];

export const CATEGORY_LABELS = Object.fromEntries([
  ...CATEGORIES.map(([k, label]) => [k, label]),
  ['edition_limitee', 'Édition limitée'],
  ['exclusif', 'Exclusivité'],
  ['precommande', 'Précommande'],
  ['autre', 'Autre'],
]);

const FLAGS = {
  precommande: ['precommande', 'pre commande', 'precommander', 'pre order', 'preorder', 'en precommande'],
  reassort: ['reassort', 'restock', 'de retour en stock', 'retour en stock', 'nouveau stock', 'reapprovisionnement'],
  edition_limitee: ['edition limitee', 'limited edition', 'serie limitee', 'tirage limite'],
  exclusif: ['exclusif', 'exclusive', 'exclusivite'],
};

function hasAny(t, words) {
  return words.some((w) => t.includes(` ${w} `));
}

/** { category, flags[] } à partir d'un titre/texte. */
export function classifyProduct(text) {
  const t = ` ${normalize(text)} `;
  let category = 'autre';
  for (const [key, , words] of CATEGORIES) {
    if (hasAny(t, words)) { category = key; break; }
  }
  const flags = Object.entries(FLAGS).filter(([, w]) => hasAny(t, w)).map(([k]) => k);
  return { category, flags };
}

/** Type d'alerte déduit d'un texte libre (flux, page). Toujours prudent : défaut INFORMATION. */
export function inferAlertType(text) {
  const t = ` ${normalize(text)} `;
  if (hasAny(t, FLAGS.reassort)) return 'REASSORT';
  if (hasAny(t, ['rupture', 'epuise', 'plus de stock', 'sold out', 'victime de son succes'])) return 'RUPTURE';
  if (hasAny(t, [...FLAGS.precommande, 'sortie', 'disponible le', 'disponible a partir', 'des le', 'lancement', 'arrive le'])) return 'SORTIE';
  if (hasAny(t, ['arrivage', 'arrive', 'arrivee', 'en stock', 'disponible en magasin', 'en rayon', 'nouveautes', 'nouveaute'])) return 'ARRIVAGE';
  return 'INFORMATION';
}

export function slugify(s) {
  return normalize(s).replace(/ /g, '-').slice(0, 80) || 'x';
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
