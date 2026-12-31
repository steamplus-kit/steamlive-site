'use strict';
/**
 * SteamLive · 打折游戏汇总帖生成引擎（技能 steamlive-deals-digest 的实现内核）
 * ---------------------------------------------------------------------------
 * 输入：steamlive.sqlite 的 game / price（以及 saleWindow 判定的促销季）
 * 输出：一篇可直接写入 post 表的汇总帖对象
 *   { slugBase, title, subtitle, category, tags, cover, intro, body, games[], gameCount }
 *
 * 设计要点
 *   · 主题化（THEMES）：每个主题 = 一条可复核的选品口径 + 几套标题/导语文案。口径全部落在 SQL 上，
 *     不给「人工感觉」留空间；生成后会做一次「抽检」把实际条数、价格区间、最低折扣写进副标题/导语。
 *   · 卡片即快照：games[] 存进 post.games_snapshot，发布后不随抓取波动；卡片链接指向 Steam 商店
 *     （https://store.steampowered.com/app/<appid>/），站内详情页另给 gameUrl。
 *   · 随机但可复现：文案变体/随机发布时间都由 rng（createRng(seed)）驱动；周更任务用「周序号」做种子，
 *     并用 pickPublishAt 避开已有帖子，保证「随机发布时间」不撞车、且能写单测。
 */

import store from './store.mjs';
import * as news from './news.mjs';

const REGION = 'cn';

/** 选品基础口径：国区、在打折、非免费、有折后价 */
const BASE_WHERE = `p.region = ? AND p.discount_pct > 0 AND p.is_free = 0 AND p.price_cny IS NOT NULL`;

const DEAL_SQL = `
  SELECT p.appid, p.region, p.currency, p.price_local, p.original_local, p.price_cny, p.original_cny,
         p.discount_pct, p.discount_end, p.is_free, p.fetched_at,
         g.name, g.name_cn, g.header, g.capsule, g.hero, g.genres, g.rating, g.review_count, g.review_pct,
         g.review_label, g.players, g.peak, g.lowest_cny, g.lowest_region, g.release_date, g.updated_at,
         g.short_desc
  FROM price p JOIN game g ON g.appid = p.appid`;

/** 取「好评率」（review_pct 优先，回落 rating） */
const RATING = `COALESCE(g.review_pct, g.rating, 0)`;

/** 选品结果 → 帖子卡片（快照字段精简，只带展示与分享必需项） */
export function cardOf(row) {
    const s = store.shape(row);
    if (!s) return null;
    const lowest = s.lowestCny;
    const isLowest = !!(lowest !== null && lowest !== undefined && s.discount > 0 && s.priceCny !== null
        && s.priceCny <= Number(lowest) + 0.011);
    const reviewLabel = s.reviewLabel || ratingLabel(s.rating);
    let shortDesc = row && row.short_desc ? String(row.short_desc).replace(/\s+/g, ' ').trim() : '';
    if (shortDesc.length > 90) shortDesc = shortDesc.slice(0, 88).trimEnd() + '…';
    return {
        appid: s.appid,
        title: s.title,
        titleEn: s.titleEn || null,
        header: s.header || null,
        hero: (row && row.hero) || null,
        genre: s.genre || null,
        genres: s.genres || [],
        priceCny: s.priceCny,
        originalCny: s.originalCny,
        discount: s.discount,
        isFree: s.isFree,
        rating: s.rating,
        reviewLabel: reviewLabel || null,
        reviewCount: s.reviewCount,
        players: s.players,
        lowestCny: lowest === undefined ? null : lowest,
        isLowest,
        discountEnd: s.discountEnd || null,
        shortDesc: shortDesc || null,
        releaseDate: s.releaseDate || null,
        steamUrl: `https://store.steampowered.com/app/${s.appid}/`,
        gameUrl: `game/${s.appid}`,
    };
}

function ratingLabel(pct) {
    if (pct === null || pct === undefined) return null;
    const n = Number(pct);
    if (n >= 95) return '好评如潮';
    if (n >= 85) return '特别好评';
    if (n >= 80) return '好评';
    if (n >= 70) return '多半好评';
    if (n >= 40) return '褒贬不一';
    return '差评';
}

