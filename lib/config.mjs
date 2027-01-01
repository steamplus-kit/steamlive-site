'use strict';
/**
 * 跨平台运行配置（Windows / Linux / macOS）
 * ---------------------------------------------------------------------------
 * · 所有默认路径均基于项目根目录（ROOT_DIR）用 path.resolve 计算，不写死盘符或系统目录。
 * · 优先级：CLI 参数 (--key=value) > 环境变量 > .env 文件 > 内置默认值。
 * · 已存在的 process.env 不会被 .env 覆盖；STEAMLIVE_NO_DOTENV=1 可关闭 .env 自动加载。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseFlags(argv = process.argv.slice(2)) {
    const flags = {};
    for (const a of argv) {
        if (!a.startsWith('--')) continue;
        const eq = a.indexOf('=');
        if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
        else flags[a.slice(2)] = true;
    }
    return flags;
}

export function normalizeBase(v) {
    let s = String(v || '').trim();
    if (!s.startsWith('/')) s = '/' + s;
    if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
    return s === '/' ? '' : s;
}

export function num(value, fallback, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

export function int(value, fallback, min, max) {
    return Math.floor(num(value, fallback, min, max));
}

export function bool(value) {
    if (typeof value === 'boolean') return value;
    const s = String(value ?? '').trim().toLowerCase();
    return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

/** 轻量 .env 解析：支持 # 注释、export 前缀、单/双引号包裹值；不覆盖已有环境变量。 */
export function loadDotEnv(filePath, env = process.env) {
    if (env.STEAMLIVE_NO_DOTENV === '1') return [];
    const file = filePath || env.STEAMLIVE_ENV_FILE || path.join(ROOT_DIR, '.env');
    if (!file || !fs.existsSync(file)) return [];
    let text;
    try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { return []; }
    const loaded = [];
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const body = line.startsWith('export ') ? line.slice(7).trim() : line;
        const eq = body.indexOf('=');
        if (eq <= 0) continue;
        const key = body.slice(0, eq).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
        let val = body.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        } else {
            val = val.replace(/\s+#.*$/, '').trimEnd();
        }
        if (env[key] === undefined) {
            env[key] = val;
            loaded.push(key);
        }
    }
    return loaded;
}

export function resolveConfig(flags = {}, env = process.env) {
    loadDotEnv(flags.envFile ? path.resolve(String(flags.envFile)) : undefined, env);

    const pick = (flagKey, envKey, fallback) => {
        const v = flags[flagKey] !== undefined ? flags[flagKey] : env[envKey];
        return v !== undefined && v !== '' && v !== true ? v : fallback;
    };

    const DATA_DIR = path.resolve(String(pick('dataDir', 'STEAMLIVE_DATA_DIR', path.join(ROOT_DIR, 'data'))));
    const DB_FILE = path.resolve(String(pick('db', 'STEAMLIVE_DB', path.join(DATA_DIR, 'steamlive.sqlite'))));
    const HUB_FILE = path.resolve(String(pick('hub', 'STEAMLIVE_HUB_DB', path.join(DATA_DIR, 'hub.sqlite'))));
    const logRaw = flags.log !== undefined ? flags.log : env.STEAMLIVE_LOG;
    const LOG_FILE = logRaw && logRaw !== true ? path.resolve(String(logRaw)) : null;

    const ALLOWED_ORIGINS = String(pick('allowedOrigins', 'STEAMLIVE_ALLOWED_ORIGINS', ''))
        .split(',')
        .map((s) => s.trim().toLowerCase().replace(/\/+$/, ''))
        .filter(Boolean);

    return {
        ROOT_DIR,
        PORT: int(pick('port', 'STEAMLIVE_PORT', 19001), 19001, 1, 65535),
        HOST: String(pick('host', 'STEAMLIVE_HOST', '127.0.0.1')),
        BASE: normalizeBase(pick('base', 'STEAMLIVE_BASE', '/steamlive')),
        DATA_DIR,
        DB_FILE,
        HUB_FILE,
        TAGS_DB: path.resolve(String(pick('tagsDb', 'STEAMLIVE_TAGS_DB', path.join(path.dirname(DB_FILE), 'steamlive-tags.sqlite')))),
        TAG_SYNC: !bool(flags.noTagSync ?? env.STEAMLIVE_NO_TAG_SYNC) && env.NODE_ENV !== 'test',
        TAG_TTL_HOURS: num(pick('tagTtlHours', 'STEAMLIVE_TAG_TTL_HOURS', 24), 24, 1, 720),
        TAG_SYNC_INTERVAL_MIN: num(pick('tagSyncIntervalMin', 'STEAMLIVE_TAG_SYNC_INTERVAL_MIN', 180), 180, 5, 10080),
        TAG_MAX_GAMES: int(pick('tagMaxGames', 'STEAMLIVE_TAG_MAX_GAMES', 18000), 18000, 0, 200000),
        LOG_FILE,
        CACHE_TTL_MS: num(pick('cacheTtl', 'STEAMLIVE_CACHE_TTL', 60), 60, 1, 86400) * 1000,
        NO_WARM: bool(flags.noWarm ?? env.STEAMLIVE_NO_WARM),

        // ---- API 防护（默认关闭以保持本地开发/兼容行为；生产公网建议开启） ----
        API_TOKEN: String(flags.apiToken ?? env.STEAMLIVE_API_TOKEN ?? '').trim(),
        API_SECRET: String(flags.apiSecret ?? env.STEAMLIVE_API_SECRET ?? '').trim(),
        TICKET_TTL_SEC: int(pick('ticketTtl', 'STEAMLIVE_TICKET_TTL_SEC', 600), 600, 30, 86400),
        RATE_LIMIT_RPM: int(pick('rateLimit', 'STEAMLIVE_RATE_LIMIT_RPM', 0), 0, 0, 1000000),
        TICKET_RATE_LIMIT_RPM: int(pick('ticketRateLimit', 'STEAMLIVE_TICKET_RATE_LIMIT_RPM', 20), 20, 1, 1000000),
        TRUST_PROXY: bool(flags.trustProxy ?? env.STEAMLIVE_TRUST_PROXY),
        ALLOWED_ORIGINS,
        HEALTH_DETAIL: bool(flags.healthDetail ?? env.STEAMLIVE_HEALTH_DETAIL),

        // ---- 降价订阅推送入口与 RSS 白名单反代（只读、固定回环目标、绝不透传管理路径） ----
        PUSH_PORT: int(pick('pushPort', 'STEAMLIVE_PUSH_PORT', 19012), 19012, 1, 65535),
        PUSH_RSS_BASE: String(pick('pushRssBase', 'STEAMLIVE_PUSH_RSS_BASE', 'https://hub.leansoftx.com/steamlive/price-alert/rss')).replace(/\/+$/, ''),
        PUSH_TELEGRAM_BOT: (() => {
            const v = String(pick('telegramBot', 'STEAMLIVE_TELEGRAM_BOT', '')).trim().replace(/^@/, '');
            return /^[A-Za-z0-9_]{3,32}$/.test(v) ? v : '';
        })(),
    };
}
