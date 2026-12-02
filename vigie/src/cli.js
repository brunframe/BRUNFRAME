// Commandes :
//   watch-once [--all]  lance les sources dues (ou toutes)
//   seed-demo           crée des magasins ET signaux fictifs marqués DÉMO (jamais d'enseigne réelle, jamais diffusés sur Discord)
//   clear-demo          supprime tout ce qui est marqué DÉMO
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createEngine } from './alerts.js';
import { runDue } from './collectors/run.js';
import { seedDemo, clearDemo } from './demo.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
try { process.loadEnvFile(join(ROOT, '.env')); } catch { /* optionnel */ }
const [cmd, ...args] = process.argv.slice(2);
const repo = openDb();
const engine = createEngine({ repo });

if (cmd === 'watch-once') {
  const out = await runDue({ repo, engine, all: args.includes('--all') });
  for (const r of out) console.log(`source #${r.id} : ${r.created.length} signal(s)${r.error ? ` — ${r.error}` : ''}`);
  if (!out.length) console.log('Aucune source due (ajouter des sources dans /admin → Sources).');
} else if (cmd === 'clear-demo') {
  clearDemo(repo);
  console.log('Données DÉMO supprimées.');
} else if (cmd === 'seed-demo') {
  await seedDemo(repo, engine, { log: console.log });
} else {
  console.log('Usage : node src/cli.js watch-once [--all] | seed-demo | clear-demo');
}
