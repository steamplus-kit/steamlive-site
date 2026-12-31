#!/usr/bin/env node
'use strict';
/**
 * SteamLive · 每周折扣汇总帖自动生成任务（计划任务 steamlive-weekly-digest 调用）
 * ---------------------------------------------------------------------------
 * 行为：
 *   1. 幂等：同一 ISO 周只自动跑一次（meta.digest_week），--force 可强制再生成；
 *   2. 轮换主题：从 5 个主题池里按周序号取 3 个（under10 / top_rated / deepest / indie / hot）；
 *   3. 随机定时发布：3 篇的 publish_at 随机落在未来 0.5h ~ 6 天内且彼此错开，到点自动出现在网站；
 *   4. 每篇 slug 唯一（uniqueSlug），链接 /steamlive/news/<slug> 可直接分享。
 *
 * 用法：node scripts/weekly-digest.mjs [--force] [--count=3] [--dryRun] [--db=<path>]
 * 输出：一行 JSON（week / items / skipped 等）；进程退出码 0 = 成功或被幂等跳过。
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as news from '../lib/news.mjs';
import digest from '../lib/digest.mjs';

const args = {};
for (const a of process.argv.slice(2)) {
    if (!a.startsWith('--')) continue;
    const i = a.indexOf('=');
    if (i < 0) args[a.slice(2)] = true;
    else args[a.slice(2, i)] = a.slice(i + 1);
}
const dbFile = path.resolve(args.db || process.env.STEAMLIVE_DB || 'C:/sqlite-data/steamlive.sqlite');
const db = new DatabaseSync(dbFile);
db.exec('PRAGMA busy_timeout = 8000');
news.ensureNewsSchema(db);

const now = Date.now();
const d = new Date(now);
// ISO week-year（跨年周：如 2027-01-01 属于 2026-w53，避免用自然年拼出 2027-w53 的错键）
function isoWeekYear(dt) {
    const t = new Date(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()));
    const day = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - day);
    return t.getUTCFullYear();
}
const weekKey = `${isoWeekYear(d)}-w${String(digest.isoWeek(d)).padStart(2, '0')}`;

function readMeta(key) {
    try { const r = db.prepare('SELECT value FROM meta WHERE key = ?').get(key); return r ? r.value : null; } catch (e) { return null; }
}

try {
    const last = readMeta('digest_week');
    if (last === weekKey && !args.force) {
        console.log(JSON.stringify({ ok: true, skipped: true, reason: 'already-generated-this-week', week: weekKey }));
        process.exit(0);
    }
    const count = Math.max(1, Math.min(5, Number(args.count) || 3));
    const res = digest.runWeekly(db, { now, count, source: 'weekly', dryRun: !!args.dryRun });
    if (!args.dryRun) {
        db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
            .run('digest_week', weekKey);
    }
    const okItems = res.items.filter((x) => !x.error && !x.skipped);
    const skipped = res.items.filter((x) => x.skipped);
    const errors = res.items.filter((x) => x.error);
    const summary = {
        // 全部命中重复被跳过也算成功（内容已存在，无需重复发布）；只有真实错误且没生成才判失败
        ok: errors.length === 0,
        week: weekKey,
        weekNo: res.weekNo,
        event: res.ev ? { key: res.ev.key, name: res.ev.name, short: res.ev.short } : null,
        generated: okItems.length,
        skippedDuplicates: skipped.length,
        items: res.items.map((x) => x.error ? x : (x.skipped ? x : { ...x, url: `/steamlive/news/${x.slug}`, publishAtIso: new Date(x.publishAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) })),
    };
    console.log(JSON.stringify(summary, null, 2));
    if (!okItems.length && !skipped.length) process.exitCode = 1;
} catch (e) {
    console.error('[weekly-digest] ' + (e && e.stack ? e.stack : e));
    process.exitCode = 1;
} finally {
    db.close();
}