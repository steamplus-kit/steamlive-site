'use strict';
/**
 * SteamLive · 社区标签缓存与筛选层（独立 WAL 边车库 steamlive-tags.sqlite）
 * ---------------------------------------------------------------------------
 * 为什么不直接改采集器主库的 game 表结构：
 *   steamlive.sqlite 的 game/price 由外部采集器写入，站点服务再加一张独立边车库
 *   存 game_tag（appid, tagid）与 tag_dict（tagid, 中英文名称）即可：
 *     · 不改采集器表结构，不与其写入争锁（WAL 模式读写并发）；
 *     · 请求期主库只附加只读别名 tagdb 做 EXISTS 子查询，走索引、不做全表扫；
 *     · 标签筛选失败时不返回「未筛选的假结果」。
 *
 * 标签数据来自 Steam 官方免 Key 接口：
 *   IStoreBrowseService/GetItems（data_request.include_tag_count，返回 tags/tagids）
 *   IStoreService/GetLocalizedNameForTags（返回中文 name + english_name）
 * 解析与「失败不写负缓存」原则参考：
 *   - gamevault-millennium-plugins 的 GVP.tags（MIT）与 datou1996/steam-tag-filter（MIT）
 */

import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { ROOT_DIR } from './config.mjs';
import { SEED_TAGS, TAG_GROUPS, GROUP_BY_KEY, SEED_TAG_MAP } from './tag-presets.mjs';

const API_ROOT = 'https://api.steampowered.com';
const DEFAULT_MAX_TAGS_PER_GAME = 20;
const DEFAULT_BATCH_ITEMS = 80; // URL 长度约 2300 字符，远小于 4096 上限

let _tags = null;
let _tagsFile = null;
const _handles = new Map();
let _configuredFile = null;
const _attachedToMain = new WeakMap(); // mainDb -> attachedPath

function isPositiveInt(n) {
    return typeof n === 'number' && Number.isFinite(n) && n > 0 && Math.floor(n) === n;
}

export function resolveTagsFile(mainDbFile) {
    if (_configuredFile) return _configuredFile;
    const envFile = String(process.env.STEAMLIVE_TAGS_DB || '').trim();
    if (envFile) return path.resolve(envFile);
    const base = mainDbFile || process.env.STEAMLIVE_DB || path.join(ROOT_DIR, 'data', 'steamlive.sqlite');
    return path.join(path.dirname(path.resolve(base)), 'steamlive-tags.sqlite');
}

