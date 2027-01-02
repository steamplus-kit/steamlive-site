/**
 * SteamLive 回归测试（零依赖，node --test）
 * ---------------------------------------------------------------------------
 * 覆盖三件真正会静默坏的事：
 *   ① 读模型查询口径（折扣过滤、区域过滤、null 价格不参与排序）
 *   ② HTTP 层（前缀保留、健康探针、页面标题注入、缺数据时 503 而不是假数据）
 *   ③ 服务端模板注入的转义（游戏名带 < > & 时不能漏成 HTML）
 *
 * 用临时目录里的**夹具库**跑，不碰任何真实数据库文件。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
// Windows 上 import() 只认 file:// URL —— 直接传 C:\... 会 ERR_UNSUPPORTED_ESM_URL_SCHEME
const store = (await import(pathToFileURL(path.join(ROOT, 'lib/store.mjs')).href)).default;
const news = await import(pathToFileURL(path.join(ROOT, 'lib/news.mjs')).href);
const digest = (await import(pathToFileURL(path.join(ROOT, 'lib/digest.mjs')).href)).default;
const { execFileSync } = await import('node:child_process');

// ---------------------------------------------------------------------------
// 夹具库
// ---------------------------------------------------------------------------
function makeFixture(dir) {
    const file = path.join(dir, 'fx.sqlite');
    const db = new DatabaseSync(file);
    db.exec(`
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE region (cc TEXT PRIMARY KEY, name TEXT, currency TEXT, flag TEXT, sort INTEGER);
CREATE TABLE game (appid INTEGER PRIMARY KEY, name TEXT, name_cn TEXT, header TEXT, capsule TEXT, hero TEXT,
    genres TEXT, rating REAL, review_count INTEGER, review_pct REAL, review_label TEXT, release_date TEXT,
    developers TEXT, publishers TEXT, short_desc TEXT, players INTEGER, peak INTEGER,
    lowest_cny REAL, lowest_region TEXT, lowest_at INTEGER, updated_at INTEGER);
CREATE TABLE price (appid INTEGER NOT NULL, region TEXT NOT NULL, currency TEXT,
    price_local REAL, original_local REAL, price_cny REAL, original_cny REAL,
    discount_pct REAL, is_free INTEGER DEFAULT 0, discount_end INTEGER, source TEXT, fetched_at INTEGER,
    PRIMARY KEY (appid, region));
CREATE TABLE low (appid INTEGER NOT NULL, region TEXT NOT NULL, price_local REAL, price_cny REAL,
    observed_at INTEGER, PRIMARY KEY (appid, region));
CREATE TABLE run (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER, finished_at INTEGER,
    ok INTEGER, stats TEXT, note TEXT);
`);
    const insRegion = db.prepare('INSERT INTO region VALUES (?,?,?,?,?)');
    insRegion.run('cn', '中国', 'CNY', '🇨🇳', 0);
    insRegion.run('us', '美国', 'USD', '🇺🇸', 1);
    insRegion.run('ua', '乌克兰', 'UAH', '🇺🇦', 2);
    const insGame = db.prepare(`INSERT INTO game (appid,name,name_cn,header,genres,rating,review_count,review_pct,
        review_label,players,peak,lowest_cny,lowest_region,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    // 1: 中文名 + 深折扣 + 高人气 + 史低
    insGame.run(1, 'Portal 2', '传送门 2', 'https://img/1.jpg', '["Action","Adventure"]', 98, 50000, 98, '好评如潮', 9000, 12000, 3.0, 'cn', 1);
    // 2: 英文名（无中文）+ 无折扣
    insGame.run(2, 'Half-Life 2', null, 'https://img/2.jpg', '["Action"]', 96, 40000, 96, '好评如潮', 3000, 5000, null, null, 1);
    // 3: 名字含 HTML 特殊字符（模板转义回归）
    insGame.run(3, '<b>A&B</b> "quoted"', null, null, '["Indie"]', 80, 1200, 80, '特别好评', null, null, null, null, 1);
    const insPrice = db.prepare(`INSERT INTO price VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    insPrice.run(1, 'cn', 'CNY', 3.0, 42.0, 3.0, 42.0, 93, 0, 1800000000000, 'store-browse', 1);
    insPrice.run(1, 'us', 'USD', 1.99, 9.99, 13.35, 67.02, 80, 0, 1800000000000, 'store-browse', 1);
    insPrice.run(1, 'ua', 'UAH', 20, 100, 2.96, 14.82, 80, 0, 1800000000000, 'store-browse', 1);
    insPrice.run(2, 'cn', 'CNY', 42.0, 42.0, 42.0, 42.0, 0, 0, null, 'store-browse', 1);
    // CN 价缺失（汇率缺）→ price_cny 必须是 null，不能补 0
    insPrice.run(3, 'cn', 'CNY', 9.99, 9.99, null, null, 0, 0, null, 'store-browse', 1);
    // 900：国区无价、外区有价（读模型里 price 有行、game 无行）——「锁区 · 外区有价」样本
    insPrice.run(900, 'us', 'USD', 5.0, 10.0, 35.0, 70.0, 50, 0, 1800000000000, 'store-browse', 1);
    insPrice.run(900, 'ua', 'UAH', 100, 200, 20.0, 40.0, 50, 0, 1800000000000, 'store-browse', 1);
    db.prepare("UPDATE game SET hero='https://img/hero1.jpg', short_desc='测试简介' WHERE appid=1").run();
    const insLow = db.prepare('INSERT INTO low VALUES (?,?,?,?,?)');
    insLow.run(1, 'cn', 3.0, 3.0, 5);
    insLow.run(1, 'us', 1.99, 13.35, 5);
    db.prepare('INSERT INTO meta VALUES (?,?)').run('last_run_iso', '2026-12-19T00:00:00.000Z');
    db.prepare('INSERT INTO meta VALUES (?,?)').run('last_run', '1000');
    // 抓取阶段折算快照（/api/fx 与 fx 页「SteamLive 折算快照」卡）
    db.exec('CREATE TABLE fx (ccy TEXT PRIMARY KEY, cny_per_unit REAL, updated_at INTEGER)');
    const insFx = db.prepare('INSERT INTO fx VALUES (?,?,?)');
    insFx.run('CNY', 1, 1000);
    insFx.run('USD', 6.71, 1000);
    insFx.run('HKD', 0.8564, 1000);
    db.close();
    return file;
}

/** 夹具 hub 库：app 元数据 + region_blocked 锁区名单 */
function makeHubFixture(dir) {
    const file = path.join(dir, 'fx-hub.sqlite');
    const db = new DatabaseSync(file);
    db.exec(`
CREATE TABLE app (appid INTEGER PRIMARY KEY, name TEXT, name_cn TEXT, type TEXT, header_image TEXT,
    genres TEXT, rating REAL, review_count INTEGER, release_date TEXT, short_description TEXT,
    developers TEXT, publishers TEXT);
CREATE TABLE region_blocked (appid INTEGER PRIMARY KEY, name TEXT, category TEXT, category_id INTEGER,
    type TEXT, source TEXT, changed_at TEXT, changed_at_ms INTEGER, updated_at INTEGER);
`);
    const insApp = db.prepare('INSERT INTO app VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    insApp.run(900, 'Locked Priced', '国区未售大作', 'game', null, '["Action","RPG"]', 91.2, 2300, '2020-01-01', '一款锁区游戏', '["Dev"]', '["Pub"]');
    insApp.run(901, 'Banned One', '锁区一号', 'game', 'https://img/901.jpg', '["Action"]', 92.5, 1000, '2015-05-05', null, null, null);
    const insB = db.prepare('INSERT INTO region_blocked VALUES (?,?,?,?,?,?,?,?,?)');
    insB.run(900, 'Locked Priced', 'other', 0, 'game', 'api', null, null, 1);
    insB.run(901, 'Banned One', 'banned', 1, 'game', 'api', null, null, 1);
    insB.run(902, 'Disabled Two', 'purchase_disabled', 3, 'game', 'api', null, null, 1);
    db.close();
    return file;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steamlive-test-'));
const FIXTURE = makeFixture(tmp);
const FIXHUB = makeHubFixture(tmp);
// 夹具 hub 先绑定：rank/home 的 ITAD 史低参照只读显式打开的 hub 句柄，不读本机真库
store.openHub(FIXHUB);

/** 免费游戏 / 即将上线 夹具：基础夹具 + free_game / upcoming 两张读模型表（由上游采集器写入） */
function makeFreeUpcomingFixture(dir) {
    const file = path.join(dir, 'fx-free.sqlite');
    fs.copyFileSync(FIXTURE, file);
    const d = new DatabaseSync(file);
    d.exec(`
CREATE TABLE free_game (appid INTEGER PRIMARY KEY, sub_id INTEGER, name TEXT, name_cn TEXT, capsule TEXT, header TEXT,
    genres TEXT, review_pct REAL, review_count INTEGER, review_label TEXT, short_desc TEXT, is_free INTEGER, in_guide INTEGER,
    sub_rank INTEGER, last_seen INTEGER, updated_at INTEGER);
CREATE TABLE upcoming (appid INTEGER PRIMARY KEY, name TEXT, name_cn TEXT, capsule TEXT, capsule_v TEXT, header TEXT,
    release_label TEXT, release_date TEXT, release_ts INTEGER, wish INTEGER, genres TEXT, short_desc TEXT, is_free INTEGER,
    price_cny REAL, price_orig_cny REAL, price_text TEXT, review_pct REAL, review_count INTEGER, country TEXT,
    last_seen INTEGER, updated_at INTEGER);
`);
    const insFree = d.prepare('INSERT INTO free_game VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    // 新上架（sub_rank 小 + 有类型 + ≥5 评 + 好评 ≥60）
    insFree.run(501, 9001, 'Fresh One', '新游一', 'https://img/501v.jpg', 'https://img/501h.jpg', '["Action","Indie"]', 88, 30, '特别好评', 'd', 1, 0, 0, 1, 1);
    // capsule 缺失 → 回退 header
    insFree.run(502, 9000, 'Fresh Two', null, null, 'https://img/502h.jpg', '["Indie"]', 70, 10, null, null, 1, 0, 1, 1, 1);
    // 评测数不足 / 差评 → 不能进「新上架」
    insFree.run(503, 8999, 'Fresh Low', null, 'https://img/503v.jpg', null, '["Indie"]', 90, 2, null, null, 1, 0, 2, 1, 1);
    insFree.run(504, 8998, 'Fresh Bad', null, 'https://img/504v.jpg', null, '["Indie"]', 30, 500, null, null, 1, 0, 3, 1, 1);
    // 社区指南「喜加一」（按评论数降序；最多 3 张）
    insFree.run(601, 8001, 'Guide A', '喜加一A', 'https://img/601v.jpg', null, null, 80, 5000, '特别好评', null, 1, 1, 500, 1, 1);
    insFree.run(602, 8002, 'Guide B', null, 'https://img/602v.jpg', null, '["Strategy"]', 90, 100, null, null, 1, 1, 501, 1, 1);
    insFree.run(603, 8003, 'Guide C', null, 'https://img/603v.jpg', null, '["Strategy"]', 90, 50, null, null, 1, 1, 502, 1, 1);
    insFree.run(604, 8004, 'Guide D', null, 'https://img/604v.jpg', null, '["Strategy"]', 90, 40, null, null, 1, 1, 503, 1, 1);
    // 没封面 → 任何一组都不上首页（801 评论最多也必须跳过）
    insFree.run(801, 6001, 'No Cover', null, null, null, '["Action"]', 95, 99999, null, null, 1, 1, 0, 1, 1);
    // 人气免费（补齐）
    insFree.run(701, 7001, 'Popular A', '人气A', 'https://img/701v.jpg', null, '["Action","Free To Play"]', 85, 9000, '特别好评', null, 1, 0, 3000, 1, 1);
    insFree.run(702, 7002, 'Popular B', null, 'https://img/702v.jpg', null, '["Action"]', 85, 8000, null, null, 1, 0, 3001, 1, 1);

    const now = Date.now();
    const day = 86400000;
    const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
    const md = (ms) => `${new Date(ms).getUTCMonth() + 1}月${new Date(ms).getUTCDate()}日`;
    const insUp = d.prepare('INSERT INTO upcoming VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    insUp.run(901, 'Soon A', '马上A', null, 'https://img/901v.jpg', null, md(now + 5 * day), iso(now + 5 * day), now + 5 * day, 1, '["Action","Indie"]', 's', 0, null, null, null, 0, 0, 'IN', 1, 1);
    insUp.run(902, 'Soon B', null, 'https://img/902h.jpg', null, null, md(now + 10 * day), iso(now + 10 * day), now + 10 * day, 0, '["Casual"]', 's', 1, 0, 0, '免费', 0, 0, 'IN', 1, 1);
    insUp.run(903, 'Past Game', null, null, 'https://img/903v.jpg', null, md(now - 10 * day), iso(now - 10 * day), now - 10 * day, 0, '["Action"]', 's', 0, null, null, null, 0, 0, 'IN', 1, 1);
    insUp.run(904, 'No Cover Up', null, null, null, null, '1月5日', '2027-01-05', now + 12 * day, 0, '["Action"]', 's', 0, null, null, null, 0, 0, 'IN', 1, 1);
    d.prepare("INSERT OR REPLACE INTO meta (key,value) VALUES ('free_updated_at','2000')").run();
    d.prepare("INSERT OR REPLACE INTO meta (key,value) VALUES ('upcoming_updated_at','3000')").run();
    d.close();
    return file;
}
const FREEFX = makeFreeUpcomingFixture(tmp);

function db() {
    return store.open(FIXTURE);
}

// ---------------------------------------------------------------------------
// ① 查询口径
// ---------------------------------------------------------------------------
test('deals: 只返回该区有折扣的条目，价格缺失不参与排序', () => {
    const r = store.deals(db(), { region: 'cn', minDiscount: 0, size: 50 });
    assert.equal(r.total, 1, 'CN 区只有 appid 1 有折扣');
    assert.equal(r.items[0].appid, 1);
    assert.equal(r.items[0].title, '传送门 2', '优先中文名');
    assert.equal(r.items[0].discount, 93);
    assert.equal(r.items[0].priceCny, 3);
});

test('deals: 区域切换后口径跟着变（US 折扣不同于 CN）', () => {
    const us = store.deals(db(), { region: 'us', minDiscount: 0, size: 50 });
    assert.equal(us.total, 1);
    assert.equal(us.items[0].priceLocal, 1.99);
    assert.equal(us.items[0].currency, 'USD');
    const ua = store.deals(db(), { region: 'ua', minDiscount: 90, size: 50 });
    assert.equal(ua.total, 0, 'UA 折扣只有 80%，≥90% 过滤后为空');
});

test('deals: 关键字与类型过滤走 SQL，不是前端过滤', () => {
    const cn = store.deals(db(), { region: 'cn', q: '传送门', size: 50 });
    assert.equal(cn.total, 1);
    const none = store.deals(db(), { region: 'cn', q: '不存在的名字', size: 50 });
    assert.equal(none.total, 0);
});

test('game: 三态价格（null 不写成 0）+ 最低价区 + 史低', () => {
    const g = store.game(db(), 1);
    assert.equal(g.title, '传送门 2');
    assert.equal(g.prices.length, 3);
    assert.equal(g.cheapest.region, 'ua');
    assert.equal(g.cheapest.priceCny, 2.96);
    assert.ok(g.cheapest.saveCny > 0);
    assert.equal(g.low.cny, 3);
    assert.equal(g.low.region, 'cn');
    assert.equal(g.genres.includes('动作'), true, '英文类型名要翻成中文');

    const g3 = store.game(db(), 3);
    assert.equal(g3.priceCny, null, '汇率缺失时折合价必须是 null');
    assert.equal(g3.cheapest, null, '没有可用折合价时不能编一个最低区');
});

test('rank: 榜单类型各自成立，rating 榜要求足够评测数', () => {
    const p = store.rank(db(), { region: 'cn', type: 'players' });
    assert.equal(p.items[0].appid, 1);
    const rt = store.rank(db(), { region: 'cn', type: 'rating' });
    assert.equal(rt.items[0].appid, 1, '仅 appid1 满足 ≥500 评测');
    const low = store.rank(db(), { region: 'cn', type: 'low' });
    assert.equal(low.items[0].appid, 1, '现价等于观测史低 → 进「史低在售」');
});

test('home: 促销窗口取截止时间众数，空库不炸', () => {
    const h = store.home(db(), { region: 'cn' });
    assert.equal(h.stats.deals, 1);
    assert.ok(h.sale && h.sale.end === 1800000000000);
    assert.equal(h.top.appid, 1);
    // 本轮新增：KPI 聚合 + 折扣分布（10 档）+ hero 特卖轮播
    assert.equal(h.kpi.deals, 1);
    assert.equal(h.kpi.avgDiscount, 93);
    assert.equal(h.kpi.maxDiscount, 93);
    assert.equal(h.kpi.buckets.length, 10);
    assert.equal(h.kpi.buckets[9].n, 1, '93% 落在 90%+ 档');
    assert.equal(h.kpi.crossCheap, 0, 'CN 基准下无跨区 15% 价差');
    assert.equal(h.featured.length, 1, '带 hero 的折扣游戏进轮播');
    assert.equal(h.featured[0].appid, 1);
    assert.equal(h.featured[0].best.region, 'ua');
    assert.equal(h.featured[0].best.isCn, false);
    assert.ok(h.featured[0].best.saveCny > 0);
    assert.equal(h.featured[0].hero, 'https://img/hero1.jpg');
});

test('randomPicks: 只抽当前区打折非免费游戏、同 seed 稳定、翻页不重不漏', () => {
    const randFile = path.join(tmp, 'fx-rand.sqlite');
    fs.copyFileSync(FIXTURE, randFile);
    const w = new DatabaseSync(randFile);
    // 让 appid 2 在 CN 区打折（40%），appid 3 保持原价（discount=0 不应进随机池）
    w.prepare("UPDATE price SET discount_pct=40, price_local=25.2 WHERE appid=2 AND region='cn'").run();
    w.close();

    const d = store.open(randFile);
    const a = store.randomPicks(d, { region: 'cn', mode: 'all', seed: 42, size: 10, offset: 0 });
    const b = store.randomPicks(d, { region: 'cn', mode: 'all', seed: 42, size: 10, offset: 0 });
    assert.deepEqual(a.items.map((x) => x.appid), b.items.map((x) => x.appid), '同一 seed 的牌堆顺序确定');
    assert.equal(a.total, 2, 'CN 区打折非免费只有 appid 1 与 2 两款，原价 appid 3 不进池');
    assert.ok(a.items.every((x) => x.discount > 0 && !x.isFree), '返回项全部是打折非免费游戏');
    assert.equal(a.remaining, 0);
    assert.equal(a.seed, 42);
    // 逐批翻页：同一 seed 下 offset 0/1 取完整个池且互不重复
    const p0 = store.randomPicks(d, { region: 'cn', mode: 'all', seed: 7, size: 1, offset: 0 });
    const p1 = store.randomPicks(d, { region: 'cn', mode: 'all', seed: 7, size: 1, offset: 1 });
    assert.deepEqual([p0.items[0], p1.items[0]].map((x) => x.appid).sort(), [1, 2], '一轮内覆盖全池且不重复');
    assert.equal(p0.remaining, 1);
    assert.equal(p1.remaining, 0);
    // 卡片字段：史低标记 + 最低价区 + 价差
    const one = a.items.find((x) => x.appid === 1);
    assert.equal(one.atLow, true, '现价 3 = 观测史低 3 → 史低');
    assert.equal(one.cheapest.region, 'ua');
    assert.equal(one.cheapest.isBase, false);
    assert.equal(one.cheapest.saveCny, 0.04);
    const two = a.items.find((x) => x.appid === 2);
    assert.equal(two.cheapest.region, 'cn');
    assert.equal(two.cheapest.isBase, true);
    assert.equal(two.cheapest.saveCny, 0);
    assert.ok(Array.isArray(one.tagItems), '附带社区标签（无标签库时为空数组）');
    // 区域切换：US 区只有 appid 1 打折
    const us = store.randomPicks(d, { region: 'us', mode: 'all', seed: 42, size: 10 });
    assert.deepEqual(us.items.map((x) => x.appid), [1]);
    assert.equal(us.items[0].priceLocal, 1.99);
    assert.equal(us.items[0].currency, 'USD');
    assert.equal(us.items[0].cheapest.region, 'ua');
    assert.equal(us.items[0].cheapest.saveCny, 10.39);
    // minDiscount 与参数越界保护
    const md = store.randomPicks(d, { region: 'cn', mode: 'all', minDiscount: 50, seed: 1, size: 10 });
    assert.equal(md.total, 1, 'minDiscount=50 只保留折扣 ≥50% 的游戏');
    const clamped = store.randomPicks(d, { region: 'cn', mode: 'all', seed: -5, size: 9999, offset: -3 });
    assert.equal(clamped.size, 24);
    assert.equal(clamped.offset, 0);
    assert.equal(clamped.seed, 5);
    // 类型词典随响应返回（无标签边车库时 count=0 也给出完整类型名）
    assert.ok(Array.isArray(a.types) && a.types.length >= 20, '响应附带精选类型词典');
    assert.ok(a.types.some((t) => t.name === '动作' && typeof t.count === 'number'));

    store.open(FIXTURE);
});

test('randomPicks: 从收藏抽已下架（mode=fav 回退折扣随机，忽略 ids）', () => {
    const d = store.open(FIXTURE);
    const r = store.randomPicks(d, { region: 'cn', mode: 'fav', seed: 3, size: 24, ids: '3,999,1,2' });
    assert.equal(r.mode, 'all');
    assert.deepEqual(r.items.map((x) => x.appid), [1], '只回退到当前区折扣池（appid 1），不再按收藏 ids 抽取');
    assert.equal(r.total, 1);
    assert.equal(store.randomPicks(d, { region: 'cn', mode: 'nonsense', seed: 1 }).mode, 'all');
});

test('home 三栏: 排行榜三列 top8 + 缺 free/upcoming 表的老库降级为空数组', () => {
    const h = store.home(db(), { region: 'cn' });
    assert.ok(h.ranks && Array.isArray(h.ranks.players) && Array.isArray(h.ranks.discount) && Array.isArray(h.ranks.low),
        '首页应带三列排行榜 (players / discount / low)');
    assert.equal(h.ranks.players.length, 2, '人气榜只要求有在线人数（含无折扣的 appid 2）');
    assert.equal(h.ranks.players[0].appid, 1);
    assert.equal(h.ranks.players[0].atLow, true, '有折扣且现价=观测史低 → atLow');
    assert.equal(h.ranks.players[1].appid, 2);
    assert.equal(h.ranks.players[1].atLow, false, '无折扣不算史低');
    assert.equal(h.ranks.discount.length, 1);
    assert.equal(h.ranks.low.length, 1);
    assert.equal(h.ranks.low[0].appid, 1);
    assert.equal(h.ranks.low[0].atLow, true, '现价=观测史低（无 ITAD 参照）→ atLow');
    assert.equal(h.ranks.players[0].header, 'https://img/1.jpg', '榜单行需要 16:9 缩略图 header');
    assert.deepEqual(h.free, [], '老库没有 free_game 表 → 空数组，不报错');
    assert.deepEqual(h.upcoming, [], '老库没有 upcoming 表 → 空数组，不报错');

    const fd = store.open(FREEFX);
    const fh = store.home(fd, { region: 'cn' });
    assert.equal(fh.free.length, 8, '有读模型表时首页应带满 8 张免费游戏卡');
    assert.equal(fh.upcoming.length, 2, '即将上线只收未发售 + 有封面的');
    assert.equal(store.homeRanks(fd, 'cn').low.length, 1);
    assert.equal(store.upcomingGames(fd, { limit: 1 }).length, 1, 'limit 生效');
    store.open(FIXTURE);
});

test('freeGames: 新上架 2 + 喜加一 3 + 人气补齐 3；缺封面/口碑不足不上首页，标签与链接口径', () => {
    const fd = store.open(FREEFX);
    const list = store.freeGames(fd, { limit: 8 });
    assert.equal(list.length, 8);
    assert.deepEqual(list.map((x) => x.appid), [501, 502, 601, 602, 603, 701, 702, 504]);
    assert.deepEqual(list.map((x) => x.tag), ['新上架', '新上架', '喜加一', '喜加一', '喜加一', '人气免费', '人气免费', '人气免费']);
    assert.ok(!list.some((x) => x.appid === 801), '没封面的 801 评论再多也不上');
    assert.ok(!list.some((x) => x.appid === 503), '评测数 2 < 5 不算新上架');
    const first = list[0];
    assert.equal(first.title, '新游一', '优先中文名');
    assert.equal(first.capsule, 'https://img/501v.jpg');
    assert.deepEqual(first.genres, ['动作', '独立']);
    assert.equal(first.rating, 88);
    assert.equal(first.reviewCount, 30);
    assert.equal(first.inGuide, false);
    assert.equal(first.steamUrl, 'https://store.steampowered.com/app/501/');
    assert.equal(list[1].capsule, 'https://img/502h.jpg', '缺竖版封面回退横版 header');
    assert.deepEqual(list[2].genres, [], '601 没有类型 → 空数组，不编类型');
    assert.equal(list[2].inGuide, true);
    // "Free To Play" 翻成「免费开玩」并从标签里剔除（卡片本身已标「免费」）
    assert.deepEqual(list[5].genres, ['动作']);
    assert.equal(list[5].rating, 85);
    // 上限：limit=4 → 新上架 2 + 喜加一 1 + 人气补 1（每组有配额，不会一组吃满）
    const few = store.freeGames(fd, { limit: 4 });
    assert.deepEqual(few.map((x) => x.appid), [501, 502, 601, 701]);
    assert.deepEqual(few.map((x) => x.tag), ['新上架', '新上架', '喜加一', '人气免费']);
    store.open(FIXTURE);
});

test('upcomingGames: 只收未发售 + 有封面的，按发售日升序；价格三态不编造', () => {
    const fd = store.open(FREEFX);
    const list = store.upcomingGames(fd, { limit: 8 });
    assert.deepEqual(list.map((x) => x.appid), [901, 902]);
    const a = list[0];
    assert.equal(a.title, '马上A');
    assert.equal(a.capsule, 'https://img/901v.jpg', '优先竖版 library_capsule');
    assert.equal(a.priceText, '暂无价格', '没价格信息就写暂无价格，不写 ¥0');
    assert.equal(a.priceCny, null);
    assert.equal(a.isFree, false);
    assert.equal(a.wish, true);
    assert.deepEqual(a.genres, ['动作', '独立']);
    assert.match(a.releaseDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(a.steamUrl, 'https://store.steampowered.com/app/901/');
    const b = list[1];
    assert.equal(b.isFree, true);
    assert.equal(b.priceText, '免费开玩');
    assert.deepEqual(b.genres, ['休闲']);
    assert.equal(b.capsule, 'https://img/902h.jpg', '缺竖版封面回退横版 capsule');
    assert.ok(!list.some((x) => x.appid === 903), '已过发售日的不算「即将上线」');
    assert.ok(!list.some((x) => x.appid === 904), '没封面的不展示');
    store.open(FIXTURE);
});

test('rank/low: 史低对照 ITAD 国区史低 —— 高于外部史低的不算史低，容差 max(0.5, 1%)', () => {
    const hubFile = path.join(tmp, 'fx-hub-itad.sqlite');
    fs.copyFileSync(FIXHUB, hubFile);
    const hdb = new DatabaseSync(hubFile);
    hdb.exec(`CREATE TABLE historical_low (appid INTEGER, source TEXT, price REAL, currency TEXT, region TEXT,
        date_text TEXT, discount_pct REAL, updated_at INTEGER, region_code TEXT, low_date INTEGER, window TEXT,
        shop_id INTEGER, source_url TEXT)`);
    const ins = hdb.prepare('INSERT INTO historical_low (appid, source, price, currency, region_code, window) VALUES (?,?,?,?,?,?)');
    ins.run(1, 'itad:all', 2.0, 'CNY', 'cn', 'all');     // 唯一的有效参照：国区全时段 ¥2.0
    ins.run(1, 'itad:m3', 99, 'CNY', 'cn', 'm3');        // 3 个月窗口不算
    ins.run(1, 'itad:all', 0.1, 'USD', 'cn', 'all');     // 非人民币不算
    ins.run(1, 'store-browse', 0.01, 'CNY', 'cn', 'all'); // 站内观测记录不算「外部史低」
    hdb.close();
    store.openHub(hubFile);
    try {
        // appid 1 现价 ¥3.0 vs ITAD 国区史低 ¥2.0 → 3.0 > 2.0 + max(0.5, 0.02) → 不算史低
        const low = store.rank(db(), { region: 'cn', type: 'low' });
        assert.equal(low.items.length, 0, '高于 ITAD 史低的必须从「史低在售」剔除');
        const disc = store.rank(db(), { region: 'cn', type: 'discount' });
        assert.equal(disc.items[0].atLow, false);
        assert.equal(disc.items[0].discount, 93, '折扣字段不受影响');

        // ITAD 价格常取整：史低 ¥2.6 → 容差 max(0.5, 0.026)=0.5 → 3.0 ≤ 3.1 → 算史低
        const hdb2 = new DatabaseSync(hubFile);
        hdb2.prepare("UPDATE historical_low SET price = 2.6 WHERE appid = 1 AND window = 'all' AND currency = 'CNY' AND source = 'itad:all'").run();
        hdb2.close();
        const low2 = store.rank(db(), { region: 'cn', type: 'low' });
        assert.equal(low2.items.length, 1, '容差内算史低');
        assert.equal(low2.items[0].appid, 1);
        assert.equal(low2.items[0].atLow, true);
        // 其它区域不吃国区 ITAD 参照（只按本区观测史低）
        const us = store.rank(db(), { region: 'us', type: 'low' });
        assert.equal(us.items[0].appid, 1);
        assert.equal(us.items[0].atLow, true);
    } finally {
        store.openHub(FIXHUB);
    }
    const ok = store.rank(db(), { region: 'cn', type: 'low' });
    assert.equal(ok.items[0].appid, 1, '夹具 hub 没有 historical_low 表 → 降级回本站观测史低');
    assert.equal(ok.items[0].atLow, true);
});

test('locked: 外区有价视图（国区无价 → price 有行 game 无行）', () => {
    store.openHub(FIXHUB);
    const l = store.locked(db(), { priced: '1', sort: 'price' });
    assert.equal(l.total, 1);
    const it = l.items[0];
    assert.equal(it.appid, 900);
    assert.equal(it.title, '国区未售大作');
    assert.equal(it.category, 'other');
    assert.equal(it.hasPrice, true);
    assert.equal(it.minRegion, 'ua');
    assert.equal(it.minCny, 20);
    assert.equal(it.maxDiscount, 50);
    assert.equal(it.deals.length, 2);
    assert.equal(it.deals[0].region, 'ua', '外区价格按折合人民币升序');
    assert.equal(it.locked, true);
});

test('locked: 完整名单合并 + 分类 / 搜索 / 类型过滤', () => {
    store.openHub(FIXHUB);
    const all = store.locked(db(), { sort: 'price' });
    assert.equal(all.total, 3, 'region_blocked ∪ 外区有价 appid');
    assert.equal(all.items[0].appid, 900, '有价的排前面（price 升序）');
    assert.equal(all.items[1].hasPrice, false);
    assert.equal(all.stats.blockedTotal, 3);
    assert.equal(all.stats.withPrice, 1);

    const banned = store.locked(db(), { category: 'banned' });
    assert.equal(banned.total, 1);
    assert.equal(banned.items[0].appid, 901);
    assert.equal(banned.items[0].title, '锁区一号');
    assert.equal(banned.items[0].categoryLabel, '禁止销售');

    const byGenre = store.locked(db(), { genre: '动作' });
    assert.equal(byGenre.total, 2, '900 Action/RPG + 901 Action');

    const byQ = store.locked(db(), { q: '锁区一号' });
    assert.equal(byQ.total, 1);
    assert.equal(byQ.items[0].appid, 901);

    const sortedRating = store.locked(db(), { sort: 'rating' });
    assert.equal(sortedRating.items[0].appid, 901, '92.5 > 91.2');

    const paged = store.locked(db(), { sort: 'name', size: 1, page: 2 });
    assert.equal(paged.total, 3);
    assert.equal(paged.items.length, 1);
});

test('game: 锁区 appid 用 hub 元数据兜底（国区未售 + 外区价格）', () => {
    store.openHub(FIXHUB);
    const g = store.game(db(), 900);
    assert.ok(g, '读模型 game 表没有 900，但外区有价 → 仍应能打开详情');
    assert.equal(g.locked, true);
    assert.equal(g.lockedCategory, 'other');
    assert.equal(g.title, '国区未售大作');
    assert.equal(g.prices.length, 2);
    assert.equal(g.cheapest.region, 'ua');
    assert.equal(g.cheapest.priceCny, 20);
    assert.equal(g.genres.includes('动作'), true);

    const g2 = store.game(db(), 902);
    assert.equal(g2.locked, true, '仅锁区名单里出现的 appid 也能出详情（无价格行）');
    assert.equal(g2.title, 'Disabled Two');
    assert.equal(g2.prices.length, 0);

    assert.equal(store.game(db(), 12345678), null, '三处都查不到 → null');
});

test('regionLowlights: 比本区便宜 15% 以上的才进', () => {
    // 以 US（$1.99 ≈ ¥13.35）为基准，最低区 UA（¥2.96）便宜得多
    const r = store.regionLowlights(db(), { base: 'us' });
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].appid, 1);
    assert.equal(r.items[0].best.region, 'ua');
    assert.ok(r.items[0].best.saveCny > 0);
    // 用 cn 基准：appid 900 只有外区行不在 game 表 / 9907 口径不参与，appid 1 只差 1.3% → 不入榜
    assert.equal(store.regionLowlights(db(), { base: 'cn' }).items.length, 0);
});

test('ensureIndexes: 幂等建覆盖索引，跨区聚合走索引后口径不变', () => {
    const d = db();
    assert.equal(store.ensureIndexes(d), true);
    assert.equal(store.ensureIndexes(d), true, '重复调用必须幂等');
    const idx = d.prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND name='ix_price_disc_min'").get();
    assert.ok(idx, '部分覆盖索引应已创建');
    assert.match(idx.sql, /WHERE/i, '必须是部分索引（只覆盖打折非免费行）');
    const idx2 = d.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='ix_price_appid_cny_region'").get();
    assert.ok(idx2, '回查最低价区的全量覆盖索引应已创建');
    // locked()：基座索引记忆化后，换筛选/排序/分页不重新打 hub，结果口径不变
    store.openHub(FIXHUB);
    const lkA = store.locked(d, { priced: '1', sort: 'discount', page: '1', size: '36' });
    const lkB = store.locked(d, { category: 'banned', sort: 'reviews', page: '1', size: '24' });
    assert.equal(lkA.total, 1);
    assert.equal(lkA.items[0].appid, 900);
    assert.equal(lkB.total, 1);
    assert.equal(lkB.items[0].appid, 901);
    assert.equal(lkB.items[0].categoryLabel, '禁止销售');
    store.closeHub();
    // 索引在场后换一个未记忆化过的 (base, limit) 组合 → 真正执行带 INDEXED BY 的 SQL，结果口径不变
    const r = store.regionLowlights(d, { base: 'us', limit: 2 });
    assert.equal(r.items[0].appid, 1);
    assert.equal(r.items[0].best.region, 'ua');
    // 首页跨区 KPI（同样走 MIN(price_cny) 子查询）
    store.close();
    const h = store.home(db(), { region: 'cn' });
    assert.equal(h.kpi.crossCheap, 0, '夹具里 cn 无跨区更便宜条目');
});

test('ready(): 缺表的库不能算就绪', () => {
    const empty = path.join(tmp, 'empty.sqlite');
    const d = new DatabaseSync(empty);
    d.exec('CREATE TABLE game (appid INTEGER PRIMARY KEY)');
    d.close();
    const od = new DatabaseSync(empty);
    assert.equal(store.ready(od), false);
    od.close();
});

// ---------------------------------------------------------------------------
// ②③ HTTP 层
// ---------------------------------------------------------------------------
/** 资讯/汇总帖夹具：在基础夹具上多放几款打折游戏（覆盖 5 个主题口径），不动基础夹具的计数断言 */
function makeNewsFixture(dir) {
    const file = path.join(dir, 'fx-news.sqlite');
    fs.copyFileSync(FIXTURE, file);
    const d = new DatabaseSync(file);
    const insGame = d.prepare(`INSERT INTO game (appid,name,name_cn,header,genres,rating,review_count,review_pct,
        review_label,players,peak,lowest_cny,lowest_region,updated_at,hero) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const insPrice = d.prepare(`INSERT INTO price VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    const add = (appid, name, cn, header, genres, rating, reviews, players, price, orig, disc, lowest) => {
        insGame.run(appid, name, cn, header, genres, rating, reviews, rating, '特别好评', players, null, lowest, 'cn', 1, `https://img/hero${appid}.jpg`);
        insPrice.run(appid, 'cn', 'CNY', price, orig, price, orig, disc, 0, 1800000000000, 'store-browse', 1);
    };
    add(11, 'Cheap Gem A', '白菜神作A', 'https://img/11.jpg', '["Indie","Casual"]', 95, 5000, 2000, 5.0, 25.0, 80, 4.0);
    add(12, 'Deep Deal B', '骨折大作B', 'https://img/12.jpg', '["Action"]', 92, 3000, 1200, 8.0, 160.0, 95, 8.0);
    add(13, 'Deep Deal C', '骨折大作C', 'https://img/13.jpg', '["Indie"]', 88, 800, 600, 6.0, 120.0, 95, 5.0);
    add(14, 'Mid Price D', '口碑佳作D', 'https://img/14.jpg', '["Indie","RPG"]', 96, 6000, 5000, 30.0, 100.0, 70, 20.0);
    add(15, 'Hot Deal E', '热卖大作E', 'https://img/15.jpg', '["Action"]', 90, 9000, 12000, 50.0, 100.0, 50, 40.0);
    add(16, 'Cheap Gem F', '白菜神作F', 'https://img/16.jpg', '["Action"]', 85, 1500, 3000, 7.5, 30.0, 75, 6.0);
    d.close();
    return file;
}
const NEWSFX = makeNewsFixture(tmp);

test('news: 帖子存储 —— 定时帖不到点不可见，slug 唯一（每篇链接不同）', () => {
    const d = new DatabaseSync(NEWSFX);
    news.ensureNewsSchema(d);
    news.ensureNewsSchema(d); // 幂等
    assert.deepEqual(news.postStats(d), { published: 0, scheduled: 0 });

    const now = Date.now();
    const games = [{ appid: 1, title: '传送门 2', header: 'https://img/1.jpg', priceCny: 3, originalCny: 42, discount: 93, isLowest: true, rating: 98, reviewCount: 50000, steamUrl: 'https://store.steampowered.com/app/1/' }];
    const slug1 = news.uniqueSlug(d, 'winter-2026-under-10', news.createRng(1));
    assert.equal(slug1, 'winter-2026-under-10');
    const p1 = news.insertPost(d, { slug: slug1, title: '已发布帖子', subtitle: '副标题', intro: '第一段\n\n第二段', games, publishAt: now - 1000, now });
    assert.equal(p1.slug, slug1);
    assert.equal(p1.url, 'news/winter-2026-under-10');
    assert.equal(p1.games.length, 1);

    // 同 base 再要一个 slug：必须不同（每篇链接地址不同）
    const slug2 = news.uniqueSlug(d, 'winter-2026-under-10', news.createRng(2));
    assert.notEqual(slug2, slug1);
    assert.match(slug2, /^winter-2026-under-10-[a-z0-9]{3}$/);
    const scheduledAt = now + 3600 * 1000;
    news.insertPost(d, { slug: slug2, title: '定时帖子', intro: '到点才出现', games, publishAt: scheduledAt, now });

    // 发布前：列表只有 1 篇、定时帖 getPost 为 null（不提前泄露）
    assert.equal(news.getPost(d, slug2, { now }), null);
    const list = news.listPosts(d, { now, page: 1, size: 10 });
    assert.equal(list.total, 1);
    assert.equal(list.items[0].slug, slug1);
    assert.equal(list.items[0].excerpt, '第一段 第二段');
    assert.equal(list.items[0].games, undefined, '列表不带游戏快照');
    // 到了定时时间：自动可见
    const after = news.getPost(d, slug2, { now: scheduledAt + 1 });
    assert.ok(after, '到点后定时帖应可见');
    assert.equal(news.listPosts(d, { now: scheduledAt + 1 }).total, 2);
    assert.deepEqual(news.postStats(d, now), { published: 1, scheduled: 1 });
    // 重复 slug 直接违反 UNIQUE 约束
    assert.throws(() => news.insertPost(d, { slug: slug1, title: '重复', games, publishAt: now, now }));
    d.close();
});

test('news: 随机发布时间落在窗口内且避开已有帖子', () => {
    const d = new DatabaseSync(NEWSFX);
    const now = Date.now();
    const rng = news.createRng(12345);
    const t1 = news.pickPublishAt(d, { now, minDelayMin: 30, maxDelayMin: 600, gapMin: 30, rng });
    assert.ok(t1 >= now + 30 * 60000 && t1 <= now + 600 * 60000 + 1000, '应落在 [now+min, now+max] 窗口');
    news.insertPost(d, { slug: 'occupied-' + now, title: '占位', games: [], publishAt: t1, now });
    for (let i = 0; i < 30; i++) {
        const t = news.pickPublishAt(d, { now, minDelayMin: 30, maxDelayMin: 600, gapMin: 30, rng });
        assert.ok(Math.abs(t - t1) >= 30 * 60000, '新时间不能与已占用时间相差 < gapMin');
    }
    d.close();
});

test('digest: 5 个主题都能选品（≥3 条）+ 卡片链接指向 Steam 商店 + 口径可复核', () => {
    const d = new DatabaseSync(NEWSFX);
    news.ensureNewsSchema(d);
    const ev = digest.eventContext(d);
    assert.ok(ev && ev.short, '应能识别促销语境');
    for (const key of digest.THEME_KEYS) {
        const g = digest.buildDigest(d, { theme: key, rng: news.createRng(7) });
        assert.ok(g.games.length >= 3, `${key} 选品应 ≥3 条（实际 ${g.games.length}）`);
        assert.ok(g.title && g.subtitle && g.intro, `${key} 应有标题/副标题/导语`);
        assert.equal(g.gameCount, g.games.length);
        assert.ok(g.slugBase.includes(key.replace('_', '-')) || key === 'top_rated' || key === 'under10', 'slugBase 应含主题标识');
        for (const c of g.games) {
            assert.match(c.steamUrl, /^https:\/\/store\.steampowered\.com\/app\/\d+\/$/, '卡片链接必须是 Steam 商店');
            assert.equal(typeof c.priceCny, 'number');
            assert.equal(typeof c.header, 'string');
            assert.equal(c.isLowest, c.priceCny <= c.lowestCny + 0.011, '史低标记口径一致');
        }
        if (key === 'under10') assert.ok(g.games.every((c) => c.priceCny <= 10 && c.rating >= 80 && c.reviewCount >= 300));
        if (key === 'deepest') assert.ok(g.games.every((c) => c.discount >= 88 && c.reviewCount >= 150));
        if (key === 'top_rated') assert.ok(g.games.every((c) => c.rating >= 90 && c.reviewCount >= 1500 && c.discount >= 30));
        if (key === 'indie') assert.ok(g.games.every((c) => c.genres.includes('独立') || c.discount >= 50));
    }
    assert.throws(() => digest.buildDigest(d, { theme: 'nope' }), /unknown theme/);
    d.close();
});

test('digest: 周更 —— 3 篇主题不重复、slug 互不相同、随机发布时间错开且到点前不可见', () => {
    const d = new DatabaseSync(NEWSFX);
    news.ensureNewsSchema(d);
    const before = news.postStats(d).scheduled;
    const now = Date.now();
    const res = digest.runWeekly(d, { now, count: 3, rng: news.createRng(2026), weekNo: 51 });
    const ok = res.items.filter((x) => !x.error);
    assert.equal(ok.length, 3, '应生成 3 篇：' + JSON.stringify(res.items));
    const themes = new Set(ok.map((x) => x.theme));
    assert.equal(themes.size, 3, '3 篇主题互不重复');
    const slugs = new Set(ok.map((x) => x.slug));
    assert.equal(slugs.size, 3, '每篇 slug / 链接都不同');
    const times = ok.map((x) => x.publishAt).sort((a, b) => a - b);
    assert.ok(times[0] >= now + 29 * 60000, '第一篇至少在 30 分钟后发，避免一生成就刷屏');
    assert.ok(times[2] <= now + 6 * 24 * 3600000 + 1000, '最后一篇应落在 6 天窗口内');
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 45 * 60000, '发布时间彼此错开 ≥45 分钟');
    assert.equal(news.postStats(d).scheduled, before + 3, '3 篇都应处于待发布状态');
    for (const s of slugs) assert.equal(news.getPost(d, s, { now }), null, '定时帖在发布前不可见');
    // 模拟「到点」：把时间快进到最后一篇之后，3 篇全部可见且可分享
    const future = times[2] + 1000;
    for (const s of slugs) {
        const p = news.getPost(d, s, { now: future });
        assert.ok(p, `${s} 到点后应可见`);
        assert.ok(p.games.length >= 3 && p.games[0].steamUrl.startsWith('https://store.steampowered.com/app/'));
    }
    // dryRun 不写库
    const cnt = news.postStats(d).scheduled;
    const dry = digest.runWeekly(d, { now, count: 2, rng: news.createRng(7), weekNo: 52, dryRun: true });
    assert.equal(dry.items.filter((x) => !x.error).length, 2);
    assert.equal(news.postStats(d).scheduled, cnt, 'dryRun 不应写入帖子');
    d.close();
});

test('digest CLI: make-digest 写入 / weekly-digest 同周幂等', () => {
    const dbf = path.join(tmp, 'fx-cli.sqlite');
    fs.copyFileSync(NEWSFX, dbf);
    // 共享 fixture 可能已被前序用例写入帖子，CLI 用例从干净 post 表开始
    { const c = new DatabaseSync(dbf); c.exec('DELETE FROM post'); c.close(); }
    const env = { ...process.env, NODE_NO_WARNINGS: '1' };
    const run = (script, args) => JSON.parse(execFileSync(process.execPath,
        [path.join(ROOT, 'scripts', script), ...args], { env, encoding: 'utf8' }));

    // make-digest：立即发布
    const one = run('make-digest.mjs', ['--db=' + dbf, '--theme=under10', '--slug=cli-under-10', '--publish=now', '--seed=5']);
    assert.equal(one.ok, true);
    assert.equal(one.slug, 'cli-under-10');
    assert.equal(one.scheduled, false);
    assert.match(one.url, /^\/steamlive\/news\/cli-under-10$/);
    // 同 slug 再写要被拒绝（退出码非 0）
    let rejected = false;
    try { run('make-digest.mjs', ['--db=' + dbf, '--theme=deepest', '--slug=cli-under-10', '--publish=now']); } catch (e) { rejected = e.status !== 0; }
    assert.ok(rejected, '重复 slug 必须被拒绝，保证每篇链接不同');
    // make-digest：随机定时
    const two = run('make-digest.mjs', ['--db=' + dbf, '--theme=hot', '--publish=random:60,180', '--seed=9']);
    assert.equal(two.scheduled, true);
    assert.ok(two.publishAt > Date.now());

    // weekly-digest：首次生成 3 篇；同一周再跑直接 skipped（幂等）；--force 跳过周幂等但仍受内容唯一性约束（重复自动跳过）
    const w1 = run('weekly-digest.mjs', ['--db=' + dbf, '--count=3']);
    // （前面 make-digest 已写入 under10 / hot，周更遇到同主题时按内容唯一性跳过，只新增不重复的主题）
    const w1Items = w1.items.filter((x) => !x.skipped);
    assert.equal(w1Items.length + w1.skippedDuplicates, 3);
    assert.ok(w1.generated >= 1, '周更应至少新增 1 篇不重复内容');
    assert.equal(new Set(w1Items.map((x) => x.slug)).size, w1Items.length);
    const w2 = run('weekly-digest.mjs', ['--db=' + dbf]);
    assert.equal(w2.skipped, true);
    const w3 = run('weekly-digest.mjs', ['--db=' + dbf, '--count=2', '--force']);
    assert.equal(w3.generated, 0, '相同数据 --force 重跑不能重复生成同标题/同内容帖子');
    assert.equal(w3.skippedDuplicates, 2);
    assert.equal(w3.ok, true, '全部重复跳过属于正常幂等结果');
    // make-digest 同主题同内容再次写入也必须被去重拦截
    const theme0 = w1Items[0].theme;
    const dup = run('make-digest.mjs', ['--db=' + dbf, '--theme=' + theme0, '--publish=now']);
    assert.equal(dup.ok, false);
    assert.equal(dup.duplicate, true);
    assert.ok(dup.duplicateOf, '应指出重复的既有帖子 slug');
    const allSlugs = [...w1Items, ...w3.items].filter((x) => x.slug).map((x) => x.slug);
    assert.equal(new Set(allSlugs).size, allSlugs.length, '强制定时任务也不能产生重复链接');
});

function startServer(args, envExtra = {}) {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs'), ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            ...process.env,
            STEAMLIVE_NO_DOTENV: '1',
            STEAMLIVE_NO_TAG_SYNC: '1',
            STEAMLIVE_API_TOKEN: '',
            STEAMLIVE_API_SECRET: '',
            STEAMLIVE_RATE_LIMIT_RPM: '0',
            ...envExtra,
        },
    });
    const ready = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('server start timeout')), 15000);
        child.stdout.on('data', (b) => {
            if (String(b).includes('listening')) { clearTimeout(timer); resolve(); }
        });
        child.on('exit', (c) => reject(new Error('server exited ' + c)));
    });
    return { child, ready };
}

