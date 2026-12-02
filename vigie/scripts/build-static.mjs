// Construit le site dans dist/.
//   node scripts/build-static.mjs           → application réelle sur Netlify (API = fonctions, base = Netlify Blobs)
//   node scripts/build-static.mjs --demo    → démo statique sans serveur (magasins/alertes fictifs marqués DÉMO)
// Dans les deux cas : tentative d'import des magasins OpenStreetMap si data/stores-67.json est absent.
import { cpSync, mkdirSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const args = process.argv.slice(2);
const DEMO = args.includes('--demo');

// 1. Magasins réels (OpenStreetMap). L'échec n'empêche pas le build : la veille réessaiera en production.
if (!existsSync(join(ROOT, 'data/stores-67.json')) && !args.includes('--no-import')) {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/import-stores-osm.mjs')], { stdio: 'inherit', timeout: 400_000 });
  if (r.status !== 0) console.warn('⚠ Magasins OSM indisponibles pendant le build.');
}

// 2. Fichiers du site.
if (basename(DIST) !== 'dist') throw new Error('Dossier de sortie inattendu');
rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
for (const f of readdirSync(join(ROOT, 'public'))) {
  if (DEMO && ['admin.html', 'admin.js'].includes(f)) continue; // pas d'admin dans la démo statique
  cpSync(join(ROOT, 'public', f), join(DIST, f), { recursive: true });
}
mkdirSync(join(DIST, 'lib'), { recursive: true });
for (const f of ['model.js', 'geo.js', 'matcher.js']) cpSync(join(ROOT, 'src', f), join(DIST, 'lib', f));
cpSync(join(ROOT, 'node_modules/leaflet/dist'), join(DIST, 'vendor/leaflet'), { recursive: true, filter: (p) => !p.endsWith('.map') && !p.includes('leaflet-src') });
writeFileSync(join(DIST, 'config.js'), DEMO
  ? "// Démo statique (sans serveur).\nwindow.VIGIE_CONFIG = { mode: 'demo' };\n"
  : "// Application hébergée sur Netlify : API en fonctions, actualisation automatique toutes les 30 s.\nwindow.VIGIE_CONFIG = { mode: 'live', realtime: 'poll' };\n");
const SITE = process.env.PUBLIC_BASE_URL || process.env.URL || 'https://vigie-alertes-67.netlify.app';
// Démo : non indexée. Application : indexable, sauf l'admin et l'API.
writeFileSync(join(DIST, 'robots.txt'), DEMO ? 'User-agent: *\nDisallow: /\n' : `User-agent: *\nDisallow: /admin\nDisallow: /api/\nDisallow: /internal/\nSitemap: ${SITE}/sitemap.xml\n`);
if (!DEMO) writeFileSync(join(DIST, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${SITE}/</loc><changefreq>hourly</changefreq></url></urlset>\n`);
writeFileSync(join(DIST, '_headers'), `/*
${DEMO ? '  X-Robots-Tag: noindex, nofollow\n' : ''}  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(self)
  Content-Security-Policy: default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org https://*.tile.openstreetmap.org; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
/admin*
  X-Robots-Tag: noindex, nofollow
  Cache-Control: no-store
/fonts/*
  Cache-Control: public, max-age=31536000, immutable
/vendor/*
  Cache-Control: public, max-age=31536000, immutable
`);
if (!DEMO) writeFileSync(join(DIST, '_redirects'), '/admin  /admin.html  200\n');

// 3. Démo : instantané des données lu via la vraie API (sérialisation identique au serveur).
if (DEMO) {
  const { openDb } = await import('../src/db.js');
  const { createApp, listen } = await import('../src/server.js');
  const { seedDemo } = await import('../src/demo.js');
  const app = createApp({ repo: openDb(':memory:'), env: { WATCHERS: 'off', VIGIE_OUTBOX: join(tmpdir(), `vigie-build-${process.pid}.jsonl`) } });
  await seedDemo(app.repo, app.engine);
  const server = await listen(app, 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (p) => { const r = await fetch(base + p); if (!r.ok) throw new Error(`${p} → ${r.status}`); return r.json(); };
  const [meta, communes, stores, signals] = await Promise.all([get('/api/meta'), get('/api/communes?limit=1000'), get('/api/stores'), get('/api/signals?limit=200')]);
  const storeDetails = {};
  for (const s of stores) storeDetails[s.id] = await get(`/api/stores/${s.id}`);
  server.close();
  mkdirSync(join(DIST, 'data'), { recursive: true });
  writeFileSync(join(DIST, 'data/snapshot.json'), JSON.stringify({ generated_at: new Date().toISOString(), meta, communes, stores, signals, storeDetails }));
  console.log(`dist/ (démo) : ${communes.length} communes, ${stores.filter((s) => !s.demo).length} magasins réels, ${stores.filter((s) => s.demo).length} magasins DÉMO.`);
} else {
  const n = existsSync(join(ROOT, 'data/stores-67.json')) ? 'magasins OSM inclus' : 'magasins OSM : import automatique en production';
  console.log(`dist/ (application Netlify) prêt — ${n}.`);
}
