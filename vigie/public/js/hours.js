// Horaires au format OpenStreetMap (sous-ensemble courant) : « Mo-Sa 09:00-19:00; Su off », plages multiples, 24/7.
const KEYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
export const DAY_FR = ['lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.', 'dim.'];
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const fmt = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

function expandDays(spec) {
  const out = new Set();
  for (const part of spec.split(',')) {
    const [a, b] = part.split('-').map((d) => KEYS.indexOf(d.trim()));
    if (a < 0 || (b !== undefined && b < 0)) return null;
    if (b === undefined) out.add(a);
    else for (let i = a; ; i = (i + 1) % 7) { out.add(i); if (i === b) break; }
  }
  return [...out];
}

/** Semaine : tableau de 7 jours (lundi = 0) → liste de plages [début, fin] en minutes, [] = fermé, null = inconnu. */
export function parseHours(oh) {
  if (!oh) return null;
  const src = oh.trim();
  if (src === '24/7') return Array.from({ length: 7 }, () => [[0, 1440]]);
  const week = Array(7).fill(null);
  for (const rule of src.split(';').map((s) => s.trim()).filter(Boolean)) {
    if (/^PH\b/.test(rule)) continue;
    const m = rule.match(/^([A-Za-z,\- ]+?)\s+(off|closed|\d{1,2}:\d{2}-\d{1,2}:\d{2}(?:\s*,\s*\d{1,2}:\d{2}-\d{1,2}:\d{2})*)$/);
    const m2 = !m && rule.match(/^(\d{1,2}:\d{2}-\d{1,2}:\d{2}(?:\s*,\s*\d{1,2}:\d{2}-\d{1,2}:\d{2})*)$/);
    const days = m ? expandDays(m[1].replace(/\s/g, '')) : m2 ? [0, 1, 2, 3, 4, 5, 6] : null;
    if (!days) return null;
    const val = (m ? m[2] : m2[1]);
    const spans = /^(off|closed)$/.test(val) ? [] : val.split(',').map((r) => r.trim().split('-').map(toMin)).map(([a, b]) => [a, b <= a ? b + 1440 : b]);
    for (const d of days) week[d] = spans;
  }
  // Règle OpenStreetMap : un jour absent des horaires est fermé.
  return week.some((d) => d !== null) ? week.map((d) => d ?? []) : null;
}

function parisNow(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return { day: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday), min: Number(p.hour) * 60 + Number(p.minute) };
}

/** { open, label } : « Ouvert · ferme à 19:00 » / « Fermé · ouvre demain à 09:00 », ou null si inconnu. */
export function openState(week, now) {
  if (!week) return null;
  const { day, min } = parisNow(now);
  const today = week[day];
  if (today === null) return null;
  for (const [a, b] of today) if (min >= a && min < b) return { open: true, label: `Ouvert · ferme à ${fmt(b)}`, closingSoon: b - min <= 45 };
  for (let i = 0; i < 8; i++) {
    const d = (day + i) % 7; const spans = week[d];
    if (!spans) continue;
    for (const [a] of spans) {
      if (i === 0 && a <= min) continue;
      return { open: false, label: `Fermé · ouvre ${i === 0 ? '' : i === 1 ? 'demain ' : `${DAY_FR[d]} `}à ${fmt(a)}` };
    }
  }
  return { open: false, label: 'Fermé' };
}

/** Lignes regroupées : [{ days: 'lun.–sam.', text: '09:00–19:00', today: bool }]. */
export function weekLines(week, now) {
  if (!week) return [];
  const { day } = parisNow(now);
  const txt = (s) => (s === null ? 'non publié' : s.length ? s.map(([a, b]) => `${fmt(a)}–${fmt(b)}`).join(', ') : 'fermé');
  const lines = [];
  for (let i = 0; i < 7; i++) {
    const t = txt(week[i]); const last = lines.at(-1);
    if (last && last.text === t && last.end === i - 1) { last.end = i; last.today ||= i === day; } else lines.push({ start: i, end: i, text: t, today: i === day });
  }
  return lines.map((l) => ({ days: l.start === l.end ? DAY_FR[l.start] : `${DAY_FR[l.start]}–${DAY_FR[l.end]}`, text: l.text, today: l.today }));
}