/** 杀掉子进程并等它真的退出（Windows 上 kill 是异步的 —— 不等退出就 rmSync 夹具会 EBUSY） */
function killAndWait(child) {
    return new Promise((resolve) => {
        if (child.exitCode !== null || child.killed) { resolve(); return; }
        const t = setTimeout(resolve, 3000);
        child.once('exit', () => { clearTimeout(t); resolve(); });
        try { child.kill(); } catch (e) { clearTimeout(t); resolve(); }
    });
}

test('HTTP: 前缀保留 / 探针 / API / 详情页标题注入 / 缺数据 503', async () => {
    const port = 19091;
    const { child, ready } = startServer([`--port=${port}`, '--host=127.0.0.1', '--base=/steamlive', `--db=${FIXTURE}`, `--hub=${FIXHUB}`]);
    try {
        await ready;
        const base = `http://127.0.0.1:${port}/steamlive`;

        const health = await (await fetch(base + '/health')).json();
        assert.equal(health.ok, true);
        assert.equal(health.ready, true);
        assert.equal(health.counts.locked, 3, '探针顺带报告锁区名单条数');

        const home = await (await fetch(base + '/api/home?region=cn')).json();
        assert.equal(home.stats.deals, 1);
        assert.equal(home.kpi.maxDiscount, 93);
        assert.equal(home.featured.length, 1);
        // 首页三栏：排行榜（3 列）/ 免费游戏 / 即将上线（夹具无 free/upcoming 表 → 空数组）
        assert.equal(home.ranks.players.length, 2);
        assert.equal(home.ranks.discount.length, 1);
        assert.equal(home.ranks.low.length, 1);
        assert.deepEqual(home.free, []);
        assert.deepEqual(home.upcoming, []);

        const lockedApi = await (await fetch(base + '/api/locked?priced=1&sort=price')).json();
        assert.equal(lockedApi.total, 1);
        assert.equal(lockedApi.items[0].appid, 900);
        assert.equal(lockedApi.items[0].minRegion, 'ua');

        const lockedPage = await (await fetch(base + '/locked')).text();
        assert.match(lockedPage, /data-page="locked"/);
        assert.match(lockedPage, /锁区游戏 · 国区未售与外区价格/);

        const lockedDetail = await (await fetch(base + '/game/900')).text();
        assert.match(lockedDetail, /name="sl-appid" content="900"/);

        const page = await (await fetch(base + '/game/1')).text();
        assert.match(page, /<base href="\/steamlive\/">/);
        assert.match(page, /传送门 2 · 全区价格与折扣/, '详情页标题应含游戏名');
        assert.match(page, /name="sl-appid" content="1"/);

        const dealsPage = await (await fetch(base + '/deals')).text();
        assert.match(dealsPage, /data-page="deals"/);

        const missing = await fetch(base + '/api/nope');
        assert.equal(missing.status, 404);

        const asset = await fetch(base + '/assets/app.css');
        assert.equal(asset.status, 200);
        assert.match(asset.headers.get('content-type'), /text\/css/);

        // 不带前缀的路径应被兜底到同一路由（防御 IIS 配置漂移）
        const noPrefix = await fetch(`http://127.0.0.1:${port}/health`);
        assert.equal(noPrefix.status, 200);
    } finally {
        await killAndWait(child);
    }
});