/** 当前促销季语境：命中季节大促用「冬促/冬季特卖」，否则用通用「本周特惠」 */
export function eventContext(db, region = REGION) {
    let sw = null;
    try { sw = store.saleWindow(db, region); } catch (e) { sw = null; }
    const now = Date.now();
    if (sw && sw.matched && sw.end && Number(sw.end) > now) {
        const winter = /冬季|冬促/.test(sw.name) || sw.key === 'winter-2026';
        return {
            matched: true, key: sw.key, name: sw.name, end: sw.end,
            short: winter ? '冬促' : sw.badge.replace(/特卖|促销/g, '') || sw.badge,
            full: sw.name,
            saleTag: winter ? '冬促' : sw.badge,
            slugTag: sw.key || 'sale',
            year: new Date(sw.start || now).getFullYear(),
        };
    }
    const d = new Date(now);
    const y = d.getFullYear();
    const w = isoWeek(d);
    return {
        matched: false, key: null, end: null, short: '本周特惠', full: '本周特惠',
        saleTag: '特惠', slugTag: `weekly`, year: y, week: `w${String(w).padStart(2, '0')}`,
    };
}

function isoWeek(d) {
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const day = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return Math.ceil((((t - yearStart) / 86400000) + 1) / 7);
}

function pickRand(arr, rng) {
    return arr[Math.floor(rng() * arr.length) % arr.length];
}

const yuan = (n) => (n >= 100 || Number.isInteger(n) ? String(Math.round(n)) : n.toFixed(1).replace(/\.0$/, ''));

