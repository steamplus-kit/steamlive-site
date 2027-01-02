/**
 * SteamLive 社区标签筛选与折扣率筛选测试（零外部网络，bun test）
 * 覆盖：URL 切批与解析、WAL 边车库 SQL 筛选（AND/OR/排除/精选组）、折扣率区间与史低筛选、
 * HTTP 接口 /api/tags 与 /api/deals、后台同步器「失败不写负缓存 + 重试恢复」语义。
 */
import { test, afterAll } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import store from '@steamlive/core/store';
import tags from '@steamlive/core/tags';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.dirname(HERE);

function makeFixtureDb(dir) {
    const dbFile = path.join(dir, 'steamlive.sqlite');
    const db = new Database(dbFile);
    db.exec(`
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
INSERT INTO meta VALUES ('last_run_iso', '2027-01-01T00:00:00Z');
CREATE TABLE region (cc TEXT PRIMARY KEY, name TEXT, currency TEXT, flag TEXT, sort INTEGER);
INSERT INTO region VALUES ('cn', '中国', 'CNY', 'CN', 0);
CREATE TABLE game (appid INTEGER PRIMARY KEY, name TEXT, name_cn TEXT, header TEXT, capsule TEXT, hero TEXT,
    genres TEXT, rating REAL, review_count INTEGER, review_pct REAL, review_label TEXT, release_date TEXT,
    developers TEXT, publishers TEXT, short_desc TEXT, players INTEGER, peak INTEGER,
    lowest_cny REAL, lowest_region TEXT, lowest_at INTEGER, updated_at INTEGER);
CREATE TABLE price (appid INTEGER NOT NULL, region TEXT NOT NULL, currency TEXT,
    price_local REAL, original_local REAL, price_cny REAL, original_cny REAL,
    discount_pct REAL, is_free INTEGER DEFAULT 0, discount_end INTEGER, source TEXT, fetched_at INTEGER,
    PRIMARY KEY (appid, region));
CREATE TABLE low (appid INTEGER NOT NULL, region TEXT NOT NULL, price_local REAL, price_cny REAL, observed_at INTEGER, PRIMARY KEY (appid, region));
CREATE TABLE run (id INTEGER PRIMARY KEY, started_at INTEGER, finished_at INTEGER, ok INTEGER, stats TEXT, note TEXT);
INSERT INTO run VALUES (1, 1, 2, 1, '{}', NULL);
`);
    const insG = db.prepare(`INSERT INTO game (appid,name,name_cn,header,genres,rating,review_count,review_pct,lowest_cny,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const insP = db.prepare(`INSERT INTO price (appid,region,currency,price_local,original_local,price_cny,original_cny,discount_pct,is_free,fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    // appid, disc, priceCny, lowestCny
    const rows = [
        [101, 50, 30, 30],
        [102, 60, 20, 20],
        [103, 75, 10, 9.0],
        [104, 40, 50, 48],
        [105, 80, 5, 4.5],
    ];
    for (const [id, disc, p, low] of rows) {
        insG.run(id, 'Game ' + id, '游戏 ' + id, null, '["Action"]', 90, 1000, 90, low, 1);
        insP.run(id, 'cn', 'CNY', p, 100, p, 100, disc, 0, 1);
    }
    db.close();
    return dbFile;
}

function seedTagSidecar(tagsFile) {
    const db = tags.openTags(tagsFile, { create: true });
    const dict = [
        [1695, '开放世界', 'Open World'],
        [1662, '生存', 'Survival'],
        [29482, '类魂系列', 'Souls-like'],
        [19, '动作', 'Action'],
    ];
    const now = Date.now();
    for (const [id, n, en] of dict) {
        db.prepare('INSERT OR REPLACE INTO tag_dict VALUES (?,?,?,?,?)').run(id, n, en, en.toLowerCase(), now);
    }
    const apps = {
        101: [1695, 1662],
        102: [1695, 29482],
        103: [29482],
        104: [1662],
        105: [19],
    };
    for (const [appid, tids] of Object.entries(apps)) {
        tids.forEach((tid, rank) => {
            db.prepare('INSERT OR REPLACE INTO game_tag VALUES (?,?,?,?,?)').run(Number(appid), tid, 100 - rank, rank, now);
        });
        db.prepare('INSERT OR REPLACE INTO tag_app_state VALUES (?,?,?)').run(Number(appid), now, tids.length);
    }
    return db;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-tags-test-'));
const FIX_DB = makeFixtureDb(tmp);
const FIX_TAGS = path.join(tmp, 'steamlive-tags.sqlite');
seedTagSidecar(FIX_TAGS);
tags.configure({ file: FIX_TAGS });
store.open(FIX_DB);

test('标签纯函数：GetItems / TagNames URL 与切批边界', () => {
    const ids = Array.from({ length: 205 }, (_, i) => i + 1);
    const batches = tags.batches(ids, 80, 3800);
    assert.ok(batches.length >= 3);
    assert.deepEqual(batches.flat(), ids, '切批不丢不重且顺序稳定');
    for (const b of batches) {
        assert.ok(b.length <= 80);
        assert.ok(tags.storeItemsUrl(b).length <= 3800);
        const decoded = JSON.parse(decodeURIComponent(tags.storeItemsUrl(b).split('input_json=')[1]));
        assert.equal(decoded.data_request.include_tag_count > 0, true);
        assert.equal(decoded.ids.length, b.length);
    }
    const tnDecoded = JSON.parse(decodeURIComponent(tags.tagNamesUrl([19, 21]).split('input_json=')[1]));
    assert.deepEqual(tnDecoded.tagids, [19, 21]);
});

test('标签纯函数：GetItems 与 TagNames 响应解析（兼容 tags/tagids，坏数据不抛异常）', () => {
    const parsed = tags.parseStoreItems({
        response: {
            store_items: [
                { appid: 550, success: 1, tags: [{ tagid: 19, weight: 500 }, { tagid: 19, weight: 500 }, { tagid: 1685, weight: 300 }] },
                { appid: 999, success: 0, tagids: [19] },
                { appid: 570, success: 1, tagids: [9, 19] },
            ],
        },
    });
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.apps['550'].map((t) => t.tagid), [19, 1685]);
    assert.deepEqual(parsed.apps['999'], [], 'success=0 是确认无标签');
    assert.deepEqual(parsed.apps['570'].map((t) => t.tagid), [9, 19]);
    assert.equal(tags.parseStoreItems('not-json').ok, false);
    assert.equal(tags.parseStoreItems({ response: {} }).ok, false);

    const tn = tags.parseTagNames({ response: { tags: [{ tagid: 19, name: '动作', english_name: 'Action', normalized_name: 'action' }, { tagid: 21, name: '', english_name: 'Adventure' }] } });
    assert.equal(tn.ok, true);
    assert.equal(tn.names['19'].name, '动作');
    assert.equal(tn.names['21'].name, 'Adventure');
    assert.equal(tags.parseTagNames('{}').ok, false);
});

test('标签 SQL 筛选：单个、多标签 AND/OR、排除、精选组组合与输入净化', () => {
    const d = store.deals(store.open(FIX_DB), { region: 'cn', sort: 'discount' });
    assert.equal(d.items.length, 5, '无筛选返回全部在打折条目');
    assert.ok(Array.isArray(d.items[0].tagItems));

    assert.deepEqual(store.deals(store.open(FIX_DB), { region: 'cn', tags: '1695' }).items.map((x) => x.appid).sort(), [101, 102]);
    assert.deepEqual(store.deals(store.open(FIX_DB), { region: 'cn', tags: '1695,1662', tagMode: 'all' }).items.map((x) => x.appid), [101], 'AND 必须同时具备两个标签');
    assert.deepEqual(store.deals(store.open(FIX_DB), { region: 'cn', tags: '1695,1662', tagMode: 'any' }).items.map((x) => x.appid).sort(), [101, 102, 104], 'OR 任一标签命中即可');
    assert.deepEqual(store.deals(store.open(FIX_DB), { region: 'cn', excludeTags: '29482' }).items.map((x) => x.appid).sort(), [101, 104, 105], '排除标签过滤');
    assert.deepEqual(store.deals(store.open(FIX_DB), { region: 'cn', tags: '1695', excludeTags: '1662' }).items.map((x) => x.appid), [102], '包含与排除组合');
    assert.deepEqual(store.deals(store.open(FIX_DB), { region: 'cn', tagGroups: 'openworld' }).items.map((x) => x.appid).sort(), [101, 102], '精选组 openworld');
    assert.deepEqual(store.deals(store.open(FIX_DB), { region: 'cn', tagGroups: 'souls,roguelike', tagMode: 'all' }).total, 0, '魂类组 AND 肉鸽组无交集应为 0');
    assert.ok(store.deals(store.open(FIX_DB), { region: 'cn', tagGroups: 'souls,roguelike', tagMode: 'any' }).total >= 1, '任一匹配组 OR 模式命中');

    // 非法与注入字符串被 parseIdList 丢弃，绝不进入 SQL 文本
    const evil = store.deals(store.open(FIX_DB), { region: 'cn', tags: '1695,1695) OR 1=1 --,abc,-3,99999999999999999999', excludeTags: 'DROP TABLE price' });
    assert.equal(evil.total, 2, '只有合法 token 1695 被保留参与过滤，恶意片段被丢弃');
    assert.equal(store.deals(store.open(FIX_DB), { region: 'cn', tags: 'abc); DROP TABLE price--' }).total, 5, '纯垃圾参数视为未指定标签但绝不执行注入 SQL');
    const inactive = tags.normalizeTagFilter({ tags: 'abc,-9' });
    assert.equal(inactive.active, false, '全非法输入归一化为无筛选');
});

test('折扣率筛选：minDiscount / maxDiscount 区间与 lowOnly 史低筛选', () => {
    const r1 = store.deals(store.open(FIX_DB), { region: 'cn', minDiscount: 40, maxDiscount: 60, sort: 'discount' });
    assert.deepEqual(r1.items.map((x) => x.discount), [60, 50, 40]);
    const r2 = store.deals(store.open(FIX_DB), { region: 'cn', minDiscount: 50, maxDiscount: 50 });
    assert.deepEqual(r2.items.map((x) => x.discount), [50]);
    const rLow = store.deals(store.open(FIX_DB), { region: 'cn', lowOnly: '1', sort: 'discount' });
    assert.deepEqual(rLow.items.map((x) => x.appid), [102, 101], '现价等于观测史低的 101 与 102 命中');
});

test('随机推荐（按类型）：默认任一类型 OR、可切全部满足 AND，空/非法标签不冒充全站', () => {
    let d = store.open(FIX_DB);
    const one = store.randomPicks(d, { region: 'cn', mode: 'type', seed: 11, size: 24, tags: '1695' });
    assert.deepEqual(one.items.map((x) => x.appid).sort(), [101, 102]);
    assert.equal(one.total, 2);
    assert.ok(one.items[0].tagItems.length >= 1, '随机卡片带社区标签 chip');
    const anyDefault = store.randomPicks(d, { region: 'cn', mode: 'type', seed: 11, size: 24, tags: '1695,1662' });
    assert.deepEqual(anyDefault.items.map((x) => x.appid).sort(), [101, 102, 104], '喜好类型默认命中任一（any）即可');
    const both = store.randomPicks(d, { region: 'cn', mode: 'type', seed: 11, size: 24, tags: '1695,1662', tagMode: 'all' });
    assert.deepEqual(both.items.map((x) => x.appid), [101], 'tagMode=all 时多选类型必须同时具备');
    // 类型词典返回当前区打折游戏数量
    const tc = new Map(one.types.map((x) => [x.id, x.count]));
    assert.equal(tc.get(1695), 2);
    assert.equal(tc.get(1662), 2);
    // 类型模式同样只抽打折游戏（把 102 临时在独立副本中改为无折扣验证）
    const ndDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-rnd-disc-'));
    const ndFile = path.join(ndDir, 'nd.sqlite');
    fs.copyFileSync(FIX_DB, ndFile);
    const w = new Database(ndFile);
    w.prepare('UPDATE price SET discount_pct=0 WHERE appid=102').run();
    w.close();
    const nd = store.randomPicks(store.open(ndFile), { region: 'cn', mode: 'type', seed: 11, size: 24, tags: '1695' });
    assert.deepEqual(nd.items.map((x) => x.appid), [101], '不打折的游戏不参与类型随机');
    assert.equal(new Map(nd.types.map((x) => [x.id, x.count])).get(1695), 1, '类型计数只统计打折游戏');
    d = store.open(FIX_DB);

    const none = store.randomPicks(d, { region: 'cn', mode: 'type', seed: 11, size: 24, tags: '999999' });
    assert.equal(none.total, 0);
    assert.deepEqual(none.items, []);
    const empty = store.randomPicks(d, { region: 'cn', mode: 'type', seed: 11, size: 24, tags: '' });
    assert.equal(empty.total, 0, '没选类型时返回空池，不拿全站结果冒充类型筛选');
    const junk = store.randomPicks(d, { region: 'cn', mode: 'type', seed: 11, size: 24, tags: '1695) OR 1=1 --' });
    assert.equal(junk.total, 0, '注入字符串被净化为无有效标签');
    // 分页：同 seed 逐批取完且不重复
    const q1 = store.randomPicks(d, { region: 'cn', mode: 'type', seed: 5, size: 1, tags: '1695,1662', tagMode: 'any' });
    const q2 = store.randomPicks(d, { region: 'cn', mode: 'type', seed: 5, size: 1, offset: 1, tags: '1695,1662', tagMode: 'any' });
    const q3 = store.randomPicks(d, { region: 'cn', mode: 'type', seed: 5, size: 1, offset: 2, tags: '1695,1662', tagMode: 'any' });
    assert.deepEqual([q1.items[0], q2.items[0], q3.items[0]].map((x) => x.appid).sort(), [101, 102, 104]);
});

test('game 详情与 appidsMatchingTagFilter 集合查询', () => {
    const g = store.game(store.open(FIX_DB), 102);
    assert.ok(g.tagItems.some((t) => t.id === 1695 && t.name === '开放世界'));
    assert.ok(g.tags.includes('类魂系列'));
    const sAll = tags.appidsMatchingTagFilter(tags.normalizeTagFilter({ tags: '1695,1662', tagMode: 'all' }));
    assert.deepEqual([...sAll].sort(), [101]);
});

function startTagServer(port, extraEnv = {}) {
    const child = spawn(process.execPath, [
        path.join(APP_ROOT, 'server.mjs'),
        `--port=${port}`, '--host=127.0.0.1', '--base=/steamlive',
        `--db=${FIX_DB}`, '--hub=' + path.join(tmp, 'no-hub.sqlite'), `--tagsDb=${FIX_TAGS}`,
        '--cacheTtl=1', '--noWarm=1',
    ], {
        cwd: APP_ROOT,
        env: {
            ...process.env,
            STEAMLIVE_NO_DOTENV: '1',
            STEAMLIVE_NO_TAG_SYNC: '1',
            STEAMLIVE_API_TOKEN: '',
            STEAMLIVE_API_SECRET: '',
            STEAMLIVE_RATE_LIMIT_RPM: '0',
            ...extraEnv,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const ready = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('server timeout: ' + out)), 8000);
        child.stdout.on('data', (d) => {
            out += d.toString();
            if (out.includes('SteamLive listening')) { clearTimeout(timer); resolve(); }
        });
        child.on('exit', (code) => { clearTimeout(timer); reject(new Error('server exited early ' + code)); });
    });
    return { child, ready };
}

test('HTTP API：/api/tags 目录、/api/deals 标签与折扣率筛选、静态前端版本与资源', async () => {
    const port = 19341 + Math.floor(Math.random() * 500);
    const { child, ready } = startTagServer(port);
    try {
        await ready;
        const base = `http://127.0.0.1:${port}/steamlive`;
        const rTags = await fetch(base + '/api/tags');
        assert.equal(rTags.status, 200);
        const tagJson = await rTags.json();
        assert.ok(Array.isArray(tagJson.tags) && tagJson.tags.length >= 4);
        assert.ok(tagJson.groups.some((g) => g.key === 'souls' && Array.isArray(g.tagIds)));
        assert.equal(tagJson.stats.knownApps, 5);

        const rFiltered = await fetch(base + '/api/deals?region=cn&tags=1695&tagMode=any');
        assert.equal(rFiltered.status, 200);
        const fj = await rFiltered.json();
        assert.deepEqual(fj.items.map((x) => x.appid).sort(), [101, 102]);
        assert.ok(fj.items[0].tagItems.length >= 2);

        const rRange = await fetch(base + '/api/deals?region=cn&minDiscount=40&maxDiscount=60');
        assert.deepEqual((await rRange.json()).items.map((x) => x.appid).sort(), [101, 102, 104]);

        const page = await (await fetch(base + '/deals')).text();
        assert.match(page, /assets\/app\.js\?v=18/);
        assert.match(page, /assets\/app\.css\?v=18/);
        const js = await (await fetch(base + '/assets/app.js')).text();
        assert.ok(js.includes('sl-disc-panel') && js.includes('sl-tag-panel') && js.includes('f-disc-range'));
        assert.ok(js.includes('alert-bell') && js.includes('steamvault.cn/price-alert'), '顶栏包含降价提醒铃铛链接');
        assert.ok(js.includes('sl-side-drawer') && js.includes('sl-nav-open'), '窄屏包含侧边栏导航开关与抽屉');
        const css = await (await fetch(base + '/assets/app.css')).text();
        assert.ok(css.includes('a.side-link') && css.includes('max-width: 1024px'), '样式包含窄屏侧边栏布局');
    } finally {
        child.kill('SIGTERM');
        await new Promise((resolve) => { child.on('exit', resolve); setTimeout(resolve, 2500); });
    }
});

test('同步器：成功批次入库、失败批次不写负缓存、重试可恢复', async () => {
    const syncDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-tags-sync-'));
    const syncTagsFile = path.join(syncDir, 'sidecar.sqlite');
    const badAppid = 150; // 所在批次始终模拟 HTTP 500
    let allowBad = false;
    const calls = [];
    const mockFetch = async (url) => {
        const u = new URL(url);
        calls.push(u.pathname);
        const input = JSON.parse(decodeURIComponent(u.searchParams.get('input_json')));
        if (u.pathname.includes('GetItems')) {
            if (input.ids.some((x) => x.appid === badAppid) && !allowBad) {
                return { ok: false, status: 500, headers: { get: () => null }, text: async () => 'err' };
            }
            const items = input.ids.map((it) => ({
                appid: it.appid,
                success: 1,
                tags: [{ tagid: 77777, weight: 100 }, { tagid: 88888, weight: 50 }],
            }));
            return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ response: { store_items: items } }) };
        }
        const tagsOut = input.tagids.map((id) => ({ tagid: id, name: '测试标签' + id, english_name: 'Tag' + id, normalized_name: 'tag' + id }));
        return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ response: { tags: tagsOut } }) };
    };

    const syncer = tags.createTagSynchronizer({
        tagsFile: syncTagsFile,
        fetchImpl: mockFetch,
        concurrency: 2,
        logger: () => {},
    });
    const ids = Array.from({ length: 160 }, (_, i) => i + 1);
    const r1 = await syncer.syncAppids(ids);
    assert.ok(r1.fetchedOk >= 79, '其它批次正常入库');
    assert.ok(r1.failed >= 1, '坏批次计入失败');

    const db = tags.openTags(syncTagsFile);
    const stateCount = db.prepare('SELECT COUNT(*) c FROM tag_app_state').get().c;
    assert.equal(stateCount, r1.fetchedOk, '只有成功返回的 appid 写入 tag_app_state');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM tag_app_state WHERE appid=?').get(badAppid).c, 0, '失败 appid 绝不写负缓存');

    allowBad = true;
    const r2 = await syncer.syncAppids([badAppid]);
    assert.equal(r2.fetchedOk, 1, '重试成功后恢复');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM tag_app_state WHERE appid=?').get(badAppid).c, 1);
    assert.ok(calls.some((p) => p.includes('GetLocalizedNameForTags')) || calls.some((p) => p.includes('GetItems')));
    tags.closeTags(syncTagsFile);
    fs.rmSync(syncDir, { recursive: true, force: true });
});

afterAll(() => {
    try { store.close(); } catch (e) { /* ignore */ }
    try { tags.closeTags(); } catch (e) { /* ignore */ }
    fs.rmSync(tmp, { recursive: true, force: true });
});
