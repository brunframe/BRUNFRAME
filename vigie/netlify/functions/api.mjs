// API VIGIE (toutes les routes /api/*) : même code que le serveur Node, base persistée dans Netlify Blobs.
import { getStore } from '@netlify/blobs';
import { createNetlifyRuntime } from '../../src/netlify.js';

const runtime = createNetlifyRuntime({ getStore });

export default (request, context) => runtime.api(request, context);

export const config = { path: ['/api/*', '/healthz'] };
