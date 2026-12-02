// Racine du projet, retrouvée aussi bien en local que dans une fonction serverless (fichiers inclus via included_files).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const task = process.env.LAMBDA_TASK_ROOT;
const candidates = [process.env.VIGIE_ROOT, join(here, '..'), task, task && join(task, 'vigie'), process.cwd(), join(process.cwd(), 'vigie')].filter(Boolean);

export const ROOT = candidates.find((d) => existsSync(join(d, 'config', 'zones.json'))) || join(here, '..');
export const fromRoot = (...p) => join(ROOT, ...p);
export const readJson = (p) => JSON.parse(readFileSync(fromRoot(p), 'utf8'));