test('HTTP: 库不存在时 503 + not_ready（绝不返回假数据）', async () => {
    const port = 19092;
    const { child, ready } = startServer([`--port=${port}`, '--host=127.0.0.1', '--base=/steamlive',
        `--db=${path.join(tmp, 'does-not-exist.sqlite')}`, `--hub=${path.join(tmp, 'no-hub.sqlite')}`]);
    try {
        await ready;
        const res = await fetch(`http://127.0.0.1:${port}/steamlive/api/home`);
        assert.equal(res.status, 503);
        const j = await res.json();
        assert.ok(['db_unavailable', 'not_ready'].includes(j.error), '必须是明确的不可用状态，不能编数据');
        // 顺带确认：缺库时探针如实报 ready=false
        const h = await (await fetch(`http://127.0.0.1:${port}/steamlive/health`)).json();
        assert.equal(h.ready, false);

        // 缺 hub 库时锁区接口也要能跑（降级），不能 500
        const lr = await fetch(`http://127.0.0.1:${port}/steamlive/api/locked`);
        assert.ok([200, 503].includes(lr.status), '缺库时要么降级 200 要么明确 503');
    } finally {
        await killAndWait(child);
    }
});

test('HTTP: 缓存 stale-while-revalidate / Cache-Control 语义 / 模板静态骨架屏', async () => {
    const port = 19093;
    const { child, ready } = startServer([`--port=${port}`, '--host=127.0.0.1', '--base=/steamlive',
        `--db=${FIXTURE}`, `--hub=${FIXHUB}`, '--cacheTtl=1', '--noWarm=1']);
    try {
        await ready;
        const base = `http://127.0.0.1:${port}/steamlive`;

        const r1 = await fetch(base + '/api/home?region=cn');
        assert.equal(r1.status, 200);
        const cc = r1.headers.get('cache-control');
        assert.match(cc, /public, max-age=60/, '200 的 API 允许浏览器缓存 60s');
        assert.match(cc, /stale-while-revalidate=\d+/, '允许浏览器在过期后先用旧值再后台校验');
        const h1 = await (await fetch(base + '/health')).json();
        assert.equal(h1.cache.misses, 1);
        assert.equal(h1.cache.warmDone, true);
        assert.equal(h1.cache.ttlSec, 1);

        // TTL 内：直接命中内存缓存
        await fetch(base + '/api/home?region=cn');
        const h2 = await (await fetch(base + '/health')).json();
        assert.equal(h2.cache.hits, 1);
        assert.equal(h2.cache.misses, 1);

        // 过期后：请求不等待重算，拿旧值立即返回；后台 setImmediate 单飞刷新
        await new Promise((r) => setTimeout(r, 1150));
        const t0 = Date.now();
        const r2 = await fetch(base + '/api/home?region=cn');
        const elapsed = Date.now() - t0;
        assert.equal(r2.status, 200);
        const j2 = await r2.json();
        assert.equal(j2.stats.deals, 1, '过期的旧值依然可用');
        assert.ok(elapsed < 800, `stale 命中应立刻返回（实测 ${elapsed}ms）`);
        await new Promise((r) => setTimeout(r, 400));
        const h3 = await (await fetch(base + '/health')).json();
        assert.ok(h3.cache.stale >= 1, '应记录到 stale 命中');
        assert.ok(h3.cache.refreshes >= 1, '后台应完成一次刷新');
        // 刷新后同一 key 再次命中新值（不再算 miss）
        await fetch(base + '/api/home?region=cn');
        const h4 = await (await fetch(base + '/health')).json();
        assert.equal(h4.cache.misses, 1, '刷新不应产生新的 miss 计数');

        // 非 200 一律 no-store（错误不能被缓存住）
        const nf = await fetch(base + '/api/nope');
        assert.equal(nf.status, 404);
        assert.equal(nf.headers.get('cache-control'), 'no-store');

        // 随机推荐：页面 + API（只抽折扣、types 词典随响应返回、收藏模式已下架）
        const rndPage = await fetch(base + '/random');
        assert.equal(rndPage.status, 200);
        const rndHtml = await rndPage.text();
        assert.match(rndHtml, /data-page="random"/);
        assert.match(rndHtml, /cols-4 rnd-grid/);
        assert.match(rndHtml, /assets\/app\.js\?v=18/);
        const rnd1 = await (await fetch(base + '/api/random?region=cn&seed=42&size=2')).json();
        assert.equal(rnd1.total, 1, '夹具库 CN 区只有 appid 1 在打折');
        assert.equal(rnd1.items.length, 1);
        assert.equal(rnd1.remaining, 0);
        assert.ok(rnd1.items[0].discount > 0);
        assert.ok(Array.isArray(rnd1.types) && rnd1.types.some((t) => t.name === '角色扮演'));
        const rndTypeEmpty = await (await fetch(base + '/api/random?mode=type&seed=42')).json();
        assert.equal(rndTypeEmpty.mode, 'type');
        assert.equal(rndTypeEmpty.total, 0, '类型模式未选类型时返回空结果而非全站');
        assert.ok(Array.isArray(rndTypeEmpty.types) && rndTypeEmpty.types.length > 0);
        const rndFav = await (await fetch(base + '/api/random?mode=fav&ids=1,2&seed=3')).json();
        assert.equal(rndFav.mode, 'all');
        assert.equal(rndFav.total, 1);
        // 地区/总数参数越界不报错
        const rndWide = await (await fetch(base + '/api/random?region=cn&size=999999&offset=-10&seed=abc')).json();
        assert.equal(rndWide.size, 24);
        assert.equal(rndWide.offset, 0);
        assert.equal(rndWide.seed, 1);

        // 模板带静态骨架屏（首帧不等 JS 就有布局），静态资源版本号对齐
        const dealsHtml = await (await fetch(base + '/deals')).text();
        assert.match(dealsHtml, /class="sk-card"/, 'deals 模板应内嵌卡片骨架屏');
        assert.match(dealsHtml, /assets\/app\.js\?v=18/);
        assert.match(dealsHtml, /assets\/app\.css\?v=18/);
        const homeHtml = await (await fetch(base + '/')).text();
        assert.match(homeHtml, /sk-hero/);
        assert.match(homeHtml, /sk-ranks/, '首页骨架屏应含排行榜三列占位');
        assert.match(homeHtml, /sk-posters/, '首页骨架屏应含海报卡占位');
        assert.match(homeHtml, /assets\/app\.js\?v=18/, '静态资源版本号应与 app.js 的地区国旗 / 汇率页改动对齐');
        assert.doesNotMatch(homeHtml, /class="loading">加载中/, '首帧不再显示「加载中…」文案');

        // 汇率换算页（/fx）：模板 + 共享库静态资源 + 折算快照接口
        const fxPage = await fetch(base + '/fx');
        assert.equal(fxPage.status, 200);
        const fxHtml = await fxPage.text();
        assert.match(fxHtml, /data-page="fx"/);
        assert.match(fxHtml, /id="fxConvCard"/, '换算器卡片');
        assert.match(fxHtml, /id="fxQuoteCard"/, '报价评估卡片');
        assert.match(fxHtml, /id="fxSnapCard"/, '本站折算快照卡片');
        assert.match(fxHtml, /assets\/fx-core\.lib\.js\?v=8/);
        assert.match(fxHtml, /assets\/topup-quote\.lib\.js\?v=8/);
        assert.match(fxHtml, /assets\/fx\.js\?v=8/);
        assert.match(fxHtml, /assets\/fx\.css\?v=8/);
        const fxLib = await fetch(base + '/assets/fx-core.lib.js');
        assert.equal(fxLib.status, 200);
        assert.match(fxLib.headers.get('content-type') || '', /javascript/);
        assert.match(await fxLib.text(), /FxCore/);
        const fxApi = await (await fetch(base + '/api/fx')).json();
        assert.deepEqual(fxApi.items.map((x) => x.ccy).sort(), ['CNY', 'HKD', 'USD']);
        const usd = fxApi.items.find((x) => x.ccy === 'USD');
        assert.equal(usd.cnyPerUnit, 6.71);
        assert.equal(fxApi.updatedAt, 1000);
        // 地区选择器：自定义下拉（带 SVG 国旗）+ 地区低价栏头汇率入口
        const appJs = await (await fetch(base + '/assets/app.js')).text();
        assert.match(appJs, /REGION_FLAG_KEY/, '地区 → 国旗 SVG 映射');
        assert.match(appJs, /sl-region-menu/, '地区选择下拉菜单挂到 body');
        assert.match(appJs, /class="region-btn"/, '地区选择按钮（带国旗）');
        assert.doesNotMatch(appJs, /class="region-select"/, '原生 select 已替换为自定义下拉');
        assert.match(appJs, /more fx-entry/, '地区低价 / 地区总览 栏头应有汇率换算入口');
        assert.match(appJs, /const SKINS = \[/, '站点主题列表（Steam 经典 / 赛博朋克 / 极光夜航）');
        assert.match(appJs, /id="sl-skin"/, '顶栏调色板按钮');
        assert.match(appJs, /sl-cyber-css/, '赛博朋克样式表按需启用');
        assert.match(homeHtml, /assets\/theme\.css\?v=14" id="sl-cyber-css" media="not all"/, '默认不启用赛博朋克覆盖层');
        assert.match(homeHtml, /assets\/theme-picker\.css\?v=14/, '主题选择器样式');
        assert.match(homeHtml, /data-skin/, '首帧脚本提前套用站点主题');
        assert.match(appJs, /BASE \+ '\/fx'/, '入口指向 /fx');
        const regionHtml = await (await fetch(base + '/region')).text();
        assert.match(regionHtml, /assets\/app\.js\?v=18/);
        assert.match(regionHtml, /assets\/app\.css\?v=18/);
    } finally {
        await killAndWait(child);
    }
});

test('HTTP: 启动预热 —— 首屏 API 提前进缓存，请求直接命中', async () => {
    const port = 19094;
    const { child, ready } = startServer([`--port=${port}`, '--host=127.0.0.1', '--base=/steamlive',
        `--db=${FIXTURE}`, `--hub=${FIXHUB}`]);
    try {
        await ready;
        let h = null;
        for (let i = 0; i < 40; i++) {
            h = await (await fetch(`http://127.0.0.1:${port}/steamlive/health`)).json();
            if (h.cache && h.cache.warmDone) break;
            await new Promise((r) => setTimeout(r, 50));
        }
        assert.equal(h.cache.warmDone, true, '预热应在启动后完成');
        assert.ok(h.cache.entries >= 8, `预热应把首屏 API 放进缓存（当前 ${h.cache.entries} 条）`);
        // 预热完成后首屏接口直接命中：不再增加 miss
        const before = (await (await fetch(`http://127.0.0.1:${port}/steamlive/health`)).json()).cache;
        const t0 = Date.now();
        const r = await fetch(`http://127.0.0.1:${port}/steamlive/api/home?region=cn`);
        assert.equal(r.status, 200);
        assert.ok(Date.now() - t0 < 500);
        const after = (await (await fetch(`http://127.0.0.1:${port}/steamlive/health`)).json()).cache;
        assert.equal(after.misses, before.misses, '预热过的 key 不应再触发 miss');
        assert.ok(after.hits > before.hits);
    } finally {
        await killAndWait(child);
    }
});

test('HTTP: 资讯板块 —— 列表/详情/定时帖 404/页面注入/首页资讯条/探针计数', async () => {
    const port = 19095;
    const now = Date.now();
    // 往夹具库写入 1 篇已发布 + 1 篇定时帖（模拟后台任务写入后的真库）
    const w = store.open(FIXTURE);
    news.ensureNewsSchema(w);
    const games = [{ appid: 1, title: '传送门 2', genre: '动作', header: 'https://img/1.jpg', priceCny: 3, originalCny: 42, discount: 93, isLowest: true, rating: 98, reviewLabel: '好评如潮', reviewCount: 50000, players: 9000, lowestCny: 3, steamUrl: 'https://store.steampowered.com/app/1/', gameUrl: 'game/1' }];
    news.insertPost(w, { slug: 'fx-published', title: '夹具已发布汇总帖', subtitle: '副标题文案', intro: '第一段导语\n\n第二段导语', games, publishAt: now - 5000, now, source: 'seed' });
    news.insertPost(w, { slug: 'fx-scheduled', title: '夹具定时帖', subtitle: '还没到点', intro: '定时', games, publishAt: now + 3600 * 1000, now, source: 'weekly' });
    const { child, ready } = startServer([`--port=${port}`, '--host=127.0.0.1', '--base=/steamlive',
        `--db=${FIXTURE}`, `--hub=${FIXHUB}`, '--noWarm=1']);
    try {
        await ready;
        const base = `http://127.0.0.1:${port}/steamlive`;

        // 列表：只含已发布帖，不带 games 快照
        const listRes = await fetch(base + '/api/news');
        assert.equal(listRes.status, 200);
        assert.match(listRes.headers.get('cache-control'), /public, max-age=60/);
        const list = await listRes.json();
        assert.equal(list.total, 1, '定时帖不应出现在列表里');
        assert.equal(list.items[0].slug, 'fx-published');
        assert.equal(list.items[0].games, undefined);
        assert.equal(list.items[0].excerpt, '第一段导语 第二段导语');

        // 详情：已发布 200，带游戏卡片（Steam 商店链接）
        const postRes = await fetch(base + '/api/news/fx-published');
        assert.equal(postRes.status, 200);
        const post = await postRes.json();
        assert.equal(post.title, '夹具已发布汇总帖');
        assert.equal(post.games.length, 1);
        assert.equal(post.games[0].steamUrl, 'https://store.steampowered.com/app/1/');
        assert.match(postRes.headers.get('cache-control'), /public, max-age=60/);

        // 定时帖：未到点 → 404 + no-store
        const sched = await fetch(base + '/api/news/fx-scheduled');
        assert.equal(sched.status, 404);
        assert.equal(sched.headers.get('cache-control'), 'no-store');

        // 页面：/news 列表模板 + 静态骨架；/news/<slug> 注入标题/og/slug；定时帖 404 + sl-missing
        const newsPage = await fetch(base + '/news');
        assert.equal(newsPage.status, 200);
        const newsHtml = await newsPage.text();
        assert.match(newsHtml, /data-page="news"/);
        assert.match(newsHtml, /sk-ncard/, '资讯列表模板应内嵌骨架屏');
        assert.match(newsHtml, /特惠资讯 · 折扣汇总帖/);

        const postPage = await fetch(base + '/news/fx-published');
        assert.equal(postPage.status, 200);
        const postHtml = await postPage.text();
        assert.match(postHtml, /data-page="post"/);
        assert.match(postHtml, /夹具已发布汇总帖 · SteamLive 资讯/);
        assert.match(postHtml, /name="sl-slug" content="fx-published"/);
        assert.match(postHtml, /property="og:title" content="夹具已发布汇总帖"/);
        assert.match(postHtml, /rel="canonical" href="\/steamlive\/news\/fx-published"/);

        const missingPage = await fetch(base + '/news/fx-scheduled');
        assert.equal(missingPage.status, 404);
        assert.match(await missingPage.text(), /name="sl-missing" content="1"/);

        const nope = await fetch(base + '/news/does-not-exist');
        assert.equal(nope.status, 404);

        // 首页带最新资讯（最多 3 条）
        const home = await (await fetch(base + '/api/home?region=cn')).json();
        assert.equal(home.news.length, 1);
        assert.equal(home.news[0].slug, 'fx-published');

        // 探针计数：已发布 / 定时
        const h = await (await fetch(base + '/health')).json();
        assert.equal(h.counts.posts, 1);
        assert.equal(h.counts.postsScheduled, 1);
    } finally {
        await killAndWait(child);
    }
});

// ---------------------------------------------------------------------------
// 跨平台配置、API 鉴权（Token / HMAC 短期票据）、限流与输入/路径加固测试
// ---------------------------------------------------------------------------
test('配置模块: 跨平台默认路径、优先级与 .env 解析', async () => {
    const { resolveConfig, loadDotEnv, ROOT_DIR } = await import(pathToFileURL(path.join(ROOT, 'lib/config.mjs')).href);
    const env = { STEAMLIVE_NO_DOTENV: '1' };
    const cfg = resolveConfig({}, env);
    assert.ok(path.isAbsolute(cfg.DB_FILE), 'DB_FILE 必须是绝对路径');
    assert.equal(cfg.DB_FILE, path.join(ROOT_DIR, 'data', 'steamlive.sqlite'));
    assert.equal(cfg.HUB_FILE, path.join(ROOT_DIR, 'data', 'hub.sqlite'));
    assert.ok(!/^[A-Za-z]:/.test(cfg.DB_FILE) || process.platform === 'win32', '默认路径不依赖写死盘符');

    const custom = resolveConfig({ db: './custom-x.sqlite' }, { ...env, STEAMLIVE_DB: './env-y.sqlite' });
    assert.equal(custom.DB_FILE, path.resolve(ROOT_DIR, 'custom-x.sqlite'), 'CLI 参数优先于环境变量');

    const envFile = path.join(tmp, 'test-dotenv.env');
    fs.writeFileSync(envFile, '# comment\nexport SL_TEST_A="hello world"\nSL_TEST_B=abc # trailing comment\n', 'utf8');
    const parsedEnv = { SL_TEST_A: 'keep-existing' };
    const loaded = loadDotEnv(envFile, parsedEnv);
    assert.ok(loaded.includes('SL_TEST_B'));
    assert.equal(parsedEnv.SL_TEST_A, 'keep-existing', '.env 不覆盖已有环境变量');
    assert.equal(parsedEnv.SL_TEST_B, 'abc');
});

test('安全原语: HMAC 票据签名/过期/绑定、常量时间比较与代理 IP 解析', async () => {
    const sec = await import(pathToFileURL(path.join(ROOT, 'lib/security.mjs')).href);
    const secret = 'dummy-unit-secret-for-test';
    const now = Date.now();
    const t = sec.issueTicket({ secret, ttlSec: 60, ip: '1.2.3.4', ua: 'UA-A', now });
    assert.equal(sec.verifyTicket(t.token, { secret, ip: '1.2.3.4', ua: 'UA-A', now }).ok, true);
    assert.equal(sec.verifyTicket(t.token, { secret: secret + 'x', ip: '1.2.3.4', ua: 'UA-A', now }).ok, false, '错误密钥必须失败');
    assert.equal(sec.verifyTicket(t.token, { secret, ip: '1.2.3.4', ua: 'UA-B', now }).ok, false, '换 UA 必须失败');
    assert.equal(sec.verifyTicket(t.token, { secret, ip: '9.9.9.9', ua: 'UA-A', now }).ok, false, '换 IP 必须失败');
    assert.equal(sec.verifyTicket(t.token, { secret, ip: '1.2.3.4', ua: 'UA-A', now: t.expiresAt + 1000 }).reason, 'expired');
    const last = t.token[t.token.length - 1];
    const tampered = t.token.slice(0, -1) + (last === 'A' ? 'B' : 'A');
    assert.equal(sec.verifyTicket(tampered, { secret, ip: '1.2.3.4', ua: 'UA-A', now }).ok, false, '篡改签名必须失败');

    assert.equal(sec.safeEqual('abc', 'abc'), true);
    assert.equal(sec.safeEqual('abc', 'abd'), false);
    assert.equal(sec.safeEqual('', ''), false);

    const fakeReq = (xff, remote) => ({ headers: { 'x-forwarded-for': xff }, socket: { remoteAddress: remote } });
    assert.equal(sec.clientIp(fakeReq('6.6.6.6', '::ffff:127.0.0.1'), false), '127.0.0.1', '默认不信任 XFF');
    assert.equal(sec.clientIp(fakeReq('6.6.6.6, 10.0.0.2', '127.0.0.1'), true), '10.0.0.2', '信任代理时取最右一跳（防左值伪造）');

    const rl = new sec.RateLimiter({ limit: 2, windowMs: 60000 });
    assert.equal(rl.hit('k', 1000).ok, true);
    assert.equal(rl.hit('k', 1000).ok, true);
    assert.equal(rl.hit('k', 1000).ok, false);
    assert.ok(rl.hit('k', 1000).retryAfterSec > 0);
    assert.equal(rl.hit('k', 62000).ok, true, '窗口过后自动恢复');
});

test('HTTP 安全: API Token 鉴权、静态页面不泄露密钥、探针不回显文件路径', async () => {
    const port = 19131;
    const token = 'dummy-api-token-for-test';
    const { child, ready } = startServer(
        [`--port=${port}`, '--host=127.0.0.1', '--base=/steamlive', `--db=${FIXTURE}`, `--hub=${FIXHUB}`],
        { STEAMLIVE_API_TOKEN: token },
    );
    try {
        await ready;
        const base = `http://127.0.0.1:${port}/steamlive`;
        const noAuth = await fetch(base + '/api/home');
        assert.equal(noAuth.status, 401);
        assert.equal(noAuth.headers.get('cache-control'), 'no-store');
        assert.ok(noAuth.headers.get('www-authenticate'));
        assert.match(noAuth.headers.get('x-robots-tag') || '', /noindex/);
        const noAuthBody = await noAuth.json();
        assert.equal(noAuthBody.error, 'unauthorized');
        assert.ok(!JSON.stringify(noAuthBody).includes(tmp), '401 不得回显路径');

        const bad = await fetch(base + '/api/home', { headers: { Authorization: 'Bearer wrong' } });
        assert.equal(bad.status, 401);
        const okBearer = await fetch(base + '/api/home', { headers: { Authorization: 'Bearer ' + token } });
        assert.equal(okBearer.status, 200);
        const okKey = await fetch(base + '/api/meta', { headers: { 'X-API-Key': token } });
        assert.equal(okKey.status, 200);

        const page = await (await fetch(base + '/')).text();
        assert.ok(!page.includes(token), 'HTML 页面绝不能嵌入服务端 API Token');
        assert.ok(!page.includes('sl-auth'), '纯 Token 模式不开启浏览器票据 meta');

        const healthText = await (await fetch(base + '/health')).text();
        assert.ok(!healthText.includes(tmp), 'health 默认不回显 DB 路径');
        assert.ok(!('db' in JSON.parse(healthText)));
    } finally {
        await killAndWait(child);
    }
});

test('HTTP 安全: HMAC 短期票据签发校验、同源限制、绑定防重放与前端票据标记', async () => {
    const port = 19132;
    const secret = 'dummy-hmac-secret-for-test';
    const { child, ready } = startServer(
        [`--port=${port}`, '--host=127.0.0.1', '--base=/steamlive', `--db=${FIXTURE}`, `--hub=${FIXHUB}`],
        { STEAMLIVE_API_SECRET: secret, STEAMLIVE_TICKET_RATE_LIMIT_RPM: '30' },
    );
    try {
        await ready;
        const base = `http://127.0.0.1:${port}/steamlive`;
        assert.equal((await fetch(base + '/api/home')).status, 401, '无票据直接抓 API 必须 401');
        assert.equal((await fetch(base + '/api/auth/ticket')).status, 403, '裸 curl（无浏览器来源头）领票必须 403');
        assert.equal((await fetch(base + '/api/auth/ticket', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
        assert.equal((await fetch(base + '/api/auth/ticket', { headers: { Origin: 'https://evil.example' } })).status, 403);

        const ua = 'Mozilla/5.0 (SL-Ticket-Test)';
        const tr = await fetch(base + '/api/auth/ticket', { headers: { 'Sec-Fetch-Site': 'same-origin', 'User-Agent': ua } });
        assert.equal(tr.status, 200);
        assert.equal(tr.headers.get('cache-control'), 'no-store', '票据响应必须禁止缓存');
        const { token, ttlSec } = await tr.json();
        assert.ok(token && ttlSec >= 30);

        const ok = await fetch(base + '/api/home', { headers: { 'X-API-Ticket': token, 'User-Agent': ua } });
        assert.equal(ok.status, 200, '合法票据 + 相同 UA/IP 可正常访问');
        assert.match(ok.headers.get('cache-control') || '', /^private/);

        const otherUa = await fetch(base + '/api/home', { headers: { 'X-API-Ticket': token, 'User-Agent': 'other-bot/1.0' } });
        assert.equal(otherUa.status, 401, '票据跨 UA 重放必须 401');

        const crossOrigin = await fetch(base + '/api/home', {
            headers: { 'X-API-Ticket': token, 'User-Agent': ua, Origin: 'https://evil.example' },
        });
        assert.equal(crossOrigin.status, 403, '携带跨站 Origin 的请求被拒绝');

        const html = await (await fetch(base + '/deals')).text();
        assert.ok(html.includes('<meta name="sl-auth" content="ticket">'), '页面注入票据模式标记供前端 apiFetch 使用');
        assert.ok(!html.includes(secret), '页面绝不包含 HMAC 密钥');
    } finally {
        await killAndWait(child);
    }
});

test('HTTP 安全: 按 IP 限流返回 429，且未开启 TRUST_PROXY 时伪造 XFF 不能绕过', async () => {
    const port = 19133;
    const { child, ready } = startServer(
        [`--port=${port}`, '--host=127.0.0.1', '--base=/steamlive', `--db=${FIXTURE}`, `--hub=${FIXHUB}`],
        { STEAMLIVE_RATE_LIMIT_RPM: '4' },
    );
    try {
        await ready;
        const base = `http://127.0.0.1:${port}/steamlive`;
        for (let i = 0; i < 4; i++) {
            const r = await fetch(base + '/api/regions');
            assert.equal(r.status, 200);
        }
        for (let i = 0; i < 3; i++) {
            const r = await fetch(base + '/api/regions', { headers: { 'X-Forwarded-For': `203.0.113.${10 + i}` } });
            assert.equal(r.status, 429, '未信任代理时伪造 XFF 不能绕过限流');
            assert.ok(Number(r.headers.get('retry-after')) > 0);
            const j = await r.json();
            assert.equal(j.error, 'rate_limited');
        }
        assert.equal((await fetch(base + '/health')).status, 200, '健康探针不受业务 API 限流影响');
    } finally {
        await killAndWait(child);
    }
});

test('HTTP 安全: 极端分页/非数值参数收敛不触发 500，路径穿越与非法扩展名被拦截', async () => {
    const port = 19134;
    const { child, ready } = startServer(
        [`--port=${port}`, '--host=127.0.0.1', '--base=/steamlive', `--db=${FIXTURE}`, `--hub=${FIXHUB}`],
    );
    try {
        await ready;
        const base = `http://127.0.0.1:${port}/steamlive`;
        const d = await fetch(base + '/api/deals?size=999999&page=1e30&maxPrice=abc&minDiscount=xyz');
        assert.equal(d.status, 200, '超大 page/NaN 参数经数值收敛后不得触发 SQLite 绑定异常');
        assert.ok((await d.json()).size <= 120);

        assert.equal((await fetch(base + '/api/locked?page=99999999999999999999999')).status, 200);
        assert.equal((await fetch(base + '/api/rank?limit=999999')).status, 200);

        const traversal = await fetch(base + '/assets/..%2f..%2fserver.mjs');
        assert.ok([403, 404].includes(traversal.status), '编码斜杠路径穿越必须被拒绝');
        const body = await traversal.text();
        assert.ok(!body.includes('createServer'), '不得泄露服务端源码');

        const jsonExt = await fetch(base + '/assets/nonexistent.json');
        assert.equal(jsonExt.status, 403, '静态目录仅放行白名单静态扩展名');
        assert.equal((await fetch(base + '/api/not-exist')).status, 404);
        const bad404 = await (await fetch(base + '/api/not-exist')).json();
        assert.deepEqual(bad404, { error: 'not_found' }, '404 不回显请求路径');
    } finally {
        await killAndWait(child);
    }
});

test('HTTP: 降价订阅入口卡片与 price-alert RSS 严格白名单只读反代', async () => {
    const http = await import('node:http');
    const { pushMetaTags, matchPriceAlertRssName } = await import(pathToFileURL(path.join(ROOT, 'lib/price-alert-push.mjs')).href);

    // 元数据转义与路径白名单纯函数校验
    const badMeta = pushMetaTags({ botUsername: '"><script>alert(1)</script>', rssBase: 'https://x.test/a"onload="1' });
    assert.ok(!badMeta.includes('<script>'), 'bot 用户名不合法时不得注入标签');
    assert.ok(badMeta.includes('&quot;'), '属性引号必须转义');
    assert.equal(matchPriceAlertRssName('/price-alert/rss/deals.xml'), 'deals.xml');
    assert.equal(matchPriceAlertRssName('/price-alert/rss/../api/admin.xml'), null);
    assert.equal(matchPriceAlertRssName('/price-alert/rss/sub/abc.xml'), null);

    const upstreamPaths = [];
    const subscribeBodies = [];
    const fakeUpstream = http.createServer((req, res) => {
        upstreamPaths.push(req.url);
        if (req.url === '/api/subscribe' && req.method === 'POST') {
            let raw = '';
            req.on('data', (c) => { raw += c; });
            req.on('end', () => {
                subscribeBodies.push(JSON.parse(raw || '{}'));
                const j = JSON.stringify({ token: 'a'.repeat(48), rssUrl: 'http://local/rss/a.xml', matchesNow: [{ appid: 550, title: 'L4D2' }] });
                res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(j);
            });
            return;
        }
        const body = '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Fake &amp; Deals</title><item><title>L4D2 ¥7</title></item></channel></rss>';
        res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
        res.end(body);
    });
    await new Promise((r) => fakeUpstream.listen(0, '127.0.0.1', r));
    const pushPort = fakeUpstream.address().port;
    const sitePort = 19141;
    const hexToken = 'a'.repeat(48);
    const { child, ready } = startServer(
        [`--port=${sitePort}`, '--host=127.0.0.1', '--base=/steamlive', `--db=${FIXTURE}`, `--hub=${FIXHUB}`, `--pushPort=${pushPort}`],
        { STEAMLIVE_TELEGRAM_BOT: 'SteamPlusDealsBot', STEAMLIVE_PUSH_RSS_BASE: 'https://rss.example.com/custom' },
    );
    try {
        await ready;
        const base = `http://127.0.0.1:${sitePort}/steamlive`;

        const homeHtml = await (await fetch(base + '/')).text();
        assert.ok(homeHtml.includes('sl-push-entry') && homeHtml.includes('sl-dyn/rss.php/deals.xml'), '首页含推送入口卡片');
        assert.ok(!homeHtml.includes('hub.leansoftx.com/steamlive/price-alert'), '推送入口不再暴露 hub.leansoftx.com');
        assert.ok(homeHtml.includes('<meta name="sl-push-bot" content="SteamPlusDealsBot">'), '首页注入 Bot 用户名（非 token）');
        const dealsHtml = await (await fetch(base + '/deals')).text();
        assert.ok(dealsHtml.includes('sl-push-entry'), '折扣中心页含推送入口卡片');

        const page = await fetch(base + '/price-alert');
        assert.equal(page.status, 200);
        assert.ok((await page.text()).includes('降价订阅提醒'));

        const rss = await fetch(base + '/price-alert/rss/deals.xml');
        assert.equal(rss.status, 200);
        assert.match(rss.headers.get('content-type'), /application\/rss\+xml; charset=utf-8/);
        assert.equal(rss.headers.get('access-control-allow-origin'), '*');
        assert.ok((await rss.text()).includes('<title>L4D2 ¥7</title>'));

        assert.equal((await fetch(base + `/price-alert/rss/sub/${hexToken}.xml`)).status, 200);
        assert.equal((await fetch(base + '/price-alert/rss/free.xml')).status, 200);
        assert.equal((await fetch(base + '/price-alert/rss/low.xml')).status, 200);

        const beforeCount = upstreamPaths.length;
        for (const bad of [
            '/price-alert/rss/admin.xml',
            '/price-alert/rss/sub/abc.xml',
            '/price-alert/rss/sub/gggggggggggggggggggggggggggggggggggggggggggggggg.xml',
            '/price-alert/api/admin/check',
            '/price-alert/rss/..%2Fapi%2Fadmin%2Fcheck.xml',
        ]) {
            const r = await fetch(base + bad);
            assert.equal(r.status, 404, `非白名单路径 ${bad} 必须 404`);
            assert.match(r.headers.get('content-type'), /application\/json/);
        }
        assert.equal((await fetch(base + '/price-alert/rss/deals.xml', { method: 'POST' })).status, 405, '非 GET/HEAD 一律 405');
        assert.equal(upstreamPaths.length, beforeCount, '被拒绝的路径绝不能触达上游服务');

        // POST 订阅代理：仅转发白名单字段到 /api/subscribe，绝不转发 webhookUrl 或管理接口
        const subRes = await fetch(base + '/price-alert/subscribe', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ appids: [550], maxPrice: 50, webhookUrl: 'https://evil.example/hook' }),
        });
        assert.equal(subRes.status, 201);
        assert.equal(subscribeBodies.length, 1);
        assert.deepEqual(subscribeBodies[0], { appids: [550], maxPrice: 50 }, '订阅代理剥离 webhookUrl 等非白名单字段');
        assert.equal((await fetch(base + '/price-alert/api/admin/check', { method: 'POST' })).status, 405, '管理端点不允许 POST 触达');

        // 关闭上游后返回 502 友好 JSON（不抛栈、不透传 HTML/XML 假成功）
        await new Promise((r) => fakeUpstream.close(r));
        const t0 = Date.now();
        const down = await fetch(base + '/price-alert/rss/deals.xml');
        assert.equal(down.status, 502);
        assert.ok(Date.now() - t0 < 6000, '上游故障应在超时阈值内快速返回 502');
        const dj = await down.json();
        assert.ok(dj.error && dj.message, '502 返回友好 JSON 错误对象');
    } finally {
        try { fakeUpstream.closeAllConnections && fakeUpstream.closeAllConnections(); } catch (e) { /* ignore */ }
        try { fakeUpstream.close(); } catch (e) { /* ignore */ }
        await killAndWait(child);
    }
});

test('cleanup', () => {
    try { store.close(); } catch (e) { /* ignore */ }
    try { store.closeHub(); } catch (e) { /* ignore */ }
    fs.rmSync(tmp, { recursive: true, force: true });
    assert.ok(true);
});
