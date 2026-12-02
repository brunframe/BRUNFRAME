// Référentiels : types d'alertes, niveaux de fiabilité, statuts magasin, règles de fiabilité.

export const ALERT_TYPES = {
  ARRIVAGE: { emoji: '🔴', label: 'Arrivage', headline: 'DROP MAGASIN', desc: 'Un nouveau stock est signalé.' },
  SORTIE: { emoji: '🟠', label: 'Sortie', headline: 'SORTIE PROCHAINE', desc: 'Un produit doit être mis en vente prochainement.' },
  REASSORT: { emoji: '🟡', label: 'Réassort', headline: 'RÉASSORT', desc: 'Un produit précédemment en rupture revient.' },
  STOCK_CONFIRME: { emoji: '🟢', label: 'Stock confirmé', headline: 'STOCK CONFIRMÉ', desc: 'Une source fiable confirme la présence du produit.' },
  INFORMATION: { emoji: '🔵', label: 'Information', headline: 'INFO', desc: 'Information sur une future sortie ou un événement.' },
  // Interne : sert à l'historique et au statut carte, jamais envoyé en alerte.
  RUPTURE: { emoji: '⚫', label: 'Rupture', headline: 'RUPTURE', desc: 'Produit signalé épuisé.', silent: true },
};

export const RELIABILITY = {
  CONFIRME: { rank: 3, emoji: '🟢', label: 'Confirmé', desc: 'Source officielle ou information vérifiée.' },
  PROBABLE: { rank: 2, emoji: '🟡', label: 'Probable', desc: 'Plusieurs informations concordantes.' },
  A_SURVEILLER: { rank: 1, emoji: '🟠', label: 'À surveiller', desc: 'Information intéressante mais non confirmée.' },
  RUMEUR: { rank: 0, emoji: '🔴', label: 'Rumeur', desc: 'Information non vérifiée.' },
};

export const RELIABILITY_ORDER = ['RUMEUR', 'A_SURVEILLER', 'PROBABLE', 'CONFIRME'];
export const rankOf = (level) => RELIABILITY[level]?.rank ?? -1;

/** Nature de la source → fiabilité de base. */
export const SOURCE_KINDS = {
  official_structured: { label: 'Page officielle de l’enseigne (données produit)', base: 'CONFIRME' },
  official_verified: { label: 'Communication officielle vérifiée', base: 'CONFIRME' },
  official_text: { label: 'Page / compte officiel (détection automatique)', base: 'A_SURVEILLER' },
  press: { label: 'Média / site spécialisé', base: 'A_SURVEILLER' },
  community: { label: 'Signalement communautaire', base: 'RUMEUR' },
  anonymous: { label: 'Source non identifiée', base: 'RUMEUR' },
};

export const STORE_STATUS = {
  confirmed: { emoji: '🟢', label: 'Stock confirmé' },
  check: { emoji: '🟡', label: 'Information à vérifier' },
  out: { emoji: '🔴', label: 'Rupture' },
  none: { emoji: '⚪', label: 'Aucun signal récent' },
};

export const RADII_KM = [5, 10, 20, 30, 50];

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
}

/**
 * Fiabilité d'un signal à partir de ses sources.
 * Règles : jamais de CONFIRMÉ sans source officielle structurée ou validation humaine ;
 * la concordance de ≥ 2 sources indépendantes monte au plus à PROBABLE.
 */
export function assessReliability(sources = [], { verified = false } = {}) {
  if (verified) return { level: 'CONFIRME', reason: 'Vérifié par un modérateur' };
  if (!sources.length) return { level: 'RUMEUR', reason: 'Aucune source' };
  let best = 'RUMEUR'; let bestKind = sources[0].kind;
  for (const s of sources) {
    const base = SOURCE_KINDS[s.kind]?.base ?? 'RUMEUR';
    if (rankOf(base) > rankOf(best)) { best = base; bestKind = s.kind; }
  }
  if (best === 'CONFIRME') return { level: best, reason: SOURCE_KINDS[bestKind].label };
  const independent = new Set(sources.map((s) => s.author || hostOf(s.url) || s.label)).size;
  if (independent >= 2 && rankOf(best) < rankOf('PROBABLE')) {
    return { level: 'PROBABLE', reason: `${independent} sources indépendantes concordantes` };
  }
  return { level: best, reason: SOURCE_KINDS[bestKind]?.label || 'Source unique' };
}

/** « Stock confirmé » n'est autorisé qu'avec une fiabilité CONFIRMÉ ; sinon on parle d'arrivage signalé. */
export function coherentType(type, reliability) {
  if (type === 'STOCK_CONFIRME' && reliability !== 'CONFIRME') return 'ARRIVAGE';
  return ALERT_TYPES[type] ? type : 'INFORMATION';
}

/** Statut carte d'un magasin à partir de son dernier signal récent. */
export function storeStatus(latest, { windowDays = 7, now = Date.now() } = {}) {
  if (!latest) return 'none';
  const age = now - Date.parse(latest.detected_at);
  if (!(age <= windowDays * 86400e3)) return 'none';
  const strong = rankOf(latest.reliability) >= rankOf('PROBABLE');
  if (latest.stock_status === 'in_stock' && latest.reliability === 'CONFIRME') return 'confirmed';
  if (latest.stock_status === 'out_of_stock' && strong) return 'out';
  return 'check';
}

/** Statut de stock implicite d'un type d'alerte. */
export function stockStatusFor(type) {
  if (type === 'ARRIVAGE' || type === 'REASSORT' || type === 'STOCK_CONFIRME') return 'in_stock';
  if (type === 'RUPTURE') return 'out_of_stock';
  if (type === 'SORTIE') return 'upcoming';
  return 'unknown';
}