// ---------------------------------------------------------------------------
// 主题定义：选品 SQL + 文案模板
// 每个主题：key, name, slug(ev), defaultLimit, pick(db, ev, limit), title(ctx), subtitle(ctx), intro(ctx), tags(ctx)
// ctx = { n, ev, min, max, avgDisc, rng, top }
// ---------------------------------------------------------------------------
export const THEMES = {
    under10: {
        key: 'under10', name: '10元以下白菜价',
        slug: (ev) => `${ev.slugTag}${ev.matched ? '' : '-' + ev.year + '-' + ev.week}-under-10`,
        defaultLimit: 24,
        pick(db, limit) {
            return db.prepare(`${DEAL_SQL} WHERE ${BASE_WHERE} AND p.price_cny <= 10
                AND ${RATING} >= 80 AND g.review_count >= 300
                ORDER BY g.review_count DESC, p.price_cny ASC LIMIT ?`).all(REGION, limit).map(cardOf);
        },
        title: (c) => pickRand([
            `白菜价捡漏！Steam ${c.ev.full}「10元以下」佳作盘点，共${c.n}款`,
            `10元以下能买到什么好游戏？Steam ${c.ev.short}低价佳作盘点（${c.n}款）`,
            `一顿早餐钱买一款神作！Steam ${c.ev.short}「¥10以下」口碑佳作${c.n}款`,
        ], c.rng),
        subtitle: (c) => `${c.ev.full}进行中 · ${c.n} 款好评 80%+ 的 ¥10 以下佳作，最低只要 ¥${yuan(c.min)}`,
        intro: (c) => pickRand([
            `Steam ${c.ev.full}火热进行中，大批口碑佳作迎来骨折价，其中不少直接跌破了 10 元！\n\n这次按评测数从高到低整理了 ${c.n} 款「${c.ev.short} ¥10 以下」佳作，价格从 ¥${yuan(c.min)} 到 ¥${yuan(c.max)}，平均折扣 -${c.avgDisc}%，好评率全部 80%+。点开卡片即可直达 Steam 商店，来看看有没有你喜欢的吧～`,
            `冬促不一定要花大钱。我们把 Steam ${c.ev.full}里 ¥10 以下的打折游戏筛了一遍，挑出 ${c.n} 款口碑在线的作品：最便宜的只要 ¥${yuan(c.min)}，最高也不过 ¥${yuan(c.max)}，平均直接砍掉 ${c.avgDisc}%。\n\n榜单按 Steam 评测数排序，口碑越硬的越靠前；点卡片直达商店页，加愿望单、入手都方便。`,
        ], c.rng),
    },

    top_rated: {
        key: 'top_rated', name: '好评率 90%+ 折扣神作',
        slug: (ev) => `${ev.slugTag}${ev.matched ? '' : '-' + ev.year + '-' + ev.week}-top-rated`,
        defaultLimit: 20,
        pick(db, limit) {
            return db.prepare(`${DEAL_SQL} WHERE ${BASE_WHERE} AND p.discount_pct >= 30
                AND ${RATING} >= 90 AND g.review_count >= 1500
                ORDER BY p.discount_pct DESC, g.review_count DESC LIMIT ?`).all(REGION, limit).map(cardOf);
        },
        title: (c) => pickRand([
            `好评率90%+！Steam ${c.ev.short}口碑神作折扣盘点（${c.n}款）`,
            `好评如潮还要打折？Steam ${c.ev.short}「90%+ 好评」神作榜，共${c.n}款`,
            `闭眼入不踩雷！Steam ${c.ev.full}好评率 90% 以上的 ${c.n} 款折扣游戏`,
        ], c.rng),
        subtitle: (c) => `好评率 90%+ 且评测 1500 条以上 · ${c.n} 款，最高 -${c.topDisc}%`,
        intro: (c) => pickRand([
            `不想踩雷？最稳的办法就是看 Steam 好评率。我们从 ${c.ev.full}里筛出了 ${c.n} 款「好评率 90%+、评测 1500 条以上、折扣 30% 起」的真·口碑神作，最高直降 ${c.topDisc}%。\n\n好不好玩这件事，几十万玩家已经替你投票。点开卡片直达 Steam 商店，看看哪一款还没入库～`,
            `买游戏最怕什么？原价买完就打折，打折买了还不好玩。这份 Steam ${c.ev.short}清单帮你解决第二个问题：${c.n} 款好评率 90% 以上的折扣游戏，评测数全部过千，平均折扣 -${c.avgDisc}%。\n\n排序按折扣力度从高到低，遇到史低标签的就别犹豫太久了。`,
        ], c.rng),
    },

    deepest: {
        key: 'deepest', name: '骨折级最大折扣',
        slug: (ev) => `${ev.slugTag}${ev.matched ? '' : '-' + ev.year + '-' + ev.week}-deepest`,
        defaultLimit: 20,
        pick(db, limit) {
            return db.prepare(`${DEAL_SQL} WHERE ${BASE_WHERE} AND p.discount_pct >= 88 AND g.review_count >= 150
                ORDER BY p.discount_pct DESC, g.review_count DESC LIMIT ?`).all(REGION, limit).map(cardOf);
        },
        title: (c) => pickRand([
            `全场-90%起！Steam ${c.ev.short}「骨折价」史低盘点，共${c.n}款`,
            `直降90%是什么概念？Steam ${c.ev.short}最大折扣榜（${c.n}款）`,
            `钱包警报：Steam ${c.ev.short} ${c.n} 款骨折级折扣游戏，最高 -${c.topDisc}%`,
        ], c.rng),
        subtitle: (c) => `全部 -88% 起 · ${c.n} 款，最高 -${c.topDisc}%，其中 ${c.lowCount} 款刷新史低`,
        intro: (c) => pickRand([
            `要说 ${c.ev.full}最爽的时刻，还得是看到「-90%」的那一刻。下面这 ${c.n} 款游戏全部 -88% 起步，最高直降 ${c.topDisc}%，其中 ${c.lowCount} 款已经摸到（或刷平）历史最低价。\n\n标了「史低」的卡片就是目前入手最划算的时候；价格按国区折后价 ¥ 展示，点卡片直达 Steam 商店。`,
            `如果只冲折扣力度来，直接看这一份。Steam ${c.ev.short}里 -88% 起、且评测数 150 条以上的游戏共筛出 ${c.n} 款，平均直降 ${c.avgDisc}%，最低入手价只要 ¥${yuan(c.min)}。\n\n折扣虽猛，也别盲买——卡片上带评分和好评数，先看口碑再下手。`,
        ], c.rng),
    },

    indie: {
        key: 'indie', name: '独立游戏精选',
        slug: (ev) => `${ev.slugTag}${ev.matched ? '' : '-' + ev.year + '-' + ev.week}-indie`,
        defaultLimit: 20,
        pick(db, limit) {
            return db.prepare(`${DEAL_SQL} WHERE ${BASE_WHERE} AND g.genres LIKE '%Indie%'
                AND p.discount_pct >= 50 AND ${RATING} >= 85 AND g.review_count >= 500
                ORDER BY g.review_count DESC, p.discount_pct DESC LIMIT ?`).all(REGION, limit).map(cardOf);
        },
        title: (c) => pickRand([
            `小而美！Steam ${c.ev.short}独立精品折扣盘点（${c.n}款）`,
            `独立游戏爱好者集合！Steam ${c.ev.short} ${c.n} 款高口碑 Indie 折扣`,
            `小体量大快乐：Steam ${c.ev.short}独立游戏￥好价${c.n}款`,
        ], c.rng),
        subtitle: (c) => `Indie 标签 · 好评率 85%+ · 50% 以上折扣 · ${c.n} 款，最低 ¥${yuan(c.min)}`,
        intro: (c) => pickRand([
            `3A 玩多了，偶尔也要来点小而美的。我们筛出 ${c.n} 款 Steam ${c.ev.full}里有 Indie 标签、好评率 85% 以上、且折扣不低于 50% 的独立游戏——最低只要 ¥${yuan(c.min)}，平均折扣 -${c.avgDisc}%。\n\n按评测数排序，体量不大、口碑都被玩家们验证过。点卡片直达 Steam 商店看看合不合胃口～`,
            `独立游戏的好，玩过才知道。这份 Steam ${c.ev.short} Indie 清单共 ${c.n} 款：全部 5 折起，好评率 85%+，评测数 500 条以上，其中 ${c.lowCount} 款标着史低。\n\n适合当作通关 3A 之间的调剂，也适合囤在库里等周末。`,
        ], c.rng),
    },

    hot: {
        key: 'hot', name: '当前最火的打折游戏',
        slug: (ev) => `${ev.slugTag}${ev.matched ? '' : '-' + ev.year + '-' + ev.week}-hot`,
        defaultLimit: 15,
        pick(db, limit) {
            let rows = db.prepare(`${DEAL_SQL} WHERE ${BASE_WHERE} AND g.players IS NOT NULL AND g.players >= 1500
                AND p.discount_pct >= 20 AND ${RATING} >= 70
                ORDER BY g.players DESC, p.discount_pct DESC LIMIT ?`).all(REGION, limit).map(cardOf);
            if (rows.length < 8) {
                rows = db.prepare(`${DEAL_SQL} WHERE ${BASE_WHERE} AND (g.players >= 500 OR g.review_count >= 2000)
                    ORDER BY COALESCE(g.players, 0) DESC, g.review_count DESC LIMIT ?`).all(REGION, limit).map(cardOf);
            }
            return rows;
        },
        title: (c) => pickRand([
            `大家都在玩！Steam ${c.ev.short}实时热度最高的 ${c.n} 款打折游戏`,
            `人气即正义：Steam ${c.ev.short}当下最火的 ${c.n} 款折扣游戏`,
            `现在买正当时！Steam ${c.ev.short}在线人数最高的 ${c.n} 款打折游戏`,
        ], c.rng),
        subtitle: (c) => `按 Steam 实时在线人数排序 · ${c.n} 款正在打折，最高同时 ${c.topPlayers.toLocaleString('en-US')} 人在玩`,
        intro: (c) => pickRand([
            `不知道玩什么？看看大家现在都在玩什么。这份榜单按 Steam 实时在线人数排序，挑出 ${c.ev.full}里正在打折、同时在线最高的 ${c.n} 款游戏，最高同时在线 ${c.topPlayers.toLocaleString('en-US')} 人。\n\n人气高的游戏匹配快、社区活跃、攻略也多。点卡片直达 Steam 商店，挑一款加入今晚的游戏列表～`,
            `买打折游戏最怕「买了没人玩」。这 ${c.n} 款是 Steam ${c.ev.short}里人气最旺的折扣游戏：在线峰值全部 1500 人以上，最高同时在线 ${c.topPlayers.toLocaleString('en-US')} 人。\n\n跟着人群买通常不会错，平均折扣 -${c.avgDisc}%。`,
        ], c.rng),
    },
};

