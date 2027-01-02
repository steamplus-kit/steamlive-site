#!/usr/bin/env bun
/**
 * Export every SteamLive game-detail payload as gzip NDJSON for an external dynamic layer.
 *
 *   bun apps/web/scripts/export-games-jsonl.mjs --out=./dist/games.jsonl.gz [--db=...] [--hub=...] [--limit=N]
 *
 * Cross-platform: paths use path.resolve; --db/--hub default to STEAMLIVE_DB / STEAMLIVE_HUB_DB
 * or <project>/data/*.sqlite (loaded via @steamlive/core/config, including .env).
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import store from '@steamlive/core/store';
import { resolveConfig } from '@steamlive/core/config';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] === undefined ? '1' : m[2]] : [a, '1'];
}));
const cfg = resolveConfig(args);
const dbFile = cfg.DB_FILE;
const hubFile = cfg.HUB_FILE;
const out = args.out;
const limit = args.limit ? Math.max(1, Number(args.limit) || 0) : 0;
if (!out) {
    console.error('usage: bun apps/web/scripts/export-games-jsonl.mjs --out=<file.jsonl.gz> [--db=...] [--hub=...] [--limit=N]');
    process.exit(2);
}

const ids = new Set();
try {
    const raw = new Database(dbFile, { readonly: true });
    for (const r of raw.prepare('SELECT appid FROM game').iterate()) ids.add(Number(r.appid));
    for (const r of raw.prepare('SELECT DISTINCT appid FROM price').iterate()) ids.add(Number(r.appid));
    raw.close();
} catch (e) {
    console.error('read steamlive db failed: ' + e.message);
    process.exit(1);
}
try {
    if (fs.existsSync(hubFile)) {
        const hub = new Database(hubFile, { readonly: true });
        try {
            for (const r of hub.prepare('SELECT appid FROM region_blocked').iterate()) ids.add(Number(r.appid));
        } catch (e) { /* region_blocked missing -> ignore */ }
        hub.close();
    }
} catch (e) { /* hub optional */ }

let appids = Array.from(ids).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
if (limit) appids = appids.slice(0, limit);
if (!appids.length) {
    console.error('no appids to export');
    process.exit(1);
}

const db = store.open(dbFile);
store.openHub(hubFile);

fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
const gzip = zlib.createGzip({ level: 6 });
gzip.setMaxListeners(0);
const dest = fs.createWriteStream(out);
gzip.pipe(dest);
const writeLine = (line) => new Promise((resolve, reject) => {
    const ok = gzip.write(line + '\n', 'utf8');
    if (ok) return resolve();
    gzip.once('drain', resolve);
    gzip.once('error', reject);
});

const t0 = Date.now();
let exported = 0;
let skipped = 0;
let lastLog = Date.now();
try {
    for (const appid of appids) {
        let g = null;
        try { g = store.game(db, appid); } catch (e) { g = null; }
        if (!g || g.error || !g.appid) {
            skipped++;
        } else {
            await writeLine(JSON.stringify(g));
            exported++;
        }
        if (Date.now() - lastLog > 10000) {
            lastLog = Date.now();
            console.error(`[export] ${exported + skipped}/${appids.length} exported=${exported} skipped=${skipped} elapsed=${((Date.now() - t0) / 1000).toFixed(1)}s`);
        }
    }
    await new Promise((resolve, reject) => {
        gzip.end(() => resolve());
        gzip.once('error', reject);
    });
    await new Promise((resolve, reject) => {
        dest.once('finish', resolve);
        dest.once('error', reject);
    });
} catch (e) {
    console.error('[export] failed: ' + (e && e.message ? e.message : e));
    try { store.close(); } catch (err) { /* ignore */ }
    process.exit(1);
}
try { store.close(); } catch (e) { /* ignore */ }

const gzBytes = fs.statSync(out).size;
const summary = {
    ok: true,
    appids: appids.length,
    exported,
    skipped,
    gz_bytes: gzBytes,
    took_ms: Date.now() - t0,
    out: path.resolve(out),
};
console.log(JSON.stringify(summary));