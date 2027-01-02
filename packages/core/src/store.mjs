'use strict';
/**
 * SteamLive · 读模型访问层
 * ---------------------------------------------------------------------------
 * 默认读取项目根目录下 data/steamlive.sqlite（可用 --db / STEAMLIVE_DB 覆盖，跨平台路径）。
 * 站点请求期**不做跨库 join、不做汇率换算** —— 这些都在抓取阶段算好写进表里。
 *
 * 设计要点：
 *   · 页面所需的最低折扣/最低价/史低比较，全部在 SQL 里一次算完（价格表按 (appid,region) 唯一）。
 *   · CNY 口径比较：price.price_cny（抓取时按当日汇率折算）；缺失就是 null，不参与排序、不显示 0。
 *   · 评分/在线人数缺失一律 null —— 前端显示「—」，绝不写成 0。
 */

import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { ROOT_DIR } from './config.mjs';
import tags from './tags.mjs';

const DEFAULT_DATA_DIR = path.resolve(process.env.STEAMLIVE_DATA_DIR || path.join(ROOT_DIR, 'data'));
const DEFAULT_FILE = path.resolve(process.env.STEAMLIVE_DB || path.join(DEFAULT_DATA_DIR, 'steamlive.sqlite'));
const DEFAULT_HUB_FILE = path.resolve(process.env.STEAMLIVE_HUB_DB || path.join(DEFAULT_DATA_DIR, 'hub.sqlite'));

let _db = null;
let _file = null;
let _hub = null;
let _hubFile = null;
// 索引是否在场（按库文件路径缓存；open() 换新句柄时清掉，ensureIndexes 建好即重探）
const idxState = new Map();

function open(file) {
    if (_db && _file === file) return _db;
    close();
    _db = new Database(file);
    _file = file;
    idxState.delete(file);
    return _db;
}

function close() {
    if (_db) {
        try { _db.close(); } catch (e) { /* ignore */ }
        _db = null;
        _file = null;
    }
    try { tags.closeTags(); } catch (e) { /* ignore */ }
}

/**
 * 两把覆盖索引（跨区最低价聚合专用）：
 *   ix_price_disc_min          部分覆盖索引 (appid, price_cny) WHERE 打折非免费 —— MIN(price_cny) GROUP BY appid 走它 ≈ 35ms
 *                              （没有它走 ix_price_appid + 逐行回表，13.8 万行实测 1.2s）
 *   ix_price_appid_cny_region  全量覆盖索引 (appid, price_cny, region) —— 「最低价对应哪个区」的回查 (m) 走它
 *                              （没有它 m 用 ix_price_appid 逐行取 14 区再筛，9931 个 appid ≈ 1.25s → 0.23s）
 * 幂等 DDL —— 由服务启动时（非请求期）调用一次；缺索引（只读库 / 未调用）时查询自动退回原计划。
 */
const INDEX_DDL = [
    `CREATE INDEX IF NOT EXISTS ix_price_disc_min ON price(appid, price_cny)
     WHERE price_cny IS NOT NULL AND discount_pct > 0 AND is_free = 0`,
    `CREATE INDEX IF NOT EXISTS ix_price_appid_cny_region ON price(appid, price_cny, region)`,
];
const IDX_DISC_MIN = 'ix_price_disc_min';
const IDX_APPID_CNY = 'ix_price_appid_cny_region';

function detectIndexes(db) {
    const want = [IDX_DISC_MIN, IDX_APPID_CNY];
    const found = new Set();
    try {
        for (const r of db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name IN (?,?)").all(...want)) {
            found.add(r.name);
        }
    } catch (e) { /* ignore */ }
    return { discMin: found.has(IDX_DISC_MIN), appidCny: found.has(IDX_APPID_CNY) };
}

function idxFlags(db) {
    const f = _file || '';
    if (idxState.has(f)) return idxState.get(f);
    const st = detectIndexes(db);
    idxState.set(f, st);
    return st;
}

function ensureIndexes(db) {
    const f = _file || '';
    try {
        for (const sql of INDEX_DDL) db.exec(sql);
        idxState.set(f, detectIndexes(db));
        return true;
    } catch (e) {
        idxState.set(f, detectIndexes(db));
        return false;
    }
}

/** 给「按 appid 取最低折合价」的子查询加索引提示（索引不在场时返回空串，SQL 原样可跑） */
function discMinHint(db) {
    return idxFlags(db).discMin ? ' INDEXED BY ' + IDX_DISC_MIN : '';
}

/** 给「最低价 → 对应区」的回查加覆盖索引提示 */
function appidCnyHint(db) {
    return idxFlags(db).appidCny ? ' INDEXED BY ' + IDX_APPID_CNY : '';
}

/**
 * 主库 hub.sqlite 只读句柄 —— 仅用于「锁区游戏」页的名单与元数据：
 *   region_blocked（国区不可购名单）+ app（标题/封面/类型/评分）。
 * 打不开就返回 null：锁区页退化成「读模型里实测有外区价但国区无价」的那批 appid，不编数据。
 */
function openHub(file) {
    const f = file || DEFAULT_HUB_FILE;
    if (_hub && _hubFile === f) return _hub;
    closeHub();
    if (!f || !fs.existsSync(f)) return null;
    try {
        _hub = new Database(f, { readonly: true });
        _hubFile = f;
    } catch (e) {
        _hub = null;
        _hubFile = null;
    }
    return _hub;
}

function closeHub() {
    if (_hub) {
        try { _hub.close(); } catch (e) { /* ignore */ }
        _hub = null;
        _hubFile = null;
    }
}

/** Steam CDN 封面约定路径（hub app 没存封面时兜底；老 appid 的 header.jpg 仍可访问，404 时前端隐藏） */
function cdnHeader(appid, kind = 'header.jpg') {
    return `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appid}/${kind}`;
}

const TABLES = ['game', 'price', 'low', 'region', 'meta', 'run'];

/** 库结构是否就绪（没跑过抓取时为 false —— 站点据此给出「数据准备中」而不是 500） */
function ready(db) {
    const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    return TABLES.every((t) => rows.includes(t));
}

function readMeta(db) {
    const out = {};
    for (const r of db.prepare('SELECT key, value FROM meta').all()) out[r.key] = r.value;
    return out;
}

function safeParse(s) {
    try {
        return s ? JSON.parse(s) : null;
    } catch (e) {
        return null;
    }
}

function listRegions(db) {
    return db.prepare('SELECT cc, name, currency, flag, sort FROM region ORDER BY sort').all();
}

const GENRE_ALIAS = new Map([
    ['动作', '动作'], ['冒险', '冒险'], ['角色扮演', '角色扮演'], ['策略', '策略'],
    ['模拟', '模拟'], ['独立', '独立'], ['休闲', '休闲'], ['体育', '体育'], ['竞速', '竞速'],
]);

/** Steam 的类型名在接口里是英文（basic_info.genres），hub 里可能是中文 —— 展示层统一成中文 */
const GENRE_ZH = {
    Action: '动作', Adventure: '冒险', RPG: '角色扮演', Strategy: '策略', Simulation: '模拟',
    Indie: '独立', Casual: '休闲', Sports: '体育', Racing: '竞速', 'Free to Play': '免费开玩', 'Free To Play': '免费开玩',
    'Massively Multiplayer': '大型多人在线', 'Early Access': '抢先体验', Utilities: '工具',
    Animation: '动画', 'Animation & Modeling': '动画与建模', 'Design & Illustration': '设计与插画',
    'Audio Production': '音频制作', Education: '教育', Software: '软件',
    'Game Development': '游戏开发', 'Video Production': '视频制作', 'Web Publishing': '网页发布',
    'Photo Editing': '照片编辑', Accounting: '会计', 'Blood and Gore': '血腥', Violent: '暴力',
    Nudity: '裸露', 'Sexual Content': '性内容', 'Frequent Violence or Gore': '频繁暴力',
};

function zhGenre(g) {
    const s = String(g == null ? '' : g).trim();
    return GENRE_ZH[s] || s;
}

/** 从 game.genres（JSON 数组）里取第一个已知类型 —— 列表项上的小标签用 */
function genreOf(raw) {
    if (!raw) return null;
    try {
        const arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return null;
        const hit = arr.find((g) => GENRE_ALIAS.has(String(g)) || GENRE_ALIAS.has(zhGenre(g)));
        return hit ? zhGenre(hit) : (arr.length ? zhGenre(arr[0]) : null);
    } catch (e) {
        return null;
    }
}

// ---------------------------------------------------------------------------
// 公共 SQL 片段
// ---------------------------------------------------------------------------
/** 一条记录 = 某游戏在某区的行 + 游戏元数据 + 该游戏全球最低区 */
const DEAL_SELECT = `
  SELECT p.appid, p.region, p.currency, p.price_local, p.original_local, p.price_cny, p.original_cny,
         p.discount_pct, p.discount_end, p.is_free, p.fetched_at,
         g.name, g.name_cn, g.header, g.capsule, g.genres, g.rating, g.review_count, g.review_pct,
         g.review_label, g.players, g.peak, g.lowest_cny, g.lowest_region, g.release_date, g.updated_at
  FROM price p JOIN game g ON g.appid = p.appid`;