export const THEME_KEYS = Object.keys(THEMES);
/** 周更轮换池（5 选 3，按周序号轮换起点，逐步错开） */
export const WEEKLY_POOL = ['under10', 'top_rated', 'deepest', 'indie', 'hot'];

function ctxOf(games, ev, rng) {
    const prices = games.map((g) => g.priceCny).filter((x) => typeof x === 'number');
    const discs = games.map((g) => g.discount).filter((x) => typeof x === 'number');
    const players = games.map((g) => g.players || 0);
    const avg = (a) => (a.length ? Math.round((a.reduce((s, x) => s + x, 0) / a.length) * 10) / 10 : 0);
    return {
        n: games.length,
        ev,
        min: prices.length ? Math.min(...prices) : 0,
        max: prices.length ? Math.max(...prices) : 0,
        avgDisc: avg(discs),
        topDisc: discs.length ? Math.max(...discs) : 0,
        topPlayers: players.length ? Math.max(...players) : 0,
        lowCount: games.filter((g) => g.isLowest).length,
        rng,
    };
}

/**
 * 生成一篇汇总帖（不写库）。
 * opts: { theme, region?, limit?, rng?, ev?, slug?, title?, subtitle?, intro?, body?, now? }
 */
export function buildDigest(db, opts = {}) {
    const themeKey = opts.theme;
    const theme = THEMES[themeKey];
    if (!theme) throw new Error(`buildDigest: unknown theme "${themeKey}"（可选：${THEME_KEYS.join(' / ')}）`);
    const ev = opts.ev || eventContext(db, opts.region || REGION);
    let limit = Number(opts.limit) || theme.defaultLimit;
    limit = Math.max(3, Math.min(40, limit));
    let games = [];
    // 选品不足 8 条就逐步放宽条数重试一次（保证帖子有内容；还不够就报错而不是发空帖）
    for (let attempt = 0; attempt < 2; attempt++) {
        games = (theme.pick(db, limit) || []).filter(Boolean);
        if (games.length >= Math.min(8, limit)) break;
        limit = 40;
    }
    if (games.length < 3) throw new Error(`buildDigest: theme ${themeKey} 选品不足（${games.length} 条），放弃生成`);
    const rng = opts.rng || Math.random;
    const ctx = ctxOf(games, ev, rng);
    const title = opts.title || theme.title(ctx);
    const subtitle = opts.subtitle || theme.subtitle(ctx);
    const intro = opts.intro || theme.intro(ctx);
    const slugBase = opts.slug ? news.slugify(opts.slug) : theme.slug(ev);
    const top = games.find((g) => g.hero) || games[0];
    return {
        slugBase,
        title,
        subtitle,
        category: opts.category || 'digest',
        region: opts.region || REGION,
        tags: [ev.saleTag, theme.name, `${games.length}款`],
        cover: (top && (top.hero || top.header)) || null,
        intro,
        body: opts.body || '',
        games,
        gameCount: games.length,
    };
}

