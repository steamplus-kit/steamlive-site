'use strict';
/**
 * SteamLive · 资讯帖子存储层
 * ---------------------------------------------------------------------------
 * 帖子存在读模型库 steamlive.sqlite 的 post 表里（和价格数据同一个库，备份/迁移只需搬一个文件）：
 *   · 游戏列表以 **快照** 形式存进 games_snapshot —— 帖子发布后内容稳定，不受后续抓取价格波动影响；
 *     卡片上的价格是写作/发布当时的折合价（页面会标注数据更新时间）。
 *   · 定时生效靠 publish_at：站点只查 publish_at <= now 的帖子，不需要额外的定时发布任务。
 *   · slug 全站唯一（UNIQUE 索引），每篇帖子有独立链接：/steamlive/news/<slug>。
 */

export const SKILL_VERSION = 'steamlive-deals-digest@1.0.0';
export const DEFAULT_CATEGORY = 'digest';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS post (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  subtitle TEXT,
  category TEXT NOT NULL DEFAULT 'digest',
  tags TEXT,
  cover TEXT,
  intro TEXT,
  body TEXT,
  game_count INTEGER NOT NULL DEFAULT 0,
  game_ids TEXT,
  games_snapshot TEXT,
  region TEXT DEFAULT 'cn',
  source TEXT DEFAULT 'manual',
  skill_version TEXT,
  publish_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_post_publish ON post(publish_at DESC);
`;

export function ensureNewsSchema(db) {
    db.exec(SCHEMA_SQL);
    return true;
}

export function hasPostTable(db) {
    try {
        return !!db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name='post' LIMIT 1").get();
    } catch (e) {
        return false;
    }
}

/** 可复现的伪随机（mulberry32）—— 自动帖子文风/时间可复现，测试注入固定种子 */
export function createRng(seed) {
    let a = (Number(seed) >>> 0) || 1;
    return function rng() {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function slugify(s) {
    const base = String(s == null ? '' : s).toLowerCase()
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 72);
    return base || 'post';
}

function suffix(rng, len = 3) {
    const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
    let out = '';
    for (let i = 0; i < len; i++) out += abc[Math.floor((rng ? rng() : Math.random()) * abc.length)];
    return out;
}

/** 唯一 slug：base 已被占用就加 3 位随机后缀（每篇链接必须不同） */
export function uniqueSlug(db, base, rng) {
    const b = slugify(base);
    const taken = (s) => !!db.prepare('SELECT 1 AS x FROM post WHERE slug = ?').get(s);
    if (!taken(b)) return b;
    for (let i = 0; i < 24; i++) {
        const s = `${b}-${suffix(rng, 3)}`;
        if (!taken(s)) return s;
    }
    return `${b}-${Date.now().toString(36)}`;
}

/**
 * 随机发布时间：落在 [now + minDelayMin, now + maxDelayMin] 里，并避开已有帖子 ±gapMin 分钟（避免几篇同时冒出来）
 * 返回毫秒时间戳。
 */
export function pickPublishAt(db, opts = {}) {
    const now = opts.now || Date.now();
    const minDelayMin = opts.minDelayMin == null ? 15 : Number(opts.minDelayMin);
    const maxDelayMin = opts.maxDelayMin == null ? 2880 : Number(opts.maxDelayMin);
    const gapMin = opts.gapMin == null ? 30 : Number(opts.gapMin);
    const rng = opts.rng || Math.random;
    const lo = Math.max(0, Math.min(minDelayMin, maxDelayMin));
    const hi = Math.max(lo, maxDelayMin);
    const clash = db.prepare('SELECT 1 AS x FROM post WHERE publish_at BETWEEN ? AND ? LIMIT 1');
    for (let i = 0; i < 40; i++) {
        const t = now + Math.round((lo + rng() * (hi - lo)) * 60000);
        if (!clash.get(t - gapMin * 60000, t + gapMin * 60000)) return t;
    }
    return now + Math.round(hi * 60000) + 60000;
}

function parseJson(v, fallback) {
    try {
        const x = v ? JSON.parse(v) : fallback;
        return x == null ? fallback : x;
    } catch (e) { return fallback; }
}

function rowToPost(row, full) {
    if (!row) return null;
    const base = {
        appid: undefined,
        id: row.id,
        slug: row.slug,
        title: row.title,
        subtitle: row.subtitle || null,
        category: row.category || DEFAULT_CATEGORY,
        tags: parseJson(row.tags, []),
        cover: row.cover || null,
        intro: row.intro || '',
        gameCount: row.game_count || 0,
        region: row.region || 'cn',
        source: row.source || 'manual',
        skillVersion: row.skill_version || null,
        publishAt: row.publish_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        url: `news/${row.slug}`,
    };
    if (!full) {
        base.excerpt = excerptOf(row.intro || '');
    } else {
        base.body = row.body || '';
        base.games = parseJson(row.games_snapshot, []);
        base.gameIds = parseJson(row.game_ids, []);
    }
    return base;
}

function excerptOf(text) {
    return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 96);
}

// ---------------------------------------------------------------------------
// 内容唯一性：自动化汇总帖不允许同标题 / 同导语 / 同正文 / 同「副标题 + 游戏清单」重复入库
// （2026-12-26：周更任务与手工补发在同一次冬促里各生成了一批相同主题帖，导致资讯列表重复）
// ---------------------------------------------------------------------------
export function normalizePostText(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
}

function sortedIds(list) {
    try {
        const arr = Array.isArray(list) ? list : JSON.parse(list || '[]');
        return (Array.isArray(arr) ? arr : []).map(Number).filter(Number.isFinite).sort((a, b) => a - b).join(',');
    } catch (e) { return ''; }
}

/** 查找与待入库帖子重复的既有帖子（含定时未发布）；返回 { post, reason } 或 null */
export function findDuplicatePost(db, p) {
    if (!hasPostTable(db) || !p) return null;
    const title = normalizePostText(p.title);
    const intro = normalizePostText(p.intro);
    const body = normalizePostText(p.body);
    const subtitle = normalizePostText(p.subtitle);
    const ids = sortedIds((p.games || []).map((g) => g && g.appid));
    const rows = db.prepare('SELECT id, slug, title, subtitle, intro, body, game_ids FROM post ORDER BY id ASC').all();
    for (const r of rows) {
        if (title && normalizePostText(r.title) === title) return { post: r, reason: 'title' };
        if (intro && normalizePostText(r.intro) === intro) return { post: r, reason: 'intro' };
        if (body && normalizePostText(r.body) === body) return { post: r, reason: 'body' };
        if (subtitle && ids && normalizePostText(r.subtitle) === subtitle && sortedIds(r.game_ids) === ids) {
            return { post: r, reason: 'content' };
        }
    }
    return null;
}

/**
 * 写入一篇帖子；返回入库后的完整帖子。
 * 默认做内容唯一性检查：命中重复时不写库，返回既有帖子并带 deduped=true / dedupeReason。
 * 确需人工强制重复写入时显式传 allowDuplicate: true。
 */
export function insertPost(db, p) {
    if (!p || !p.title) throw new Error('insertPost: title required');
    if (!Array.isArray(p.games)) throw new Error('insertPost: games[] required');
    const now = p.now || Date.now();
    if (!p.allowDuplicate) {
        const dup = findDuplicatePost(db, p);
        if (dup) {
            const existing = getPost(db, dup.post.slug, { now: Number.MAX_SAFE_INTEGER });
            if (existing) {
                existing.deduped = true;
                existing.dedupeReason = dup.reason;
                existing.duplicateOf = dup.post.slug;
                return existing;
            }
        }
    }
    const slug = p.slug || uniqueSlug(db, p.slugBase || `post-${now.toString(36)}`);
    const games = p.games;
    const publishAt = Math.round(p.publishAt == null ? now : p.publishAt);
    const cover = p.cover || (games[0] && (games[0].hero || games[0].header)) || null;
    db.prepare(`INSERT INTO post (slug, title, subtitle, category, tags, cover, intro, body, game_count,
        game_ids, games_snapshot, region, source, skill_version, publish_at, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        slug, String(p.title), p.subtitle || null, p.category || DEFAULT_CATEGORY,
        JSON.stringify(p.tags || []), cover, String(p.intro || ''), String(p.body || ''),
        games.length, JSON.stringify(games.map((g) => g.appid)), JSON.stringify(games),
        p.region || 'cn', p.source || 'manual', p.skillVersion || SKILL_VERSION,
        publishAt, now, now
    );
    return getPost(db, slug, { now: Number.MAX_SAFE_INTEGER });
}

