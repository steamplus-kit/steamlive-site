#!/usr/bin/env bun
/**
 * 生成 packages/core/src/tag-presets.mjs：Steam 官方标签 ID 的种子中文/英文名称与玩法精选标签组。
 * 名称来源：IStoreService/GetLocalizedNameForTags（schinese）实时拉取，保证官方译名准确。
 * 标签 ID 对照参考：steamfolio src/steam_tags.rs（仅提取公开官方数字 ID 与英文名对照）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// 精选玩法标签组（设计参考 steamfolio categorizer.rs 的主题维度，组内标签为「任一匹配」语义）
const GROUP_DEFS = [
    { key: 'souls', label: '魂类高难', en: 'Souls-like', desc: '魂系与高难动作挑战', names: ['Souls-like'] },
    { key: 'roguelike', label: '肉鸽', en: 'Roguelike / Roguelite', desc: '肉鸽、动作肉鸽与牌组肉鸽', names: ['Roguelike', 'Roguelite', 'Action Roguelike', 'Roguelike Deckbuilder'] },
    { key: 'metroidvania', label: '银河恶魔城', en: 'Metroidvania', desc: '银河城与类银河探索', names: ['Metroidvania'] },
    { key: 'openworld', label: '开放世界', en: 'Open World', desc: '开放世界自由探索', names: ['Open World'] },
    { key: 'survival', label: '生存沙盒', en: 'Survival & Sandbox', desc: '生存、建造与沙盒玩法', names: ['Survival', 'Sandbox', 'Open World Survival Craft'] },
    { key: 'jrpg', label: 'JRPG', en: 'JRPG', desc: '日式角色扮演', names: ['JRPG'] },
    { key: 'crpg', label: 'CRPG', en: 'CRPG', desc: '美式硬核角色扮演', names: ['CRPG'] },
    { key: 'arpg', label: '动作RPG', en: 'Action RPG', desc: '动作角色扮演与刷宝射击', names: ['Action RPG', 'Looter Shooter'] },
    { key: 'fps', label: 'FPS', en: 'FPS', desc: '第一人称射击', names: ['FPS'] },
    { key: 'tps', label: 'TPS / 第三人称射击', en: 'TPS', desc: '第三人称射击与弹幕', names: ['Third-Person Shooter', 'Bullet Hell'] },
    { key: 'tactics', label: '战棋回合', en: 'Tactics & Turn-Based', desc: '回合制策略、战棋与回合战斗', names: ['Turn-Based Strategy', 'Tactical RPG', 'Turn-Based Tactics'] },
    { key: 'strategy', label: '策略', en: 'Strategy', desc: '策略与即时战略', names: ['Strategy'] },
    { key: 'sim', label: '模拟经营', en: 'Simulation & Management', desc: '模拟、经营与城市建设', names: ['City Builder', 'Colony Sim', 'Management', 'Automation'] },
    { key: 'deckcard', label: '卡牌构筑', en: 'Deckbuilding & Cards', desc: '卡牌构筑、卡牌对战与桌游', names: ['Deckbuilding', 'Card Battler', 'Card Game'] },
    { key: 'puzzle', label: '解谜推理', en: 'Puzzle & Detective', desc: '解谜、侦探、悬疑与调查', names: ['Puzzle', 'Detective', 'Mystery', 'Investigation'] },
    { key: 'platformer', label: '平台跳跃', en: 'Platformer', desc: '横版与 3D 平台跳跃', names: ['Platformer', '2D Platformer', 'Precision Platformer'] },
    { key: 'horror', label: '恐怖惊悚', en: 'Horror', desc: '恐怖、生存恐怖与心理恐怖', names: ['Horror', 'Survival Horror', 'Psychological Horror'] },
    { key: 'visualnovel', label: '视觉小说', en: 'Visual Novel', desc: '视觉小说与互动剧情', names: ['Visual Novel', 'Interactive Fiction'] },
    { key: 'coop', label: '合作联机', en: 'Co-op', desc: '线上、本地合作与多人联机', names: ['Co-op', 'Online Co-Op', 'Local Co-Op'] },
    { key: 'story', label: '剧情丰富', en: 'Story Rich', desc: '剧情驱动叙事佳作', names: ['Story Rich'] },
];

// 额外常见标签英文名（用于种子词典，便于离线即时显示与排除标签筛选）
const EXTRA_TAG_NAMES = [
    'Action', 'Adventure', 'RPG', 'Indie', 'Casual', 'Simulation', 'Singleplayer', 'Multiplayer',
    'Massively Multiplayer', 'Early Access', 'Free to Play', 'Sexual Content', 'Nudity', 'Nazi',
    'Difficult', 'Dark Fantasy', 'Atmospheric', 'Relaxing', 'Funny', 'Comedy', 'Great Soundtrack',
    'Pixel Graphics', '2D', '3D', 'Cute', 'Colorful', 'Retro', 'Classic', 'Old School',
    'Stealth', 'First-Person', 'Third Person', 'Top-Down', 'Side Scroller', '2D Platformer',
    'Violent', 'Gore', 'Mature', 'Anime', 'Fantasy', 'Sci-fi', 'Cyberpunk', 'Steampunk', 'Post-apocalyptic',
    'Space', 'Western', 'Historical', 'Medieval', 'Military', 'War', 'World War II', 'Cold War',
    'Zombies', 'Vampires', 'Werewolves', 'Lovecraftian', 'Mythology', 'Dragons', 'Magic', 'Superhero',
    'Mechs', 'Robots', 'Space Sim', 'Flight', 'Driving', 'Racing', 'Sailing', 'Trains', 'Submarine',
    'Sports', 'Football (Soccer)', 'Basketball', 'Golf', 'Skateboarding', 'Snowboarding', 'Skating', 'Fishing', 'Hunting',
    'Martial Arts', 'Swordplay', 'Fighting', 'Beat \'em up', 'Hack and Slash', 'Twin Stick Shooter', 'Shoot \'Em Up',
    'Tower Defense', 'RTS', '4X', 'Grand Strategy', 'Wargame', 'Political Sim', 'Hex Grid', 'Turn-Based',
    'Turn-Based Combat', 'Tactical', 'Squad-Based', 'Party-Based RPG', 'Isometric', 'Dungeon Crawler', 'Looter',
    'Farming Sim', 'Farming', 'Fishing', 'Cooking', 'Dating Sim', 'Life Sim', 'Hunting', 'Survival Horror',
    'Mystery', 'Thriller', 'Noir', 'Detective', 'Psychological', 'Surreal', 'Psychedelic', 'Philosophical',
    'Minimalist', 'Text-Based', 'Interactive Fiction', 'Point & Click', 'Hidden Object', 'Match 3', 'Logic', 'Sokoban',
    'Chess', 'Card Game', 'Board Game', 'Tabletop', 'Dice', 'Gambling', 'Casino', 'Pinball', 'Trivia',
    'Runner', 'Parkour', 'Precision Platformer', 'Metroidvania', 'Souls-like', 'Boss Rush', 'Bullet Heaven', 'Arcade',
    'Moddable', 'Level Editor', 'Sandbox', 'Physics', 'Destruction', 'Crafting', 'Base Building', 'Resource Management',
    'Economy', 'Trading', 'Capitalism', 'Tycoon', 'Transportation', 'Horses', 'Cats', 'Dogs', 'Animals', 'Birds',
    'Local Multiplayer', 'Local Co-Op', 'Online Co-Op', 'PvP', 'Competitive', 'eSports', 'Team-Based', 'Co-op Campaign',
    'Split Screen', 'VR', 'Controller', 'Full controller support', 'Touch-Friendly', 'Steam Workshop', 'User Customization',
    'Character Customization', 'Choose Your Own Adventure', 'Multiple Endings', 'Choices Matter', 'Time Manipulation', 'Time Loop',
    'Lore-Rich', 'Epic', 'Cinematic', 'Emotional', 'Dark Humor', 'Satire', 'Parody', 'Memes', 'Idol', 'Music', 'Rhythm',
];

function parseSteamTagsRs() {
    const rsPath = process.argv[2] || path.resolve(ROOT, '../steamfolio/src/steam_tags.rs');
    if (!fs.existsSync(rsPath)) return new Map();
    const src = fs.readFileSync(rsPath, 'utf8');
    const map = new Map();
    for (const m of src.matchAll(/(\d+)\s*=>\s*"([^"]+)"/g)) {
        map.set(m[2].toLowerCase(), Number(m[1]));
    }
    return map;
}

const idByEn = parseSteamTagsRs();
const seedIds = new Set();

for (const g of GROUP_DEFS) {
    const ids = [];
    for (const n of g.names) {
        let id = idByEn.get(n.toLowerCase());
        if (!id && n === 'Turn-Based Tactics') id = 1721; // fallback resolved below via API check
        if (!id) throw new Error(`cannot resolve tag id for ${n}`);
        seedIds.add(id);
        ids.push(id);
    }
    g.tagIds = [...new Set(ids)];
}

for (const name of EXTRA_TAG_NAMES) {
    const id = idByEn.get(name.toLowerCase());
    if (id) seedIds.add(id);
}

// 从 GetLocalizedNameForTags 拉官方中文与英文名
const allIds = [...seedIds].sort((a, b) => a - b);
const resolved = {};
for (let i = 0; i < allIds.length; i += 180) {
    const slice = allIds.slice(i, i + 180);
    const input = { language: 'schinese', tagids: slice };
    const url = 'https://api.steampowered.com/IStoreService/GetLocalizedNameForTags/v1/?input_json=' + encodeURIComponent(JSON.stringify(input));
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('GetLocalizedNameForTags HTTP ' + r.status);
    const j = await r.json();
    for (const t of j.response?.tags || []) {
        resolved[t.tagid] = {
            id: Number(t.tagid),
            name: t.name || t.english_name,
            en: t.english_name || t.name,
        };
    }
}

const seedTags = allIds.filter((id) => resolved[id]).map((id) => [id, resolved[id].name, resolved[id].en]);
const groups = GROUP_DEFS.map((g) => ({ key: g.key, label: g.label, desc: g.desc, tagIds: g.tagIds }));

const out = `// 自动生成：bun apps/web/scripts/build-tag-presets.mjs（标签名来自 Steam GetLocalizedNameForTags 官方接口）
// 精选玩法标签组设计参考 steamfolio categorizer.rs 的主题维度；标签 ID 为 Steam 官方数字 TagID。
'use strict';

export const SEED_TAGS = ${JSON.stringify(seedTags)};

export const TAG_GROUPS = ${JSON.stringify(groups, null, 2)};

export const GROUP_BY_KEY = new Map(TAG_GROUPS.map((g) => [g.key, g]));
export const SEED_TAG_MAP = new Map(SEED_TAGS.map(([id, name, en]) => [id, { id, name, en }]));
`;

fs.writeFileSync(path.join(ROOT, 'packages/core/src/tag-presets.mjs'), out);
console.log(`generated packages/core/src/tag-presets.mjs: ${seedTags.length} seed tags, ${groups.length} groups`);
