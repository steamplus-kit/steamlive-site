'use strict';
/**
 * 降价订阅推送（steam-price-alert）只读 RSS 白名单反代 + 页面入口元数据注入。
 * 零本地依赖、跨版本兼容（同时供仓库新版与生产旧版 server.mjs 最小补丁复用）：
 *   - 仅允许 GET/HEAD（由调用方路由层把关）
 *   - 路径严格白名单：deals | free | low | sub/<hex-token>（32~64 位十六进制）
 *   - 上游固定 http://127.0.0.1:<pushPort>/rss/<白名单名>.xml，绝不代理 /api/admin 或任意路径
 *   - 超时默认 5s，非 200 / 非 XML / 超时一律返回 502 友好 JSON，仅透传 RSS XML
 */
import http from 'node:http';

const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function pushMetaTags({ botUsername = '', rssBase = 'https://steamvault.cn/sl-dyn/rss.php' } = {}) {
    const bot = String(botUsername || '').trim().replace(/^@/, '');
    const cleanBot = /^[A-Za-z0-9_]{3,32}$/.test(bot) ? bot : '';
    const cleanRss = String(rssBase || '').trim().replace(/\/+$/, '');
    return `<meta name="sl-push-bot" content="${esc(cleanBot)}"><meta name="sl-push-rss-base" content="${esc(cleanRss)}">`;
}

/** 白名单匹配：只返回确定安全的上游相对路径（如 'deals.xml'、'sub/<hex>.xml'），不匹配返回 null。 */
export function matchPriceAlertRssName(route) {
    const m = String(route || '').match(/^\/price-alert\/rss\/(.+)\.xml$/i);
    if (!m) return null;
    const name = m[1];
    if (/^(deals|free|low)$/i.test(name)) return name.toLowerCase() + '.xml';
    if (/^sub\/[a-f0-9]{32,64}$/i.test(name)) return 'sub/' + name.slice(4).toLowerCase() + '.xml';
    return null;
}

export function isPriceAlertNamespace(route) {
    return route === '/price-alert' || route === '/price-alert.html' || route.startsWith('/price-alert/');
}

function sendJsonDirect(res, status, obj) {
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
}

export async function proxyPriceAlertRss({ req, res, route, pushPort = 19012, timeoutMs = 5000, logger = () => {} }) {
    const safeName = matchPriceAlertRssName(route);
    if (!safeName) {
        sendJsonDirect(res, 404, { error: 'not_found' });
        logger(`404 ${route} (price-alert rss whitelist rejected)`);
        return;
    }
    const port = Number.isInteger(Number(pushPort)) && Number(pushPort) >= 1 && Number(pushPort) <= 65535 ? Number(pushPort) : 19012;
    const targetPath = `/rss/${safeName}`;

    await new Promise((resolve) => {
        let done = false;
        const finish = (fn) => { if (done) return; done = true; fn(); resolve(); };
        const chunks = [];
        let total = 0;

        const upstream = http.get({
            hostname: '127.0.0.1',
            port,
            path: targetPath,
            method: 'GET',
            headers: { Accept: 'application/rss+xml, application/xml;q=0.9', Connection: 'close' },
            timeout: timeoutMs,
        }, (up) => {
            if (up.statusCode !== 200) {
                up.resume();
                finish(() => {
                    sendJsonDirect(res, 502, { error: 'price_alert_upstream_unavailable', message: '订阅推送服务暂时不可用，请稍后重试' });
                    logger(`502 ${route} upstream status=${up.statusCode}`);
                });
                return;
            }
            up.on('data', (chunk) => {
                total += chunk.length;
                if (total > 8 * 1024 * 1024) {
                    up.destroy(new Error('RSS response too large'));
                    return;
                }
                chunks.push(chunk);
            });
            up.on('error', (err) => {
                finish(() => {
                    sendJsonDirect(res, 502, { error: 'price_alert_upstream_error', message: '订阅推送数据读取中断，请稍后重试' });
                    logger(`502 ${route} upstream stream error: ${err.message}`);
                });
            });
            up.on('end', () => {
                const buf = Buffer.concat(chunks);
                if (!buf.toString('utf8', 0, 64).trimStart().startsWith('<')) {
                    finish(() => sendJsonDirect(res, 502, { error: 'price_alert_invalid_upstream', message: '订阅推送返回格式异常' }));
                    return;
                }
                finish(() => {
                    res.writeHead(200, {
                        'Content-Type': 'application/rss+xml; charset=utf-8',
                        'Cache-Control': 'public, max-age=60',
                        'Access-Control-Allow-Origin': '*',
                        'X-Content-Type-Options': 'nosniff',
                        'Content-Length': buf.length,
                    });
                    res.end(req.method === 'HEAD' ? undefined : buf);
                    logger(`200 ${route} -> ${targetPath} (${buf.length}B)`);
                });
            });
        });

        upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
        upstream.on('error', (err) => {
            finish(() => {
                sendJsonDirect(res, 502, { error: 'price_alert_unreachable', message: '订阅推送服务未就绪或正在重启，请稍后重试' });
                logger(`502 ${route} upstream unreachable: ${err.message}`);
            });
        });
    });
}

