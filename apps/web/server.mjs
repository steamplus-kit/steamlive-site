#!/usr/bin/env bun
'use strict';
/**
 * SteamLive · 公开促销聚合站（跨平台：Windows / Linux / macOS）
 * ===========================================================================
 * 零外部依赖 Bun HTTP 服务：静态页面 + JSON API，路径前缀默认 /steamlive（--base 可调）。
 *
 * 用法（推荐用环境变量或项目根目录 .env 配置，避免密钥暴露在进程命令行中）：
 *   bun apps/web/server.mjs [--port=19001] [--host=127.0.0.1] [--base=/steamlive]
 *                           [--db=<读模型库路径>] [--hub=<主库路径>]
 *
 * 默认数据库路径：<项目目录>/data/steamlive.sqlite 与 <项目目录>/data/hub.sqlite
 * API 防护：支持 STEAMLIVE_API_TOKEN（Bearer/X-API-Key）与 STEAMLIVE_API_SECRET
 *          （绑定 IP+UA 的 HMAC 短期票据），并支持按客户端 IP 限流与同源校验。
 *
 * 纪律：
 *   · 读不到数据就如实返回 503 not_ready，绝不返回假数据。
 *   · 请求期不写业务状态；不向外回显服务器文件路径、SQL 错误或内部堆栈。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import store from '@steamlive/core/store';
import tags from '@steamlive/core/tags';
import * as news from '@steamlive/core/news';
import { resolveConfig, parseFlags } from '@steamlive/core/config';
import { pushMetaTags, proxyPriceAlertRss, proxyPriceAlertSubscribe } from '@steamlive/core/price-alert-push';
import {
    safeEqual, clientIp, issueTicket, verifyTicket, RateLimiter, isOriginAllowed,
} from '@steamlive/core/security';
import { FX_ASSET_FILES } from '@steamlive/fx';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const flags = parseFlags();
const CFG = resolveConfig(flags);

const PORT = CFG.PORT;
const HOST = CFG.HOST;
const BASE = CFG.BASE;
const DB_FILE = CFG.DB_FILE;
// 只读：锁区名单（region_blocked）与元数据来自可选主库；缺失时锁区页自动降级
const HUB_FILE = CFG.HUB_FILE;
const TAGS_DB = CFG.TAGS_DB;
tags.configure({ file: TAGS_DB });
const LOG_FILE = CFG.LOG_FILE;
const PUBLIC_DIR = path.join(__dirname, 'public');
const STARTED_AT = Date.now();
const CACHE_TTL = CFG.CACHE_TTL_MS;
const AUTH_ENABLED = Boolean(CFG.API_TOKEN || CFG.API_SECRET);

const apiLimiter = new RateLimiter({ limit: CFG.RATE_LIMIT_RPM });
const ticketLimiter = new RateLimiter({ limit: CFG.TICKET_RATE_LIMIT_RPM });

// ---------------------------------------------------------------------------
// 日志
// ---------------------------------------------------------------------------
function log(line) {
    const text = `[${new Date().toISOString()}] ${line}`;
    console.log(text);
    if (LOG_FILE) {
        try { fs.appendFileSync(LOG_FILE, text + '\n'); } catch (e) { /* ignore */ }
    }
}

// ---------------------------------------------------------------------------
// 缓存（按 URL，默认 60s）—— stale-while-revalidate + 单飞后台刷新
//   · 命中且未过期：直接返回内存里的结果（亚毫秒，不落库、不序列化重建）
//   · 命中但已过期：先把旧值原样返回（用户不等待），后台 setImmediate 单飞重算一次后替换
//     上一版过期后是「同步重算」—— 谁撞上过期谁等全量查询（regionOverview / 跨区聚合 1~4s）
//   · 未命中：同步算一次放进缓存（正常流量下只有启动后首轮，且启动已有预热）
// ---------------------------------------------------------------------------
const cache = new Map();
const cacheStats = { hits: 0, stale: 0, misses: 0, refreshes: 0, errors: 0 };
let newsSchemaReady = false;
function cached(key, fn) {
    const hit = cache.get(key);
    const now = Date.now();
    if (hit) {
        if (now - hit.at < CACHE_TTL) { cacheStats.hits += 1; return hit.value; }
        cacheStats.stale += 1;
        if (!hit.refreshing) {
            hit.refreshing = true;
            setImmediate(() => {
                try {
                    hit.value = fn();
                    hit.at = Date.now();
                    cacheStats.refreshes += 1;
                } catch (e) {
                    cacheStats.errors += 1;
                    log(`cache refresh failed [${key}]: ${e && e.message || e}`);
                } finally {
                    hit.refreshing = false;
                }
            });
        }
        return hit.value;
    }
    cacheStats.misses += 1;
    const value = fn();
    cache.set(key, { at: now, value, refreshing: false });
    if (cache.size > 400) {
        const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 100);
        for (const [k] of oldest) cache.delete(k);
    }
    return value;
}