/** 把 buildDigest 结果写入 post 表；publishAt 不传则立即发布 */
export function publishDigest(db, digest, opts = {}) {
    const now = opts.now || Date.now();
    return news.insertPost(db, {
        ...digest,
        slug: opts.slug || news.uniqueSlug(db, digest.slugBase, opts.rng),
        publishAt: opts.publishAt == null ? now : opts.publishAt,
        source: opts.source || 'manual',
        skillVersion: news.SKILL_VERSION,
        now,
    });
}

/** 周更计划：按周序号轮换 3 个主题，并各自分配一个「随机但错开」的发布时间（默认未来 0.5h ~ 6 天内） */
export function planWeekly(db, opts = {}) {
    const now = opts.now || Date.now();
    const count = Math.max(1, Math.min(WEEKLY_POOL.length, Number(opts.count) || 3));
    const weekNo = Number.isFinite(opts.weekNo) ? opts.weekNo : Math.floor((now - Date.UTC(2026, 0, 5)) / (7 * 86400000));
    const start = ((weekNo % WEEKLY_POOL.length) + WEEKLY_POOL.length) % WEEKLY_POOL.length;
    const themes = [];
    for (let i = 0; i < count; i++) themes.push(WEEKLY_POOL[(start + i * 2) % WEEKLY_POOL.length]);
    const minDelayMin = opts.minDelayMin == null ? 30 : opts.minDelayMin;
    const maxDelayMin = opts.maxDelayMin == null ? 6 * 24 * 60 : opts.maxDelayMin; // 6 天
    const span = Math.max(count, maxDelayMin - minDelayMin);
    const rng = opts.rng || Math.random;
    const plan = [];
    for (let i = 0; i < count; i++) {
        const bLo = minDelayMin + Math.floor((i * span) / count);
        const bHi = minDelayMin + Math.floor(((i + 1) * span) / count) - 90;
        const publishAt = news.pickPublishAt(db, {
            now, minDelayMin: bLo, maxDelayMin: Math.max(bLo + 30, bHi), gapMin: 45,
            rng: opts.rng ? rng : Math.random,
        });
        plan.push({ theme: themes[i], publishAt });
    }
    return { weekNo, themes, plan };
}

