#!/usr/bin/env node
'use strict';
/**
 * SteamLive · 打折游戏汇总帖 CLI（技能 steamlive-deals-digest 的执行入口）
 *
 * 用法：
 *   node scripts/make-digest.mjs --theme=under10
 *   node scripts/make-digest.mjs --theme=top_rated --limit=20 --publish=random
 *   node scripts/make-digest.mjs --theme=deepest --publish="2026-12-21T20:30:00+08:00" --dryRun
 *   node scripts/make-digest.mjs --list-themes
 *
 * 参数：
 *   --theme=<key>        见 --list-themes（under10 / top_rated / deepest / indie / hot）
 *   --limit=N            覆盖主题默认入选条数（3~40）
 *   --slug=<slug>        自定义链接片段（必须唯一；不传则由主题 + 促销季自动生成）
 *   --title= / --subtitle= / --intro=   覆盖自动文案（引号内 \n 会被转成换行）
 *   --publish=now | random | random:<minMin>,<maxMin> | <ISO 时间> | +<小时>
 *                        默认 now；random 表示在窗口内随机取一个未来时间（并避开已有帖子 ±30 分钟）
 *   --source=manual|weekly|seed
 *   --seed=N             固定随机种子（复现文案/发布时间）
 *   --dryRun             只打印不写库
 *   --db=<path>          默认 C:/sqlite-data/steamlive.sqlite
 * 输出：一行 JSON（slug / title / publishAt / url / gameCount …）
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import * as news from '../lib/news.mjs';
import digest from '../lib/digest.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB = process.env.STEAMLIVE_DB || 'C:/sqlite-data/steamlive.sqlite';

function parseArgs(argv) {
    const out = {};
    for (const a of argv) {
        if (!a.startsWith('--')) continue;
        const i = a.indexOf('=');
        if (i < 0) out[a.slice(2)] = true;
        else out[a.slice(2, i)] = a.slice(i + 1);
    }
    return out;
}

function unescapeText(s) {
    return s == null ? undefined : String(s).replace(/\\n/g, '\n');
}

const args = parseArgs(process.argv.slice(2));
const dbFile = path.resolve(args.db || DEFAULT_DB);

if (args['list-themes'] || args.help) {
    console.log(JSON.stringify({
        themes: digest.THEME_KEYS.map((k) => ({ key: k, name: digest.THEMES[k].name, defaultLimit: digest.THEMES[k].defaultLimit })),
        db: dbFile,
    }, null, 2));
    process.exit(0);
}
if (!args.theme) {
    console.error('缺少 --theme（用 --list-themes 查看可选主题）');
    process.exit(2);
}
if (!digest.THEMES[args.theme]) {
    console.error(`未知主题 "${args.theme}"，可选：${digest.THEME_KEYS.join(' / ')}`);
    process.exit(2);
}

const now = Date.now();
const rng = args.seed != null ? news.createRng(Number(args.seed)) : Math.random;
const db = new DatabaseSync(dbFile);
db.exec('PRAGMA busy_timeout = 8000');
news.ensureNewsSchema(db);

try {
    const d = digest.buildDigest(db, {
        theme: args.theme,
        limit: args.limit ? Number(args.limit) : undefined,
        slug: args.slug || undefined,
        title: unescapeText(args.title),
        subtitle: unescapeText(args.subtitle),
        intro: unescapeText(args.intro),
        body: unescapeText(args.body),
        rng,
    });

    // ---- 发布时间 ----
    let publishAt = now;
    const pub = args.publish == null ? 'now' : String(args.publish);
    if (pub === 'now') {
        publishAt = now;
    } else if (pub === 'random' || pub.startsWith('random:')) {
        let lo = 10, hi = 2880;
        if (pub.startsWith('random:')) {
            const [a, b] = pub.slice(7).split(',').map(Number);
            if (Number.isFinite(a)) lo = a;
            if (Number.isFinite(b)) hi = b;
        }
        publishAt = news.pickPublishAt(db, { now, minDelayMin: lo, maxDelayMin: hi, gapMin: 30, rng });
    } else if (/^\+\d+(\.\d+)?$/.test(pub)) {
        publishAt = now + Math.round(Number(pub.slice(1)) * 3600000);
    } else {
        const t = Date.parse(pub);
        if (!Number.isFinite(t)) { console.error(`无法解析 --publish=${pub}`); process.exit(2); }
        publishAt = t;
    }

    const slug = args.slug ? news.slugify(args.slug) : news.uniqueSlug(db, d.slugBase, rng);
    if (args.slug && db.prepare('SELECT 1 AS x FROM post WHERE slug = ?').get(slug)) {
        console.error(`slug 已被占用：${slug}`);
        process.exit(2);
    }

    const summary = {
        theme: args.theme,
        slug,
        title: d.title,
        subtitle: d.subtitle,
        gameCount: d.gameCount,
        firstGame: d.games[0] && { appid: d.games[0].appid, title: d.games[0].title, priceCny: d.games[0].priceCny, discount: d.games[0].discount },
        publishAt,
        publishAtIso: new Date(publishAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }),
        scheduled: publishAt > now + 1000,
        url: `/steamlive/news/${slug}`,
        dryRun: !!args.dryRun,
    };

    if (!args.dryRun) {
        const post = news.insertPost(db, {
            ...d, slug, publishAt,
            source: args.source || 'manual',
            skillVersion: news.SKILL_VERSION,
            now,
            allowDuplicate: !!args.allowDuplicate,
        });
        if (post && post.deduped) {
            summary.ok = false;
            summary.duplicate = true;
            summary.dedupeReason = post.dedupeReason || 'content';
            summary.duplicateOf = post.slug;
            summary.message = `内容与既有帖子重复（${summary.dedupeReason} → /steamlive/news/${post.slug}），已跳过写入；确需重复发布请显式加 --allowDuplicate`;
        } else {
            summary.ok = true;
        }
    }
    console.log(JSON.stringify(summary, null, 2));
} catch (e) {
    console.error('[make-digest] ' + (e && e.message ? e.message : e));
    process.exitCode = 1;
} finally {
    db.close();
}
void HERE;