function shape(row) {
    if (!row) return null;
    let genres = [];
    try { genres = row.genres ? JSON.parse(row.genres) : []; } catch (e) { genres = []; }
    const title = row.name_cn || row.name || ('App ' + row.appid);
    return {
        appid: row.appid,
        region: row.region,
        currency: row.currency,
        title,
        titleEn: row.name || null,
        titleCn: row.name_cn || null,
        header: row.header || row.capsule || null,
        genres: Array.isArray(genres) ? genres.slice(0, 3).map(zhGenre) : [],
        genre: genreOf(row.genres),
        rating: row.review_pct !== null && row.review_pct !== undefined ? row.review_pct : (row.rating ?? null),
        reviewCount: row.review_count ?? null,
        reviewLabel: row.review_label || null,
        players: row.players ?? null,
        peak: row.peak ?? null,
        priceLocal: row.price_local,
        originalLocal: row.original_local,
        priceCny: row.price_cny,
        originalCny: row.original_cny,
        discount: row.discount_pct ?? 0,
        discountEnd: row.discount_end ?? null,
        isFree: !!row.is_free,
        lowestCny: row.lowest_cny ?? null,
        lowestRegion: row.lowest_region || null,
        releaseDate: row.release_date || null,
        fetchedAt: row.fetched_at || null,
        url: `game/${row.appid}`,
        steamUrl: `https://store.steampowered.com/app/${row.appid}/`,
    };
}

/**
 * 口碑热度综合分：好评率为主（三次方放大高口碑差异），评测量 + 在线人数体现热度，折扣只做轻微加权。
 * 配合 deals() 里 hot 排序的「好评率 ≥85% 且评测数 ≥500」门槛 → 默认展示真正的高口碑佳作。
 */
function hotScore(r) {
    const disc = Math.max(0, Math.min(100, Number(r.discount) || 0)) / 100;
    const revs = Math.log10((Number(r.reviewCount) || 0) + 10);
    const pop = Math.log10((Number(r.players) || 0) + 10);
    const rating = Math.max(0, Math.min(100, Number(r.rating) || 0)) / 100;
    return Math.pow(rating, 3) * 4 * (0.4 + revs) * (0.5 + pop * 0.5) * (0.8 + disc * 0.2);
}

// 口碑热度（sort=hot）的准入线：好评率 88%+ 且评测数 500+，把普通折扣挡在口碑榜之外
const HOT_MIN_RATING = 88;
const HOT_MIN_REVIEWS = 500;

// ---------------------------------------------------------------------------
// 查询
// ---------------------------------------------------------------------------
function normalizeRegion(cc) {
    const s = String(cc || 'cn').toLowerCase();
    return /^[a-z]{2}$/.test(s) ? s : 'cn';
}

function deals(db, opts = {}) {
    const region = normalizeRegion(opts.region);
    const minDiscount = Math.max(0, Math.min(100, Number(opts.minDiscount) || 0));
    const size = Math.max(1, Math.min(120, Number(opts.size) || 60));
    const page = Math.max(1, Number(opts.page) || 1);
    const offset = (page - 1) * size;

    // 「折扣中心」只列真的在打折的条目 —— 即使 minDiscount=0 也要求 discount>0
    const where = ['p.region = ?', 'p.discount_pct > 0', 'p.discount_pct >= ?', 'p.is_free = 0'];
    const params = [region, minDiscount];
    if (opts.q) {
        where.push('(g.name_cn LIKE ? OR g.name LIKE ?)');
        params.push(`%${opts.q}%`, `%${opts.q}%`);
    }
    if (opts.genre) {
        where.push('g.genres LIKE ?');
        params.push(`%${opts.genre}%`);
    }
    if (opts.maxPrice) {
        where.push('p.price_cny IS NOT NULL AND p.price_cny <= ?');
        params.push(Number(opts.maxPrice));
    }
    if (opts.minRating) {
        where.push('COALESCE(g.review_pct, g.rating) >= ?');
        params.push(Number(opts.minRating));
    }
    if (opts.maxDiscount !== undefined && opts.maxDiscount !== null && opts.maxDiscount !== '') {
        const md = Number(opts.maxDiscount);
        if (Number.isFinite(md)) {
            where.push('p.discount_pct <= ?');
            params.push(Math.max(0, Math.min(100, md)));
        }
    }
    if (opts.lowOnly === true || opts.lowOnly === '1') {
        // 与卡片「新史低」徽标同一口径：现价 <= 观测史低 + 0.011
        where.push('g.lowest_cny IS NOT NULL AND p.price_cny IS NOT NULL AND p.price_cny <= g.lowest_cny + 0.011');
    }
    const tf = tags.normalizeTagFilter(opts);
    if (tf.active) {
        if (tags.attachExistingTo(db, _file)) {
            const tw = tags.buildTagWhereSql(tf, 'p.appid', 'tagdb.');
            if (tw.sql) { where.push(tw.sql); params.push(...tw.params); }
        } else {
            // 标签库尚未生成时如实返回 0 条，绝不拿未筛选结果冒充标签筛选
            where.push('0 = 1');
        }
    }
    if (opts.sort === 'hot') {
        // 口碑热度：先限定口碑佳作池，再全局加权排序后分页（不是按评测数截断当前页再重排）
        where.push('COALESCE(g.review_pct, g.rating) >= ?', 'COALESCE(g.review_count, 0) >= ?');
        params.push(HOT_MIN_RATING, HOT_MIN_REVIEWS);
    }
    const whereSql = ' WHERE ' + where.join(' AND ');

    const sortMap = {
        discount: 'p.discount_pct DESC, p.price_cny ASC',
        price: 'p.price_cny ASC',
        players: 'g.players DESC NULLS LAST, g.review_count DESC',
        rating: 'COALESCE(g.review_pct, g.rating) DESC NULLS LAST, g.review_count DESC',
        ends: 'p.discount_end ASC',
        hot: 'g.review_count DESC',
    };
    const sortKey = opts.sort || 'discount';
    const order = sortMap[sortKey] || sortMap.discount;

    const total = db.prepare(`SELECT COUNT(*) c FROM price p JOIN game g ON g.appid=p.appid${whereSql}`)
        .get(...params).c;

    let rows;
    if (sortKey === 'hot') {
        // 候选池上限 8000，按口碑热度全量排序后再切当前页，保证跨页顺序稳定且每页都是口碑佳作
        rows = db.prepare(`${DEAL_SELECT}${whereSql} ORDER BY ${order} LIMIT 8000`)
            .all(...params).map(shape);
        rows.sort((a, b) => (hotScore(b) - hotScore(a)) || ((b.reviewCount || 0) - (a.reviewCount || 0)));
        rows = rows.slice(offset, offset + size);
    } else {
        rows = db.prepare(`${DEAL_SELECT}${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`)
            .all(...params, size, offset).map(shape);
    }

    tags.enrichTagItems(rows, 4, _file);
    return { total, page, size, region, items: rows };
}

/**
 * ITAD 国区「全时段史低」（人民币）—— hub.historical_low 里 source LIKE 'itad%'（IsThereAnyDeal：
 * itad-prices:* 与 itad:*，window='all'，region_code='cn'，currency='CNY'）按 appid 取最小值。
 * 为什么要它：站点自己的 low 表是「自 2026-12-19 开始观测到的最低」，首日等于现价（人人都像史低）；
 * ITAD 是外部收录的真实历史（含 Steam 国区早期定价时代的低价，如泰拉瑞亚 ¥9.99 / 荒野大镖客2 ¥45.25），
 * 有它兜底，「史低」徽标才有区分度。只覆盖约 4 成在售折扣商品，覆盖不到的仍按本站观测口径。
 */
function itadLowMap() {
    return memoRun('itadlow|' + hubStamp(), 30 * 60000, () => {
        const out = new Map();
        // 只认显式打开的 hub 句柄（server 启动时 openHub(HUB_FILE)；测试里 openHub(夹具)）——
        // 不在这里回落到默认真库：单元测试/独立调用不应该被本机 hub.sqlite 的数据影响
        const hub = _hub;
        if (!hub) return out;
        try {
            const rows = hub.prepare(`SELECT appid, MIN(price) AS price FROM historical_low
                WHERE window = 'all' AND region_code = 'cn' AND currency = 'CNY' AND source LIKE 'itad%'
                GROUP BY appid`).all();
            for (const r of rows) {
                const p = Number(r.price);
                if (Number.isFinite(p) && p > 0) out.set(Number(r.appid), p);
            }
        } catch (e) { /* hub 缺表 / 结构漂移 → 空表降级（只用本站观测史低） */ }
        return out;
    });
}

/** 本区观测史低（low.price_cny，按 homeTag 记忆化 —— 每天两次抓取后自动失效） */
function obsLowMap(db, region) {
    return memoRun('obslow|' + homeTag(db) + '|' + region, 120000, () => {
        const m = new Map();
        try {
            for (const r of db.prepare('SELECT appid, price_cny FROM low WHERE region = ?').all(region)) {
                if (r.price_cny !== null && r.price_cny !== undefined) m.set(Number(r.appid), Number(r.price_cny));
            }
        } catch (e) { /* 老库缺 low 表 → 空表 */ }
        return m;
    });
}

