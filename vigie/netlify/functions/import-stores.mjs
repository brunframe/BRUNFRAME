// Import des magasins du Bas-Rhin depuis OpenStreetMap (fonction de fond : jusqu'à 15 minutes).
// Appel interne uniquement (clé dérivée d'ADMIN_TOKEN), déclenché par l'admin ou par la veille.
import { getStore } from '@netlify/blobs';
import { createNetlifyRuntime, internalKey } from '../../src/netlify.js';

const runtime = createNetlifyRuntime({ getStore });

export default async (request) => {
  const key = internalKey(process.env);
  if (!key || request.headers.get('x-vigie-key') !== key) return new Response('Accès refusé', { status: 403 });
  const res = await runtime.importStores();
  console.log(`[import OSM] ${res.found} magasins trouvés, ${res.added} ajoutés (${res.endpoint}).`);
};

export const config = { background: true, path: '/internal/import-stores' };