const SUBSCRIBE_ALLOWED_KEYS = new Set([
    'appids', 'keywords', 'maxPrice', 'minDiscount', 'free', 'historicalLow', 'wishlistSteamId', 'label',
]);

/**
 * 个人专属 RSS 在线生成代理（仅转发到本机 Bot 的公开 POST /api/subscribe）：
 * - 仅允许 POST / OPTIONS（预检），其余方法 405
 * - 请求体上限 16KB，字段严格白名单过滤（剥离 webhookUrl / callback 等一切非订阅字段）
 * - 绝不代理 /api/admin/* 或 Bot 其它内部接口
 */
export async function proxyPriceAlertSubscribe({ req, res, pushPort = 19012, timeoutMs = 12000, logger = () => {} }) {
    const corsHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
    };
    if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...corsHeaders, 'Content-Length': '0' });
        res.end();
        return;
    }
    if (req.method !== 'POST') {
        res.writeHead(405, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8', Allow: 'POST, OPTIONS' });
        res.end(JSON.stringify({ error: 'method_not_allowed' }));
        return;
    }

    const rawBody = await new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (c) => {
            size += c.length;
            if (size > 16384) { reject(Object.assign(new Error('too_large'), { status: 413 })); req.destroy(); return; }
            chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    }).catch((e) => ({ __err: e && e.status === 413 ? 413 : 400 }));

    if (typeof rawBody !== 'string' || rawBody && typeof rawBody === 'object') {
        const st = rawBody && rawBody.__err ? rawBody.__err : 400;
        res.writeHead(st, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: st === 413 ? 'payload_too_large' : 'invalid_body', message: st === 413 ? '请求体过大' : '请求体格式错误' }));
        return;
    }

    let parsed = null;
    try { parsed = JSON.parse(rawBody || '{}'); } catch (e) { parsed = null; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        res.writeHead(400, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'invalid_json', message: '请提交 JSON 对象' }));
        return;
    }
    const clean = {};
    for (const k of Object.keys(parsed)) {
        if (SUBSCRIBE_ALLOWED_KEYS.has(k)) clean[k] = parsed[k];
    }
    const forwardBody = Buffer.from(JSON.stringify(clean), 'utf8');
    const port = Number.isInteger(Number(pushPort)) && Number(pushPort) >= 1 && Number(pushPort) <= 65535 ? Number(pushPort) : 19012;

    await new Promise((resolve) => {
        let settled = false;
        const finish = (fn) => { if (settled) return; settled = true; fn(); resolve(); };
        const up = http.request({
            hostname: '127.0.0.1', port, path: '/api/subscribe', method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Content-Length': forwardBody.length, Connection: 'close' },
            timeout: timeoutMs,
        }, (ures) => {
            const bufs = [];
            let total = 0;
            ures.on('data', (c) => { total += c.length; if (total > 512 * 1024) ures.destroy(); else bufs.push(c); });
            ures.on('error', () => finish(() => {
                if (!res.writableEnded) { res.writeHead(502, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'upstream_error', message: '订阅服务响应异常' })); }
            }));
            ures.on('end', () => {
                const bodyBuf = Buffer.concat(bufs);
                finish(() => {
                    res.writeHead(ures.statusCode || 502, {
                        ...corsHeaders,
                        'Content-Type': 'application/json; charset=utf-8',
                        'Cache-Control': 'no-store',
                        'Content-Length': bodyBuf.length,
                    });
                    res.end(bodyBuf);
                    logger(`subscribe proxy status=${ures.statusCode || 0}`);
                });
            });
        });
        up.on('timeout', () => up.destroy(new Error('subscribe timeout')));
        up.on('error', () => finish(() => {
            if (!res.writableEnded) {
                const b = Buffer.from(JSON.stringify({ error: 'subscribe_unavailable', message: '订阅服务暂时不可用，请稍后再试' }), 'utf8');
                res.writeHead(502, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': b.length });
                res.end(b);
            }
        }));
        up.write(forwardBody);
        up.end();
    });
}