function rank(db, opts = {}) {
    const region = normalizeRegion(opts.region);
    const limit = Math.max(1, Math.min(200, Number(opts.limit) || 50));
    const type = String(opts.type || 'players');
    const itad = region === 'cn' ? itadLowMap() : null;
    const obsLow = obsLowMap(db, region);
    // atLow：「现价 = 史低」—— 有 ITAD 国区史低就用它当参照（ITAD 价格常取整 → 容差 max(0.5, 1%)）；
    //        没有外部参照才退回本站观测史低。免费游戏 / 无折扣一律不算。
    const isAtLow = (it) => {
        if (!it || it.isFree || !(Number(it.discount) > 0)) return false;
        const price = it.priceCny;
        if (price === null || price === undefined) return false;
        const ext = itad ? itad.get(it.appid) : undefined;
        if (ext !== undefined) return price <= ext + Math.max(0.5, ext * 0.01);
        const ob = obsLow.get(Number(it.appid));
        return ob !== undefined && price <= ob + 0.01;
    };
    let sql;
    let pad = 0;
    if (type === 'players') {
        sql = `${DEAL_SELECT} WHERE p.region = ? AND g.players IS NOT NULL ORDER BY g.players DESC LIMIT ?`;
    } else if (type === 'discount') {
        sql = `${DEAL_SELECT} WHERE p.region = ? AND p.discount_pct > 0 AND p.is_free = 0
               ORDER BY p.discount_pct DESC, g.review_count DESC LIMIT ?`;
    } else if (type === 'rating') {
        sql = `${DEAL_SELECT} WHERE p.region = ? AND COALESCE(g.review_pct, g.rating) IS NOT NULL
               AND g.review_count >= 500 ORDER BY COALESCE(g.review_pct, g.rating) DESC, g.review_count DESC LIMIT ?`;
    } else if (type === 'low') {
        // 史低在售：先按口碑热度取一个加宽窗口（review_count 降序），再在 JS 侧用 isAtLow 过滤掉
        //   「已知史低比现价更低」的伪史低（如泰拉瑞亚现价 ¥21、ITAD 史低 ¥9.99 → 不算史低）。
        //   加宽窗口是因为过滤会刷掉一部分，LIMIT 直接写 limit 会不够数。
        sql = `${DEAL_SELECT} WHERE p.region = ? AND p.discount_pct > 0 AND p.is_free = 0
               ORDER BY g.review_count DESC NULLS LAST, p.discount_pct DESC LIMIT ?`;
        pad = Math.min(2000, Math.max(limit * 12, 400));
    } else {
        sql = `${DEAL_SELECT} WHERE p.region = ? AND g.players IS NOT NULL ORDER BY g.players DESC LIMIT ?`;
    }
    let items = db.prepare(sql).all(region, pad || limit).map(shape);
    if (type === 'low') {
        const keep = [];
        for (const it of items) {
            if (isAtLow(it)) { it.atLow = true; keep.push(it); if (keep.length >= limit) break; }
        }
        items = keep;
    } else {
        for (const it of items) it.atLow = isAtLow(it);
    }
    return { type, region, items };
}

// ---------------------------------------------------------------------------
// 重查询记忆化：数据每天只变两次（meta.last_run 变化即失效），跨区聚合这类全表 JOIN 不必每个请求重算
// ---------------------------------------------------------------------------
const memo = new Map();
function memoRun(key, ttlMs, fn) {
    const hit = memo.get(key);
    const now = Date.now();
    if (hit && now - hit.at < ttlMs) return hit.v;
    const v = fn();
    if (memo.size > 200) memo.clear();
    memo.set(key, { at: now, v });
    return v;
}
function dataTag(db) {
    try {
        const r = db.prepare("SELECT value FROM meta WHERE key='last_run'").get();
        return (_file || '') + '|' + (r ? r.value : '0');
    } catch (e) { return (_file || '') + '|0'; }
}
function metaVal(db, key) {
    try {
        const r = db.prepare('SELECT value FROM meta WHERE key=?').get(key);
        return r ? r.value : null;
    } catch (e) { return null; }
}
/**
 * 首页记忆化 tag = 促销快照 last_run + 免费游戏 / 即将上线 两个读模型的更新时间。
 * 促销主表写 last_run 之后，免费游戏 / 即将上线表才写入各自的更新时间 ——
 * 只看 last_run 会把「刚更新完 free/upcoming 之前」的 home 结果钉在缓存里，所以三个时间都要进 key。
 */
function homeTag(db) {
    return dataTag(db)
        + '|f' + (metaVal(db, 'free_updated_at') || '0')
        + '|u' + (metaVal(db, 'upcoming_updated_at') || '0');
}

/** 全球最低价区（对某区内已收录的折扣游戏，找出比本区更便宜的区） */
function regionLowlights(db, opts = {}) {
    const base = normalizeRegion(opts.base || 'cn');
    const limit = Math.max(1, Math.min(60, Number(opts.limit) || 24));
    return memoRun('rlows|' + dataTag(db) + '|' + base + '|' + limit, 30 * 60000, () => {
        // 先在「价差候选集」上算完 Top N（不 join game 宽表），只对至多 limit 行取封面/简介等元数据
        const rows = db.prepare(`
      SELECT q.appid, q.base_cny, q.base_discount, q.discount_end,
             q.best_region, q.best_cny, q.best_currency, q.best_local,
             g.name, g.name_cn, g.header, g.capsule, g.genres, g.rating, g.review_pct, g.review_count,
             g.review_label, g.players, g.lowest_cny, g.lowest_region
      FROM (
        SELECT b.appid, b.price_cny AS base_cny, b.discount_pct AS base_discount, b.discount_end,
               m.region AS best_region, m.price_cny AS best_cny, m.currency AS best_currency,
               m.price_local AS best_local
        FROM price b
        JOIN (
          SELECT p.appid, MIN(p.price_cny) AS min_cny
          FROM price AS p${discMinHint(db)} WHERE p.price_cny IS NOT NULL AND p.is_free = 0 AND p.discount_pct > 0
          GROUP BY p.appid
        ) x ON x.appid = b.appid
        JOIN price m${appidCnyHint(db)} ON m.appid = b.appid AND m.price_cny = x.min_cny
        WHERE b.region = ? AND b.price_cny IS NOT NULL AND b.discount_pct > 0 AND b.is_free = 0
          AND m.region <> b.region AND m.price_cny < b.price_cny * 0.85
        GROUP BY b.appid
        ORDER BY (b.price_cny - m.price_cny) DESC
        LIMIT ?
      ) q
      JOIN game g ON g.appid = q.appid
      ORDER BY (q.base_cny - q.best_cny) DESC`).all(base, limit).map((r) => ({
        ...shape({
            ...r,
            region: base,
            price_cny: r.base_cny,
            price_local: r.base_cny,
            original_local: null,
            original_cny: null,
            discount_pct: r.base_discount,
            currency: 'CNY',
            is_free: 0,
            fetched_at: null,
        }),
        best: {
            region: r.best_region,
            priceCny: r.best_cny,
            priceLocal: r.best_local,
            currency: r.best_currency,
            saveCny: Math.round((r.base_cny - r.best_cny) * 100) / 100,
            savePct: Math.round((1 - r.best_cny / r.base_cny) * 1000) / 10,
        },
    }));
        return { base, items: rows };
    });
}

