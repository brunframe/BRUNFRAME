// Adaptation de VIGIE aux fonctions Netlify : API (requête web → gestionnaire Node existant), veille planifiée, import OSM.
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { createApp } from './server.js';
import { createBlobDb } from './persist.js';
import { runDue } from './collectors/run.js';
import { fetchStoresFromOSM } from './osm.js';

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
export const internalKey = (env) => (env.ADMIN_TOKEN ? sha(`vigie-internal:${env.ADMIN_TOKEN}`) : null);

export function createNetlifyRuntime({ getStore, env = process.env, fetchImpl, skipGuards = false /* tests uniquement */ }) {
  env.VIGIE_OUTBOX ||= '/tmp/vigie-outbox.jsonl';
  env.HOST_MIN_INTERVAL_MS ||= '4000';
  const appEnv = { ...env, WATCHERS: 'off' };
  const triggerImport = async (baseUrl) => {
    const key = internalKey(env);
    if (!key || !baseUrl) throw new Error('Import impossible : ADMIN_TOKEN ou URL du site manquant.');
    const r = await (fetchImpl || fetch)(`${baseUrl}/internal/import-stores`, { method: 'POST', headers: { 'x-vigie-key': key } });
    return { ok: r.status === 202 || r.ok, status: r.status };
  };
  const db = createBlobDb({
    store: () => getStore({ name: 'vigie', consistency: 'strong' }),
    build: (repo) => ({ app: createApp({ repo, env: appEnv, fetchImpl, hooks: { triggerImport } }) }),
  });

  /** Requête web → gestionnaire Node (req/res) existant → Response. */
  async function invoke(app, request, body, ip) {
    const url = new URL(request.url);
    const req = Readable.from(body?.length ? [body] : []);
    Object.assign(req, { method: request.method, url: url.pathname + url.search, headers: Object.fromEntries(request.headers), socket: { remoteAddress: ip || '?' } });
    return new Promise((resolve, reject) => {
      const res = {
        statusCode: 200, headers: {}, chunks: [], headersSent: false,
        writeHead(status, headers = {}) { this.statusCode = status; Object.assign(this.headers, headers); this.headersSent = true; return this; },
        write(c) { this.chunks.push(Buffer.from(c)); return true; },
        end(c) { if (c) this.chunks.push(Buffer.from(c)); resolve({ status: this.statusCode, headers: this.headers, body: Buffer.concat(this.chunks) }); },
      };
      Promise.resolve(app.handler(req, res)).catch(reject);
    });
  }

  async function api(request, context = {}) {
    const url = new URL(request.url);
    appEnv.PUBLIC_BASE_URL ||= env.PUBLIC_BASE_URL || context.site?.url || url.origin;
    if (url.pathname === '/api/stream') return Response.json({ error: 'Temps réel par actualisation périodique sur cette plateforme.' }, { status: 404 });
    const body = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(request.method) ? Buffer.from(await request.arrayBuffer()) : null;
    const run = (st) => invoke(st.app, request, body, context.ip);
    const out = request.method === 'GET' || request.method === 'HEAD'
      ? await db.read(run)
      : await db.write(run, { shouldSave: (r) => r.status < 400 });
    return new Response(request.method === 'HEAD' ? null : out.body, { status: out.status, headers: out.headers });
  }

  /** Veille planifiée : sources dues (budget de temps), et import OSM automatique si la base magasins est vide. */
  async function watch({ budgetMs = 20_000, baseUrl } = {}) {
    const deadline = Date.now() + budgetMs;
    let needImport = false;
    const results = await db.write(async ({ repo, app }) => {
      const real = repo.stores({ includeInactive: true }).filter((s) => !s.demo && s.scope === 'physical').length;
      const last = repo.getSetting('osm_import_requested_at');
      if (!real && (!last || Date.now() - Date.parse(last) > 6 * 3600e3)) { repo.setSetting('osm_import_requested_at', new Date().toISOString()); needImport = true; }
      const out = await runDue({ repo, engine: app.engine, fetchImpl, deadline, skipGuards });
      repo.setSetting('last_watch', { at: new Date().toISOString(), sources: out.length, signals: out.reduce((n, r) => n + r.created.length, 0) });
      return out;
    });
    if (needImport && baseUrl) await triggerImport(baseUrl).catch((e) => console.error('[import]', e.message));
    return results;
  }

  /** Import OSM (fonction de fond, jusqu'à 15 min). */
  async function importStores() {
    const communes = await db.read(({ repo }) => repo.communes().map((c) => ({ ...c, nom: c.name, codesPostaux: c.postcodes })));
    try {
      const { stores, endpoint, examined } = await fetchStoresFromOSM({ communes, fetchImpl, log: console.log });
      return db.write(({ repo }) => {
        const added = repo.importStores(stores);
        const res = { at: new Date().toISOString(), ok: true, endpoint, examined, found: stores.length, added };
        repo.setSetting('osm_import', res);
        return res;
      });
    } catch (e) {
      await db.write(({ repo }) => repo.setSetting('osm_import', { at: new Date().toISOString(), ok: false, error: e.message }));
      throw e;
    }
  }

  return { api, watch, importStores, db };
}