// ---------------------------------------------------------------------------
// 响应工具
// ---------------------------------------------------------------------------
function sendJson(req, res, status, obj, extraHeaders = {}, privateCache = false) {
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    // 只有 200 才允许浏览器缓存；401/404/405/429/500/503 一律 no-store
    sendBuffer(req, res, status, body, 'application/json; charset=utf-8', status === 200 ? 60 : 0, extraHeaders, privateCache);
}

function sendBuffer(req, res, status, body, type, cacheSeconds, extraHeaders = {}, privateCache = false) {
    const cc = cacheSeconds > 0
        ? (type.startsWith('application/json')
            ? (privateCache ? `private, max-age=${cacheSeconds}` : `public, max-age=${cacheSeconds}, stale-while-revalidate=300`)
            : `public, max-age=${cacheSeconds}`)
        : 'no-store';
    const headers = {
        'Content-Type': type,
        'Cache-Control': cc,
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        ...(type.startsWith('application/json') ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
        ...extraHeaders,
    };
    const accept = String(req.headers['accept-encoding'] || '');
    if (accept.includes('gzip') && body.length > 1024 && /json|javascript|css|html/.test(type)) {
        const gz = zlib.gzipSync(body);
        headers['Content-Encoding'] = 'gzip';
        headers['Content-Length'] = gz.length;
        res.writeHead(status, headers);
        res.end(req.method === 'HEAD' ? undefined : gz);
        return;
    }
    headers['Content-Length'] = body.length;
    res.writeHead(status, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
}

// 模板缓存：按 mtime 失效，避免每个页面请求都读盘
const tplCache = new Map();
function loadTemplate(name) {
    const file = path.join(PUBLIC_DIR, name);
    let st;
    try { st = fs.statSync(file); } catch (e) { return null; }
    const hit = tplCache.get(name);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.html;
    const html = fs.readFileSync(file, 'utf8');
    tplCache.set(name, { mtimeMs: st.mtimeMs, size: st.size, html });
    return html;
}

function htmlPage(req, res, name, opts = {}) {
    const tpl = loadTemplate(name);
    if (tpl === null) {
        sendBuffer(req, res, 500, Buffer.from('service error', 'utf8'), 'text/plain; charset=utf-8', 0);
        return;
    }
    const authMeta = CFG.API_SECRET ? '<meta name="sl-auth" content="ticket">' : '';
    const pushMeta = pushMetaTags({ botUsername: CFG.PUSH_TELEGRAM_BOT, rssBase: CFG.PUSH_RSS_BASE });
    const html = tpl
        .replace(/__BASE__/g, BASE + '/')
        .replace(/__TITLE__/g, escapeHtml(opts.title || 'SteamLive 特惠雷达 · Steam 特惠排行、热卖折扣与地区低价'))
        .replace(/__DESC__/g, escapeHtml(opts.desc || 'Steam 季节特卖活动、折扣排行、热卖打折、14 区低价对照与锁区游戏名单'))
        .replace(/__HEAD__/g, authMeta + pushMeta + (opts.head || ''));
    sendBuffer(req, res, opts.status || 200, Buffer.from(html, 'utf8'), 'text/html; charset=utf-8', 0);
}

function escapeHtml(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ---------------------------------------------------------------------------
// API 鉴权与限流
// ---------------------------------------------------------------------------
function hasValidApiToken(req) {
    if (!CFG.API_TOKEN) return false;
    const auth = String(req.headers.authorization || '');
    const m = auth.match(/^Bearer\s+(.+)$/i);
    const bearer = m ? m[1].trim() : '';
    const keyHeader = String(req.headers['x-api-key'] || '').trim();
    return Boolean((bearer && safeEqual(bearer, CFG.API_TOKEN)) || (keyHeader && safeEqual(keyHeader, CFG.API_TOKEN)));
}

function checkApiAuth(req, ip) {
    if (!AUTH_ENABLED) return { ok: true };
    if (hasValidApiToken(req)) return { ok: true, via: 'token' };
    if (CFG.API_SECRET) {
        if (!isOriginAllowed(req, { trustProxy: CFG.TRUST_PROXY, allowedOrigins: CFG.ALLOWED_ORIGINS })) {
            return { ok: false, status: 403, error: 'forbidden' };
        }
        const ticket = req.headers['x-api-ticket'];
        const v = verifyTicket(ticket, { secret: CFG.API_SECRET, ip, ua: req.headers['user-agent'] || '' });
        if (v.ok) return { ok: true, via: 'ticket' };
    }
    return { ok: false, status: 401, error: 'unauthorized' };
}

/** 票据签发接口：需配置 API_SECRET；默认拒绝裸 curl 与跨站请求，限制每 IP 签发频率。 */
function handleTicketIssue(req, res, ip) {
    if (!CFG.API_SECRET) {
        sendJson(req, res, 404, { error: 'not_found' });
        return;
    }
    const rl = ticketLimiter.hit('ticket:' + ip);
    if (!rl.ok) {
        sendJson(req, res, 429, { error: 'rate_limited' }, { 'Retry-After': String(rl.retryAfterSec) });
        return;
    }
    if (!isOriginAllowed(req, { trustProxy: CFG.TRUST_PROXY, allowedOrigins: CFG.ALLOWED_ORIGINS, requireBrowserHeaders: true })) {
        sendJson(req, res, 403, { error: 'forbidden' });
        return;
    }
    const issued = issueTicket({
        secret: CFG.API_SECRET,
        ttlSec: CFG.TICKET_TTL_SEC,
        ip,
        ua: req.headers['user-agent'] || '',
    });
    sendJson(req, res, 200, issued, { 'Cache-Control': 'no-store' }, true);
}

function isPathInside(baseDir, candidate) {
    let b = path.resolve(baseDir);
    let c = path.resolve(candidate);
    if (process.platform === 'win32') { b = b.toLowerCase(); c = c.toLowerCase(); }
    const rel = path.relative(b, c);
    return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function numParam(raw, fallback, min, max) {
    if (raw === null || raw === undefined || raw === '' || raw === true) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(n)));
}

function floatParam(raw, fallback, min, max) {
    if (raw === null || raw === undefined || raw === '' || raw === true) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

// ---------------------------------------------------------------------------
// 请求处理
// ---------------------------------------------------------------------------
function handle(req, res) {
    const t0 = Date.now();
    let url;
    let pathname;
    try {
        url = new URL(req.url, `http://${String(req.headers.host || 'localhost').replace(/[^a-zA-Z0-9.:[\]-]/g, '') || 'localhost'}`);
        pathname = decodeURIComponent(url.pathname);
    } catch (e) {
        sendJson(req, res, 400, { error: 'bad_request' });
        return;
    }
    if (pathname.includes('\0')) {
        sendJson(req, res, 400, { error: 'bad_request' });
        return;
    }
    const inBase = pathname === BASE || pathname.startsWith(BASE + '/');
    if (BASE && !inBase) {
        // 反代未保留前缀时的兜底
        pathname = BASE + (pathname.startsWith('/') ? pathname : '/' + pathname);
    }
    const sub = BASE && (pathname === BASE || pathname.startsWith(BASE + '/'))
        ? (pathname.slice(BASE.length) || '/')
        : pathname;
    const route = sub === '' ? '/' : sub;

    const isSubscribeEndpoint = route === '/price-alert/subscribe';
    if (!isSubscribeEndpoint && req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(req, res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
        return;
    }

    // ---- 降价订阅入口页与严格白名单 RSS 只读反代（不触碰 SQLite，不代理任何管理 API） ----
    if (route === '/price-alert' || route === '/price-alert.html') {
        htmlPage(req, res, 'price-alert.html', {
            title: '降价订阅提醒 · SteamLive',
            desc: 'Telegram Bot / RSS / Discord Webhook 订阅 Steam 促销、史低、限时免费与愿望单降价',
        });
        log(`200 ${route} ${Date.now() - t0}ms`);
        return;
    }
    if (route === '/price-alert/subscribe') {
        proxyPriceAlertSubscribe({ req, res, pushPort: CFG.PUSH_PORT, timeoutMs: 12000, logger: log }).catch(() => {
            if (!res.writableEnded) sendJson(req, res, 502, { error: 'subscribe_unavailable', message: '订阅服务暂时不可用' });
        });
        return;
    }
    if (route.startsWith('/price-alert/')) {
        proxyPriceAlertRss({ req, res, route, pushPort: CFG.PUSH_PORT, timeoutMs: 5000, logger: log }).catch((e) => {
            log(`price-alert proxy error: ${e && e.message || e}`);
            if (!res.writableEnded) {
                try { sendJson(req, res, 502, { error: 'price_alert_upstream_error', message: '订阅推送服务暂时不可用' }); } catch (e2) { /* ignore */ }
            }
        });
        return;
    }

    // API 鉴权与限流放在打开数据库 / 业务计算之前，尽早拦截未授权与高频请求
    if (route.startsWith('/api/')) {
        const ip = clientIp(req, CFG.TRUST_PROXY);
        if (route === '/api/auth/ticket') {
            handleTicketIssue(req, res, ip);
            return;
        }
        const rl = apiLimiter.hit(ip);
        if (!rl.ok) {
            sendJson(req, res, 429, { error: 'rate_limited' }, { 'Retry-After': String(rl.retryAfterSec) });
            log(`429 ${route} rate_limited ${Date.now() - t0}ms`);
            return;
        }
        const auth = checkApiAuth(req, ip);
        if (!auth.ok) {
            sendJson(req, res, auth.status, { error: auth.error },
                auth.status === 401 ? { 'WWW-Authenticate': 'Bearer realm="steamlive-api"' } : {});
            log(`${auth.status} ${route} ${Date.now() - t0}ms`);
            return;
        }
    }

    let db;
    try {
        // 缺文件不能交给 sqlite 去「创建一个空库」—— 那会让站点看起来就绪但全是空数据
        if (!fs.existsSync(DB_FILE)) {
            if (route === '/health') {
                sendJson(req, res, 200, {
                    ok: true, ready: false, base: BASE, ...(CFG.HEALTH_DETAIL ? { db: DB_FILE } : {}), reason: 'db_missing',
                    uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
                });
                return;
            }
            sendJson(req, res, 503, { error: 'db_unavailable', message: '数据服务尚未就绪，请稍后再试' });
            return;
        }
        db = store.open(DB_FILE);
        store.openHub(HUB_FILE);
    } catch (e) {
        log(`DB open failed: ${e.message}`);
        sendJson(req, res, 503, { error: 'db_unavailable', message: '数据服务暂时不可用，请稍后再试' });
        return;
    }
    const ready = store.ready(db);
    if (ready && !newsSchemaReady) {
        // 资讯帖子表是幂等 DDL：站点启动时补建一次（--noWarm 模式下也要保证 /api/news 可用）
        try { news.ensureNewsSchema(db); newsSchemaReady = true; } catch (e) { /* 缺表时资讯接口退化为空列表 */ }
    }

    // ---- 健康探针（永不被缓存） ----
    if (route === '/health') {
        let meta = {};
        let counts = {};
        if (ready) {
            try {
                meta = store.readMeta(db);
                const row = db.prepare('SELECT (SELECT COUNT(*) FROM game) games, (SELECT COUNT(*) FROM price) prices').get();
                counts = { games: row.games, prices: row.prices };
                const ps = news.postStats(db);
                if (ps) { counts.posts = ps.published; counts.postsScheduled = ps.scheduled; }
                // 首页「免费游戏 / 即将上线」两栏的数据量（读模型 free_game / upcoming 表；老库缺表时不报） 
                try {
                    counts.free = db.prepare('SELECT COUNT(*) c FROM free_game').get().c;
                    counts.upcoming = db.prepare('SELECT COUNT(*) c FROM upcoming').get().c;
                } catch (e) { /* 缺表忽略 */ }
                try {
                    const hub = store.openHub(HUB_FILE);
                    if (hub) counts.locked = hub.prepare('SELECT COUNT(*) c FROM region_blocked').get().c;
                } catch (e) { /* 锁区计数缺失不影响探针 */ }
            } catch (e) { /* ignore */ }
        }
        sendJson(req, res, 200, {
            ok: true,
            ready,
            base: BASE,
            uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
            ...(CFG.HEALTH_DETAIL ? { db: DB_FILE } : {}),
            lastRun: meta.last_run_iso || null,
            counts,
            cache: {
                entries: cache.size,
                ttlSec: Math.round(CACHE_TTL / 1000),
                ...cacheStats,
                warmDone: warmState.done,
                warmMs: warmState.ms || null,
            },
        });
        log(`200 ${route} ${Date.now() - t0}ms`);
        return;
    }

    // ---- 静态资源 ----
    if (route.startsWith('/assets/')) {
        serveStatic(req, res, route, t0);
        return;
    }

    // ---- API ----
    if (route.startsWith('/api/')) {
        if (!ready) {
            sendJson(req, res, 503, { error: 'not_ready', message: '数据准备中，请稍后再试' }, {}, AUTH_ENABLED);
            log(`503 ${route} ${Date.now() - t0}ms (not ready)`);
            return;
        }
        try {
            const payload = api(route, url.searchParams, db);
            if (payload === undefined) {
                sendJson(req, res, 404, { error: 'not_found' });
            } else {
                sendJson(req, res, 200, payload, {}, AUTH_ENABLED);
            }
        } catch (e) {
            log(`500 ${route} ${e && e.stack ? e.stack : e}`);
            sendJson(req, res, 500, { error: 'internal_error' }, {}, AUTH_ENABLED);
        }
        log(`api ${route} ${Date.now() - t0}ms`);
        return;
    }

    // ---- 页面 ----
    if (route === '/' || route === '/index.html') {
        htmlPage(req, res, 'index.html', { status: ready ? 200 : 200 });
        log(`200 ${route} ${Date.now() - t0}ms`);
        return;
    }
    if (route === '/random' || route === '/random.html' || route === '/random/') {
        htmlPage(req, res, 'random.html', {
            title: '随机折扣推荐 · 按喜好类型抽 Steam 打折游戏 · SteamLive',
            desc: 'Steam 随机折扣推荐：从当前区打折游戏随机抽取，或勾选喜好类型按类型推荐，自动记住喜好，换一批继续抽',
        });
        log(`200 ${route}`);
        return;
    }
    if (route === '/deals' || route === '/deals.html') { htmlPage(req, res, 'deals.html'); log(`200 ${route}`); return; }
    if (route === '/rank' || route === '/rank.html') { htmlPage(req, res, 'rank.html'); log(`200 ${route}`); return; }
    if (route === '/region' || route === '/region.html') { htmlPage(req, res, 'region.html'); log(`200 ${route}`); return; }
    if (route === '/fx' || route === '/fx.html') {
        htmlPage(req, res, 'fx.html', {
            title: '汇率换算与报价评估 · SteamLive',
            desc: 'Steam 多币种汇率换算：即期中间价 + Steam 参考价双锚点、充值报价公平性评估、全币种看板与本区折算快照',
        });
        log(`200 ${route}`);
        return;
    }
    if (route === '/locked' || route === '/locked.html') {
        htmlPage(req, res, 'locked.html', {
            title: '锁区游戏 · 国区未售与外区价格 · SteamLive',
            desc: 'Steam 国区未售（锁区）游戏名单：国区不可购 / 已停售 / 区域变体，附外区实时价格对照',
        });
        log(`200 ${route}`);
        return;
    }
    if (route === '/news' || route === '/news/' || route === '/news.html') {
        htmlPage(req, res, 'news.html', {
            title: '特惠资讯 · 折扣汇总帖 · SteamLive',
            desc: 'Steam 特卖折扣汇总：每周自动整理的折扣游戏清单、冬促盘点与史低精选，帖子可直达 Steam 商店',
        });
        log(`200 ${route}`);
        return;
    }
    const nm = route.match(/^\/news\/([a-z0-9][a-z0-9-]{1,80})\/?$/);
    if (nm) {
        const slug = nm[1];
        let post = null;
        if (ready) {
            try { post = news.getPost(db, slug); } catch (e) { post = null; }
        }
        if (!post) {
            htmlPage(req, res, 'post.html', {
                status: 404,
                title: '帖子不存在或尚未到发布时间 · SteamLive 资讯',
                desc: '这篇折扣汇总帖不存在，或还未到定时发布时间',
                head: '<meta name="sl-missing" content="1"><meta name="robots" content="noindex">',
            });
            log(`404 ${route}`);
            return;
        }
        const pageUrl = `${BASE}/news/${post.slug}`;
        const desc = post.subtitle || post.excerpt || post.title;
        const cover = post.cover ? `<meta property="og:image" content="${escapeHtml(post.cover)}">` : '';
        htmlPage(req, res, 'post.html', {
            title: `${post.title} · SteamLive 资讯`,
            desc,
            head: `<meta name="sl-slug" content="${escapeHtml(post.slug)}">`
                + `<link rel="canonical" href="${escapeHtml(pageUrl)}">`
                + `<meta property="og:type" content="article">`
                + `<meta property="og:title" content="${escapeHtml(post.title)}">`
                + `<meta property="og:description" content="${escapeHtml(desc)}">`
                + `${cover}`,
        });
        log(`200 ${route} ${Date.now() - t0}ms`);
        return;
    }
    const gm = route.match(/^\/game\/(\d{1,12})\/?$/);
    if (gm) {
        let title = null;
        let desc = null;
        if (ready) {
            try {
                const g = store.game(db, Number(gm[1]));
                if (g) {
                    title = `${g.title} · 全区价格与折扣 · SteamLive`;
                    desc = g.shortDesc || `${g.title} 在 Steam 各区的现价、折扣与史低`;
                }
            } catch (e) { /* ignore */ }
        }
        htmlPage(req, res, 'game.html', {
            title,
            desc,
            head: `<meta name="sl-appid" content="${gm[1]}">`,
        });
        log(`200 ${route} ${Date.now() - t0}ms`);
        return;
    }

    sendBuffer(req, res, 404, Buffer.from('404 — ' + route, 'utf8'), 'text/plain; charset=utf-8', 0);
    log(`404 ${route}`);
}

function api(route, qs, db) {
    const region = store.normalizeRegion(qs.get('region') || 'cn');
    if (route === '/api/meta') {
        return cached('meta', () => {
            const meta = store.readMeta(db);
            return {
                lastRun: meta.last_run_iso || null,
                stats: safeParse(meta.stats),
                regions: store.listRegions(db),
                overview: store.regionOverview(db),
            };
        });
    }
    if (route === '/api/home') {
        return cached('home:' + region, () => {
            const h = store.home(db, { region });
            let latestNews = [];
            try { latestNews = news.latestPosts(db, Date.now(), 3); } catch (e) { latestNews = []; }
            return { ...h, news: latestNews };
        });
    }
    if (route === '/api/news') {
        const opts = {
            page: numParam(qs.get('page'), 1, 1, 100000),
            size: numParam(qs.get('size'), 12, 1, 30),
            category: (qs.get('category') || '').slice(0, 24),
        };
        return cached('news:' + JSON.stringify(opts), () => news.listPosts(db, { ...opts, now: Date.now() }));
    }
    const pm = route.match(/^\/api\/news\/([a-z0-9][a-z0-9-]{1,80})$/);
    if (pm) {
        const slug = pm[1];
        const post = cached('post:' + slug, () => news.getPost(db, slug, { now: Date.now() }) || null);
        return post || undefined;
    }
    if (route === '/api/tags') {
        return tags.catalog({ mainDbFile: DB_FILE, targetDeals: tagTargetDealsCount(db) });
    }
    if (route === '/api/deals') {
        const opts = {
            region,
            minDiscount: floatParam(qs.get('minDiscount'), 0, 0, 100),
            maxDiscount: floatParam(qs.get('maxDiscount'), null, 0, 100),
            lowOnly: qs.get('lowOnly') === '1' ? '1' : '',
            tags: (qs.get('tags') || '').slice(0, 240),
            tagMode: qs.get('tagMode') === 'any' ? 'any' : 'all',
            excludeTags: (qs.get('excludeTags') || '').slice(0, 240),
            tagGroups: (qs.get('tagGroups') || '').slice(0, 200),
            q: (qs.get('q') || '').slice(0, 60),
            genre: (qs.get('genre') || '').slice(0, 20),
            maxPrice: floatParam(qs.get('maxPrice'), null, 0, 1e9),
            minRating: floatParam(qs.get('minRating'), null, 0, 100),
            sort: (qs.get('sort') || 'hot').slice(0, 16),
            page: numParam(qs.get('page'), 1, 1, 100000),
            size: numParam(qs.get('size'), 60, 1, 120),
        };
        const key = 'deals:' + JSON.stringify(opts);
        return cached(key, () => store.deals(db, opts));
    }
    if (route === '/api/random') {
        // 不放进通用响应缓存：牌堆本身在 store 内按 (数据快照, 条件, seed) 记忆化，无需再存一份结果
        return store.randomPicks(db, {
            region,
            mode: qs.get('mode') === 'type' ? 'type' : 'all',
            tags: (qs.get('tags') || '').slice(0, 240),
            tagMode: qs.get('tagMode') === 'all' ? 'all' : 'any',
            minDiscount: floatParam(qs.get('minDiscount'), 0, 0, 95),
            seed: numParam(qs.get('seed'), 1, 1, 2147483647),
            offset: numParam(qs.get('offset'), 0, 0, 1000000),
            size: numParam(qs.get('size'), 24, 1, 24),
        });
    }
    if (route === '/api/rank') {
        const opts = {
            region,
            type: (qs.get('type') || 'players').slice(0, 16),
            limit: numParam(qs.get('limit'), 50, 1, 200),
        };
        return cached('rank:' + JSON.stringify(opts), () => store.rank(db, opts));
    }
    if (route === '/api/regions') {
        return cached('regions', () => ({ items: store.regionOverview(db), regions: store.listRegions(db) }));
    }
    if (route === '/api/fx') {
        return cached('fx', () => {
            let items = [];
            try {
                items = db.prepare('SELECT ccy, cny_per_unit, updated_at FROM fx ORDER BY cny_per_unit DESC').all()
                    .map((r) => ({ ccy: r.ccy, cnyPerUnit: r.cny_per_unit, updatedAt: r.updated_at ?? null }));
            } catch (e) { items = []; }
            return {
                items,
                updatedAt: items.length ? Math.max(...items.map((x) => x.updatedAt || 0)) || null : null,
            };
        });
    }
    if (route === '/api/region-lows') {
        const base = store.normalizeRegion(qs.get('base') || region);
        const limit = numParam(qs.get('limit'), 24, 1, 60);
        return cached('rlows:' + base + ':' + limit, () => store.regionLowlights(db, { base, limit }));
    }
    const gm = route.match(/^\/api\/game\/(\d{1,12})$/);
    if (gm) {
        return cached('game:' + gm[1], () => {
            const g = store.game(db, Number(gm[1]));
            if (!g) return { error: 'not_found', appid: Number(gm[1]) };
            return g;
        });
    }
    if (route === '/api/locked') {
        const opts = {
            q: (qs.get('q') || '').slice(0, 60),
            category: (qs.get('category') || '').slice(0, 24),
            genre: (qs.get('genre') || '').slice(0, 20),
            tags: (qs.get('tags') || '').slice(0, 240),
            tagMode: qs.get('tagMode') === 'any' ? 'any' : 'all',
            excludeTags: (qs.get('excludeTags') || '').slice(0, 240),
            tagGroups: (qs.get('tagGroups') || '').slice(0, 200),
            sort: (qs.get('sort') || 'price').slice(0, 16),
            priced: qs.get('priced') === '1' ? '1' : '',
            page: numParam(qs.get('page'), 1, 1, 100000),
            size: numParam(qs.get('size'), 24, 1, 120),
        };
        return cached('locked:' + JSON.stringify(opts), () => store.locked(db, opts));
    }
    if (route === '/api/search') {
        const q = (qs.get('q') || '').trim().slice(0, 40);
        if (!q) return { items: [] };
        const rows = db.prepare(`SELECT p.appid, g.name, g.name_cn, p.price_cny, p.discount_pct, g.header
            FROM game g LEFT JOIN price p ON p.appid=g.appid AND p.region=?
            WHERE g.name LIKE ? OR g.name_cn LIKE ? ORDER BY g.review_count DESC LIMIT 20`)
            .all(store.normalizeRegion(region), `%${q}%`, `%${q}%`);
        return { q, items: rows };
    }
    return undefined;
}

function safeParse(s) {
    try { return JSON.parse(s); } catch (e) { return null; }
}

const STATIC_EXT_ALLOW = new Set(['.css', '.js', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico', '.woff2']);

function serveStatic(req, res, route, t0) {
    const rel = route.replace(/^\/+/, '');
    const sharedAsset = FX_ASSET_FILES.get(rel);
    const file = sharedAsset || path.resolve(PUBLIC_DIR, rel);
    const ext = path.extname(file).toLowerCase();
    if ((!sharedAsset && !isPathInside(PUBLIC_DIR, file)) || !STATIC_EXT_ALLOW.has(ext) || rel.includes('\0')) {
        sendBuffer(req, res, 403, Buffer.from('forbidden', 'utf8'), 'text/plain; charset=utf-8', 0);
        return;
    }
    fs.readFile(file, (err, buf) => {
        if (err) {
            sendBuffer(req, res, 404, Buffer.from('404', 'utf8'), 'text/plain; charset=utf-8', 0);
            return;
        }
        const ext = path.extname(file).toLowerCase();
        const type = {
            '.css': 'text/css; charset=utf-8',
            '.js': 'text/javascript; charset=utf-8',
            '.svg': 'image/svg+xml',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.webp': 'image/webp',
            '.ico': 'image/x-icon',
            '.woff2': 'font/woff2',
            '.json': 'application/json; charset=utf-8',
        }[ext] || 'application/octet-stream';
        const cacheSeconds = ext === '.css' || ext === '.js' ? 300 : 3600;
        sendBuffer(req, res, 200, buf, type, cacheSeconds);
        log(`200 ${route} ${Date.now() - t0}ms`);
    });
}

// ---------------------------------------------------------------------------
// 启动预热：把首页 / 折扣中心 / 排行榜 / 地区低价 / 锁区页 首屏要的 API 提前算进缓存
//   · 逐个 setImmediate 串行执行，不阻塞事件循环，启动后第一批请求也直接命中内存缓存
//   · 只在启动时跑一次（不是请求期）；--noWarm=1 / STEAMLIVE_NO_WARM=1 可关闭（测试用）
//   · 启动时顺带 ensureIndexes：幂等建覆盖索引 ix_price_disc_min（缺索引时跨区聚合要 1.2s+）
// ---------------------------------------------------------------------------
const NO_WARM = CFG.NO_WARM;
const warmState = { done: false, tasks: 0, total: 0, ms: null };

function warmList() {
    return [
        ['/api/meta', {}],
        ['/api/home', { region: 'cn' }],
        ['/api/region-lows', { base: 'cn', limit: '24' }],
        ['/api/locked', { sort: 'discount', page: '1', size: '36', priced: '1' }],
        ['/api/locked', { sort: 'price', page: '1', size: '48' }],
        ['/api/deals', { region: 'cn', sort: 'discount', page: '1', size: '60' }],
        ['/api/rank', { region: 'cn', type: 'players', limit: '100' }],
        ['/api/rank', { region: 'cn', type: 'discount', limit: '100' }],
        ['/api/rank', { region: 'cn', type: 'rating', limit: '100' }],
        ['/api/rank', { region: 'cn', type: 'low', limit: '100' }],
        ['/api/regions', {}],
        ['/api/fx', {}],
        ['/api/news', { page: '1', size: '12' }],
    ];
}

let tagTargetMemo = { at: 0, n: null };
function tagTargetDealsCount(db) {
    const now = Date.now();
    if (tagTargetMemo.n !== null && now - tagTargetMemo.at < 5 * 60000) return tagTargetMemo.n;
    try {
        const n = Number(db.prepare('SELECT COUNT(DISTINCT appid) c FROM price WHERE discount_pct > 0 AND is_free = 0').get().c) || 0;
        tagTargetMemo = { at: now, n };
        return n;
    } catch (e) { return tagTargetMemo.n; }
}

const tagSynchronizer = tags.createTagSynchronizer({
    tagsFile: TAGS_DB,
    logger: (m) => log('[tags] ' + m),
    concurrency: 3,
    ttlMs: CFG.TAG_TTL_HOURS * 3600 * 1000,
});

function startWarm() {
    if (NO_WARM || !fs.existsSync(DB_FILE)) { warmState.done = true; return; }
    const t0 = Date.now();
    try {
        const db = store.open(DB_FILE);
        store.openHub(HUB_FILE);
        if (!store.ready(db)) { warmState.done = true; return; }
        store.ensureIndexes(db);
        news.ensureNewsSchema(db);
    } catch (e) {
        log(`warmup: db open failed: ${e && e.message || e}`);
        warmState.done = true;
        return;
    }
    const tasks = warmList();
    warmState.total = tasks.length;
    let i = 0;
    const step = () => {
        if (i >= tasks.length) {
            warmState.done = true;
            warmState.ms = Date.now() - t0;
            log(`warmup done: ${tasks.length} tasks in ${warmState.ms}ms`);
            return;
        }
        const [route, paramsObj] = tasks[i++];
        const ts = Date.now();
        try {
            api(route, new URLSearchParams(paramsObj), store.open(DB_FILE));
            log(`warmup ${route} ${JSON.stringify(paramsObj)} ${Date.now() - ts}ms`);
        } catch (e) {
            log(`warmup failed ${route}: ${e && e.message || e}`);
        }
        warmState.tasks = i;
        setImmediate(step);
    };
    setImmediate(step);
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------
const server = http.createServer((req, res) => {
    try {
        handle(req, res);
    } catch (e) {
        log(`unhandled: ${e && e.stack ? e.stack : e}`);
        try {
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('internal error');
        } catch (e2) { /* ignore */ }
    }
});
server.keepAliveTimeout = 65000;
server.requestTimeout = 120000;

server.listen(PORT, HOST, () => {
    log(`SteamLive listening on http://${HOST}:${PORT}${BASE || '/'}  db=${DB_FILE}`);
    startWarm();
    if (CFG.TAG_SYNC) {
        tagSynchronizer.start({
            mainDb: store.open(DB_FILE),
            intervalMs: CFG.TAG_SYNC_INTERVAL_MIN * 60000,
            initialDelayMs: 2500,
            fullLibrary: CFG.TAG_MAX_GAMES > 0,
            maxGames: CFG.TAG_MAX_GAMES,
            getExtraAppids: () => {
                const h = store.openHub(HUB_FILE);
                if (!h) return [];
                try { return h.prepare('SELECT appid FROM region_blocked').all().map((r) => Number(r.appid)); } catch (e) { return []; }
            },
        });
        log('tags: background community tag sync enabled');
    }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
        log(`received ${sig}, shutting down`);
        try { tagSynchronizer.stop(); tags.closeTags(); } catch (e) { /* ignore */ }
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 3000);
    });
}