function game(db, appid) {
    const a = Number(appid);
    if (!Number.isInteger(a) || a <= 0) return null;
    let g = db.prepare('SELECT * FROM game WHERE appid=?').get(a);
    let lockedMeta = null;
    if (!g) {
        // 国区未售（读模型里没有国区价，因此 game 表没有行）→ 用 hub 元数据 + 外区价格行兜底
        lockedMeta = lockedInfo(a);
        if (!lockedMeta) return null;
        g = {
            appid: a, name: lockedMeta.titleEn, name_cn: lockedMeta.title, header: lockedMeta.header,
            capsule: cdnHeader(a, 'capsule_616x353.jpg'), hero: lockedMeta.hero,
            genres: lockedMeta.genres, rating: lockedMeta.rating, review_count: lockedMeta.reviewCount,
            review_pct: lockedMeta.rating, review_label: lockedMeta.reviewLabel,
            release_date: lockedMeta.releaseDate, developers: lockedMeta.developers,
            publishers: lockedMeta.publishers, short_desc: lockedMeta.shortDesc,
            players: null, peak: null, lowest_cny: null, lowest_region: null, lowest_at: null,
        };
    }
    const prices = db.prepare(`SELECT p.*, l.price_cny AS low_cny, l.price_local AS low_local, l.observed_at AS low_at
        FROM price p LEFT JOIN low l ON l.appid=p.appid AND l.region=p.region
        WHERE p.appid=? ORDER BY p.price_cny IS NULL, p.price_cny ASC`).all(a);
    if (!g && !prices.length) return null;
    const regionNames = new Map(db.prepare('SELECT cc,name,flag FROM region').all().map((r) => [r.cc, r]));
    const cnRow = prices.find((p) => p.region === 'cn') || null;
    const cheapest = prices.find((p) => p.price_cny !== null && !p.is_free) || null;
    let genres = [];
    let devs = [];
    let pubs = [];
    try { genres = g.genres ? JSON.parse(g.genres) : []; } catch (e) { genres = []; }
    try { devs = g.developers ? JSON.parse(g.developers) : []; } catch (e) { devs = []; }
    try { pubs = g.publishers ? JSON.parse(g.publishers) : []; } catch (e) { pubs = []; }
    if (!Array.isArray(devs)) devs = []; if (!Array.isArray(pubs)) pubs = [];
    const tagDetailItems = tags.tagDetailsForApp(a, 20, _file);
    const core = shape({
        ...g, region: 'cn', currency: 'CNY',
        price_local: cnRow ? cnRow.price_local : null,
        original_local: cnRow ? cnRow.original_local : null,
        price_cny: cnRow ? cnRow.price_cny : null,
        original_cny: cnRow ? cnRow.original_cny : null,
        discount_pct: cnRow ? cnRow.discount_pct : 0,
        discount_end: cnRow ? cnRow.discount_end : null,
        is_free: cnRow ? cnRow.is_free : 0,
        fetched_at: cnRow ? cnRow.fetched_at : null,
        review_pct: g.review_pct,
    });
    return {
        ...core,
        locked: !cnRow,
        lockedCategory: !cnRow ? ((lockedMeta && lockedMeta.category) || 'not_sold') : null,
        lockedLabel: !cnRow ? ((lockedMeta && lockedMeta.categoryLabel) || BLOCKED_CATEGORY_LABEL.not_sold) : null,
        shortDesc: g.short_desc || null,
        developers: devs,
        publishers: pubs,
        genresAll: Array.isArray(genres) ? genres.map(zhGenre) : [],
        tags: tagDetailItems.map((t) => t.name),
        tagItems: tagDetailItems,
        hero: g.hero || null,
        capsule: g.capsule || null,
        players: g.players ?? null,
        peak: g.peak ?? null,
        low: g.lowest_cny !== null && g.lowest_cny !== undefined
            ? { cny: g.lowest_cny, region: g.lowest_region || null, at: g.lowest_at || null }
            : null,
        cheapest: cheapest ? {
            region: cheapest.region,
            priceCny: cheapest.price_cny,
            priceLocal: cheapest.price_local,
            currency: cheapest.currency,
            saveCny: cnRow && cnRow.price_cny !== null && cheapest.price_cny !== null
                ? Math.round((cnRow.price_cny - cheapest.price_cny) * 100) / 100 : null,
        } : null,
        prices: prices.map((p) => {
            const meta = regionNames.get(p.region) || {};
            return {
                region: p.region,
                regionName: meta.name || p.region,
                flag: meta.flag || null,
                currency: p.currency,
                priceLocal: p.price_local,
                originalLocal: p.original_local,
                priceCny: p.price_cny,
                originalCny: p.original_cny,
                discount: p.discount_pct ?? 0,
                isFree: !!p.is_free,
                discountEnd: p.discount_end ?? null,
                lowCny: p.low_cny ?? null,
                lowAt: p.low_at ?? null,
                isCheapest: cheapest ? p.region === cheapest.region : false,
            };
        }),
    };
}

/** 已知的 Steam 季节大促窗口（按截止时刻匹配；未命中就走通用「限时特卖」文案） */
const SALE_EVENTS = [
    {
        key: 'winter-2026', name: '2026 冬季特卖', badge: '冬季特卖',
        start: Date.parse('2026-12-18T02:00:00+08:00'),
        end: Date.parse('2027-01-05T02:00:00+08:00'),
    },
];

/** 本轮促销窗口：取折扣截止时间的众数（同一档促销里绝大多数条目共享同一个截止时刻） */
function saleWindow(db, region) {
    const r = normalizeRegion(region);
    const rows = db.prepare(`SELECT p.discount_end AS end, COUNT(*) n FROM price p
        WHERE p.region=? AND p.discount_end IS NOT NULL AND p.discount_pct>0 AND p.is_free=0
        GROUP BY p.discount_end ORDER BY n DESC LIMIT 3`).all(r);
    if (!rows.length) return null;
    const ev = SALE_EVENTS.find((e) => e.end === Number(rows[0].end)) || null;
    return {
        end: rows[0].end, count: rows[0].n, alternates: rows.slice(1),
        name: ev ? ev.name : '限时特卖', badge: ev ? ev.badge : '限时促销', key: ev ? ev.key : null,
        start: ev ? ev.start : null,
        matched: !!ev,
    };
}

/** 折扣区间分布（10 档：<10% / 10% / … / 80% / 90%+）—— 首页 KPI 仪表的柱形图 */
function discountBuckets(db, region) {
    const rows = db.prepare(`SELECT discount_pct AS d FROM price
        WHERE region=? AND discount_pct>0 AND is_free=0`).all(region);
    const buckets = new Array(10).fill(0);
    for (const r of rows) {
        const d = Number(r.d);
        if (!Number.isFinite(d) || d <= 0) continue;
        buckets[Math.min(9, Math.floor(d / 10))] += 1;
    }
    const labels = ['<10%', '-10%', '-20%', '-30%', '-40%', '-50%', '-60%', '-70%', '-80%', '-90%+'];
    return labels.map((label, i) => ({ key: i, label, n: buckets[i] }));
}

// ---------------------------------------------------------------------------
// 首页三栏：排行榜三列 / 免费游戏 / 即将上线
//   · 排行榜 = 复用 rank()（人气 / 折扣 / 史低），每列前 N
//   · 免费游戏 / 即将上线 = 上游采集器写进读模型的 free_game / upcoming 表
//     （表不存在时一律返回空数组 —— 老库 / 夹具库不能把首页拖崩）
// ---------------------------------------------------------------------------
function homeRanks(db, region) {
    const r = normalizeRegion(region);
    return {
        players: rank(db, { region: r, type: 'players', limit: 8 }).items,
        discount: rank(db, { region: r, type: 'discount', limit: 8 }).items,
        low: rank(db, { region: r, type: 'low', limit: 8 }).items,
    };
}

const FREE_TAG_LABEL = { fresh: '新上架', guide: '喜加一', popular: '人气免费', free: '免费开玩' };

function shapeFree(r, tagKey) {
    // GetItems 的 genre 里带 "Free To Play" —— 卡片上已经有「免费」标签了，不再重复列
    const genres = parseGenres(r.genres).filter((g) => g !== '免费开玩');
    const title = r.name_cn || r.name || ('App ' + r.appid);
    const rc = r.review_count === null || r.review_count === undefined ? null : Number(r.review_count);
    const rating = (rc && r.review_pct !== null && r.review_pct !== undefined && Number.isFinite(Number(r.review_pct)))
        ? Number(r.review_pct) : null;
    return {
        appid: r.appid,
        title,
        titleEn: r.name && r.name !== title ? r.name : null,
        // capsule 在 free_game 里就是竖版封面（library_capsule 600×900）；缺失时回退横版 header
        capsule: r.capsule || r.header || null,
        header: r.header || r.capsule || null,
        genres: genres.slice(0, 3),
        genre: genreOf(r.genres),
        rating,
        reviewCount: rc,
        reviewLabel: r.review_label || (rating !== null ? reviewLabelOf(rating) : null),
        inGuide: !!r.in_guide,
        subRank: r.sub_rank ?? null,
        tag: FREE_TAG_LABEL[tagKey] || FREE_TAG_LABEL.free,
        tagKey,
        shortDesc: r.short_desc || null,
        // 外链 Steam 商店：免费包领取/入库都在商店页完成，本站不代替用户登录或领取
        steamUrl: `https://store.steampowered.com/app/${r.appid}/`,
        url: `https://store.steampowered.com/app/${r.appid}/`,
    };
}

function freeGames(db, opts = {}) {
    const limit = Math.max(1, Math.min(24, Number(opts.limit) || 8));
    return memoRun('home-free|' + homeTag(db) + '|' + limit, 120000, () => {
        const COLS = `appid, sub_id, name, name_cn, capsule, header, genres, review_pct, review_count,
            review_label, short_desc, in_guide, sub_rank`;
        const picked = [];
        const seen = new Set();
        let groupCount = 0;
        const take = (rows, tagKey, cap) => {
            groupCount = 0;
            for (const r of rows) {
                if (picked.length >= limit || groupCount >= cap) return;
                if (seen.has(r.appid)) continue;
                if (!r.name || !(r.capsule || r.header)) continue; // 没名字没封面的不上首页
                seen.add(r.appid);
                groupCount++;
                picked.push(shapeFree(r, tagKey));
            }
        };
        try {
            // 名额：新上架 3、喜加一 3，剩下用「人气免费」补齐
            const nFresh = Math.min(3, limit);
            const nGuide = Math.min(3, Math.max(0, limit - nFresh));
            // ① 新上架：subId 越大（sub_rank 越小）越新；「新」= 最近 400 个免费包里；要求有类型、有口碑门槛
            const fresh = db.prepare(`SELECT ${COLS} FROM free_game
                WHERE in_guide = 0 AND name IS NOT NULL AND name <> '' AND (capsule IS NOT NULL OR header IS NOT NULL)
                  AND genres IS NOT NULL AND sub_rank IS NOT NULL AND sub_rank <= 400
                  AND review_count >= 5 AND review_pct >= 60
                ORDER BY sub_rank ASC LIMIT ?`).all(nFresh + 8);
            take(fresh, 'fresh', nFresh);
            // ② 喜加一：Steam 社区指南（!addlicense ASF 清单）里列出的永久免费包
            const guide = db.prepare(`SELECT ${COLS} FROM free_game
                WHERE in_guide = 1 AND name IS NOT NULL AND name <> '' AND (capsule IS NOT NULL OR header IS NOT NULL)
                ORDER BY review_count DESC NULLS LAST LIMIT ?`).all(nGuide + 8);
            take(guide, 'guide', nGuide);
            // ③ 人气免费补齐（评论数降序）
            if (picked.length < limit) {
                const pop = db.prepare(`SELECT ${COLS} FROM free_game
                    WHERE name IS NOT NULL AND name <> '' AND (capsule IS NOT NULL OR header IS NOT NULL)
                    ORDER BY review_count DESC NULLS LAST LIMIT ?`).all(limit * 3);
                take(pop, 'popular', limit - picked.length);
            }
        } catch (e) {
            return [];
        }
        return picked;
    });
}

