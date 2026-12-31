'use strict';
/**
 * API 安全防护原语（零依赖，跨平台）
 * ---------------------------------------------------------------------------
 * 1. 常量时间字符串比较（防时序侧信道）
 * 2. 客户端 IP 提取（仅在显式 TRUST_PROXY 时采信 X-Forwarded-For 最右一跳，防伪造绕过限流）
 * 3. 无状态 HMAC-SHA256 短期票据：绑定签发时的客户端 IP + User-Agent 摘要，过期/跨机重放自动失效
 * 4. 定窗口内存限流器（带容量上限与自动淘汰，防伪造源 IP 撑爆内存）
 * 5. Origin / Referer / Sec-Fetch-Site 同源请求校验
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export function safeEqual(a, b) {
    const ba = Buffer.from(String(a ?? ''), 'utf8');
    const bb = Buffer.from(String(b ?? ''), 'utf8');
    if (ba.length !== bb.length || ba.length === 0) return false;
    return timingSafeEqual(ba, bb);
}

export function normalizeIp(ip) {
    const s = String(ip || 'unknown').trim();
    if (s.startsWith('::ffff:') && /^\d+\.\d+\.\d+\.\d+$/.test(s.slice(7))) return s.slice(7);
    return s || 'unknown';
}

export function clientIp(req, trustProxy = false) {
    if (trustProxy) {
        const xff = String(req.headers['x-forwarded-for'] || '');
        const parts = xff.split(',').map((x) => x.trim()).filter(Boolean);
        if (parts.length) return normalizeIp(parts[parts.length - 1]);
    }
    return normalizeIp(req.socket && req.socket.remoteAddress);
}

export function bindingHash(secret, ip, ua) {
    return createHmac('sha256', String(secret))
        .update('sl-bind\n' + String(ip) + '\n' + String(ua || ''))
        .digest('base64url')
        .slice(0, 24);
}

function sign(secret, body) {
    return createHmac('sha256', String(secret)).update(body).digest('base64url');
}

export function issueTicket({ secret, ttlSec = 600, ip, ua, now = Date.now() }) {
    const exp = now + Math.floor(ttlSec) * 1000;
    const body = Buffer.from(JSON.stringify({ exp, b: bindingHash(secret, ip, ua) }), 'utf8').toString('base64url');
    return { token: body + '.' + sign(secret, body), expiresAt: exp, ttlSec };
}

export function verifyTicket(token, { secret, ip, ua, now = Date.now() }) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 1024) return { ok: false, reason: 'format' };
    const dot = token.indexOf('.');
    if (dot <= 0 || dot !== token.lastIndexOf('.')) return { ok: false, reason: 'format' };
    const body = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    if (!safeEqual(sig, sign(secret, body))) return { ok: false, reason: 'signature' };
    let payload;
    try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (e) { return { ok: false, reason: 'payload' }; }
    if (!payload || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return { ok: false, reason: 'payload' };
    if (payload.exp < now) return { ok: false, reason: 'expired' };
    if (!safeEqual(String(payload.b || ''), bindingHash(secret, ip, ua))) return { ok: false, reason: 'binding' };
    return { ok: true, exp: payload.exp };
}

/** 定窗口内存限流器；limit<=0 表示关闭。 */
export class RateLimiter {
    constructor({ limit, windowMs = 60000, maxKeys = 10000 }) {
        this.limit = Math.max(0, Math.floor(Number(limit) || 0));
        this.windowMs = Math.max(1000, Number(windowMs) || 60000);
        this.maxKeys = Math.max(100, Number(maxKeys) || 10000);
        this.buckets = new Map();
        this.lastSweep = 0;
    }

    sweep(now) {
        if (now - this.lastSweep < this.windowMs && this.buckets.size <= this.maxKeys) return;
        this.lastSweep = now;
        for (const [k, b] of this.buckets) {
            if (now - b.start >= this.windowMs) this.buckets.delete(k);
        }
        while (this.buckets.size > this.maxKeys) {
            const oldestKey = this.buckets.keys().next().value;
            this.buckets.delete(oldestKey);
        }
    }

    hit(key, now = Date.now()) {
        if (this.limit <= 0) return { ok: true, remaining: -1, retryAfterSec: 0 };
        this.sweep(now);
        let b = this.buckets.get(key);
        if (!b || now - b.start >= this.windowMs) {
            this.buckets.delete(key);
            b = { start: now, count: 0 };
        }
        b.count += 1;
        this.buckets.set(key, b);
        const retryAfterSec = Math.max(1, Math.ceil((b.start + this.windowMs - now) / 1000));
        return b.count <= this.limit
            ? { ok: true, remaining: this.limit - b.count, retryAfterSec: 0 }
            : { ok: false, remaining: 0, retryAfterSec };
    }
}

function allowedHostSet(req, trustProxy, allowedOrigins) {
    const hosts = new Set();
    const addHost = (h) => {
        const s = String(h || '').trim().toLowerCase();
        if (s) hosts.add(s);
    };
    addHost(req.headers.host);
    if (trustProxy && req.headers['x-forwarded-host']) {
        const parts = String(req.headers['x-forwarded-host']).split(',');
        addHost(parts[parts.length - 1]);
    }
    const origins = new Set();
    for (const item of allowedOrigins || []) {
        const s = String(item).toLowerCase().replace(/\/+$/, '');
        origins.add(s);
        try { hosts.add(new URL(s).host.toLowerCase()); } catch (e) { addHost(s); }
    }
    return { hosts, origins };
}

/**
 * 校验浏览器来源是否可信（用于票据签发与严格 Origin 校验）。
 * requireBrowserHeaders=true 时：既没有同源 Sec-Fetch-Site、也没有匹配 Origin/Referer 的裸 curl 请求会被拒绝。
 */
export function isOriginAllowed(req, { trustProxy = false, allowedOrigins = [], requireBrowserHeaders = false } = {}) {
    const { hosts, origins } = allowedHostSet(req, trustProxy, allowedOrigins);
    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (secFetchSite === 'cross-site') return false;

    const origin = String(req.headers.origin || '').trim();
    const referer = String(req.headers.referer || '').trim();
    let sawMatchedHeader = false;

    const checkUrl = (raw, isOrigin) => {
        const normalized = raw.toLowerCase().replace(/\/+$/, '');
        if (isOrigin && origins.has(normalized)) { sawMatchedHeader = true; return true; }
        try {
            const h = new URL(raw).host.toLowerCase();
            if (hosts.has(h)) { sawMatchedHeader = true; return true; }
        } catch (e) { /* fall through */ }
        return false;
    };

    if (origin && !checkUrl(origin, true)) return false;
    if (referer && !checkUrl(referer, false)) return false;

    if (secFetchSite === 'same-origin' || secFetchSite === 'same-site') sawMatchedHeader = true;
    if (requireBrowserHeaders && !sawMatchedHeader) return false;
    return true;
}
