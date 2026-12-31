#!/usr/bin/env node
/**
 * Export every SteamLive game-detail payload as gzip NDJSON for the HK MySQL dynamic layer.
 *
 *   node scripts/export-games-jsonl.mjs --out=C:/temp/games.jsonl.gz [--db=...] [--hub=...] [--limit=N]
 *
 * Each line is the exact JSON object returned by GET /api/game/<appid> (same shape as store.game()).
 * AppID set = game table ∪ price table ∪ hub region_blocked (all appids the site may link to).
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import store from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] === undefined ? '1' : m[2]] : [a, '1'];
}));
const dbFile = args.db || 'C:/sqlite-data/steamlive.sqlite';
const hubFile = args.hub || 'C:/sqlite-data/hub.sqlite';
const out = args.out;
const limit = args.limit ? Math.max(1, Number(args.limit) || 0) : 0;
if (!out) {
    console.error('usage: node export-games-jsonl.mjs --out=<file.jsonl.gz> [--db=...] [--hub=...] [--limit=N]');
    process.exit(2);
}

const ids = new Set();
try {
    const raw = new DatabaseSync(dbFile, { readOnly: true });
    for (const r of raw.prepare('SELECT appid FROM game').iterate()) ids.add(Number(r.appid));
    for (const r of raw.prepare('SELECT DISTINCT appid FROM price').iterate()) ids.add(Number(r.appid));
    raw.close();
} catch (e) {
    console.error('read steamlive db failed: ' + e.message);
    process.exit(1);
}
try {
    if (fs.existsSync(hubFile)) {
        const hub = new DatabaseSync(hubFile, { readOnly: true });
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

const rawPath = out.replace(/\.gz$/, '');
const gzBytes = fs.statSync(out).size;
const summary = {
    ok: true,
    appids: appids.length,
    exported,
    skipped,
    gz_bytes: gzBytes,
    took_ms: Date.now() - t0,
    out,
};
console.log(JSON.stringify(summary));
void rawPath;
void HERE;