function shapeUpcoming(r) {
    const genres = parseGenres(r.genres);
    const title = r.name_cn || r.name || ('App ' + r.appid);
    const isFree = !!r.is_free;
    let priceText = '暂无价格';
    if (isFree) priceText = '免费开玩';
    else if (r.price_text) priceText = String(r.price_text);
    const rc = r.review_count === null || r.review_count === undefined ? null : Number(r.review_count);
    const rating = (rc && rc >= 5 && r.review_pct !== null && r.review_pct !== undefined && Number(r.review_pct) > 0)
        ? Number(r.review_pct) : null;
    return {
        appid: r.appid,
        title,
        titleEn: r.name && r.name !== title ? r.name : null,
        capsule: r.capsule_v || r.capsule || r.header || null,
        capsuleV: r.capsule_v || null,
        header: r.header || r.capsule || r.capsule_v || null,
        releaseDate: r.release_date || null,
        releaseLabel: r.release_label || null,
        releaseTs: r.release_ts ?? null,
        wish: !!r.wish,
        genres: genres.slice(0, 4),
        genre: genreOf(r.genres),
        isFree,
        priceText,
        priceCny: r.price_cny ?? null,
        priceOrigCny: r.price_orig_cny ?? null,
        rating,
        reviewCount: rc,
        shortDesc: r.short_desc || null,
        steamUrl: `https://store.steampowered.com/app/${r.appid}/`,
        url: `https://store.steampowered.com/app/${r.appid}/`,
    };
}

function upcomingGames(db, opts = {}) {
    const limit = Math.max(1, Math.min(24, Number(opts.limit) || 8));
    return memoRun('home-upcoming|' + homeTag(db) + '|' + limit, 120000, () => {
        try {
            const now = Date.now();
            // 发售日当天仍算「即将上线」（release_ts 是北京时间当天 0 点，往前放宽 24h）
            const rows = db.prepare(`SELECT appid, name, name_cn, capsule, capsule_v, header, release_label,
                release_date, release_ts, wish, genres, short_desc, is_free, price_cny, price_orig_cny, price_text,
                review_pct, review_count
                FROM upcoming
                WHERE release_ts IS NOT NULL AND release_ts >= ?
                  AND ((name IS NOT NULL AND name <> '') OR (name_cn IS NOT NULL AND name_cn <> ''))
                  AND (capsule_v IS NOT NULL OR capsule IS NOT NULL OR header IS NOT NULL)
                ORDER BY release_ts ASC, wish DESC, appid ASC LIMIT ?`).all(now - 86400000, limit);
            return rows.map(shapeUpcoming);
        } catch (e) {
            return [];
        }
    });
}

function home(db, opts = {}) {
    const region = normalizeRegion(opts.region);
    // 首页整体记忆化 120s：内含「热门/即将结束」这类需要全量排序的聚合，数据只在抓取后改变（homeTag 变化即失效）
    return memoRun('home|' + homeTag(db) + '|' + region, 120000, () => homeCompute(db, region));
}

function homeCompute(db, region) {
    const meta = readMeta(db);
    const now = Date.now();
    const statsRow = db.prepare(`SELECT
        (SELECT COUNT(*) FROM game) games,
        (SELECT COUNT(*) FROM price WHERE region=? AND discount_pct>0 AND is_free=0) deals,
        (SELECT COUNT(*) FROM price) price_rows`).get(region) || {};
    const top = db.prepare(`${DEAL_SELECT} WHERE p.region=? AND p.discount_pct>0 AND p.is_free=0
        ORDER BY p.discount_pct DESC, g.review_count DESC LIMIT 1`).all(region).map(shape)[0] || null;
    const picks = db.prepare(`${DEAL_SELECT} WHERE p.region=? AND p.discount_pct>=40 AND p.is_free=0
        AND g.review_count >= 200 ORDER BY p.discount_pct DESC, g.review_count DESC LIMIT 120`)
        .all(region).map(shape).sort((a, b) => hotScore(b) - hotScore(a)).slice(0, 12);
    const hot = db.prepare(`${DEAL_SELECT} WHERE p.region=? AND p.discount_pct>0 AND p.is_free=0
        AND (g.players IS NOT NULL OR g.review_count > 2000)
        ORDER BY COALESCE(g.players,0) DESC, g.review_count DESC LIMIT 10`).all(region).map(shape);
    const ending = db.prepare(`${DEAL_SELECT} WHERE p.region=? AND p.discount_pct>0 AND p.is_free=0
        AND p.discount_end IS NOT NULL AND p.discount_end > ?
        ORDER BY p.discount_end ASC, p.discount_pct DESC LIMIT 8`)
        .all(region, now).map(shape);

    // ---- KPI 仪表聚合 ----
    const agg = db.prepare(`SELECT COUNT(*) AS deals,
        ROUND(AVG(discount_pct), 1) AS avg_discount,
        MAX(discount_pct) AS max_discount,
        SUM(CASE WHEN discount_end IS NOT NULL AND discount_end > ? AND discount_end <= ? THEN 1 ELSE 0 END) AS ending72
        FROM price WHERE region=? AND discount_pct>0 AND is_free=0`)
        .get(now, now + 3 * 86400000, region) || {};
    let crossCheap = null;
    try {
        crossCheap = memoRun('cross|' + dataTag(db) + '|' + region, 30 * 60000, () => db.prepare(`SELECT COUNT(*) AS c FROM price b
            JOIN (SELECT appid, MIN(price_cny) AS mn FROM price${discMinHint(db)}
                  WHERE price_cny IS NOT NULL AND is_free=0 AND discount_pct>0 GROUP BY appid) x ON x.appid=b.appid
            WHERE b.region=? AND b.price_cny IS NOT NULL AND b.discount_pct>0 AND b.is_free=0
              AND x.mn < b.price_cny * 0.85`).get(region).c);
    } catch (e) { crossCheap = null; }
    const kpi = {
        deals: agg.deals ?? null,
        avgDiscount: agg.avg_discount ?? null,
        maxDiscount: agg.max_discount ?? null,
        ending72: agg.ending72 ?? 0,
        crossCheap,
        buckets: discountBuckets(db, region),
    };

    // ---- 首页特卖轮播：带 hero 宽图（1920×620）的高折扣高口碑游戏 ----
    const heroRows = db.prepare(`
        SELECT p.appid, p.region, p.currency, p.price_local, p.original_local, p.price_cny, p.original_cny,
               p.discount_pct, p.discount_end, p.is_free, p.fetched_at,
               g.name, g.name_cn, g.header, g.capsule, g.hero, g.genres, g.rating, g.review_count, g.review_pct,
               g.review_label, g.players, g.peak, g.lowest_cny, g.lowest_region, g.release_date, g.updated_at,
               g.short_desc
        FROM price p JOIN game g ON g.appid = p.appid
        WHERE p.region=? AND p.discount_pct>0 AND p.is_free=0
          AND g.hero IS NOT NULL AND g.hero <> '' AND g.review_count >= 200
        ORDER BY p.discount_pct DESC, g.review_count DESC LIMIT 160`).all(region);
    const featured = heroRows.map((r) => ({ ...shape(r), hero: r.hero, shortDesc: r.short_desc || null }))
        .sort((a, b) => (hotScore(b) - hotScore(a)))
        .slice(0, 6);
    if (featured.length) {
        const ids = featured.map((x) => x.appid);
        const ph = ids.map(() => '?').join(',');
        const allPrices = db.prepare(`SELECT appid, region, currency, price_local, price_cny, discount_pct
            FROM price WHERE appid IN (${ph}) AND price_cny IS NOT NULL AND is_free=0
            ORDER BY price_cny ASC`).all(...ids);
        const byApp = new Map();
        for (const p of allPrices) {
            if (!byApp.has(p.appid)) byApp.set(p.appid, []);
            byApp.get(p.appid).push(p);
        }
        for (const f of featured) {
            const list = byApp.get(f.appid) || [];
            const best = list[0] || null;
            if (!best) { f.best = null; continue; }
            const isCn = best.region === region;
            f.best = {
                region: best.region, currency: best.currency, priceLocal: best.price_local, priceCny: best.price_cny,
                isCn,
                saveCny: !isCn && f.priceCny !== null ? Math.round((f.priceCny - best.price_cny) * 100) / 100 : 0,
            };
        }
    }

    return {
        region,
        stats: {
            games: statsRow.games ?? null,
            deals: statsRow.deals ?? null,
            priceRows: statsRow.price_rows ?? null,
            lastRun: meta.last_run_iso || null,
            lastRunMs: Number(meta.last_run) || null,
            // 抓取完整性：发现阶段被限流提前结束时，页面要如实提示「可能有个别遗漏」
            coverage: (() => {
                const s = safeParse(meta.stats);
                if (!s) return null;
                return { discovered: s.discovered ?? null, complete: s.discoveredComplete === 1 };
            })(),
        },
        sale: saleWindow(db, region),
        kpi,
        featured,
        top,
        picks,
        hot,
        ending,
        regionLows: regionLowlights(db, { base: region, limit: 8 }).items,
        // ---- 本轮新增：排行榜三列（各 top8）· 免费游戏 · 即将上线 ----
        ranks: homeRanks(db, region),
        free: freeGames(db, { limit: 8 }),
        upcoming: upcomingGames(db, { limit: 8 }),
    };
}