/**
 * 周更执行：生成并入库 count 篇帖子（不立即发布，publish_at 随机落在未来几天内）。
 * 返回入库后的帖子摘要数组。lead 供日志打印。
 */
export function runWeekly(db, opts = {}) {
    const now = opts.now || Date.now();
    const rng = opts.rng || news.createRng(opts.seed != null ? opts.seed : (now ^ 0x5f3759df));
    news.ensureNewsSchema(db);
    const { weekNo, plan } = planWeekly(db, { now, count: opts.count || 3, rng, minDelayMin: opts.minDelayMin, maxDelayMin: opts.maxDelayMin, weekNo: opts.weekNo });
    const ev = eventContext(db, opts.region || REGION);
    const out = [];
    for (let i = 0; i < plan.length; i++) {
        const item = plan[i];
        let digest;
        try {
            digest = buildDigest(db, { theme: item.theme, rng: news.createRng((weekNo + 1) * 131 + i * 17 + 7), ev });
        } catch (e) {
            out.push({ theme: item.theme, error: e.message });
            continue;
        }
        if (opts.dryRun) {
            const slug = news.uniqueSlug(db, digest.slugBase, rng);
            out.push({
                theme: item.theme, slug, title: digest.title, publishAt: item.publishAt,
                publishAtIso: new Date(item.publishAt).toISOString(), gameCount: digest.gameCount,
                url: `news/${slug}`, dryRun: true,
            });
            continue;
        }
        const post = publishDigest(db, digest, {
            publishAt: item.publishAt, source: opts.source || 'weekly', rng, now,
        });
        if (post.deduped) {
            // 内容唯一性：同标题 / 同导语 / 同内容指纹的帖子已存在 → 自动任务跳过，不重复发送
            out.push({
                theme: item.theme, skipped: true, reason: 'duplicate-' + (post.dedupeReason || 'content'),
                duplicateOf: post.slug, title: digest.title, gameCount: digest.gameCount,
            });
            continue;
        }
        out.push({
            theme: item.theme, slug: post.slug, title: post.title, publishAt: post.publishAt,
            publishAtIso: new Date(post.publishAt).toISOString(), gameCount: post.gameCount, url: post.url,
        });
    }
    if (!opts.dryRun) {
        try {
            db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
                .run('digest_last_run', JSON.stringify({ at: now, weekNo, count: out.length, items: out }));
        } catch (e) { /* meta 不可写不影响发帖 */ }
    }
    return { weekNo, ev, items: out };
}

export default {
    THEMES, THEME_KEYS, WEEKLY_POOL, cardOf, eventContext, buildDigest, publishDigest, planWeekly, runWeekly, isoWeek,
};