// Base SQLite persistée dans un stockage clé/valeur (Netlify Blobs) : chaque instance serverless travaille sur une copie
// locale (/tmp) et réécrit le fichier avec une écriture conditionnelle (ETag). En cas d'écriture concurrente,
// la copie est rechargée et l'opération rejouée.
import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from './db.js';

export class ConflictError extends Error {}

/**
 * @param {object} o
 * @param {() => {getMetadata, get, set}} o.store   fabrique du magasin de blobs (appelée à la demande)
 * @param {(repo) => object} o.build               construit les services (app, engine…) au-dessus du repo
 */
export function createBlobDb({ store, build, key = 'vigie.sqlite', tmp = tmpdir() }) {
  let state = null;
  let seq = 0;

  function drop() {
    if (!state) return;
    try { state.repo.raw.close(); } catch { /* déjà fermée */ }
    try { rmSync(state.file, { force: true }); rmSync(`${state.file}-journal`, { force: true }); } catch { /* fichier temporaire */ }
    state = null;
  }

  async function load({ force = false } = {}) {
    const s = store();
    const meta = await s.getMetadata(key);
    const etag = meta?.etag ?? null;
    if (!force && state && state.etag === etag) return state;
    drop();
    const file = join(tmp, `vigie-${process.pid}-${Date.now()}-${seq++}.sqlite`);
    if (etag) {
      const buf = await s.get(key, { type: 'arrayBuffer' });
      if (buf) writeFileSync(file, Buffer.from(buf));
    }
    const repo = openDb(file, { wal: false });
    state = { etag, file, repo, ...build(repo) };
    return state;
  }

  async function save() {
    const data = readFileSync(state.file);
    const r = await store().set(key, data, state.etag ? { onlyIfMatch: state.etag } : { onlyIfNew: true });
    if (!r?.modified) { drop(); throw new ConflictError('Écriture concurrente'); }
    state.etag = r.etag ?? (await store().getMetadata(key))?.etag ?? null;
  }

  /** Lecture seule : état le plus récent, sans réécriture. */
  async function read(fn) { return fn(await load()); }

  /** Écriture : rejoue fn sur un état frais en cas de conflit. shouldSave(résultat) permet d'éviter une réécriture inutile. */
  async function write(fn, { retries = 4, shouldSave = () => true } = {}) {
    let last;
    for (let i = 0; i <= retries; i++) {
      const st = await load({ force: i > 0 });
      const out = await fn(st);
      if (!shouldSave(out)) return out;
      try { await save(); return out; } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        last = e;
        await new Promise((r) => setTimeout(r, 50 + Math.random() * 200 * (i + 1)));
      }
    }
    throw last;
  }

  return { load, read, write, reset: drop };
}

/** Magasin en mémoire au comportement identique (ETag, onlyIfMatch/onlyIfNew) : tests et développement local. */
export function memoryBlobStore() {
  const data = new Map();
  let n = 0;
  return {
    async getMetadata(k) { const v = data.get(k); return v ? { etag: v.etag, metadata: {} } : null; },
    async get(k) { const v = data.get(k); return v ? v.buf.buffer.slice(v.buf.byteOffset, v.buf.byteOffset + v.buf.byteLength) : null; },
    async set(k, buf, opts = {}) {
      const cur = data.get(k);
      if (opts.onlyIfNew && cur) return { modified: false };
      if (opts.onlyIfMatch && cur?.etag !== opts.onlyIfMatch) return { modified: false };
      const etag = `"${++n}"`;
      data.set(k, { buf: Buffer.from(buf), etag });
      return { modified: true, etag };
    },
    _data: data,
  };
}