function regionOverview(db) {
    // 全表按区聚合（实测 ~1s / 冷）：/api/meta 与 /api/regions 每次都要它 → 按 dataTag 记忆化
    return memoRun('overview|' + dataTag(db), 30 * 60000, () => {
        const rows = db.prepare(`SELECT p.region AS cc, COUNT(*) AS deals,
        SUM(CASE WHEN p.price_cny IS NOT NULL THEN 1 ELSE 0 END) AS priced,
        ROUND(AVG(CASE WHEN p.price_cny IS NOT NULL THEN p.price_cny END), 2) AS avg_cny,
        MIN(p.discount_end) AS first_end
        FROM price p WHERE p.discount_pct>0 AND p.is_free=0 GROUP BY p.region`).all();
        const meta = new Map(listRegions(db).map((r) => [r.cc, r]));
        return rows.map((r) => {
            const m = meta.get(r.cc) || {};
            return {
                cc: r.cc, name: m.name || r.cc, flag: m.flag || null, currency: m.currency || null,
                deals: r.deals, priced: r.priced, avgCny: r.avg_cny, firstEnd: r.first_end || null,
                sort: m.sort ?? 99,
            };
        }).sort((a, b) => a.sort - b.sort);
    });
}

// ---------------------------------------------------------------------------
// 锁区游戏（国区未售）
// ---------------------------------------------------------------------------
const BLOCKED_CATEGORY_LABEL = {
    banned: '禁止销售', purchase_disabled: '已停售', regional_variant: '区域变体',
    other: '国区不可购', not_sold: '国区未售',
};

function hubDb() {
    if (_hub) return _hub;
    return openHub(_hubFile || DEFAULT_HUB_FILE);
}

function reviewLabelOf(pctVal) {
    const v = Number(pctVal);
    if (!Number.isFinite(v)) return null;
    if (v >= 95) return '好评如潮';
    if (v >= 85) return '特别好评';
    if (v >= 80) return '好评';
    if (v >= 70) return '多半好评';
    if (v >= 40) return '褒贬不一';
    return '多半差评';
}

function parseGenres(raw) {
    if (!raw) return [];
    try {
        const arr = JSON.parse(raw);
        return Array.isArray(arr) ? arr.map(zhGenre) : [];
    } catch (e) {
        return String(raw).split(',').map((s) => s.trim()).filter(Boolean).map(zhGenre);
    }
}

function parseNameList(raw) {
    if (!raw) return [];
    try {
        const arr = JSON.parse(raw);
        return Array.isArray(arr) ? arr.map(String) : [];
    } catch (e) {
        return String(raw).split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    }
}

/** 单个 appid 的锁区元数据（hub app 优先，其次 region_blocked 名单里的名字；都没有 → null） */
function lockedInfo(appid) {
    const hub = hubDb();
    if (!hub) return null;
    let app = null;
    let blocked = null;
    try {
        app = hub.prepare(`SELECT appid, name, name_cn, type, header_image, genres, rating, review_count,
            release_date, short_description, developers, publishers FROM app WHERE appid=?`).get(appid) || null;
        blocked = hub.prepare('SELECT category, name FROM region_blocked WHERE appid=?').get(appid) || null;
    } catch (e) { /* hub 结构漂移时降级 */ }
    if (!app && !blocked) return null;
    const cat = blocked && blocked.category ? blocked.category : 'not_sold';
    const title = (app && (app.name_cn || app.name)) || (blocked && blocked.name) || ('Steam App ' + appid);
    const titleEn = (app && app.name) || (blocked && blocked.name) || null;
    const rating = app && app.rating !== null && app.rating !== undefined ? Number(app.rating) : null;
    const rc = app && app.review_count !== null && app.review_count !== undefined ? Number(app.review_count) : null;
    return {
        title,
        titleEn,
        header: (app && app.header_image) || cdnHeader(appid),
        hero: cdnHeader(appid, 'library_hero.jpg'),
        genres: (app && app.genres) || '[]',
        rating: Number.isFinite(rating) ? rating : null,
        reviewCount: rc,
        reviewLabel: Number.isFinite(rating) ? reviewLabelOf(rating) : null,
        releaseDate: (app && app.release_date) || null,
        shortDesc: (app && app.short_description) || null,
        developers: parseNameList(app && app.developers),
        publishers: parseNameList(app && app.publishers),
        category: cat,
        categoryLabel: BLOCKED_CATEGORY_LABEL[cat] || cat,
    };
}

/** 读模型里「没有国区价（game 表无行）但有外区价」的 appid → 各外区价格明细 */
function pricedLocked(db) {
    const rows = db.prepare(`
        SELECT p.appid, p.region, p.currency, p.price_local, p.original_local, p.price_cny, p.original_cny,
               p.discount_pct, p.discount_end, p.is_free
        FROM price p LEFT JOIN game g ON g.appid = p.appid
        WHERE g.appid IS NULL
        ORDER BY p.appid, p.price_cny IS NULL, p.price_cny ASC`).all();
    const map = new Map();
    for (const r of rows) {
        let it = map.get(r.appid);
        if (!it) { it = { appid: r.appid, prices: [] }; map.set(r.appid, it); }
        it.prices.push(r);
    }
    for (const it of map.values()) {
        const priced = it.prices.filter((p) => p.price_cny !== null && p.price_cny > 0 && !p.is_free);
        const freeRows = it.prices.filter((p) => p.is_free);
        const best = priced[0] || null;
        const disc = it.prices.filter((p) => p.discount_pct > 0 && !p.is_free)
            .sort((a, b) => (b.discount_pct - a.discount_pct) || ((a.price_cny ?? Infinity) - (b.price_cny ?? Infinity)))[0] || null;
        it.isFree = !best && freeRows.length > 0;
        it.minCny = best ? best.price_cny : (it.isFree ? 0 : null);
        it.minRegion = best ? best.region : (it.isFree ? freeRows[0].region : null);
        it.minLocal = best ? best.price_local : null;
        it.minCurrency = best ? best.currency : null;
        it.maxDiscount = disc ? disc.discount_pct : 0;
        it.discountEnd = disc ? disc.discount_end : null;
    }
    return map;
}

/**
 * 锁区游戏列表
 *   opts: { q, category, genre, sort(price|discount|rating|reviews|name), priced('1'=只看外区有价), page, size }
 * 数据口径：
 *   · 名单 = hub.region_blocked（公开锁区名单，国区不可购/停售/区域变体）∪ 读模型里实测「国区无价、外区有价」的 appid
 *   · 外区最低价只来自读模型实际抓到的价格行（price_cny 非空），没有就如实显示「暂无外区实时价」
 */
/** hub 库文件指纹（含 -wal：hub 是 WAL 模式，写入时主库 mtime 可能不变）—— 名单或元数据更新即失效 */
function hubStamp() {
    const f = _hubFile || DEFAULT_HUB_FILE;
    const parts = [];
    if (_hub) {
        try {
            const dv = _hub.prepare('PRAGMA data_version').get();
            if (dv && dv.data_version !== undefined) parts.push('dv:' + dv.data_version);
        } catch (e) { /* ignore */ }
    }
    for (const p of [f, f + '-wal']) {
        try {
            const st = fs.statSync(p);
            parts.push(`${p}:${st.mtimeMs}:${st.size}`);
        } catch (e) { parts.push(p + ':none'); }
    }
    return parts.join('|');
}

/**
 * 锁区基座索引（全量条目，不筛选不分页）—— 读 9.5k 条 hub 名单 + 9.5k 次 app 元数据点查，首次约 3s。
 * 数据只在抓取 / hub 更新后变化 → 按 dataTag + hubStamp 记忆化 30 分钟；
 * 各个视图的筛选、排序、分页都在内存基座上做（每次几毫秒），不重复打 hub。
 */