/** 已发布（publish_at <= now）的帖子列表，不含 games 快照 */
export function listPosts(db, opts = {}) {
    const now = opts.now || Date.now();
    const size = Math.max(1, Math.min(50, Number(opts.size) || 12));
    const page = Math.max(1, Number(opts.page) || 1);
    const category = String(opts.category || '').trim();
    if (!hasPostTable(db)) return { total: 0, page, size, items: [] };
    const where = ['publish_at <= ?'];
    const params = [now];
    if (category) { where.push('category = ?'); params.push(category); }
    const whereSql = ' WHERE ' + where.join(' AND ');
    const total = db.prepare(`SELECT COUNT(*) AS c FROM post${whereSql}`).get(...params).c;
    const rows = db.prepare(`SELECT id, slug, title, subtitle, category, tags, cover, intro, game_count,
        region, source, skill_version, publish_at, created_at, updated_at
        FROM post${whereSql} ORDER BY publish_at DESC, id DESC LIMIT ? OFFSET ?`)
        .all(...params, size, (page - 1) * size);
    return { total, page, size, now, items: rows.map((r) => rowToPost(r, false)) };
}

export function latestPosts(db, now, limit = 3) {
    return listPosts(db, { now, page: 1, size: limit }).items;
}

/** 单篇（publish_at 未到 / 不存在都返回 null —— 定时帖子不会提前泄露） */
export function getPost(db, slug, opts = {}) {
    const now = opts.now || Date.now();
    if (!hasPostTable(db)) return null;
    const row = db.prepare('SELECT * FROM post WHERE slug = ? AND publish_at <= ?').get(String(slug), now);
    return row ? rowToPost(row, true) : null;
}

/** 运维口径：已发布 / 待发布（定时）数量；缺表时返回 null —— 不编造 0 */
export function postStats(db, now = Date.now()) {
    if (!hasPostTable(db)) return null;
    try {
        const r = db.prepare(`SELECT
            SUM(CASE WHEN publish_at <= ? THEN 1 ELSE 0 END) AS published,
            SUM(CASE WHEN publish_at > ? THEN 1 ELSE 0 END) AS scheduled FROM post`).get(now, now);
        return { published: r.published || 0, scheduled: r.scheduled || 0 };
    } catch (e) { return null; }
}

export default {
    SKILL_VERSION, DEFAULT_CATEGORY, ensureNewsSchema, hasPostTable, createRng, slugify, uniqueSlug,
    pickPublishAt, normalizePostText, findDuplicatePost, insertPost, listPosts, latestPosts, getPost, postStats,
};