export function configure({ file, mainDbFile } = {}) {
    _configuredFile = file ? path.resolve(String(file)) : null;
    return resolveTagsFile(mainDbFile);
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS tag_dict (
    tagid INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    en_name TEXT,
    norm_name TEXT,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS game_tag (
    appid INTEGER NOT NULL,
    tagid INTEGER NOT NULL,
    weight REAL NOT NULL DEFAULT 0,
    rank INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (appid, tagid)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ix_game_tag_tagid ON game_tag(tagid, appid);
CREATE TABLE IF NOT EXISTS tag_app_state (
    appid INTEGER PRIMARY KEY,
    updated_at INTEGER NOT NULL,
    tag_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tag_meta (
    key TEXT PRIMARY KEY,
    value TEXT
);
`;

export function openTags(file, { create = true } = {}) {
    const f = path.resolve(file || resolveTagsFile());
    if (_handles.has(f)) {
        _tags = _handles.get(f);
        _tagsFile = f;
        return _tags;
    }
    if (!create && !fs.existsSync(f)) return null;
    if (create) fs.mkdirSync(path.dirname(f), { recursive: true });
    const db = new Database(f, { create });
    db.exec('PRAGMA busy_timeout = 5000');
    if (create) {
        db.exec('PRAGMA journal_mode = WAL');
        db.exec(SCHEMA_SQL);
    } else {
        try { db.exec('PRAGMA journal_mode = WAL'); } catch (e) { /* 只读介质降级 */ }
    }
    _tags = db;
    _tagsFile = f;
    _handles.set(f, db);
    return _tags;
}

export function tagsDb() {
    return openTags(resolveTagsFile(), { create: true });
}

export function closeTags(file = null) {
    if (file) {
        const f = path.resolve(file);
        const h = _handles.get(f);
        if (h) { try { h.close(); } catch (e) { /* ignore */ } _handles.delete(f); }
        if (_tags === h) { _tags = null; _tagsFile = null; }
        return;
    }
    for (const h of _handles.values()) { try { h.close(); } catch (e) { /* ignore */ } }
    _handles.clear();
    _tags = null;
    _tagsFile = null;
}

/** 把已存在的边车库只读附加到主库连接（别名 tagdb）；不存在则返回 false，不创建空库。 */
export function attachExistingTo(mainDb, mainDbFile) {
    if (!mainDb) return false;
    const f = path.resolve(_configuredFile || process.env.STEAMLIVE_TAGS_DB || resolveTagsFile(mainDbFile));
    if (!fs.existsSync(f)) return false;
    // 若还没写入过 schema（异常空文件）也视为不可用
    try {
        const prev = _attachedToMain.get(mainDb);
        if (prev === f) return true;
        if (prev && prev !== f) {
            try { mainDb.exec('DETACH DATABASE tagdb'); } catch (e) { return false; }
        } else if (!prev) {
            const dbs = mainDb.prepare('PRAGMA database_list').all();
            if (dbs.some((d) => d.name === 'tagdb')) {
                try { mainDb.exec('DETACH DATABASE tagdb'); } catch (e) { return false; }
            }
        }
        mainDb.prepare('ATTACH DATABASE ? AS tagdb').run(f);
        // 校验表存在（尚未初始化完成的空库不启用标签过滤）
        mainDb.prepare("SELECT name FROM tagdb.sqlite_master WHERE type='table' AND name='game_tag'").get();
        _attachedToMain.set(mainDb, f);
        return true;
    } catch (e) {
        try {
            const dbs = mainDb.prepare('PRAGMA database_list').all();
            if (dbs.some((d) => d.name === 'tagdb')) mainDb.exec('DETACH DATABASE tagdb');
        } catch (e2) { /* ignore */ }
        _attachedToMain.delete(mainDb);
        return false;
    }
}

// ---------------------------------------------------------------------------
// 纯函数：Steam 接口 URL / 切批 / 响应解析（单元测试覆盖）
// ---------------------------------------------------------------------------

export function storeItemsUrl(ids, lang = 'schinese') {
    const input = {
        ids: (Array.isArray(ids) ? ids : []).map((id) => ({ appid: Number(id) })).filter((x) => isPositiveInt(x.appid)),
        // tagid 为全球统一数字 ID；用非锁区 country_code 拉取可避免锁区条目返回 success=15 且无 tags 字段
        context: { language: lang || 'schinese', country_code: 'US' },
        data_request: { include_tag_count: DEFAULT_MAX_TAGS_PER_GAME },
    };
    return API_ROOT + '/IStoreBrowseService/GetItems/v1/?input_json=' + encodeURIComponent(JSON.stringify(input));
}

export function tagNamesUrl(tagIds, lang = 'schinese') {
    const input = {
        language: lang || 'schinese',
        tagids: (Array.isArray(tagIds) ? tagIds : []).map(Number).filter(isPositiveInt),
    };
    return API_ROOT + '/IStoreService/GetLocalizedNameForTags/v1/?input_json=' + encodeURIComponent(JSON.stringify(input));
}

export function batches(ids, maxN = DEFAULT_BATCH_ITEMS, maxLen = 3800) {
    const arr = Array.isArray(ids) ? ids.map(Number).filter(isPositiveInt) : [];
    const out = [];
    let batch = [];
    for (const id of arr) {
        const probe = batch.concat([id]);
        if (batch.length && (probe.length > maxN || storeItemsUrl(probe).length > maxLen)) {
            out.push(batch);
            batch = [id];
        } else {
            batch = probe;
        }
    }
    if (batch.length) out.push(batch);
    return out;
}

function asObj(input) {
    if (!input) return null;
    if (typeof input === 'string') {
        try { return JSON.parse(input); } catch (e) { return null; }
    }
    return typeof input === 'object' ? input : null;
}

/** 解析 GetItems 返回：{ ok, apps: { appid: [{ tagid, weight }] } }，store_items 缺失视为失败。 */
export function parseStoreItems(input) {
    const j = asObj(input);
    if (!j || !j.response || !Array.isArray(j.response.store_items)) return { ok: false, apps: {} };
    const apps = {};
    for (const it of j.response.store_items) {
        if (!it || typeof it !== 'object') continue;
        const appid = Number(it.appid);
        if (!isPositiveInt(appid)) continue;
        const list = Array.isArray(it.tags) ? it.tags.map((t) => ({ tagid: Number(t && t.tagid), weight: Number(t && t.weight) || 0 }))
            : (Array.isArray(it.tagids) ? it.tagids.map((id) => ({ tagid: Number(id), weight: 0 })) : []);
        const seen = new Set();
        const tags = [];
        for (const t of list) {
            if (!isPositiveInt(t.tagid) || seen.has(t.tagid)) continue;
            seen.add(t.tagid);
            tags.push({ tagid: t.tagid, weight: t.weight });
        }
        // 仅在官方确认返回标签列表（或 success===1 明确空列表）时写入；地区限制等错误响应不记为「无标签」
        if (it.success === 0) { apps[String(appid)] = []; continue; }
        if (it.success !== 1 && !Array.isArray(it.tags) && !Array.isArray(it.tagids)) continue;
        apps[String(appid)] = tags;
    }
    return { ok: true, apps };
}

/** 解析 GetLocalizedNameForTags 返回：{ ok, names: { tagid: { name, en, norm } } } */
export function parseTagNames(input) {
    const j = asObj(input);
    if (!j || !j.response || !Array.isArray(j.response.tags)) return { ok: false, names: {} };
    const names = {};
    for (const t of j.response.tags) {
        const id = Number(t && t.tagid);
        if (!isPositiveInt(id)) continue;
        const name = typeof t.name === 'string' && t.name ? t.name : (t.english_name || '');
        if (!name) continue;
        names[String(id)] = {
            name,
            en: typeof t.english_name === 'string' && t.english_name ? t.english_name : name,
            norm: typeof t.normalized_name === 'string' ? t.normalized_name : '',
        };
    }
    return { ok: true, names };
}

// ---------------------------------------------------------------------------
// 筛选条件归一化与 SQL 生成
// ---------------------------------------------------------------------------

export function parseIdList(raw, max = 20) {
    let arr = [];
    if (Array.isArray(raw)) arr = raw;
    else if (typeof raw === 'string' && raw.trim()) arr = raw.split(',');
    else if (typeof raw === 'number') arr = [raw];
    const out = [];
    const seen = new Set();
    for (const v of arr) {
        const s = String(v).trim();
        if (!/^\d{1,12}$/.test(s)) continue;
        const n = Number(s);
        if (!isPositiveInt(n) || seen.has(n)) continue;
        seen.add(n);
        out.push(n);
        if (out.length >= max) break;
    }
    return out;
}

function parseGroupKeys(raw, max = 8) {
    let arr = [];
    if (Array.isArray(raw)) arr = raw;
    else if (typeof raw === 'string' && raw.trim()) arr = raw.split(',');
    const out = [];
    const seen = new Set();
    for (const v of arr) {
        const k = String(v).trim();
        if (!GROUP_BY_KEY.has(k) || seen.has(k)) continue;
        seen.add(k);
        out.push(k);
        if (out.length >= max) break;
    }
    return out;
}

export function normalizeTagFilter(opts = {}) {
    const tagIds = parseIdList(opts.tags !== undefined ? opts.tags : opts.tagIds, 20);
    const excludeTagIds = parseIdList(opts.excludeTags !== undefined ? opts.excludeTags : opts.excludeTagIds, 20);
    const groupKeys = parseGroupKeys(opts.tagGroups !== undefined ? opts.tagGroups : opts.tagGroupsKeys, 8);
    const tagMode = String(opts.tagMode || 'all').toLowerCase() === 'any' ? 'any' : 'all';
    return {
        tagIds,
        excludeTagIds,
        groupKeys,
        tagMode,
        active: tagIds.length > 0 || excludeTagIds.length > 0 || groupKeys.length > 0,
    };
}

/**
 * 生成参数化 EXISTS 子查询（绝不拼接未净化的 ID 字符串）。
 * appidCol 必须是带表别名前缀的列名（如 'p.appid' 或外层查询 'ta.appid'），防止与子查询 gt.appid 同名混淆。
 * tablePrefix 默认 'tagdb.'（附加库场景），直接查边车库时传 ''。
 */
export function buildTagWhereSql(tf, appidCol = 'p.appid', tablePrefix = 'tagdb.') {
    const params = [];
    const pos = [];
    const inClause = (alias, ids) => {
        const ph = ids.map(() => '?').join(',');
        params.push(...ids);
        return `EXISTS (SELECT 1 FROM ${tablePrefix}game_tag ${alias} WHERE ${alias}.appid = ${appidCol} AND ${alias}.tagid IN (${ph}))`;
    };
    if (tf.tagIds.length) {
        if (tf.tagMode === 'any') {
            pos.push(inClause('gt', tf.tagIds));
        } else {
            for (const id of tf.tagIds) {
                params.push(id);
                pos.push(`EXISTS (SELECT 1 FROM ${tablePrefix}game_tag gt WHERE gt.appid = ${appidCol} AND gt.tagid = ?)`);
            }
        }
    }
    for (const key of tf.groupKeys) {
        const g = GROUP_BY_KEY.get(key);
        if (g && g.tagIds.length) pos.push(inClause('gt', g.tagIds));
    }
    const clauses = [];
    if (pos.length) {
        clauses.push(pos.length === 1 ? pos[0] : '(' + pos.join(tf.tagMode === 'any' ? ' OR ' : ' AND ') + ')');
    }
    if (tf.excludeTagIds.length) {
        clauses.push('NOT ' + inClause('gx', tf.excludeTagIds));
    }
    if (!clauses.length) return { sql: '', params: [] };
    return {
        sql: clauses.length === 1 ? clauses[0] : '(' + clauses.join(' AND ') + ')',
        params,
    };
}

/** 在边车库上直接求「满足标签组合」的 appid 集合（供锁区列表等内存列表筛选）。 */
export function appidsMatchingTagFilter(tf, mainDbFile) {
    if (!tf || !tf.active) return null;
    const db = openTags(resolveTagsFile(mainDbFile), { create: false });
    if (!db) return new Set();
    const { sql, params } = buildTagWhereSql(tf, 'ta.appid', '');
    if (!sql) return null;
    try {
        const rows = db.prepare(`SELECT ta.appid FROM tag_app_state ta WHERE ${sql}`).all(...params);
        return new Set(rows.map((r) => Number(r.appid)));
    } catch (e) {
        return new Set();
    }
}

function nameForTagRow(row) {
    if (row.name) return row.name;
    const seed = SEED_TAG_MAP.get(Number(row.tagid));
    return seed ? seed.name : null;
}

function enForTagRow(row) {
    if (row.en_name) return row.en_name;
    const seed = SEED_TAG_MAP.get(Number(row.tagid));
    return seed ? seed.en : (row.name || '');
}

/** 批量取一组 appid 的前 N 个标签（按 Steam 标签权重顺序 rank），用于列表卡片标签 chip 展示。 */
export function tagItemsForAppids(appids, limit = 4, mainDbFile) {
    const out = new Map();
    const ids = [...new Set((Array.isArray(appids) ? appids : []).map(Number).filter(isPositiveInt))];
    for (const id of ids) out.set(id, []);
    if (!ids.length) return out;
    const db = openTags(resolveTagsFile(mainDbFile), { create: false });
    if (!db) return out;
    const lim = Math.max(1, Math.min(30, Number(limit) || 4));
    for (let i = 0; i < ids.length; i += 400) {
        const chunk = ids.slice(i, i + 400);
        const ph = chunk.map(() => '?').join(',');
        try {
            const rows = db.prepare(`SELECT gt.appid, gt.tagid, gt.weight, gt.rank, td.name, td.en_name
                FROM game_tag gt LEFT JOIN tag_dict td ON td.tagid = gt.tagid
                WHERE gt.appid IN (${ph}) ORDER BY gt.rank ASC, gt.weight DESC`).all(...chunk);
            const tmp = new Map(chunk.map((id) => [id, []]));
            for (const r of rows) {
                const name = nameForTagRow(r);
                if (!name) continue;
                const arr = tmp.get(Number(r.appid));
                if (arr && arr.length < lim) arr.push({ id: Number(r.tagid), name, en: enForTagRow(r) });
            }
            for (const [k, v] of tmp) out.set(k, v);
        } catch (e) { /* 返回已收集部分 */ }
    }
    return out;
}

export function enrichTagItems(items, limit = 4, mainDbFile) {
    if (!Array.isArray(items) || !items.length) return items || [];
    const map = tagItemsForAppids(items.map((x) => x.appid), limit, mainDbFile);
    for (const r of items) r.tagItems = map.get(Number(r.appid)) || [];
    return items;
}

export function tagDetailsForApp(appid, limit = 20, mainDbFile) {
    return tagItemsForAppids([appid], limit, mainDbFile).get(Number(appid)) || [];
}

// ---------------------------------------------------------------------------
// 标签目录（供 /api/tags：词典 + 出现频次 + 精选组 + 同步状态）
// ---------------------------------------------------------------------------

let _countsMemo = null;
const _syncState = {
    syncing: false,
    done: 0,
    total: 0,
    lastSweepStartedAt: null,
    lastSweepFinishedAt: null,
    lastError: null,
};

export function getSyncStatus() {
    return { ..._syncState };
}

export function nameForTag(id) {
    const n = Number(id);
    if (!isPositiveInt(n)) return null;
    if (_tags) {
        try {
            const r = _tags.prepare('SELECT name FROM tag_dict WHERE tagid=?').get(n);
            if (r && r.name) return r.name;
        } catch (e) { /* ignore */ }
    }
    const seed = SEED_TAG_MAP.get(n);
    return seed ? seed.name : null;
}

export function catalog({ q = '', mainDbFile, targetDeals = null } = {}) {
    const db = openTags(resolveTagsFile(mainDbFile), { create: true });
    const byId = new Map();
    for (const [id, name, en] of SEED_TAGS) byId.set(id, { id, name, en });
    let knownApps = 0;
    let taggedApps = 0;
    let lastSyncAt = null;
    if (db) {
        try {
            for (const r of db.prepare('SELECT tagid, name, en_name FROM tag_dict').all()) {
                const id = Number(r.tagid);
                if (!isPositiveInt(id)) continue;
                byId.set(id, { id, name: r.name || (byId.get(id) && byId.get(id).name) || ('#' + id), en: r.en_name || (byId.get(id) && byId.get(id).en) || r.name });
            }
        } catch (e) { /* ignore */ }
        const now = Date.now();
        if (!_countsMemo || now - _countsMemo.at > 30000) {
            let counts = new Map();
            try {
                for (const r of db.prepare('SELECT tagid, COUNT(*) c FROM game_tag GROUP BY tagid').all()) {
                    counts.set(Number(r.tagid), Number(r.c));
                }
            } catch (e) { /* ignore */ }
            let ka = 0;
            let ta = 0;
            let metaUpdated = null;
            try {
                ka = Number(db.prepare('SELECT COUNT(*) c FROM tag_app_state').get().c) || 0;
                ta = Number(db.prepare('SELECT COUNT(DISTINCT appid) c FROM game_tag').get().c) || 0;
                const mr = db.prepare("SELECT value FROM tag_meta WHERE key='last_sweep_finished_at'").get();
                metaUpdated = mr && mr.value ? Number(mr.value) || null : null;
            } catch (e) { /* ignore */ }
            _countsMemo = { at: now, counts, ka, ta, metaUpdated };
        }
        knownApps = _countsMemo.ka;
        taggedApps = _countsMemo.ta;
        lastSyncAt = _countsMemo.metaUpdated;
        var countsMap = _countsMemo.counts; // eslint-disable-line no-var
    }
    const cm = (typeof countsMap !== 'undefined' && countsMap) ? countsMap : new Map();
    let tags = [...byId.values()].map((t) => {
        const seed = SEED_TAG_MAP.get(t.id);
        return { id: t.id, name: t.name, en: t.en || (seed ? seed.en : t.name), count: cm.get(t.id) || 0 };
    });
    // 只保留种子标签或当前数据集中实际出现过的标签，避免未命名空标签刷屏
    tags = tags.filter((t) => SEED_TAG_MAP.has(t.id) || t.count > 0);

    const query = String(q || '').trim().toLowerCase();
    if (query) {
        tags = tags.filter((t) => String(t.id) === query
            || t.name.toLowerCase().includes(query)
            || String(t.en || '').toLowerCase().includes(query)
            || String(t.en || '').toLowerCase().replace(/[\s-]+/g, '').includes(query.replace(/[\s-]+/g, '')));
    }
    tags.sort((a, b) => (b.count - a.count) || String(a.name).localeCompare(String(b.name), 'zh-CN') || (a.id - b.id));

    const groups = TAG_GROUPS.map((g) => ({
        key: g.key,
        label: g.label,
        desc: g.desc,
        tagIds: g.tagIds,
        tagNames: g.tagIds.map((id) => byId.get(id)?.name || SEED_TAG_MAP.get(id)?.name || ('#' + id)),
    }));

    return {
        tags,
        groups,
        stats: {
            ready: !!db,
            knownApps,
            taggedApps,
            targetDeals: typeof targetDeals === 'number' ? targetDeals : null,
            tagsShown: tags.length,
            lastSyncAt,
            syncing: _syncState.syncing,
            done: _syncState.done,
            total: _syncState.total,
            lastSweepFinishedAt: _syncState.lastSweepFinishedAt,
        },
    };
}

// ---------------------------------------------------------------------------
// 后台同步器（可注入 fetchImpl 便于单测，真实运行直连 Steam 官方接口）
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJsonWithRetry(fetchImpl, url, { timeoutMs = 20000, retries = 2 } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const res = await fetchImpl(url, {
                method: 'GET',
                headers: { Accept: 'application/json', 'User-Agent': 'steamlive-tags/1.0 (+https://github.com/steamplus-kit/steamlive-site)' },
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (res && res.status === 429) {
                const ra = Number(res.headers && res.headers.get && res.headers.get('retry-after')) || (attempt + 1) * 2;
                await sleep(Math.min(8000, ra * 1000));
                continue;
            }
            if (!res || res.status >= 500 || !res.ok) {
                lastErr = new Error('HTTP ' + (res ? res.status : 'no_response'));
                if (attempt < retries) { await sleep(1000 * (attempt + 1)); continue; }
                throw lastErr;
            }
            const text = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json());
            return JSON.parse(text);
        } catch (e) {
            lastErr = e;
            if (attempt < retries) await sleep(1000 * (attempt + 1));
        }
    }
    throw lastErr || new Error('fetch_failed');
}

function gameIdsFrom(mdb, maxGames) {
    return mdb.prepare('SELECT appid FROM game LIMIT ?').all(maxGames).map((r) => Number(r.appid)).filter(isPositiveInt);
}

export function createTagSynchronizer({
    mainDb = null,
    tagsFile = null,
    fetchImpl = fetch,
    logger = () => {},
    concurrency = 3,
    maxTagCount = DEFAULT_MAX_TAGS_PER_GAME,
    ttlMs = 24 * 3600 * 1000,
} = {}) {
    let stopFlag = false;
    let timerHandle = null;
    let intervalHandle = null;
    let currentPromise = null;

    async function syncAppids(appids, { onProgress = null } = {}) {
        const t0 = Date.now();
        const cleanIds = [...new Set((appids || []).map(Number).filter(isPositiveInt))];
        const db = openTags(tagsFile || resolveTagsFile(), { create: true });
        if (!db || !cleanIds.length) return { requested: cleanIds.length, fetchedOk: 0, failed: 0, tagsWritten: 0, namesResolved: 0, durationMs: Date.now() - t0 };

        const batchesList = batches(cleanIds, DEFAULT_BATCH_ITEMS, 3800);
        let cursor = 0;
        let fetchedOk = 0;
        let failed = 0;
        let tagsWritten = 0;
        let namesResolved = 0;
        let completedBatches = 0;
        const totalBatches = batchesList.length;

        const saveNameStmt = () => db.prepare(`INSERT INTO tag_dict (tagid, name, en_name, norm_name, updated_at) VALUES (?,?,?,?,?)
            ON CONFLICT(tagid) DO UPDATE SET name=excluded.name, en_name=excluded.en_name, norm_name=excluded.norm_name, updated_at=excluded.updated_at`);
        const delTagStmt = () => db.prepare('DELETE FROM game_tag WHERE appid=?');
        const insTagStmt = () => db.prepare('INSERT OR REPLACE INTO game_tag (appid, tagid, weight, rank, updated_at) VALUES (?,?,?,?,?)');
        const stateStmt = () => db.prepare(`INSERT INTO tag_app_state (appid, updated_at, tag_count) VALUES (?,?,?)
            ON CONFLICT(appid) DO UPDATE SET updated_at=excluded.updated_at, tag_count=excluded.tag_count`);

        async function worker() {
            while (!stopFlag) {
                const idx = cursor++;
                if (idx >= batchesList.length) return;
                const batch = batchesList[idx];
                try {
                    const raw = await fetchJsonWithRetry(fetchImpl, storeItemsUrl(batch), { timeoutMs: 20000, retries: 2 });
                    const parsed = parseStoreItems(raw);
                    if (!parsed.ok) throw new Error('bad_store_items_payload');

                    const ids = Object.keys(parsed.apps).map(Number);
                    const tagIdSet = new Set();
                    for (const list of Object.values(parsed.apps)) {
                        for (const t of list.slice(0, maxTagCount)) tagIdSet.add(t.tagid);
                    }

                    // 先查已有词典，缺名标签批量向 GetLocalizedNameForTags 拉官方中文名
                    const missingNames = [];
                    for (const tid of tagIdSet) {
                        if (!SEED_TAG_MAP.has(tid)) {
                            const r = db.prepare('SELECT tagid FROM tag_dict WHERE tagid=?').get(tid);
                            if (!r) missingNames.push(tid);
                        }
                    }
                    const resolvedNames = {};
                    for (const id of SEED_TAG_MAP.keys()) {
                        if (tagIdSet.has(id)) {
                            const s = SEED_TAG_MAP.get(id);
                            resolvedNames[String(id)] = { name: s.name, en: s.en, norm: s.en.toLowerCase() };
                        }
                    }
                    if (missingNames.length) {
                        const nameChunks = batches(missingNames, 160, 3600);
                        for (const nc of nameChunks) {
                            try {
                                const nr = await fetchJsonWithRetry(fetchImpl, tagNamesUrl(nc), { timeoutMs: 20000, retries: 2 });
                                const pn = parseTagNames(nr);
                                if (pn.ok) Object.assign(resolvedNames, pn.names);
                            } catch (e) {
                                logger(`tag names fetch failed (${nc.length} ids): ${e.message}`);
                            }
                        }
                    }

                    // 事务写入：只有接口明确返回的 appid 才更新缓存；失败的批次完全不写负缓存
                    const now = Date.now();
                    db.exec('BEGIN IMMEDIATE');
                    try {
                        const upName = saveNameStmt();
                        for (const [k, v] of Object.entries(resolvedNames)) {
                            upName.run(Number(k), v.name, v.en, v.norm || '', now);
                            namesResolved++;
                        }
                        const delT = delTagStmt();
                        const insT = insTagStmt();
                        const stT = stateStmt();
                        for (const appid of ids) {
                            const list = (parsed.apps[String(appid)] || []).slice(0, maxTagCount);
                            delT.run(appid);
                            list.forEach((t, rank) => {
                                insT.run(appid, t.tagid, t.weight || 0, rank, now);
                                tagsWritten++;
                            });
                            stT.run(appid, now, list.length);
                            fetchedOk++;
                        }
                        db.exec('COMMIT');
                    } catch (e) {
                        try { db.exec('ROLLBACK'); } catch (e2) { /* ignore */ }
                        throw e;
                    }
                    // 对未在 store_items 返回里的 appid 不计成功（下次重试）
                    failed += Math.max(0, batch.length - ids.length);
                } catch (e) {
                    failed += batch.length;
                    logger(`tag batch failed (${batch.length} apps): ${e && e.message ? e.message : e}`);
                } finally {
                    completedBatches++;
                    if (onProgress) onProgress({ doneApps: Math.min(cleanIds.length, completedBatches * DEFAULT_BATCH_ITEMS), totalApps: cleanIds.length, doneBatches: completedBatches, totalBatches });
                }
                // 温和限速，避免瞬时打满 Steam 公开接口
                await sleep(120);
            }
        }

        const workers = [];
        const n = Math.max(1, Math.min(6, Number(concurrency) || 3));
        for (let i = 0; i < n; i++) workers.push(worker());
        await Promise.all(workers);

        // 写入同步元数据
        try {
            db.prepare("INSERT OR REPLACE INTO tag_meta (key, value) VALUES ('last_sweep_finished_at', ?)").run(String(Date.now()));
        } catch (e) { /* ignore */ }

        return { requested: cleanIds.length, fetchedOk, failed, tagsWritten, namesResolved, durationMs: Date.now() - t0 };
    }

    function staleAppIds(mainDbHandle, candidateIds, ttl) {
        const db = openTags(tagsFile || resolveTagsFile(), { create: true });
        const freshSet = new Set();
        if (db) {
            for (let i = 0; i < candidateIds.length; i += 400) {
                const chunk = candidateIds.slice(i, i + 400);
                const ph = chunk.map(() => '?').join(',');
                const cutoff = Date.now() - ttl;
                const rows = db.prepare(`SELECT appid FROM tag_app_state WHERE updated_at >= ? AND appid IN (${ph})`).all(cutoff, ...chunk);
                for (const r of rows) freshSet.add(Number(r.appid));
            }
        }
        return candidateIds.filter((id) => !freshSet.has(id));
    }

    async function runSweep({ fullLibrary = true, maxGames = 20000, getExtraAppids = null } = {}) {
        if (currentPromise) return currentPromise;
        currentPromise = (async () => {
            const mdb = mainDb || mainDbRef;
            if (!mdb) return { skipped: true, reason: 'no_main_db' };
            stopFlag = false;
            _syncState.syncing = true;
            _syncState.lastSweepStartedAt = Date.now();
            _syncState.lastError = null;
            _syncState.done = 0;
            _syncState.total = 0;
            try {
                // 第一批优先级最高：正在折扣中的游戏（折扣中心标签筛选尽快可用）
                const dealIds = mdb.prepare('SELECT DISTINCT appid FROM price WHERE discount_pct > 0 AND is_free = 0').all()
                    .map((r) => Number(r.appid)).filter(isPositiveInt);
                const dealStale = staleAppIds(mdb, dealIds, ttlMs);
                _syncState.total = dealStale.length;
                const r1 = await syncAppids(dealStale, {
                    onProgress: ({ doneApps }) => { _syncState.done = Math.min(_syncState.total, doneApps); },
                });
                logger(`tag sweep deals: ${r1.fetchedOk}/${dealStale.length} ok, ${r1.tagsWritten} tag links (${(r1.durationMs / 1000).toFixed(1)}s)`);

                let r2 = { fetchedOk: 0, failed: 0 };
                if (fullLibrary && maxGames > 0 && !stopFlag) {
                    const allPriceIds = mdb.prepare('SELECT DISTINCT appid FROM price').all().map((r) => Number(r.appid)).filter(isPositiveInt);
                    let poolIds = [...new Set([...gameIdsFrom(mdb, maxGames), ...allPriceIds])];
                    if (typeof getExtraAppids === 'function') {
                        try { poolIds = [...new Set([...poolIds, ...(getExtraAppids() || []).map(Number).filter(isPositiveInt)])]; } catch (e) { /* 可选来源忽略 */ }
                    }
                    poolIds.sort((a, b) => a - b);
                    const extra = staleAppIds(mdb, poolIds, ttlMs);
                    _syncState.total += extra.length;
                    const baseDone = Math.min(_syncState.total, _syncState.done);
                    r2 = await syncAppids(extra, {
                        onProgress: ({ doneApps }) => { _syncState.done = Math.min(_syncState.total, baseDone + doneApps); },
                    });
                    logger(`tag sweep library: ${r2.fetchedOk}/${extra.length} ok (${(r2.durationMs / 1000).toFixed(1)}s)`);
                }
                _syncState.lastSweepFinishedAt = Date.now();
                return { ok: true, deals: r1, library: r2 };
            } catch (e) {
                _syncState.lastError = String(e && e.message || e);
                logger('tag sweep error: ' + _syncState.lastError);
                return { ok: false, error: _syncState.lastError };
            } finally {
                _syncState.syncing = false;
                currentPromise = null;
            }
        })();
        return currentPromise;
    }

    let mainDbRef = mainDb;

    return {
        syncAppids,
        runSweep,
        start({ mainDb: db = mainDbRef, intervalMs = 3 * 3600 * 1000, initialDelayMs = 2000, fullLibrary = true, maxGames = 20000, getExtraAppids = null } = {}) {
            mainDbRef = db || mainDbRef;
            stopFlag = false;
            timerHandle = setTimeout(() => { runSweep({ fullLibrary, maxGames, getExtraAppids }).catch(() => {}); }, initialDelayMs);
            if (typeof timerHandle.unref === 'function') timerHandle.unref();
            intervalHandle = setInterval(() => { runSweep({ fullLibrary, maxGames, getExtraAppids }).catch(() => {}); }, intervalMs);
            if (typeof intervalHandle.unref === 'function') intervalHandle.unref();
        },
        stop() {
            stopFlag = true;
            if (timerHandle) { clearTimeout(timerHandle); timerHandle = null; }
            if (intervalHandle) { clearInterval(intervalHandle); intervalHandle = null; }
        },
        status() {
            return getSyncStatus();
        },
    };
}

export const PRESETS = { TAG_GROUPS, GROUP_BY_KEY, SEED_TAG_MAP };

export default {
    configure, resolveTagsFile, openTags, tagsDb, closeTags, attachExistingTo,
    storeItemsUrl, tagNamesUrl, batches, parseStoreItems, parseTagNames,
    parseIdList, normalizeTagFilter, buildTagWhereSql, appidsMatchingTagFilter,
    tagItemsForAppids, enrichTagItems, tagDetailsForApp, catalog, nameForTag,
    getSyncStatus, createTagSynchronizer, PRESETS,
};