function lockedBase(db) {
    const hub = hubDb();
    return memoRun('lockedbase|' + dataTag(db) + '|' + hubStamp() + '|' + (hub ? 'hub' : 'nohub'), 30 * 60000, () => {
    const regionNames = new Map(listRegions(db).map((r) => [r.cc, r]));
    const priced = pricedLocked(db);

    // hub 元数据（按 appid 映射）
    const appMeta = new Map();
    const blockedCat = new Map();
    let blockedTotal = 0;
    const catCount = {};
    if (hub) {
        try {
            for (const r of hub.prepare('SELECT appid, category, name FROM region_blocked').all()) {
                blockedCat.set(r.appid, { category: r.category || 'other', name: r.name || null });
                blockedTotal += 1;
                catCount[r.category || 'other'] = (catCount[r.category || 'other'] || 0) + 1;
            }
            // 只取锁区名单 ∪ 外区有价 的元数据（hub.app 有几十万行，不能整表读入内存）
            // 分批 IN 查询（每批 400 个）而不是逐个 appid 点查 —— 9.5k 次点查冷启动 ≈ 2.6s，分批后几十毫秒
            const ids = [...new Set([...blockedCat.keys(), ...priced.keys()])];
            const stmts = new Map();
            const CHUNK = 400;
            for (let i = 0; i < ids.length; i += CHUNK) {
                const chunk = ids.slice(i, i + CHUNK);
                let stmt = stmts.get(chunk.length);
                if (!stmt) {
                    const ph = chunk.map(() => '?').join(',');
                    stmt = hub.prepare(`SELECT appid, name, name_cn, header_image, genres, rating, review_count,
                        release_date, short_description FROM app WHERE appid IN (${ph})`);
                    stmts.set(chunk.length, stmt);
                }
                for (const r of stmt.all(...chunk)) appMeta.set(r.appid, r);
            }
        } catch (e) { /* hub 结构不对就只走读模型 */ }
    }

    const items = [];
    const pushItem = (appid, blocked) => {
        const a = appMeta.get(appid) || null;
        const info = (a || blocked || priced.has(appid)) ? {
            appid,
            title: (a && (a.name_cn || a.name)) || (blocked && blocked.name) || ('Steam App ' + appid),
            titleEn: (a && a.name) || (blocked && blocked.name) || null,
            header: (a && a.header_image) || cdnHeader(appid),
            genres: parseGenres(a && a.genres),
            rating: a && a.rating !== null && a.rating !== undefined && Number.isFinite(Number(a.rating)) ? Number(a.rating) : null,
            reviewCount: a && a.review_count !== null && a.review_count !== undefined ? Number(a.review_count) : null,
            releaseDate: (a && a.release_date) || null,
            shortDesc: (a && a.short_description) || null,
            category: blocked ? (blocked.category || 'other') : 'not_sold',
        } : null;
        if (!info) return;
        const cat = info.category;
        info.categoryLabel = BLOCKED_CATEGORY_LABEL[cat] || cat;
        info.genre = info.genres.length ? firstKnownGenre(info.genres) : null;
        info.reviewLabel = reviewLabelOf(info.rating);
        const pr = priced.get(appid) || null;
        info.hasPrice = !!pr && pr.minCny !== null;
        if (pr) {
            info.priceCount = pr.prices.length;
            info.minCny = pr.minCny;
            info.minRegion = pr.minRegion;
            info.minLocal = pr.minLocal;
            info.minCurrency = pr.minCurrency;
            info.isFree = !!pr.isFree;
            info.maxDiscount = pr.maxDiscount;
            info.discountEnd = pr.discountEnd;
            info.deals = pr.prices.filter((p) => p.is_free || (p.price_cny !== null))
                .slice(0, 8).map((p) => ({
                    region: p.region,
                    regionName: (regionNames.get(p.region) || {}).name || p.region,
                    flag: (regionNames.get(p.region) || {}).flag || null,
                    currency: p.currency,
                    priceLocal: p.price_local,
                    originalLocal: p.original_local,
                    priceCny: p.price_cny,
                    discount: p.discount_pct ?? 0,
                    isFree: !!p.is_free,
                    discountEnd: p.discount_end ?? null,
                }));
        } else {
            info.hasPrice = false;
            info.priceCount = 0;
            info.minCny = null;
            info.maxDiscount = 0;
            info.deals = [];
        }
        info.locked = true;
        info.url = `game/${appid}`;
        info.steamUrl = `https://store.steampowered.com/app/${appid}/`;
        items.push(info);
    };

    const seen = new Set();
    for (const [appid, blocked] of blockedCat) {
        seen.add(appid);
        pushItem(appid, blocked);
    }
    for (const appid of priced.keys()) {
        if (seen.has(appid)) continue;
        seen.add(appid);
        pushItem(appid, null);
    }

    const pricedTotal = [...priced.values()].filter((x) => x.minCny !== null).length;
    return { items, hub: !!hub, blockedTotal, pricedTotal };
    });
}

function locked(db, opts = {}) {
    const q = String(opts.q || '').trim().slice(0, 60).toLowerCase();
    const category = String(opts.category || '').trim();
    const genre = String(opts.genre || '').trim();
    const sort = String(opts.sort || 'price');
    const pricedOnly = opts.priced === '1' || opts.priced === 1 || opts.priced === true;
    const size = Math.max(1, Math.min(120, Number(opts.size) || 24));
    const page = Math.max(1, Number(opts.page) || 1);

    const base = lockedBase(db);
    const items = base.items;

    // 过滤
    let list = items;
    if (pricedOnly) list = list.filter((x) => x.hasPrice);
    if (category) list = list.filter((x) => x.category === category);
    if (genre) list = list.filter((x) => x.genres.includes(genre));
    if (q) list = list.filter((x) => (x.title || '').toLowerCase().includes(q) || (x.titleEn || '').toLowerCase().includes(q));
    const tf = tags.normalizeTagFilter(opts);
    if (tf.active) {
        const matchSet = tags.appidsMatchingTagFilter(tf, _file);
        list = matchSet ? list.filter((x) => matchSet.has(Number(x.appid))) : [];
    }

    // 排序
    const cmp = {
        price: (a, b) => (a.hasPrice ? 0 : 1) - (b.hasPrice ? 0 : 1) || (a.minCny ?? Infinity) - (b.minCny ?? Infinity)
            || (b.maxDiscount - a.maxDiscount),
        discount: (a, b) => (b.maxDiscount || 0) - (a.maxDiscount || 0) || (a.minCny ?? Infinity) - (b.minCny ?? Infinity),
        rating: (a, b) => (b.rating ?? -1) - (a.rating ?? -1) || (b.reviewCount || 0) - (a.reviewCount || 0),
        reviews: (a, b) => (b.reviewCount || 0) - (a.reviewCount || 0) || (b.rating ?? -1) - (a.rating ?? -1),
        name: (a, b) => String(a.title).localeCompare(String(b.title), 'zh-CN'),
    }[sort] || null;
    if (cmp) list = list.slice().sort(cmp);

    const total = list.length;
    const start = (page - 1) * size;
    const pageItems = list.slice(start, start + size);
    tags.enrichTagItems(pageItems, 3, _file);

    const catCounts = {};
    for (const x of items) catCounts[x.category] = (catCounts[x.category] || 0) + 1;
    return {
        total,
        page,
        size,
        sort,
        category,
        genre,
        q,
        pricedOnly,
        hub: base.hub,
        stats: {
            blockedTotal: base.blockedTotal,
            pricedTotal: base.pricedTotal,
            unionTotal: items.length,
            withPrice: items.filter((x) => x.hasPrice).length,
            categories: Object.keys(BLOCKED_CATEGORY_LABEL)
                .map((k) => ({ key: k, label: BLOCKED_CATEGORY_LABEL[k], count: catCounts[k] || 0 }))
                .filter((c) => c.count > 0),
        },
        items: pageItems,
    };
}

function firstKnownGenre(genres) {
    return genres.find((g) => GENRE_ALIAS.has(g)) || genres[0] || null;
}

// ---------------------------------------------------------------------------
// 随机折扣与类型推荐：确定性洗牌（seed）+ 口碑热度加权
//   · 池子只取当前区正在打折的非免费游戏（discount_pct > 0、price_local 非空），不再混入原价游戏
//   · all  : 折扣随机，按口碑与热度加权不放回抽
//   · type : 按喜好类型（Steam 社区标签 ID）过滤，tagMode='any' 命中任一类型 / 'all' 同时具备全部类型
//   · 从收藏抽（fav）暂时下架：请求 fav 或其他非法 mode 一律按折扣随机（all）处理
//   同一 seed 的牌堆顺序固定，offset 翻页不重不丢；换 seed 即新一轮。
//   每次响应附带 types（精选类型词典 + 当前区各类型折扣游戏数，10 分钟记忆化），前端无需再调 /api/tags。
// ---------------------------------------------------------------------------
const RAND_MAX_SIZE = 24;
const RAND_TYPE_TAGS = [
    [19, '动作'], [21, '冒险'], [122, '角色扮演'], [9, '策略'], [1774, '射击'], [599, '模拟'],
    [492, '独立'], [597, '休闲'], [1695, '开放世界'], [1662, '生存'], [1664, '解谜'], [1667, '恐怖'],
    [3810, '沙盒'], [1625, '平台游戏'], [1716, '类 Rogue'], [1677, '回合制'], [4231, '动作角色扮演'],
    [4434, '日系角色扮演'], [29482, '类魂系列'], [1628, '类银河战士恶魔城'], [1666, '卡牌游戏'],
    [1645, '塔防'], [4328, '城市营造'], [699, '竞速'], [701, '体育'], [3799, '视觉小说'],
];
const RAND_TYPE_IDS = RAND_TYPE_TAGS.map((t) => t[0]);
const RAND_TYPE_TTL = 10 * 60000;
const randPoolCache = new Map();
const randDeckCache = new Map();
const randTypeCache = new Map();

function randSeedOf(v) {
    const n = Math.floor(Math.abs(Number(v)));
    return Number.isFinite(n) && n > 0 ? (n % 2147483647) || 1 : 1;
}

