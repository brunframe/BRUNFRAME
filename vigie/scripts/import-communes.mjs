// Génère data/communes-67.json : communes actuelles du Bas-Rhin (code INSEE, nom, codes postaux, population, EPCI, centre).
// Source principale : API officielle geo.api.gouv.fr (Etalab, Licence Ouverte). Repli hors-ligne : paquet npm
// @etalab/decoupage-administratif (même source, sans coordonnées → distances indisponibles jusqu'au prochain import).
import { writeFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const OUT = join(ROOT, 'data', 'communes-67.json');

function epciIndex() {
  const epci = require('@etalab/decoupage-administratif/data/epci.json');
  const idx = new Map();
  for (const e of epci) for (const m of e.membres || []) idx.set(m.code, e.nom);
  return idx;
}

async function fromApi() {
  const url = 'https://geo.api.gouv.fr/communes?codeDepartement=67&fields=nom,code,codesPostaux,population,centre,epci&format=json&geometry=centre';
  const res = await fetch(url, { headers: { 'user-agent': 'VigieTCG/0.1 (import communes)' }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const list = await res.json();
  return {
    source: 'geo.api.gouv.fr (Etalab, Licence Ouverte 2.0)',
    communes: list.map((c) => ({
      code: c.code, nom: c.nom, codesPostaux: c.codesPostaux, population: c.population ?? null, epci: c.epci?.nom ?? null,
      lat: c.centre?.coordinates?.[1] ?? null, lon: c.centre?.coordinates?.[0] ?? null,
    })),
  };
}

function fromPackage() {
  const all = require('@etalab/decoupage-administratif/data/communes.json');
  const epci = epciIndex();
  let previous = new Map();
  try { previous = new Map(JSON.parse(readFileSync(OUT, 'utf8')).communes.map((c) => [c.code, c])); } catch { /* premier import */ }
  return {
    source: '@etalab/decoupage-administratif (Etalab, Licence Ouverte 2.0) — coordonnées : import geo.api.gouv.fr requis',
    communes: all.filter((c) => c.departement === '67' && c.type === 'commune-actuelle').map((c) => ({
      code: c.code, nom: c.nom, codesPostaux: c.codesPostaux, population: c.population ?? null, epci: epci.get(c.code) ?? null,
      lat: previous.get(c.code)?.lat ?? null, lon: previous.get(c.code)?.lon ?? null,
    })),
  };
}

let data;
try {
  data = await fromApi();
  console.log(`geo.api.gouv.fr : ${data.communes.length} communes avec centre.`);
} catch (e) {
  console.warn(`geo.api.gouv.fr indisponible (${e.cause?.code || e.message}) → repli sur le paquet Etalab (sans coordonnées).`);
  data = fromPackage();
}
data.communes.sort((a, b) => a.code.localeCompare(b.code));
writeFileSync(OUT, `${JSON.stringify({ generated_at: new Date().toISOString(), source: data.source, communes: data.communes }, null, 0).replace(/},{/g, '},\n{')}\n`);
console.log(`→ ${OUT} (${data.communes.length} communes, ${data.communes.filter((c) => c.lat != null).length} avec coordonnées)`);
