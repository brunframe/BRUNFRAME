// Veille 24 h/24 : toutes les 10 minutes (UTC), lance les sources surveillées arrivées à échéance.
// Déclenche aussi l'import des magasins OpenStreetMap tant que la base magasins est vide.
import { getStore } from '@netlify/blobs';
import { createNetlifyRuntime } from '../../src/netlify.js';

const runtime = createNetlifyRuntime({ getStore });

export default async () => {
  const out = await runtime.watch({ baseUrl: process.env.PUBLIC_BASE_URL || process.env.URL });
  console.log(`[veille] ${out.length} source(s) traitée(s), ${out.reduce((n, r) => n + r.created.length, 0)} signal(s).`);
};

export const config = { schedule: '*/10 * * * *' };