/** mulberry32：小而确定的 32 位 PRNG，同一 seed 在 Node 与浏览器测试里结果一致 */
function randPrng(seed) {
    let a = (seed >>> 0) || 1;
    return function () {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function randWeight(r) {
    const pctRaw = r.review_pct !== null && r.review_pct !== undefined ? r.review_pct : r.rating;
    const p = Math.max(0, Math.min(100, Number(pctRaw) || 0)) / 100;
    // 在线人数只有热门榜少量游戏有值，评测数（评价总量）才是全量可用的热度信号：
    //   pop = 0.9 × log10(在线+10) + 0.5 × log10(评测数+10)
    //   score = 好评率^2.2 × (0.8 + pop)，再取 2.6 次方放大头部口碑 / 热度差距
    const heat = Math.log10(Math.max(0, Number(r.players) || 0) + 10);
    const revs = Math.log10(Math.max(0, Number(r.review_count) || 0) + 10);
    const pop = heat * 0.9 + revs * 0.5;
    return Math.pow(Math.pow(p, 2.2) * (0.8 + pop) + 0.0001, 2.6);
}

function randMinDiscountOf(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.min(95, n) : 0;
}

function randomTypeOptions(db, region) {
    const key = region + '|' + dataTag(db);
    const now = Date.now();
    const hit = randTypeCache.get(key);
    if (hit && now - hit.at < RAND_TYPE_TTL) return hit.types;
    const counts = new Map(RAND_TYPE_IDS.map((id) => [id, 0]));
    if (tags.attachExistingTo(db, _file)) {
        try {
            const rows = db.prepare(`SELECT gt.tagid AS tagid, COUNT(DISTINCT gt.appid) AS c
                FROM tagdb.game_tag gt JOIN price p ON p.appid = gt.appid
                WHERE p.region = ? AND p.is_free = 0 AND p.discount_pct > 0 AND p.price_local IS NOT NULL
                  AND gt.tagid IN (${RAND_TYPE_IDS.join(',')})
                GROUP BY gt.tagid`).all(region);
            for (const r of rows) counts.set(Number(r.tagid), Number(r.c) || 0);
        } catch (e) { /* 标签库读取失败时保留 count=0，不伪造数量 */ }
    }
    const types = RAND_TYPE_TAGS.map(([id, name]) => ({ id, name, count: counts.get(id) || 0 }));
    randTypeCache.set(key, { at: now, types });
    if (randTypeCache.size > 32) randTypeCache.delete(randTypeCache.keys().next().value);
    return types;
}

function randPool(db, region, mode, tagsRaw, tagModeRaw, minDiscount) {
    const tagMode = tagModeRaw === 'all' ? 'all' : 'any';
    const tf = tags.normalizeTagFilter({ tags: tagsRaw, tagMode });
    const md = randMinDiscountOf(minDiscount);
    const key = 'randpool2|' + dataTag(db) + '|' + region + '|' + mode + '|' + md + '|'
        + (mode === 'type' ? tf.tagIds.join(',') : '') + '|' + tagMode;
    const hit = randPoolCache.get(key);
    const now = Date.now();
    if (hit && now - hit.at < 30 * 60000) return hit;
    // 类型推荐必须带有效类型标签：非法 / 空标签一律返回空池，不拿全站随机冒充类型筛选
    if (mode === 'type' && !tf.tagIds.length) {
        const empty = { key, at: now, list: new Int32Array(0), weights: null };
        randPoolCache.set(key, empty);
        return empty;
    }
    const where = ['p.region = ?', 'p.is_free = 0', 'p.discount_pct > 0', 'p.price_local IS NOT NULL'];
    const params = [region];
    if (md > 0) { where.push('p.discount_pct >= ?'); params.push(md); }
    if (mode === 'type' && tf.tagIds.length) {
        if (tags.attachExistingTo(db, _file)) {
            const tw = tags.buildTagWhereSql(tf, 'g.appid', 'tagdb.');
            if (tw.sql) { where.push(tw.sql); params.push(...tw.params); }
        } else {
            // 标签库不可用时如实返回空池，不拿全站结果冒充类型筛选
            where.push('0 = 1');
        }
    }
    let rows = [];
    try {
        rows = db.prepare(`SELECT g.appid, g.review_pct, g.rating, g.review_count, g.players
            FROM game g JOIN price p ON p.appid = g.appid
            WHERE ${where.join(' AND ')} ORDER BY g.appid ASC`).all(...params);
    } catch (e) { rows = []; }
    const list = new Int32Array(rows.length);
    const weights = new Float64Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
        list[i] = Number(rows[i].appid);
        weights[i] = randWeight(rows[i]);
    }
    const pool = { key, at: now, list, weights };
    randPoolCache.set(key, pool);
    if (randPoolCache.size > 24) randPoolCache.delete(randPoolCache.keys().next().value);
    return pool;
}

function randDeck(pool, seed) {
    const key = pool.key + '|' + seed;
    const hit = randDeckCache.get(key);
    if (hit) {
        randDeckCache.delete(key);
        randDeckCache.set(key, hit);
        return hit.ids;
    }
    const n = pool.list.length;
    const rnd = randPrng(seed);
    const keys = new Float64Array(n);
    const order = new Int32Array(n);
    for (let i = 0; i < n; i++) {
        const w = pool.weights[i] > 0 ? pool.weights[i] : 1e-6;
        keys[i] = -Math.log(1 - rnd() * (1 - 1e-12)) / w;
        order[i] = i;
    }
    order.sort((a, b) => keys[a] - keys[b]);
    const ids = new Int32Array(n);
    for (let i = 0; i < n; i++) ids[i] = pool.list[order[i]];
    randDeckCache.set(key, { ids });
    if (randDeckCache.size > 24) randDeckCache.delete(randDeckCache.keys().next().value);
    return ids;
}

function randItems(db, region, appids) {
    if (!appids.length) return [];
    const ph = appids.map(() => '?').join(',');
    const rows = db.prepare(`${DEAL_SELECT} WHERE p.region = ? AND p.appid IN (${ph})`).all(region, ...appids);
    const byId = new Map(rows.map((r) => [Number(r.appid), shape(r)]));
    const live = appids.map((id) => byId.get(Number(id))).filter(Boolean);
    if (!live.length) return [];
    tags.enrichTagItems(live, 3, _file);
    const bestRows = db.prepare(`SELECT appid, region, currency, price_local, price_cny FROM price
        WHERE appid IN (${ph}) AND price_cny IS NOT NULL AND is_free = 0
        ORDER BY price_cny ASC, CASE WHEN region = ? THEN 0 ELSE 1 END, region ASC`).all(...appids, region);
    const bestBy = new Map();
    for (const b of bestRows) {
        const id = Number(b.appid);
        if (!bestBy.has(id)) bestBy.set(id, b);
    }
    return live.map((it) => {
        const low = it.lowestCny;
        const atLow = !it.isFree && it.discount > 0 && low !== null && it.priceCny !== null
            && it.priceCny <= low + 0.011;
        let cheapest = null;
        const b = bestBy.get(Number(it.appid));
        if (b && !it.isFree && it.priceCny !== null && it.priceCny !== undefined && b.price_cny !== null) {
            const diff = Math.round((it.priceCny - Number(b.price_cny)) * 100) / 100;
            cheapest = {
                region: b.region,
                priceCny: Number(b.price_cny),
                priceLocal: b.price_local,
                currency: b.currency,
                saveCny: diff > 0 ? diff : 0,
                diffCny: diff,
                isBase: b.region === region,
            };
        }
        return { ...it, atLow, cheapest };
    });
}

/**
 * 随机折扣 / 按类型推荐。
 * opts: { region, mode: 'all'|'type', tags, tagMode: 'any'|'all', minDiscount, seed, offset, size }
 * 返回 { mode, region, seed, size, offset, total, remaining, tagMode, tags, types, items }。
 */
function randomPicks(db, opts = {}) {
    const region = normalizeRegion(opts.region);
    const mode = opts.mode === 'type' ? 'type' : 'all';
    const tagMode = opts.tagMode === 'all' ? 'all' : 'any';
    const minDiscount = randMinDiscountOf(opts.minDiscount);
    const size = Math.max(1, Math.min(RAND_MAX_SIZE, Math.floor(Number(opts.size)) || RAND_MAX_SIZE));
    const offset = Math.max(0, Math.min(1000000, Math.floor(Number(opts.offset)) || 0));
    const seed = randSeedOf(opts.seed);
    const pool = randPool(db, region, mode, opts.tags, tagMode, minDiscount);
    const deck = randDeck(pool, seed);
    const total = deck.length;
    const slice = Array.from(deck.slice(offset, offset + size));
    const items = randItems(db, region, slice);
    const tf = tags.normalizeTagFilter({ tags: mode === 'type' ? opts.tags : '', tagMode });
    return {
        mode, region, seed, size, offset, total,
        remaining: Math.max(0, total - offset - items.length),
        tagMode, tags: mode === 'type' ? tf.tagIds : [],
        types: randomTypeOptions(db, region),
        items,
    };
}

export default {
    DEFAULT_FILE, DEFAULT_HUB_FILE, open, close, openHub, closeHub, ready, readMeta, listRegions, deals, rank, game,
    home, regionOverview, regionLowlights, saleWindow, locked, shape, hotScore, genreOf, normalizeRegion,
    ensureIndexes, BLOCKED_CATEGORY_LABEL,
    // 首页三栏（测试 / 后续独立页面可单独调用）
    homeRanks, freeGames, upcomingGames,
    randomPicks,
};
