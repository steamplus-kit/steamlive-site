#!/usr/bin/env node
/**
 * 手动预热 / 刷新 Steam 社区标签缓存（独立于站点进程，边车库 WAL 支持在线并发读）。
 *
 * 用法：
 *   node scripts/sync-tags.mjs [--scope=deals|all] [--limit=N] [--db=...] [--tagsDb=...]
 *
 *   --scope=deals（默认）：只同步当前打折游戏（折扣中心标签筛选最快就绪）
 *   --scope=all          ：同步全部折扣游戏 + game 表游戏（覆盖更广游戏库）
 */
import store from '../lib/store.mjs';
import tags from '../lib/tags.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] === undefined ? '1' : m[2]] : [a, '1'];
}));

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = args.dataDir || process.env.STEAMLIVE_DATA_DIR || path.join(ROOT, 'data');
const dbFile = path.resolve(String(args.db || process.env.STEAMLIVE_DB || path.join(dataDir, 'steamlive.sqlite')));
const hubFile = path.resolve(String(args.hub || process.env.STEAMLIVE_HUB_DB || path.join(dataDir, 'hub.sqlite')));
const tagsDbFile = path.resolve(String(args.tagsDb || process.env.STEAMLIVE_TAGS_DB || path.join(path.dirname(dbFile), 'steamlive-tags.sqlite')));
const cfg = { DB_FILE: dbFile, HUB_FILE: hubFile, TAGS_DB: tagsDbFile };
const scope = args.scope === 'all' ? 'all' : 'deals';
const limit = args.limit ? Math.max(1, Number(args.limit) || 0) : 0;

if (!store.ready(store.open(cfg.DB_FILE))) {
    console.error(JSON.stringify({ ok: false, error: 'main_db_not_ready', db: cfg.DB_FILE }));
    process.exit(1);
}
const db = store.open(cfg.DB_FILE);

let ids = db.prepare('SELECT DISTINCT appid FROM price WHERE discount_pct > 0 AND is_free = 0 ORDER BY appid').all()
    .map((r) => Number(r.appid));
if (scope === 'all') {
    const set = new Set(ids);
    for (const r of db.prepare('SELECT appid FROM game ORDER BY appid').iterate()) set.add(Number(r.appid));
    for (const r of db.prepare('SELECT DISTINCT appid FROM price').iterate()) set.add(Number(r.appid));
    const siblingHub = path.join(path.dirname(cfg.DB_FILE), 'hub.sqlite');
    const hubFile = fs.existsSync(cfg.HUB_FILE) ? cfg.HUB_FILE : (fs.existsSync(siblingHub) ? siblingHub : null);
    if (hubFile) {
        const hub = store.openHub(hubFile);
        if (hub) {
            try { for (const r of hub.prepare('SELECT appid FROM region_blocked').iterate()) set.add(Number(r.appid)); } catch (e) { /* ignore */ }
        }
    }
    ids = [...set].sort((a, b) => a - b);
}
if (limit) ids = ids.slice(0, limit);

const t0 = Date.now();
const syncer = tags.createTagSynchronizer({
    tagsFile: cfg.TAGS_DB,
    logger: (m) => console.error('[sync-tags] ' + m),
    concurrency: 3,
});

const res = await syncer.syncAppids(ids, {
    onProgress: ({ doneApps, totalApps }) => {
        if (doneApps % 400 < 80 || doneApps >= totalApps) {
            console.error(`[sync-tags] ${doneApps}/${totalApps} apps processed (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
        }
    },
});

store.close();
console.log(JSON.stringify({ ok: true, scope, tagsDb: cfg.TAGS_DB, ...res, totalSeconds: Math.round((Date.now() - t0) / 1000) }));
