/* ===========================================================================
   SteamLive · 前端（零依赖，原生 DOM）
   页面通过 <body data-page="home|deals|rank|region|locked|game"> 选择渲染器。
   所有文案经 esc() 转义再拼 HTML —— 数据来自第三方（Steam 名称/简介），不能直接 innerHTML。
   =========================================================================== */
'use strict';

const BASE = new URL(document.baseURI).pathname.replace(/\/$/, '');
// 服务端开启短期票据模式时注入 <meta name="sl-auth" content="ticket">；不嵌入任何长期密钥到页面
const API_TICKET_MODE = (function () {
  const m = document.querySelector('meta[name="sl-auth"]');
  return !!(m && m.content.indexOf('ticket') >= 0);
})();
let _ticketToken = null;
let _ticketExp = 0;
let _ticketPromise = null;

async function fetchApiTicket(force) {
  if (!API_TICKET_MODE) return null;
  const now = Date.now();
  if (!force && _ticketToken && _ticketExp - now > 30000) return _ticketToken;
  if (!force && _ticketPromise) return _ticketPromise;
  _ticketPromise = fetch(BASE + '/api/auth/ticket', {
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
  }).then(function (r) {
    if (!r.ok) throw new Error('ticket http ' + r.status);
    return r.json();
  }).then(function (d) {
    if (!d || !d.token) throw new Error('ticket missing');
    _ticketToken = d.token;
    _ticketExp = Date.now() + Math.max(30, Number(d.ttlSec) || 600) * 1000;
    _ticketPromise = null;
    return _ticketToken;
  }).catch(function (err) {
    _ticketToken = null;
    _ticketPromise = null;
    throw err;
  });
  return _ticketPromise;
}

// 统一同源 API 请求封装：票据模式下自动附带 X-API-Ticket，401 时强制刷新票据重试一次
async function apiFetch(url, opts) {
  opts = opts || {};
  if (!API_TICKET_MODE) return fetch(url, opts);
  async function once(forceTicket) {
    const headers = new Headers(opts.headers || { Accept: 'application/json' });
    const token = await fetchApiTicket(forceTicket);
    if (token) headers.set('X-API-Ticket', token);
    const next = Object.assign({}, opts, { headers: headers, credentials: 'same-origin' });
    return fetch(url, next);
  }
  const res = await once(false);
  if (res.status !== 401) return res;
  try { return await once(true); } catch (e) { return res; }
}
window.SLApiFetch = apiFetch;

const PAGE = document.body.dataset.page || 'home';
const REGION_KEY = 'sl.region';
const THEME_KEY = 'sl.theme';
const SKIN_KEY = 'sl.skin';
// 站点主题（与明暗模式独立组合）：steam = 原版默认主题（app.css）；cyber = 赛博朋克（theme.css，按需启用）；aurora = 极光夜航（skins.css）
const SKINS = [
  { id: 'steam', name: 'Steam 经典', desc: '原版深蓝玻璃 · 默认主题', colors: ['#1b2838', '#66c0f4', '#a4d007'], thumb: 'assets/skins/steam.svg' },
  { id: 'cyber', name: '赛博朋克', desc: '墨黑 × 信号黄 × 电光青', colors: ['#0b0c0d', '#ffef00', '#00f0ff'], thumb: 'assets/skins/cyber.svg' },
  { id: 'aurora', name: '极光夜航', desc: '青绿极光 · 圆角玻璃', colors: ['#06111c', '#5eead4', '#a78bfa'], thumb: 'assets/skins/aurora.svg' },
];
const SKIN_THEME_COLOR = {
  steam: { dark: '#0c1019', light: '#f3f7fc' },
  cyber: { dark: '#08090a', light: '#f1f1ed' },
  aurora: { dark: '#06111c', light: '#eef6f5' },
};

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}
function currentSkin() {
  const s = document.documentElement.getAttribute('data-skin') || 'steam';
  return SKINS.some((x) => x.id === s) ? s : 'steam';
}
// 赛博朋克样式表默认 media="not all"，切到 cyber 时才启用；其它主题完全不加载其规则
function applyCyberCss(skin) {
  const l = document.getElementById('sl-cyber-css');
  if (l) l.setAttribute('media', skin === 'cyber' ? 'all' : 'not all');
}
function syncThemeUi() {
  const t = currentTheme();
  const s = currentSkin();
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', (SKIN_THEME_COLOR[s] || SKIN_THEME_COLOR.steam)[t]);
  $$('.sp-seg-btn').forEach((b) => {
    const on = b.dataset.themeSet === t;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  $$('.skin-card').forEach((c) => {
    const on = c.dataset.skin === s;
    c.classList.toggle('on', on);
    c.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const btn = $('#sl-skin');
  if (btn) {
    const sk = SKINS.find((x) => x.id === s) || SKINS[0];
    const label = `主题设置（当前：${sk.name} · ${t === 'light' ? '亮色' : '暗色'}）`;
    btn.setAttribute('title', label);
    btn.setAttribute('aria-label', label);
  }
}
function setTheme(t) {
  const theme = t === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* 隐私模式 / 禁用存储时忽略，仅本次会话生效 */ }
  syncThemeUi();
}
function slToast(msg) {
  let el = $('#sl-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'sl-toast';
    el.className = 'site-toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(slToast._t);
  slToast._t = setTimeout(() => el.classList.remove('show'), 1800);
}
function setSkin(s) {
  const skin = SKINS.some((x) => x.id === s) ? s : 'steam';
  const prev = currentSkin();
  document.documentElement.setAttribute('data-skin', skin);
  applyCyberCss(skin);
  try { localStorage.setItem(SKIN_KEY, skin); } catch (e) { /* 同上 */ }
  syncThemeUi();
  if (prev !== skin) slToast(`已切换主题：${(SKINS.find((x) => x.id === skin) || SKINS[0]).name}`);
}
// 主题设置浮层（调色板按钮 → 明暗模式 + 站点主题卡片）
function initSkinPicker() {
  const btn = $('#sl-skin');
  if (!btn) return;
  const moon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.2 14.2A8.4 8.4 0 0 1 9.8 3.8a8.4 8.4 0 1 0 10.4 10.4Z"/></svg>';
  const sun = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M4.4 4.4 6 6m12 12 1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.4 19.6 6 18M18 6l1.6-1.6"/></svg>';
  const panel = document.createElement('div');
  panel.className = 'skin-panel';
  panel.id = 'sl-skin-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', '主题设置');
  panel.hidden = true;
  panel.innerHTML = `
    <div class="sp-row"><span class="sp-title">主题设置</span><span class="sp-hint">自动记忆</span></div>
    <div class="sp-mode-row">
      <span class="sp-label">明暗模式</span>
      <div class="sp-seg" role="group" aria-label="明暗模式">
        <button type="button" class="sp-seg-btn" data-theme-set="dark">${moon}暗色</button>
        <button type="button" class="sp-seg-btn" data-theme-set="light">${sun}亮色</button>
      </div>
    </div>
    <div class="sp-divider"></div>
    <div class="sp-row"><span class="sp-title">站点主题</span><span class="sp-hint">切换后立即生效</span></div>
    <div class="sp-grid">${SKINS.map((s) => `
      <button type="button" class="skin-card" data-skin="${esc(s.id)}" aria-pressed="false" title="${esc(s.name)} · ${esc(s.desc)}">
        <span class="skin-thumb"><img src="${esc(s.thumb)}" alt="" width="160" height="90"></span>
        <span class="skin-meta"><span class="skin-name">${esc(s.name)}</span><span class="skin-dots">${s.colors.map((c) => `<i style="--c:${esc(c)}"></i>`).join('')}</span></span>
        <span class="skin-check" aria-hidden="true">✓</span>
      </button>`).join('')}</div>
    <div class="sp-foot">选择会保存在本机，不上传 · 明暗模式与站点主题可独立组合</div>`;
  document.body.appendChild(panel);

  let open = false;
  const place = () => {
    const r = btn.getBoundingClientRect();
    const pw = panel.offsetWidth || 344;
    const ph = panel.offsetHeight || 320;
    let left = r.right - pw;
    left = Math.max(10, Math.min(left, window.innerWidth - pw - 10));
    let top = r.bottom + 10;
    if (top + ph > window.innerHeight - 10) top = Math.max(10, r.top - ph - 10);
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  };
  const setOpen = (v) => {
    open = v;
    panel.hidden = !v;
    btn.setAttribute('aria-expanded', v ? 'true' : 'false');
    if (v) {
      syncThemeUi();
      place();
      const cur = panel.querySelector('.skin-card.on') || panel.querySelector('button');
      if (cur) cur.focus({ preventScroll: true });
    }
  };
  btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(!open); });
  panel.addEventListener('click', (e) => {
    const tb = e.target.closest('[data-theme-set]');
    if (tb) { setTheme(tb.dataset.themeSet); return; }
    const card = e.target.closest('.skin-card');
    if (card) setSkin(card.dataset.skin);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!open) return;
    if (panel.contains(e.target) || btn.contains(e.target)) return;
    setOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !open) return;
    setOpen(false);
    btn.focus();
  });
  window.addEventListener('resize', () => { if (open) place(); });
  window.addEventListener('scroll', () => { if (open) place(); }, true);
  // 首屏兜底：<head> 脚本已提前套用，这里确保样式表开关一致（避免 bfcache 恢复时错位）
  applyCyberCss(currentSkin());
}

const NAV = [
  { href: '', label: '首页', key: 'home' },
  { href: 'deals', label: '折扣中心', key: 'deals' },
  { href: 'rank', label: '排行榜', key: 'rank' },
  { href: 'random', label: '随机推荐', key: 'random' },
  { href: 'region', label: '地区低价', key: 'region' },
  { href: 'locked', label: '锁区游戏', key: 'locked' },
  { href: 'news', label: '资讯', key: 'news' },
];

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ---------------------------------------------------------------------------
// 国旗（内联 SVG，viewBox 0 0 64 48）—— 参考 steam-personal-calendar 的 FLAGS 绘法。
// Windows 浏览器不渲染 emoji 国旗（🇨🇳 会退化成字母「CN」），所以地区选择 / 地区卡统一用 SVG。
// 键 = 旗帜代码（多数与币种同码：CNY=中国、USD=美国、TRY=土耳其、ARS=阿根廷…）。
// ---------------------------------------------------------------------------
const FLAG_SVG = {
  CNY: '<svg viewBox="0 0 64 48"><path fill="#de2910" d="M0 0h64v48H0z"/><polygon fill="#ffde00" points="10.67,4.80 12.28,9.78 17.51,9.78 13.28,12.85 14.90,17.82 10.67,14.75 6.43,17.82 8.05,12.85 3.82,9.78 9.05,9.78"/><polygon fill="#ffde00" points="19.34,6.14 20.42,4.77 19.44,3.32 21.08,3.92 22.15,2.54 22.09,4.29 23.73,4.88 22.06,5.36 22.00,7.11 21.02,5.66"/><polygon fill="#ffde00" points="23.23,9.98 24.78,9.19 24.51,7.46 25.74,8.69 27.29,7.90 26.51,9.45 27.74,10.68 26.02,10.42 25.23,11.97 24.95,10.25"/><polygon fill="#ffde00" points="23.32,16.07 25.06,16.06 25.59,14.40 26.14,16.06 27.88,16.05 26.47,17.08 27.02,18.74 25.60,17.72 24.20,18.75 24.73,17.09"/><polygon fill="#ffde00" points="19.55,19.99 21.14,20.70 22.31,19.41 22.13,21.14 23.72,21.85 22.01,22.21 21.83,23.95 20.96,22.44 19.26,22.80 20.42,21.50"/></svg>',
  HKD: '<svg viewBox="0 0 64 48"><path fill="#de2910" d="M0 0h64v48H0z"/><g fill="#fff" transform="translate(32 24)"><ellipse cx="0" cy="-6.6" rx="2.5" ry="5.8"/><ellipse cx="0" cy="-6.6" rx="2.5" ry="5.8" transform="rotate(72)"/><ellipse cx="0" cy="-6.6" rx="2.5" ry="5.8" transform="rotate(144)"/><ellipse cx="0" cy="-6.6" rx="2.5" ry="5.8" transform="rotate(216)"/><ellipse cx="0" cy="-6.6" rx="2.5" ry="5.8" transform="rotate(288)"/></g><g fill="#de2910"><circle cx="32" cy="14.6" r="0.9"/><circle cx="40.5" cy="21.0" r="0.9"/><circle cx="37.3" cy="30.8" r="0.9"/><circle cx="26.7" cy="30.8" r="0.9"/><circle cx="23.5" cy="21.0" r="0.9"/></g></svg>',
  TWD: '<svg viewBox="0 0 64 48"><path fill="#fe0000" d="M0 0h64v48H0z"/><path fill="#000095" d="M0 0h28v20H0z"/><circle cx="14" cy="10" r="5" fill="#fff"/></svg>',
  USD: '<svg viewBox="0 0 64 48"><path fill="#b22234" d="M0 0h64v48H0z"/><path stroke="#fff" stroke-width="4" d="M0 8h64M0 16h64M0 24h64M0 32h64M0 40h64"/><path fill="#3c3b6e" d="M0 0h28v20H0z"/></svg>',
  RUB: '<svg viewBox="0 0 64 48"><path fill="#fff" d="M0 0h64v16H0z"/><path fill="#0039a6" d="M0 16h64v12H0z"/><path fill="#d52b1e" d="M0 32h64v16H0z"/></svg>',
  UAH: '<svg viewBox="0 0 64 48"><path fill="#0057b7" d="M0 0h64v24H0z"/><path fill="#ffd700" d="M0 24h64v24H0z"/></svg>',
  KZT: '<svg viewBox="0 0 64 48"><path fill="#00afca" d="M0 0h64v48H0z"/><circle cx="32" cy="24" r="8" fill="#ffd700"/></svg>',
  TRY: '<svg viewBox="0 0 64 48"><path fill="#e30a17" d="M0 0h64v48H0z"/><circle cx="26" cy="24" r="10" fill="#fff"/><circle cx="30" cy="24" r="8" fill="#e30a17"/><circle cx="40" cy="24" r="4" fill="#fff"/></svg>',
  ARS: '<svg viewBox="0 0 64 48"><path fill="#74acdf" d="M0 0h64v16H0zm0 32h64v16H0z"/><path fill="#fff" d="M0 16h64v16H0z"/><circle cx="32" cy="24" r="4" fill="#f6b40e"/></svg>',
  BRL: '<svg viewBox="0 0 64 48"><path fill="#009b3a" d="M0 0h64v48H0z"/><path fill="#ffdf00" d="M32 8l20 16-20 16L12 24z"/><circle cx="32" cy="24" r="8" fill="#002776"/></svg>',
  INR: '<svg viewBox="0 0 64 48"><path fill="#ff9933" d="M0 0h64v16H0z"/><path fill="#fff" d="M0 16h64v16H0z"/><path fill="#138808" d="M0 32h64v16H0z"/><circle cx="32" cy="24" r="4" fill="none" stroke="#000080" stroke-width="2"/></svg>',
  IDR: '<svg viewBox="0 0 64 48"><path fill="#ce1126" d="M0 0h64v24H0z"/><path fill="#fff" d="M0 24h64v24H0z"/></svg>',
  VND: '<svg viewBox="0 0 64 48"><path fill="#da251d" d="M0 0h64v48H0z"/><path fill="#ff0" d="M32 12l4 12h12l-10 7 4 11-10-7-10 7 4-11-10-7h12z"/></svg>',
  PHP: '<svg viewBox="0 0 64 48"><path fill="#0038a8" d="M16 0h48v24H16z"/><path fill="#ce1126" d="M16 24h48v24H16z"/><path fill="#fff" d="M0 0l24 24L0 48z"/></svg>',
  JPY: '<svg viewBox="0 0 64 48"><path fill="#fff" d="M0 0h64v48H0z"/><circle cx="32" cy="24" r="10" fill="#bc002d"/></svg>',
  EUR: '<svg viewBox="0 0 64 48"><path fill="#003399" d="M0 0h64v48H0z"/><circle cx="32" cy="24" r="12" fill="none" stroke="#ffcc00" stroke-width="4" stroke-dasharray="1 5"/></svg>',
  GBP: '<svg viewBox="0 0 64 48"><path fill="#012169" d="M0 0h64v48H0z"/><path stroke="#fff" stroke-width="10" d="M0 0l64 48M64 0L0 48"/><path stroke="#c8102e" stroke-width="5" d="M0 0l64 48M64 0L0 48"/><path stroke="#fff" stroke-width="14" d="M32 0v48M0 24h64"/><path stroke="#c8102e" stroke-width="8" d="M32 0v48M0 24h64"/></svg>',
  KRW: '<svg viewBox="0 0 64 48"><path fill="#fff" d="M0 0h64v48H0z"/><path fill="#cd2e3a" d="M32 14a10 10 0 010 20 10 10 0 010-20z"/><path fill="#0047a0" d="M32 34a10 10 0 010-20 10 10 0 010 20z"/></svg>',
  AUD: '<svg viewBox="0 0 64 48"><path fill="#012169" d="M0 0h64v48H0z"/><path stroke="#fff" stroke-width="6" d="M0 0l28 20M28 0L0 20"/><path stroke="#c8102e" stroke-width="3" d="M0 0l28 20M28 0L0 20"/><circle cx="48" cy="24" r="4" fill="#fff"/></svg>',
  CAD: '<svg viewBox="0 0 64 48"><path fill="#ff0000" d="M0 0h16v48H0zm48 0h16v48H48z"/><path fill="#fff" d="M16 0h32v48H16z"/><path fill="#ff0000" d="M32 10l4 10h8l-6 5 2 9-8-5-8 5 2-9-6-5h8z"/></svg>',
  SGD: '<svg viewBox="0 0 64 48"><path fill="#ef3340" d="M0 0h64v24H0z"/><path fill="#fff" d="M0 24h64v24H0z"/><circle cx="16" cy="12" r="6" fill="#fff"/><circle cx="18" cy="12" r="5" fill="#ef3340"/></svg>',
  MXN: '<svg viewBox="0 0 64 48"><path fill="#006847" d="M0 0h21v48H0z"/><path fill="#fff" d="M21 0h22v48H21z"/><path fill="#ce1126" d="M43 0h21v48H43z"/><circle cx="32" cy="24" r="4" fill="#8c6b2d"/></svg>',
  THB: '<svg viewBox="0 0 64 48"><path fill="#a51931" d="M0 0h64v8H0zm0 40h64v8H0z"/><path fill="#fff" d="M0 8h64v8H0zm0 32h64v8H0z"/><path fill="#2d2a4a" d="M0 16h64v16H0z"/></svg>',
  MYR: '<svg viewBox="0 0 64 48"><path fill="#cc0001" d="M0 0h64v48H0z"/><path stroke="#fff" stroke-width="3" d="M0 6h64M0 12h64M0 18h64M0 24h64M0 30h64M0 36h64M0 42h64"/><path fill="#010066" d="M0 0h28v24H0z"/><circle cx="12" cy="12" r="6" fill="#fc0"/></svg>',
  CHF: '<svg viewBox="0 0 64 48"><path fill="#d52b1e" d="M0 0h64v48H0z"/><path fill="#fff" d="M26 10h12v10h10v12H38v10H26V32H16V20h10z"/></svg>',
  PLN: '<svg viewBox="0 0 64 48"><path fill="#fff" d="M0 0h64v24H0z"/><path fill="#dc143c" d="M0 24h64v24H0z"/></svg>',
  ZAR: '<svg viewBox="0 0 64 48"><path fill="#e03c31" d="M0 0h64v24H0z"/><path fill="#001489" d="M0 24h64v24H0z"/><path fill="#007749" d="M0 0l24 24L0 48z"/><path fill="#ffb81c" d="M0 0l18 24L0 48z"/><path fill="#000" d="M0 0l11 24L0 48z"/></svg>',
  AED: '<svg viewBox="0 0 64 48"><path fill="#00732f" d="M16 0h48v16H16z"/><path fill="#fff" d="M16 16h48v16H16z"/><path fill="#000" d="M16 32h48v16H16z"/><path fill="#f00" d="M0 0h16v48H0z"/></svg>',
  SEK: '<svg viewBox="0 0 64 48"><path fill="#006aa7" d="M0 0h64v48H0z"/><path stroke="#fecc00" stroke-width="8" d="M20 0v48M0 24h64"/></svg>',
  NOK: '<svg viewBox="0 0 64 48"><path fill="#ba0c2f" d="M0 0h64v48H0z"/><path stroke="#fff" stroke-width="10" d="M18 0v48M0 24h64"/><path stroke="#00205b" stroke-width="5" d="M18 0v48M0 24h64"/></svg>',
  DKK: '<svg viewBox="0 0 64 48"><path fill="#c8102e" d="M0 0h64v48H0z"/><path stroke="#fff" stroke-width="8" d="M18 0v48M0 24h64"/></svg>',
  CZK: '<svg viewBox="0 0 64 48"><path fill="#fff" d="M0 0h64v24H0z"/><path fill="#d7141a" d="M0 24h64v24H0z"/><path fill="#11457e" d="M0 0l28 24L0 48z"/></svg>',
  HUF: '<svg viewBox="0 0 64 48"><path fill="#ce2939" d="M0 0h64v16H0z"/><path fill="#fff" d="M0 16h64v16H0z"/><path fill="#477050" d="M0 32h64v16H0z"/></svg>',
  RON: '<svg viewBox="0 0 64 48"><path fill="#002b7f" d="M0 0h21v48H0z"/><path fill="#fcd116" d="M21 0h22v48H21z"/><path fill="#ce1126" d="M43 0h21v48H43z"/></svg>',
  ILS: '<svg viewBox="0 0 64 48"><path fill="#fff" d="M0 0h64v48H0z"/><path stroke="#0038b8" stroke-width="4" d="M0 6h64M0 42h64"/></svg>',
  SAR: '<svg viewBox="0 0 64 48"><path fill="#006c35" d="M0 0h64v48H0z"/><path stroke="#fff" stroke-width="3" d="M14 30h36"/></svg>',
  GEL: '<svg viewBox="0 0 64 48"><path fill="#fff" d="M0 0h64v48H0z"/><path stroke="#f00" stroke-width="4" d="M22 0v48M42 0v48M0 24h64M0 10h64M0 38h64"/></svg>',
  NGN: '<svg viewBox="0 0 64 48"><path fill="#008751" d="M0 0h21v48H0z"/><path fill="#fff" d="M21 0h22v48H21z"/><path fill="#008751" d="M43 0h21v48H43z"/></svg>',
  EGP: '<svg viewBox="0 0 64 48"><path fill="#ce1126" d="M0 0h64v16H0z"/><path fill="#fff" d="M0 16h64v16H0z"/><path fill="#000" d="M0 32h64v16H0z"/></svg>',
};
// 站点 14 个价格区 → 旗帜代码（TR / AR 商店以 USD 计价，但旗帜仍按国家画：土耳其 / 阿根廷）
const REGION_FLAG_KEY = {
  cn: 'CNY', hk: 'HKD', us: 'USD', ru: 'RUB', ua: 'UAH', kz: 'KZT', tr: 'TRY',
  ar: 'ARS', br: 'BRL', in: 'INR', id: 'IDR', vn: 'VND', ph: 'PHP', jp: 'JPY',
};
function flagSvg(code, cls = '') {
  const svg = FLAG_SVG[String(code || '').toUpperCase()];
  if (!svg) return '';
  return `<span class="flag-svg${cls ? ' ' + cls : ''}" aria-hidden="true">${svg}</span>`;
}
function regionFlag(cc, cls = '') {
  return flagSvg(REGION_FLAG_KEY[String(cc || '').toLowerCase()] || '', cls);
}
// 汇率换算页（assets/fx.js）复用同一份旗帜
window.SL_FLAGS = { svg: flagSvg, region: regionFlag, has: (code) => !!FLAG_SVG[String(code || '').toUpperCase()] };

function params() {
  return new URLSearchParams(location.search);
}

function region() {
  const q = params().get('region');
  const saved = localStorage.getItem(REGION_KEY);
  return (q || saved || 'cn').toLowerCase();
}

function setRegion(cc) {
  localStorage.setItem(REGION_KEY, cc);
  const u = new URL(location.href);
  u.searchParams.set('region', cc);
  location.href = u.toString();
}

// ---------------------------------------------------------------------------
// 查询串构造（页面加载与导航预取共用同一份 → 浏览器 HTTP 缓存才能精确命中）
// ---------------------------------------------------------------------------
function gameAppid() {
  // 路径永远优先：静态镜像里 game.html 只有一份壳，若先读 meta[name="sl-appid"] 会让所有 /game/<id> 都变成抓壳时的游戏
  return (location.pathname.match(/\/game\/(\d+)/) || [])[1]
    || (document.querySelector('meta[name="sl-appid"]') || {}).content;
}

function dealsInitState() {
  const q = params();
  return {
    region: region(),
    minDiscount: Number(q.get('minDiscount') || 0),
    maxDiscount: q.get('maxDiscount') || '',
    lowOnly: q.get('lowOnly') === '1',
    ...tagStateFromQuery(q),
    genre: q.get('genre') || '',
    sort: q.get('sort') || 'hot',
    maxPrice: q.get('maxPrice') || '',
    q: q.get('q') || '',
    page: Math.max(1, Number(q.get('page') || 1)),
  };
}

function dealsQs(state) {
  const qs = new URLSearchParams({ region: state.region, sort: state.sort, page: String(state.page), size: '60' });
  if (state.minDiscount) qs.set('minDiscount', String(state.minDiscount));
  if (state.maxDiscount !== '' && state.maxDiscount !== null && state.maxDiscount !== undefined) qs.set('maxDiscount', String(state.maxDiscount));
  if (state.lowOnly) qs.set('lowOnly', '1');
  appendTagQs(qs, state);
  if (state.genre) qs.set('genre', state.genre);
  if (state.maxPrice) qs.set('maxPrice', state.maxPrice);
  if (state.q) qs.set('q', state.q);
  return qs.toString();
}

function rankInitState() {
  const q = params();
  return { type: q.get('type') || 'players', region: region() };
}

function rankQs(type, reg) {
  return new URLSearchParams({ type, region: reg, limit: '100' }).toString();
}

function lockedInitState() {
  const q = params();
  const view = q.get('view') === 'all' ? 'all' : 'priced';
  return {
    view,
    category: q.get('category') || '',
    genre: q.get('genre') || '',
    ...tagStateFromQuery(q),
    // 「外区有价」默认按折扣最大（免费开玩沉底）；「完整名单」默认按外区最低价
    sort: q.get('sort') || (view === 'priced' ? 'discount' : 'price'),
    q: q.get('q') || '',
    page: Math.max(1, Number(q.get('page') || 1)),
  };
}

function lockedQs(state) {
  const qs = new URLSearchParams({ sort: state.sort, page: String(state.page), size: state.view === 'priced' ? '36' : '48' });
  if (state.view === 'priced') qs.set('priced', '1');
  appendTagQs(qs, state);
  if (state.category) qs.set('category', state.category);
  if (state.genre) qs.set('genre', state.genre);
  if (state.q) qs.set('q', state.q);
  return qs.toString();
}

function parseIdListParam(raw, max = 20) {
  const arr = String(raw || '').split(',').map((s) => s.trim()).filter((s) => /^\d{1,12}$/.test(s));
  const out = [];
  for (const s of arr) {
    const n = Number(s);
    if (n > 0 && !out.includes(n)) out.push(n);
    if (out.length >= max) break;
  }
  return out;
}
function parseGroupParam(raw, max = 8) {
  const out = [];
  for (const k of String(raw || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (/^[a-z0-9_-]{1,32}$/i.test(k) && !out.includes(k)) out.push(k);
    if (out.length >= max) break;
  }
  return out;
}
function tagStateFromQuery(q) {
  return {
    tags: parseIdListParam(q.get('tags')),
    tagMode: q.get('tagMode') === 'any' ? 'any' : 'all',
    excludeTags: parseIdListParam(q.get('excludeTags')),
    tagGroups: parseGroupParam(q.get('tagGroups')),
  };
}
function appendTagQs(qs, state) {
  if (state.tags && state.tags.length) qs.set('tags', state.tags.join(','));
  if (state.tagMode === 'any' && ((state.tags && state.tags.length) || (state.tagGroups && state.tagGroups.length))) qs.set('tagMode', 'any');
  if (state.excludeTags && state.excludeTags.length) qs.set('excludeTags', state.excludeTags.join(','));
  if (state.tagGroups && state.tagGroups.length) qs.set('tagGroups', state.tagGroups.join(','));
  return qs;
}

let _tagCatalogCache = { at: 0, data: null, promise: null };
function loadTagCatalog(force) {
  const now = Date.now();
  if (!force && _tagCatalogCache.data && now - _tagCatalogCache.at < 15000) return Promise.resolve(_tagCatalogCache.data);
  if (!force && _tagCatalogCache.promise) return _tagCatalogCache.promise;
  _tagCatalogCache.promise = apiFetch(BASE + '/api/tags', { headers: { Accept: 'application/json' }, cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then((d) => { _tagCatalogCache.data = d; _tagCatalogCache.at = Date.now(); _tagCatalogCache.promise = null; return d; })
    .catch((e) => { _tagCatalogCache.promise = null; throw e; });
  return _tagCatalogCache.promise;
}

let _activeTagPanel = null;

function createTagPanel({ mount, state, onApply }) {
  if (_activeTagPanel) { try { _activeTagPanel.destroy(); } catch (e) { /* ignore */ } }
  let catalog = null;
  let loadError = '';
  let pickMode = 'include';
  let query = '';
  let limit = 36;
  let collapsed = false;
  let timer = null;
  let polls = 0;
  let composing = false;

  mount.innerHTML = `
  <section class="panel sl-tag-panel" aria-label="标签筛选">
    <div class="sl-tag-head">
      <div class="sl-tag-title"><strong>🏷 标签筛选</strong><span class="sl-tag-sub">Steam 社区标签 · 多标签组合与排除</span></div>
      <div class="sl-tag-head-actions">
        <span class="sl-tag-sync" data-tg-sync>标签数据加载中…</span>
        <button type="button" class="sl-mini-btn" data-tg-clear hidden>清空标签</button>
        <button type="button" class="sl-mini-btn" data-tg-collapse aria-expanded="true">收起</button>
      </div>
    </div>
    <div class="sl-tag-body" data-tg-body>
      <div class="sl-tag-groups">
        <span class="sl-tag-row-label">玩法精选</span>
        <div class="sl-tag-group-chips" data-tg-groups></div>
      </div>
      <div class="sl-tag-selected" data-tg-selected hidden></div>
      <div class="sl-tag-controls">
        <div class="seg sl-seg-sm" data-tg-mode role="group" aria-label="多标签组合方式">
          <button type="button" data-mode="all">同时包含</button>
          <button type="button" data-mode="any">任一匹配</button>
        </div>
        <div class="seg sl-seg-sm" data-tg-pick role="group" aria-label="点击标签时加入方式">
          <button type="button" data-pick="include">点击加入包含</button>
          <button type="button" data-pick="exclude">点击加入排除</button>
        </div>
        <input type="search" class="search-input sl-tag-search" data-tg-search placeholder="搜索标签（中文 / 英文 / ID）…" aria-label="搜索标签">
      </div>
      <div class="sl-tag-chips" data-tg-chips role="group" aria-label="可选标签"></div>
      <div class="sl-tag-foot">
        <span class="sl-tag-hint">点选上方标签可组合筛选；右键标签或切换「排除」可过滤掉不想要的内容。</span>
        <button type="button" class="sl-mini-btn" data-tg-more hidden>展开更多标签</button>
      </div>
    </div>
  </section>`;

  const elSync = mount.querySelector('[data-tg-sync]');
  const elClear = mount.querySelector('[data-tg-clear]');
  const elGroups = mount.querySelector('[data-tg-groups]');
  const elSelected = mount.querySelector('[data-tg-selected]');
  const elChips = mount.querySelector('[data-tg-chips]');
  const elMore = mount.querySelector('[data-tg-more]');
  const elMode = mount.querySelector('[data-tg-mode]');
  const elPick = mount.querySelector('[data-tg-pick]');
  const elBody = mount.querySelector('[data-tg-body]');
  const elCollapse = mount.querySelector('[data-tg-collapse]');

  function nameMap() {
    const m = new Map();
    if (catalog && Array.isArray(catalog.tags)) for (const t of catalog.tags) m.set(Number(t.id), t);
    return m;
  }

  function renderAll() {
    const nm = nameMap();
    const nameOf = (id) => (nm.get(Number(id)) ? nm.get(Number(id)).name : ('#' + id));
    const groupLabel = (k) => {
      const g = (catalog && catalog.groups || []).find((x) => x.key === k);
      return g ? g.label : k;
    };

    // 同步状态徽标
    if (loadError && !catalog) {
      elSync.textContent = '标签数据暂不可用（' + loadError + '），仍可先用其它筛选';
    } else if (catalog && catalog.stats) {
      const st = catalog.stats;
      if (st.syncing) {
        elSync.textContent = '标签后台同步中 ' + num(st.done || 0) + '/' + num(st.total || st.targetDeals || 0) + '（已可用，随同步补全）';
        elSync.classList.add('syncing');
      } else {
        elSync.textContent = '已收录 ' + num(st.knownApps || 0) + ' 款游戏标签' + (st.lastSyncAt ? ' · 最近同步 ' + new Date(st.lastSyncAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '');
        elSync.classList.remove('syncing');
      }
    }

    // 玩法精选组
    if (catalog) {
      elGroups.innerHTML = (catalog.groups || []).map((g) => {
        const on = state.tagGroups.includes(g.key);
        return `<button type="button" class="sl-group-chip${on ? ' on' : ''}" data-group="${esc(g.key)}" aria-pressed="${on}" title="${esc(g.desc || '')}（组内任一匹配：${esc((g.tagNames || []).join(' / '))}）">${esc(g.label)}</button>`;
      }).join('');
    } else {
      elGroups.innerHTML = '<span class="sl-tag-placeholder">标签列表加载中…</span>';
    }

    // 已选标签汇总行
    const hasSel = state.tags.length || state.excludeTags.length || state.tagGroups.length;
    elClear.hidden = !hasSel;
    elSelected.hidden = !hasSel;
    if (hasSel) {
      const parts = [];
      if (state.tagGroups.length) {
        parts.push('<span class="sl-sel-kind">玩法</span>' + state.tagGroups.map((k) => `<button type="button" class="sl-sel-chip grp" data-rm-group="${esc(k)}" title="点击移除">🎯 ${esc(groupLabel(k))} ×</button>`).join(''));
      }
      if (state.tags.length) {
        parts.push(`<span class="sl-sel-kind">包含（${state.tagMode === 'any' ? '任一' : '全部'}）</span>` + state.tags.map((id) => `<button type="button" class="sl-sel-chip inc" data-rm-inc="${id}" title="点击移除">${esc(nameOf(id))} ×</button>`).join(''));
      }
      if (state.excludeTags.length) {
        parts.push('<span class="sl-sel-kind exc">排除</span>' + state.excludeTags.map((id) => `<button type="button" class="sl-sel-chip exc" data-rm-exc="${id}" title="点击移除">⊘ ${esc(nameOf(id))} ×</button>`).join(''));
      }
      elSelected.innerHTML = parts.join('<span class="sl-sel-sep">·</span>');
    } else {
      elSelected.innerHTML = '';
    }

    // 模式与点选方式按钮态
    elMode.querySelectorAll('button[data-mode]').forEach((b) => {
      const on = b.dataset.mode === state.tagMode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    elPick.querySelectorAll('button[data-pick]').forEach((b) => {
      const on = b.dataset.pick === pickMode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });

    // 可选标签 chips（支持中文/英文/ID 子串搜索）
    if (!catalog) {
      elChips.innerHTML = '<span class="sl-tag-placeholder">正在获取标签词典…</span>';
      elMore.hidden = true;
      return;
    }
    const q = query.trim().toLowerCase();
    const qCompact = q.replace(/[\s-]+/g, '');
    const pool = (catalog.tags || []).filter((t) => {
      const id = Number(t.id);
      if (state.tags.includes(id) || state.excludeTags.includes(id)) return false;
      if (!q) return true;
      return String(id) === q || String(t.name || '').toLowerCase().includes(q)
        || String(t.en || '').toLowerCase().includes(q) || String(t.en || '').toLowerCase().replace(/[\s-]+/g, '').includes(qCompact);
    });
    const shown = pool.slice(0, limit);
    elChips.innerHTML = shown.length
      ? shown.map((t) => `<button type="button" class="sl-tag-chip" data-chip-id="${Number(t.id)}" title="${esc(t.en || t.name)} · 当前数据集出现 ${num(t.count || 0)} 次（右键可加入排除）"><span>${esc(t.name)}</span>${t.count > 0 ? `<em>${num(t.count)}</em>` : ''}</button>`).join('')
      : `<span class="sl-tag-placeholder">${q ? '没有匹配「' + esc(query) + '」的标签，可换关键词试试' : '暂无可展示的更多标签'}</span>`;
    elMore.hidden = pool.length <= limit;
    if (!elMore.hidden) elMore.textContent = `展开更多（还有 ${num(pool.length - limit)} 个）`;
  }

  function mutateSelection(mut) {
    mut();
    renderAll();
    onApply();
  }

  function toggleTag(id, mode) {
    const tid = Number(id);
    if (!Number.isInteger(tid) || tid <= 0) return;
    mutateSelection(() => {
      if (mode === 'exclude') {
        if (state.excludeTags.includes(tid)) state.excludeTags = state.excludeTags.filter((x) => x !== tid);
        else {
          state.excludeTags = state.excludeTags.concat(tid);
          state.tags = state.tags.filter((x) => x !== tid);
        }
      } else {
        if (state.tags.includes(tid)) state.tags = state.tags.filter((x) => x !== tid);
        else {
          state.tags = state.tags.concat(tid);
          state.excludeTags = state.excludeTags.filter((x) => x !== tid);
        }
      }
    });
  }

  function toggleGroup(key) {
    mutateSelection(() => {
      if (state.tagGroups.includes(key)) state.tagGroups = state.tagGroups.filter((x) => x !== key);
      else state.tagGroups = state.tagGroups.concat(key);
    });
  }

  mount.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-chip-id]');
    if (chip) { toggleTag(Number(chip.dataset.chipId), pickMode); return; }
    const grp = e.target.closest('[data-group]');
    if (grp) { toggleGroup(grp.dataset.group); return; }
    const rmInc = e.target.closest('[data-rm-inc]');
    if (rmInc) { toggleTag(Number(rmInc.dataset.rmInc), 'include'); return; }
    const rmExc = e.target.closest('[data-rm-exc]');
    if (rmExc) { toggleTag(Number(rmExc.dataset.rmExc), 'exclude'); return; }
    const rmGrp = e.target.closest('[data-rm-group]');
    if (rmGrp) { toggleGroup(rmGrp.dataset.rmGroup); return; }
    const modeBtn = e.target.closest('[data-mode]');
    if (modeBtn) {
      if (state.tagMode !== modeBtn.dataset.mode) {
        state.tagMode = modeBtn.dataset.mode;
        renderAll();
        onApply();
      }
      return;
    }
    const pickBtn = e.target.closest('[data-pick]');
    if (pickBtn) { pickMode = pickBtn.dataset.pick; renderAll(); return; }
    if (e.target.closest('[data-tg-clear]')) {
      mutateSelection(() => { state.tags = []; state.excludeTags = []; state.tagGroups = []; });
      return;
    }
    if (e.target.closest('[data-tg-more]')) { limit += 120; renderAll(); return; }
    if (e.target.closest('[data-tg-collapse]')) {
      collapsed = !collapsed;
      elBody.hidden = collapsed;
      elCollapse.textContent = collapsed ? '展开' : '收起';
      elCollapse.setAttribute('aria-expanded', String(!collapsed));
    }
  });

  mount.addEventListener('contextmenu', (e) => {
    const chip = e.target.closest('[data-chip-id]');
    if (chip) { e.preventDefault(); toggleTag(Number(chip.dataset.chipId), 'exclude'); }
  });

  const searchInput = mount.querySelector('[data-tg-search]');
  searchInput.addEventListener('compositionstart', () => { composing = true; });
  searchInput.addEventListener('compositionend', () => { composing = false; query = searchInput.value; limit = Math.max(limit, 60); renderAll(); });
  searchInput.addEventListener('input', () => {
    if (composing) return;
    query = searchInput.value;
    if (query.trim()) limit = Math.max(limit, 60);
    renderAll();
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      // 回车把当前搜索词唯一命中的标签直接加入，减少点击
      e.preventDefault();
      const first = elChips.querySelector('[data-chip-id]');
      if (first) toggleTag(Number(first.dataset.chipId), pickMode);
    }
  });

  function loadCatalog(force) {
    loadTagCatalog(force).then((d) => {
      catalog = d;
      loadError = '';
      renderAll();
      if (d && d.stats && d.stats.syncing && polls < 40) {
        polls++;
        timer = setTimeout(() => loadCatalog(true), 10000);
      }
    }).catch((err) => {
      loadError = err && err.message ? err.message : 'unknown';
      renderAll();
    });
  }

  renderAll();
  loadCatalog(false);

  const apiObj = {
    toggleTag,
    toggleCardTag(id, exclude) {
      toggleTag(id, exclude ? 'exclude' : 'include');
    },
    syncFromState() { renderAll(); },
    resetUi() { query = ''; searchInput.value = ''; limit = 36; renderAll(); },
    destroy() {
      if (timer) { clearTimeout(timer); timer = null; }
      if (_activeTagPanel === apiObj) _activeTagPanel = null;
    },
  };
  _activeTagPanel = apiObj;
  return apiObj;
}

function cardTagChipsHtml(item, max = 3) {
  const list = Array.isArray(item && item.tagItems) ? item.tagItems.slice(0, max) : [];
  if (!list.length) return '';
  return `<div class="card-tags">${list.map((t) => `<span class="card-tag" role="button" tabindex="0" data-card-tagid="${Number(t.id)}" title="点击按标签「${esc(t.name)}」筛选（Shift+点击排除）">${esc(t.name)}</span>`).join('')}</div>`;
}

// 卡片标签点击全局代理（只绑定一次）
if (!window.__slCardTagBound) {
  window.__slCardTagBound = true;
  const activateCardTag = (el, ev) => {
    if (ev) { ev.preventDefault(); ev.stopPropagation(); }
    if (!_activeTagPanel) return;
    const id = Number(el.dataset.cardTagid);
    _activeTagPanel.toggleCardTag(id, !!(ev && ev.shiftKey));
  };
  document.addEventListener('click', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('[data-card-tagid]') : null;
    if (el) activateCardTag(el, e);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target && e.target.closest ? e.target.closest('[data-card-tagid]') : null;
    if (el) activateCardTag(el, e);
  });
}

function newsInitState() {
  const q = params();
  return { page: Math.max(1, Number(q.get('page') || 1)) };
}

function newsQs(state) {
  return new URLSearchParams({ page: String(state.page), size: '12' }).toString();
}

function postSlug() {
  return ((document.querySelector('meta[name="sl-slug"]') || {}).content)
    || (location.pathname.match(/\/news\/([a-z0-9][a-z0-9-]+)/) || [])[1] || '';
}

function postMissing() {
  return !!document.querySelector('meta[name="sl-missing"]');
}

// ---------------------------------------------------------------------------
// 预取：① 进入页面时页面数据与 /api/meta 并行发起（不再串行两个 RTT）
//       ② 鼠标悬停 / 聚焦导航链接时低优先级预取目标页首屏 API（配合 API 的 60s 浏览器缓存，点进去即命中）
// ---------------------------------------------------------------------------
function softPrefetch(apiPath) {
  if (prefetched.has(apiPath)) return;
  prefetched.add(apiPath);
  try {
    apiFetch(BASE + '/api/' + apiPath, { headers: { Accept: 'application/json' }, priority: 'low' }).catch(() => {});
  } catch (e) { /* ignore */ }
}
const prefetched = new Set();

function prefetchNav(key) {
  try {
    const reg = region();
    if (key === 'home') softPrefetch('home?region=' + encodeURIComponent(reg));
    else if (key === 'deals') softPrefetch('deals?' + dealsQs(dealsInitState()));
    else if (key === 'rank') { const s = rankInitState(); softPrefetch('rank?' + rankQs(s.type, s.region)); }
    else if (key === 'region') {
      softPrefetch('regions');
      softPrefetch('region-lows?base=' + encodeURIComponent(reg) + '&limit=24');
    } else if (key === 'locked') softPrefetch('locked?' + lockedQs(lockedInitState()));
    else if (key === 'news') softPrefetch('news?' + newsQs(newsInitState()));
  } catch (e) { /* 预取失败不影响正常加载 */ }
}

/** 首屏数据预取：与 /api/meta 并行，返回给各 render 函数消费（已挂空 catch，避免未处理拒绝告警） */
function prefetchForPage() {
  const guard = (p) => { p.catch(() => {}); return p; };
  try {
    if (PAGE === 'home') return { home: guard(api('home?region=' + encodeURIComponent(region()))) };
    if (PAGE === 'deals') return { deals: guard(api('deals?' + dealsQs(dealsInitState()))) };
    if (PAGE === 'rank') { const s = rankInitState(); return { rank: guard(api('rank?' + rankQs(s.type, s.region))) }; }
    if (PAGE === 'region') {
      const reg = region();
      return {
        overview: guard(api('regions')),
        lows: guard(api('region-lows?base=' + encodeURIComponent(reg) + '&limit=24')),
      };
    }
    if (PAGE === 'locked') return { locked: guard(api('locked?' + lockedQs(lockedInitState()))) };
    if (PAGE === 'game') return { game: guard(api('game/' + encodeURIComponent(gameAppid()))) };
    if (PAGE === 'news') return { news: guard(api('news?' + newsQs(newsInitState()))) };
    if (PAGE === 'random') {
      const s = randomInitState();
      return { randomState: s, random: guard(api('random?' + randomQs(s))) };
    }
    if (PAGE === 'post') {
      if (postMissing()) return {};
      return {
        post: guard(api('news/' + encodeURIComponent(postSlug()))),
        newsList: guard(api('news?page=1&size=4')),
      };
    }
  } catch (e) { /* ignore */ }
  return {};
}

// 异步加载时的骨架屏（沿用模板里的 .skeleton / .sk-* 样式）
const SK = {
  card: () => '<div class="sk-card"><div class="skeleton sk-thumb"></div><div class="sk-lines"><div class="skeleton sk-line w80"></div><div class="skeleton sk-line w60"></div><div class="skeleton sk-line w40"></div></div></div>',
  cards: (n, cls = '') => `<div class="sk-grid ${cls}">${Array.from({ length: n }, () => SK.card()).join('')}</div>`,
  row: () => '<div class="sk-row"><div class="skeleton sk-thumb"></div><div class="sk-grow"><div class="skeleton sk-line w60"></div><div class="skeleton sk-line w40"></div></div><div class="skeleton sk-line"></div></div>',
  rows: (n) => `<div class="sk-rows">${Array.from({ length: n }, () => SK.row()).join('')}</div>`,
  deals: () => SK.cards(8),
  rank: () => SK.rows(8),
  region: () => `<div class="sk-grid">${Array.from({ length: 8 }, () => '<div class="skeleton sk-region"></div>').join('')}</div><div class="sk-section-gap"></div>${SK.rows(6)}`,
  locked: (view) => (view === 'all' ? SK.rows(8) : SK.cards(6, 'cols-3')),
  news: () => `<div class="news-list">${Array.from({ length: 3 }, () => '<div class="ncard sk-ncard"><div class="skeleton sk-cover"></div><div class="sk-lines"><div class="skeleton sk-line w40"></div><div class="skeleton sk-line w80"></div><div class="skeleton sk-line w60"></div></div></div>').join('')}</div>`,
  newsCards: (n) => `<div class="news-grid">${Array.from({ length: n }, () => '<div class="ncard sk-ncard"><div class="skeleton sk-cover"></div><div class="sk-lines"><div class="skeleton sk-line w60"></div><div class="skeleton sk-line w80"></div><div class="skeleton sk-line w40"></div></div></div>').join('')}</div>`,
};

const CURRENCY_SYM = { CNY: '¥', USD: '$', RUB: '₽', UAH: '₴', KZT: '₸', BRL: 'R$', INR: '₹', IDR: 'Rp', VND: '₫', PHP: '₱', HKD: 'HK$', JPY: '¥' };

function money(v, ccy) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  const sym = CURRENCY_SYM[ccy] || '';
  if (ccy === 'IDR' || ccy === 'VND' || ccy === 'JPY' || ccy === 'KZT') {
    return sym + Math.round(n).toLocaleString('zh-CN');
  }
  return sym + n.toFixed(2);
}

const cny = (v) => (v === null || v === undefined || !Number.isFinite(Number(v))) ? '—' : '¥' + Number(v).toFixed(2);

function pct(v) {
  return (v === null || v === undefined || !Number.isFinite(Number(v))) ? '—' : Math.round(Number(v)) + '%';
}

function num(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  if (n >= 10000) return (n / 10000).toFixed(1) + ' 万';
  return n.toLocaleString('zh-CN');
}

function fromNow(ms) {
  if (!ms) return '—';
  const d = Math.max(0, ms - Date.now());
  const days = Math.floor(d / 86400000);
  const h = Math.floor((d % 86400000) / 3600000);
  const m = Math.floor((d % 3600000) / 60000);
  if (days > 0) return `${days} 天 ${h} 小时`;
  if (h > 0) return `${h} 小时 ${m} 分`;
  return `${m} 分`;
}

function ago(iso) {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  const d = Math.max(0, Date.now() - t);
  const m = Math.round(d / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.round(h / 24)} 天前`;
}

function fmtTime(ms) {
  if (!ms) return '—';
  const d = new Date(Number(ms));
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 「12 月 18 日 02:00」—— 季节特卖横幅用（北京时间 = 浏览器本地时区，页面面向国区用户） */
function fmtSaleTime(ms) {
  if (!ms) return '—';
  const d = new Date(Number(ms));
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

async function api(path, opts) {
  const res = await apiFetch(BASE + '/api/' + path, { headers: { Accept: 'application/json' }, ...opts });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
  if (!res.ok) {
    const msg = (json && (json.message || json.error)) || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.payload = json;
    throw err;
  }
  return json;
}

// ---------------------------------------------------------------------------
// 交互质感：入场动画 / 鼠标追光 / 数字滚动
// ---------------------------------------------------------------------------
let revealIO = null;
function initReveal(scope = document) {
  const els = $$('.rv:not(.rv-in)', scope);
  if (!els.length) return;
  if (!('IntersectionObserver' in window) || reduceMotion()) {
    els.forEach((el) => el.classList.add('rv-in'));
    return;
  }
  if (!revealIO) {
    revealIO = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (en.isIntersecting) { en.target.classList.add('rv-in'); revealIO.unobserve(en.target); }
      }
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.04 });
  }
  els.forEach((el) => revealIO.observe(el));
}

let spotQueued = false;
let spotLast = null;
function initSpotlight() {
  if (reduceMotion() || !window.matchMedia('(hover: hover)').matches) return;
  document.addEventListener('mousemove', (e) => {
    const t = e.target && e.target.closest ? e.target.closest('.card, .lcard, .kpi-tile, .help-card, .ncard, .dg-item') : null;
    if (!t) return;
    spotLast = { t, x: e.clientX, y: e.clientY };
    if (spotQueued) return;
    spotQueued = true;
    requestAnimationFrame(() => {
      spotQueued = false;
      if (!spotLast) return;
      const r = spotLast.t.getBoundingClientRect();
      if (!r.width || !r.height) return;
      spotLast.t.style.setProperty('--mx', (((spotLast.x - r.left) / r.width) * 100).toFixed(1) + '%');
      spotLast.t.style.setProperty('--my', (((spotLast.y - r.top) / r.height) * 100).toFixed(1) + '%');
    });
  }, { passive: true });
}

function fmtCount(n, dec, prefix, suffix) {
  let s;
  if (dec > 0) s = Number(n).toFixed(dec);
  else s = Math.round(Number(n)).toLocaleString('zh-CN');
  return (prefix || '') + s + (suffix || '');
}

function initCountUp(scope = document) {
  const els = $$('[data-count]', scope);
  if (!els.length) return;
  const reduce = reduceMotion();
  for (const el of els) {
    const target = Number(el.dataset.count);
    if (!Number.isFinite(target)) continue;
    const dec = Number(el.dataset.dec || 0);
    const prefix = el.dataset.prefix || '';
    const suffix = el.dataset.suffix || '';
    const done = () => { el.textContent = fmtCount(target, dec, prefix, suffix); };
    if (reduce) { done(); continue; }
    const t0 = performance.now();
    const DUR = 900;
    const step = (now) => {
      const p = Math.min(1, (now - t0) / DUR);
      const e = 1 - Math.pow(1 - p, 3);
      el.textContent = fmtCount(target * e, dec, prefix, suffix);
      if (p < 1 && el.isConnected) requestAnimationFrame(step);
    };
    el.textContent = fmtCount(0, dec, prefix, suffix);
    requestAnimationFrame(step);
  }
}

// ---------------------------------------------------------------------------
// 布局
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 地区选择下拉（带 SVG 国旗）
//   · 菜单挂到 <body>（顶栏有 overflow:hidden + backdrop-filter，固定定位的子元素会被裁掉/错位）
//   · 打开时按按钮位置 fixed 定位，窗口缩放 / 页面滚动时重新对齐
//   · 键盘：↑↓ 移动、Home/End 首尾、Enter/Space 选择、Esc 关闭并回焦按钮、Tab 关闭
// ---------------------------------------------------------------------------
function initRegionPicker() {
  const btn = $('#sl-region');
  const menu = $('#sl-region-menu');
  if (!btn || !menu) return;
  document.body.appendChild(menu);
  const items = $$('.rp-item', menu);
  let open = false;

  const place = () => {
    const r = btn.getBoundingClientRect();
    const w = Math.min(268, window.innerWidth - 16);
    menu.style.width = w + 'px';
    menu.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + 'px';
    const mh = Math.min(menu.scrollHeight || 360, 392);
    const below = window.innerHeight - r.bottom - 8;
    const top = (below >= mh || r.top - 8 < mh) ? (r.bottom + 6) : (r.top - 6 - mh);
    menu.style.top = Math.max(8, Math.min(top, window.innerHeight - mh - 8)) + 'px';
  };
  const close = (refocus) => {
    if (!open) return;
    open = false;
    menu.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    if (refocus) btn.focus();
  };
  const openMenu = (focusIdx) => {
    open = true;
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    place();
    const cur = items.findIndex((it) => it.classList.contains('on'));
    const idx = typeof focusIdx === 'number' ? Math.max(0, Math.min(items.length - 1, focusIdx)) : cur;
    if (idx >= 0 && items[idx]) items[idx].focus({ preventScroll: true });
  };
  const move = (from, step) => {
    if (!items.length) return;
    const next = (from + step + items.length) % items.length;
    items[next].focus({ preventScroll: true });
    items[next].scrollIntoView({ block: 'nearest' });
  };

  btn.addEventListener('click', () => (open ? close() : openMenu()));
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) openMenu();
      else move(items.indexOf(document.activeElement), e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Escape') close();
  });
  menu.addEventListener('keydown', (e) => {
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); move(i, 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(i, -1); }
    else if (e.key === 'Home') { e.preventDefault(); if (items[0]) items[0].focus(); }
    else if (e.key === 'End') { e.preventDefault(); move(-1, 0); }
    else if (e.key === 'Escape') { e.preventDefault(); close(true); }
    else if (e.key === 'Tab') close();
  });
  items.forEach((it) => it.addEventListener('click', () => {
    const cc = it.dataset.cc;
    close();
    if (cc && cc !== region()) setRegion(cc);
  }));
  document.addEventListener('click', (e) => {
    if (!open) return;
    if (menu.contains(e.target) || btn.contains(e.target)) return;
    close();
  });
  window.addEventListener('resize', () => { if (open) place(); });
  window.addEventListener('scroll', () => { if (open) place(); }, true);
}

// 窄屏侧边栏导航（≤1024px）：抽屉独立于 topbar 渲染（避免 backdrop-filter 影响 fixed 定位），桌面端完全隐藏
function initSideNav() {
  const drawer = $('#sl-side-drawer');
  const backdrop = $('#sl-side-backdrop');
  const openBtn = $('#sl-nav-open');
  const closeBtn = $('#sl-nav-close');
  if (!drawer || !openBtn) return;
  let hideTimer = null;

  function isOpen() { return drawer.classList.contains('open'); }

  function openDrawer() {
    if (window.innerWidth > 1024 || isOpen()) return;
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    openBtn.setAttribute('aria-expanded', 'true');
    openBtn.setAttribute('aria-label', '关闭导航菜单');
    if (backdrop) backdrop.hidden = false;
    document.body.classList.add('sl-drawer-open');
    if (closeBtn) { try { closeBtn.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }

  function closeDrawer(restoreFocus, instant) {
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
    const wasOpen = isOpen();
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
    openBtn.setAttribute('aria-expanded', 'false');
    openBtn.setAttribute('aria-label', '打开导航菜单');
    document.body.classList.remove('sl-drawer-open');
    const finish = () => { if (backdrop && !isOpen()) backdrop.hidden = true; };
    if (instant || !wasOpen) finish();
    else hideTimer = setTimeout(finish, 220);
    if (restoreFocus && wasOpen) { try { openBtn.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }

  openBtn.addEventListener('click', () => { if (isOpen()) closeDrawer(true); else openDrawer(); });
  if (closeBtn) closeBtn.addEventListener('click', () => closeDrawer(true));
  if (backdrop) backdrop.addEventListener('click', () => closeDrawer(false));

  drawer.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a.side-link') : null;
    if (a) closeDrawer(false);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) { e.preventDefault(); closeDrawer(true); }
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 1024 && isOpen()) closeDrawer(false, true);
  });

  const sideSearch = $('#sl-side-search');
  if (sideSearch) {
    sideSearch.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const q = sideSearch.value.trim();
      if (q) { closeDrawer(false); location.href = `${BASE}/deals?q=${encodeURIComponent(q)}&region=${encodeURIComponent(region())}`; }
    });
  }

  drawer.querySelectorAll('a.side-link').forEach((a) => {
    const key = a.dataset.navKey;
    if (!key) return;
    const warm = () => prefetchNav(key);
    a.addEventListener('pointerenter', warm, { once: true });
    a.addEventListener('focus', warm, { once: true });
    a.addEventListener('touchstart', warm, { once: true, passive: true });
  });
}

function renderChrome(regions, regionList) {
  const navHtml = NAV.map((n) => {
    const href = BASE + '/' + n.href;
    const on = PAGE === n.key || (PAGE === 'game' && n.key === 'home') || (PAGE === 'post' && n.key === 'news');
    return `<a href="${esc(href)}" class="${on ? 'on' : ''}">${esc(n.label)}</a>`;
  }).join('');
  const sideNavHtml = NAV.map((n) => {
    const href = BASE + '/' + n.href;
    const on = PAGE === n.key || (PAGE === 'game' && n.key === 'home') || (PAGE === 'post' && n.key === 'news');
    return `<a href="${esc(href)}" class="side-link${on ? ' on' : ''}" data-nav-key="${esc(n.key)}">${esc(n.label)}</a>`;
  }).join('');
  const curCc = region();
  const list = regionList || [];
  const curReg = list.find((r) => r.cc === curCc) || { cc: curCc, name: curCc.toUpperCase() };
  // 地区选择：原生 <select> 里塞不进 SVG 国旗（Windows 又不渲染 emoji 国旗）→ 自定义下拉（带国旗 + 区码）
  const regionItems = list.map((r) => `
        <button type="button" class="rp-item${r.cc === curCc ? ' on' : ''}" role="option" data-cc="${esc(r.cc)}" aria-selected="${r.cc === curCc ? 'true' : 'false'}">
          ${regionFlag(r.cc)}<span class="rp-name">${esc(r.name)}</span><span class="rp-cc">${esc(String(r.cc).toUpperCase())}</span>
          <svg class="rp-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>
        </button>`).join('');
  const header = `
  <header class="topbar">
    <div class="sysbar" aria-hidden="true">
      <span class="sysbar-tag">SYSTEM // DEAL RADAR</span>
      <span class="sysbar-meta">STEAMLIVE 特惠雷达 · 公开 Steam 价格聚合终端 · 非官方</span>
      <span class="sysbar-meta right">定期同步 · CNY 折算</span>
    </div>
    <div class="topbar-inner">
      <button type="button" class="nav-burger" id="sl-nav-open" aria-label="打开导航菜单" aria-expanded="false" aria-controls="sl-side-drawer">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
      </button>
      <a class="brand" href="${esc(BASE + '/')}">
        <span class="brand-mark">S</span><span>STEAMLIVE <small>特惠雷达</small></span>
      </a>
      <nav class="nav">${navHtml}</nav>
      <div class="topbar-tools">
        <label class="search-box" title="搜索游戏（快捷键 /）">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.4-3.4"/></svg>
          <input class="search-input" id="sl-search" type="search" placeholder="搜游戏名…" autocomplete="off" aria-label="搜索游戏">
          <kbd>/</kbd>
        </label>
        <div class="region-picker">
          <button type="button" class="region-btn" id="sl-region" aria-haspopup="listbox" aria-expanded="false" aria-label="价格区域：${esc(curReg.name)}" title="价格区域（切换后各页价格按该区显示）">
            ${regionFlag(curCc)}<span class="region-btn-name">${esc(curReg.name)}</span>
            <svg class="rp-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
          </button>
          <div class="region-menu" id="sl-region-menu" role="listbox" aria-label="价格区域" hidden>${regionItems}
          </div>
        </div>
        <a class="theme-btn alert-bell" href="https://steamvault.cn/price-alert/" target="_blank" rel="noopener noreferrer" aria-label="降价提醒订阅" title="降价提醒 · 促销 / 史低推送">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
        </a>
        <button class="theme-btn skin-btn" id="sl-skin" type="button" aria-haspopup="dialog" aria-expanded="false" aria-label="主题设置" title="主题设置">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.9-.8 1.9-1.8 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1 .8-1.8 1.8-1.8h2.1A4.2 4.2 0 0 0 21 10.6 8.9 8.9 0 0 0 12 3Z"/><circle cx="7.6" cy="11.4" r="1" fill="currentColor" stroke="none"/><circle cx="10.6" cy="7.6" r="1" fill="currentColor" stroke="none"/><circle cx="14.8" cy="7.6" r="1" fill="currentColor" stroke="none"/><circle cx="17.4" cy="11" r="1" fill="currentColor" stroke="none"/></svg>
        </button>
      </div>
    </div>
  </header>
  <div class="side-backdrop" id="sl-side-backdrop" hidden></div>
  <aside class="side-drawer" id="sl-side-drawer" aria-label="站点侧边栏导航" aria-hidden="true">
    <div class="side-head">
      <span class="side-brand"><span class="brand-mark">S</span><span>STEAMLIVE</span></span>
      <button type="button" class="side-close" id="sl-nav-close" aria-label="关闭导航菜单">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
    </div>
    <label class="search-box side-search" title="搜索游戏">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.4-3.4"/></svg>
      <input class="search-input" id="sl-side-search" type="search" placeholder="搜游戏名…" autocomplete="off" aria-label="搜索游戏">
    </label>
    <nav class="side-links" aria-label="主导航">${sideNavHtml}</nav>
    <div class="side-foot">SteamLive 特惠雷达 · 按当前所选区域显示价格</div>
  </aside>`;

  const lastRun = (window.__SL_META__ && window.__SL_META__.lastRun) || null;
  const footer = `
  <footer class="footer">
    <div class="inner">
      <div><strong>SteamLive</strong> · 公开 Steam 促销信息聚合（非官方，不提供任何购买/代购服务）</div>
      <div>数据来源：Steam 商店公开价格信息 · 定期同步更新${lastRun ? ' · 上次 ' + esc(ago(lastRun)) : ''}</div>
      <div>价格含税费差异与汇率波动，仅供参考 · 请以 <a href="https://store.steampowered.com/" rel="noopener" target="_blank">Steam 商店</a> 页面为准 · <a href="${esc(BASE + '/locked')}">锁区游戏</a> · <a href="${esc(BASE + '/news')}">特惠资讯</a> · <a href="${esc(BASE + '/fx')}">汇率换算</a></div>
    </div>
  </footer>`;

  const host = $('#sl-header');
  if (host) host.innerHTML = header;
  initSideNav();
  // 导航悬停 / 聚焦预取目标页首屏 API（配合 60s 浏览器缓存，点进去首屏不再等接口）
  $$('.nav a', host || document).forEach((a, i) => {
    const key = NAV[i] && NAV[i].key;
    if (!key) return;
    const warm = () => prefetchNav(key);
    a.addEventListener('pointerenter', warm, { once: true });
    a.addEventListener('focus', warm, { once: true });
    a.addEventListener('touchstart', warm, { once: true, passive: true });
  });
  const fhost = $('#sl-footer');
  if (fhost) fhost.innerHTML = footer;

  initRegionPicker();
  const search = $('#sl-search');
  if (search) {
    search.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const q = search.value.trim();
      if (q) location.href = `${BASE}/deals?q=${encodeURIComponent(q)}&region=${encodeURIComponent(region())}`;
    });
  }
  // 主题设置（明暗模式 + 站点主题）：状态存 localStorage，首帧由各页 <head> 的内联脚本提前套用，避免闪白 / 闪黑 / 闪错主题
  initSkinPicker();
  syncThemeUi();
  // 快捷键 "/" 聚焦顶栏搜索框（借鉴 steamneko 的搜索 kbd 提示）
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const topSearch = $('#sl-search');
    const sideBox = $('#sl-side-search');
    const drawer = $('#sl-side-drawer');
    const s = (topSearch && topSearch.offsetParent !== null) ? topSearch
      : ((sideBox && drawer && drawer.classList.contains('open')) ? sideBox : null);
    if (!s) return;
    e.preventDefault();
    s.focus();
    s.select();
  });
}

// ---------------------------------------------------------------------------
// 卡片渲染
// ---------------------------------------------------------------------------
function card(item, opts = {}) {
  const img = item.header || '';
  const badge = item.isFree ? '<span class="discount-badge">免费</span>'
    : (item.discount > 0 ? `<span class="discount-badge">-${Math.round(item.discount)}%</span>` : '');
  const regionChip = opts.showRegion && item.region ? `<span class="chip-region">${regionFlag(item.region)}${esc(regionName(item.region))}</span>` : '';
  const meta = [];
  const g = (item.genres || [])[0];
  if (g) meta.push(esc(g));
  if (item.rating !== null && item.rating !== undefined) meta.push(`${esc(pct(item.rating))} 好评`);
  if (item.players !== null && item.players !== undefined) meta.push(`${esc(num(item.players))} 在线`);
  if (!meta.length && item.releaseDate) meta.push(esc(String(item.releaseDate).slice(0, 4)) + ' 年');
  const lowTag = (item.lowestCny !== null && item.lowestCny !== undefined && item.discount > 0
    && item.priceCny !== null && item.priceCny <= item.lowestCny + 0.011)
    ? '<span class="tag-low">新史低</span>' : '';
  const priceNow = item.isFree ? '免费' : money(item.priceLocal, item.currency);
  const was = (!item.isFree && item.originalLocal && item.originalLocal > item.priceLocal)
    ? `<span class="price-was">${esc(money(item.originalLocal, item.currency))}</span>` : '';
  const delay = opts.delay ? ` style="--d:${opts.delay}ms"` : '';
  return `
  <a class="card rv${opts.cls ? ' ' + opts.cls : ''}"${delay} href="${esc(BASE + '/' + item.url)}">
    <div class="card-media">
      ${img ? `<img loading="lazy" src="${esc(img)}" alt="${esc(item.title)}">` : ''}
      ${badge}${regionChip}
    </div>
    <div class="card-body">
      <div class="card-title">${esc(item.title)}</div>
      <div class="card-meta">${meta.join(' <span class="dot">·</span> ')}</div>
      ${cardTagChipsHtml(item, 3)}
      <div class="card-price">
        <span class="price-now">${esc(priceNow)}</span>${was}${lowTag}
      </div>
    </div>
  </a>`;
}

function regionRow(item, idx) {
  const lowTag = (item.lowestCny !== null && item.lowestCny !== undefined && item.priceCny !== null
    && item.priceCny <= item.lowestCny + 0.011) ? ' <span class="tag-low">史低</span>' : '';
  const sub = [item.genre, item.rating !== null && item.rating !== undefined ? pct(item.rating) + ' 好评' : null,
    item.players ? num(item.players) + ' 在线' : null].filter(Boolean).map(esc).join(' · ');
  return `
  <a class="row" href="${esc(BASE + '/' + item.url)}">
    <span class="idx${idx <= 3 ? ' top' : ''}">${idx}</span>
    ${item.header ? `<img class="thumb" loading="lazy" src="${esc(item.header)}" alt="">` : ''}
    <span class="grow">
      <span class="t">${esc(item.title)}</span>
      <span class="s">${sub}</span>
    </span>
    <span class="p">
      <span class="now">${esc(item.isFree ? '免费' : money(item.priceLocal, item.currency))}${lowTag}</span>
      ${item.originalLocal && item.originalLocal > item.priceLocal ? `<br><span class="was">${esc(money(item.originalLocal, item.currency))}</span>` : ''}
    </span>
  </a>`;
}

function regionName(cc) {
  const map = window.__SL_REGIONS__ || {};
  return map[cc] || String(cc).toUpperCase();
}

function regionShort(cc) {
  const full = regionName(cc).replace(/^[^\u4e00-\u9fffA-Za-z]+/, '').trim();
  return full || String(cc).toUpperCase();
}

// ---------------------------------------------------------------------------
// 首页三栏（本轮新增）：排行榜 3 列 top8 · 免费游戏 · 即将上线
//   · 排行榜三列对应 /rank?type=players|discount|low（「查看全部 ›」跳对应榜单页）
//   · 免费游戏 / 即将上线是竖版海报卡（2:3，library_capsule 600×900），整卡外链 Steam 商店（新窗口）
//   · data.ranks / data.free / data.upcoming 缺省一律当空数组（老接口 / 老数据不会白屏）
// ---------------------------------------------------------------------------
const RANK_COLS = [
  { key: 'players', title: '人气榜', sub: '按同时在线人数' },
  { key: 'discount', title: '折扣榜', sub: '按折扣力度' },
  { key: 'low', title: '史低榜', sub: '现价＝史低 · 按热度' },
];

function rankRow(item, i, colKey) {
  const disc = Math.round(Number(item.discount) || 0);
  const isLow = !item.isFree && disc > 0 && (item.atLow === true
    || (item.lowestCny !== null && item.lowestCny !== undefined && item.priceCny !== null && item.priceCny !== undefined && item.priceCny <= item.lowestCny + 0.011));
  // 折扣榜本身就是「按折扣力度」排的，徽标只写纯折扣（同参考图「优惠促销榜」列）；其它两列才带「史低」前缀
  const showLow = isLow && colKey !== 'discount';
  const badge = showLow
    ? `<span class="rk-badge low">史低 -${disc}%</span>`
    : ((!item.isFree && disc > 0) ? `<span class="rk-badge">-${disc}%</span>` : '');
  // 好评率 0 / 缺失都不是「0 分」—— 不画评分角标
  const rate = (item.rating !== null && item.rating !== undefined && Number(item.rating) > 0)
    ? `<em class="rk-rate">★ ${(Number(item.rating) / 10).toFixed(1)}</em>` : '';
  const now = item.isFree
    ? '<span class="rk-now free">免费</span>'
    : (item.priceLocal === null || item.priceLocal === undefined
      ? '<span class="rk-now dim">—</span>'
      : `<span class="rk-now">${esc(money(item.priceLocal, item.currency))}</span>`);
  const was = (!item.isFree && item.originalLocal && item.originalLocal > item.priceLocal)
    ? `<s class="rk-was">${esc(money(item.originalLocal, item.currency))}</s>` : '';
  const off = (!item.isFree && disc > 0) ? `<i class="rk-pct">-${disc}%</i>` : '';
  return `
  <li><a class="rk-row" href="${esc(BASE + '/' + item.url)}">
    <span class="rk-idx${i < 3 ? ' top' : ''}">${i + 1}</span>
    <span class="rk-thumb">${item.header ? `<img loading="lazy" src="${esc(item.header)}" alt="">` : ''}${rate}</span>
    <span class="rk-info">
      <span class="rk-title">${esc(item.title)}</span>
      <span class="rk-price">${now}${was}${off}</span>
    </span>
    ${badge}
  </a></li>`;
}

function ranksSection(data, cn) {
  const ranks = data.ranks || {};
  const cols = RANK_COLS.map((c, ci) => {
    const items = ranks[c.key] || [];
    return `
    <div class="rk-col rk-${c.key} rv" style="--d:${ci * 90}ms">
      <div class="rk-head">
        <span class="rk-name">${esc(c.title)}<small>${esc(c.sub)}</small></span>
        <a class="rk-more" href="${esc(BASE + '/rank?type=' + c.key + '&region=' + encodeURIComponent(cn))}">查看全部 ›</a>
      </div>
      <ol class="rk-list">${items.map((x, i) => rankRow(x, i, c.key)).join('') || '<li class="empty">暂无数据</li>'}</ol>
    </div>`;
  }).join('');
  return `
  <section class="section" id="sl-ranks">
    <div class="section-head"><h2>排行榜</h2><span class="sub">${esc(regionName(cn))} · 三张榜各取前 8</span>
      <a class="more" href="${esc(BASE + '/rank?type=players&region=' + encodeURIComponent(cn))}">完整排行榜 →</a></div>
    <div class="rk-grid">${cols}</div>
  </section>`;
}

function freeCard(x, i) {
  const tags = [`<span class="pc-tag hi">${esc(x.tag || '免费')}</span>`];
  for (const g of (x.genres || []).filter((g) => g && g !== '免费开玩').slice(0, 2)) tags.push(`<span class="pc-tag">${esc(g)}</span>`);
  if (x.rating !== null && x.rating !== undefined) tags.push(`<span class="pc-tag dim">${esc(pct(x.rating))} 好评</span>`);
  return `
  <a class="pcard rv" style="--d:${(i % 4) * 60}ms" href="${esc(x.steamUrl || '#')}" target="_blank" rel="noopener">
    <img class="pcard-img" loading="lazy" src="${esc(x.capsule || x.header || '')}" alt="${esc(x.title)}">
    <span class="pcard-veil"></span>
    <div class="pcard-info">
      <div class="pcard-title">${esc(x.title)}</div>
      <div class="pcard-tags">${tags.join('')}</div>
      <div class="pcard-foot"><span class="pc-free">免费</span><span class="pc-go">前往 Steam 领取 ↗</span></div>
    </div>
  </a>`;
}

function upCard(x, i) {
  const md = x.releaseDate ? String(x.releaseDate).slice(5) : '';
  const badge = md ? `${md} 发售` : `${x.releaseLabel || '待定'} 发售`;
  const priceCls = x.isFree ? 'hi' : (x.priceText === '暂无价格' ? 'dim' : 'price');
  const tags = [`<span class="pc-tag ${priceCls}">${esc(x.priceText || '暂无价格')}</span>`];
  for (const g of (x.genres || []).slice(0, 2)) tags.push(`<span class="pc-tag">${esc(g)}</span>`);
  if (x.wish) tags.push('<span class="pc-tag wish">♥ 愿望单</span>');
  return `
  <a class="pcard rv" style="--d:${(i % 4) * 60}ms" href="${esc(x.steamUrl || '#')}" target="_blank" rel="noopener">
    <img class="pcard-img" loading="lazy" src="${esc(x.capsule || x.header || '')}" alt="${esc(x.title)}">
    <span class="pcard-veil"></span>
    <div class="pcard-info">
      <span class="pcard-date">${esc(badge)}</span>
      <div class="pcard-title">${esc(x.title)}</div>
      <div class="pcard-tags">${tags.join('')}</div>
    </div>
  </a>`;
}

// ---------------------------------------------------------------------------
// 首页
// ---------------------------------------------------------------------------
const ICON = {
  gamepad: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7.4 6.8h9.2a5.2 5.2 0 0 1 5.1 6.2l-.8 4a2.6 2.6 0 0 1-4.6 1.1l-1.5-1.9H9.2l-1.5 1.9A2.6 2.6 0 0 1 3.1 17l-.8-4a5.2 5.2 0 0 1 5.1-6.2z"/><path d="M8 10.4v3.2M6.4 12h3.2" opacity=".7"/></svg>',
  tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.6V5.2c0-.7.5-1.2 1.2-1.2h7.4l7.4 7.4-8.6 8.6z"/><circle cx="8.4" cy="8.4" r="1.4"/></svg>',
  flame: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5c1.6 3 4.8 4.8 4.8 9.1a4.8 4.8 0 0 1-9.6 0c0-1.6.6-2.8 1.5-3.9.3 1.3 1 2 2 2.3-.4-2.7.2-5.3 1.3-7.5z"/></svg>',
  globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.4"/><path d="M3.8 12h16.4M12 3.6c2.4 2.4 3.6 5.3 3.6 8.4s-1.2 6-3.6 8.4c-2.4-2.4-3.6-5.3-3.6-8.4s1.2-6 3.6-8.4z"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.4"/><path d="M12 7.6V12l3 1.8"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.4h16"/><path d="M6.6 19.4v-6M11 19.4V9.6M15.4 19.4v-8.4M19.8 19.4V5.6"/></svg>',
  radar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.4"/><circle cx="12" cy="12" r="4.6" opacity=".7"/><path d="M12 3.6V12l6.2 5.6" opacity=".75"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/></svg>',
  news: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5.6h11.4a1.6 1.6 0 0 1 1.6 1.6v10.6a1.6 1.6 0 0 0 1.6 1.6H6.6A1.6 1.6 0 0 1 5 17.8z"/><path d="M8.4 9h6M8.4 12h6M8.4 15h3.6" opacity=".8"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6.4" cy="12" r="2.2"/><circle cx="17.4" cy="5.8" r="2.2"/><circle cx="17.4" cy="18.2" r="2.2"/><path d="M8.4 11l7-4.2M8.4 13l7 4.2"/></svg>',
  fx: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8.4h13.6l-3.2-3.2M20 15.6H6.4l3.2 3.2"/></svg>',
};

function heroBestLine(item) {
  const b = item.best;
  const cn = region();
  if (!b) return '';
  if (b.isCn) return `国区最便宜 · 全网最低区 <b>${esc(regionName(cn))}</b>`;
  if (b.saveCny > 0) return `最低价 <b>${esc(regionName(b.region))} ${esc(cny(b.priceCny))}</b> · 比${esc(regionShort(cn))}区省 ${esc(cny(b.saveCny))}`;
  return `最低价 <b>${esc(regionName(b.region))} ${esc(cny(b.priceCny))}</b>`;
}

function renderHomeSkeleton(data) {
  const s = data.stats || {};
  const kpi = data.kpi || {};
  const sale = data.sale;
  const top = data.top;
  const cn = region();
  const featured = data.featured || [];

  // ---- 特卖轮播 ----
  const slides = featured.map((x, i) => `
    <a class="hc-slide${i === 0 ? ' active' : ''}" href="${esc(BASE + '/' + x.url)}" data-idx="${i}" aria-hidden="${i === 0 ? 'false' : 'true'}">
      <img class="hc-bg" src="${esc(x.hero || x.header || '')}" alt="" ${i > 0 ? 'loading="lazy"' : ''}>
      <div class="hc-veil"></div>
      <div class="hc-body">
        <div class="hc-tags">
          <span class="hc-tag sale">${esc((sale && sale.badge) || '特卖')}</span>
          ${x.discount > 0 ? `<span class="hc-tag off">-${Math.round(x.discount)}%</span>` : ''}
          ${(x.genres && x.genres[0]) ? `<span class="hc-tag">${esc(x.genres[0])}</span>` : ''}
        </div>
        <h2 class="hc-title">${esc(x.title)}</h2>
        ${x.shortDesc ? `<p class="hc-desc">${esc(x.shortDesc)}</p>` : ''}
        <div class="hc-price">
          <span class="hc-now">${esc(cny(x.priceCny))}</span>
          ${x.originalCny && x.originalCny > x.priceCny ? `<span class="hc-was">${esc(cny(x.originalCny))}</span>` : ''}
        </div>
        <div class="hc-best">${heroBestLine(x)}</div>
        <div class="hc-cta"><span class="btn-primary">立即查看 →</span></div>
      </div>
    </a>`).join('');
  const dots = featured.map((_, i) => `<button type="button" class="${i === 0 ? 'on' : ''}" data-dot="${i}" aria-label="第 ${i + 1} 张"></button>`).join('');

  const carousel = featured.length ? `
    <section class="hero-carousel rv" id="sl-hero" aria-label="最新特卖游戏">
      <i class="hc-progress" id="hc-progress"></i>
      ${slides}
      <button class="hc-arrow prev" type="button" aria-label="上一张">‹</button>
      <button class="hc-arrow next" type="button" aria-label="下一张">›</button>
      <div class="hc-dots">${dots}</div>
    </section>` : `
    <section class="hero-carousel rv" id="sl-hero">
      <div class="hc-veil"></div>
      <div class="hc-body">
        <div class="hc-tags"><span class="hc-tag sale">${esc((sale && sale.badge) || '特卖')}</span></div>
        <h2 class="hc-title">把 Steam 的折扣、热卖与低价区一次看全</h2>
        <p class="hc-desc">逐日抓取 Steam 商店公开价格：${esc(regionName(cn))} 现价、各区折算人民币、史低与折扣截止时间。</p>
      </div>
    </section>`;

    if (!window.__slTopArtErrBound) {
    window.__slTopArtErrBound = true;
    document.addEventListener('error', (e) => {
      const img = e.target;
      if (img && img.classList && img.classList.contains('td-art')) {
        const fb = img.dataset.fallback;
        if (fb && img.src !== fb) img.src = fb;
        else img.style.display = 'none';
      }
    }, true);
  }
// ---- 右列：今日最大折扣（全幅封面海报卡）+ 折扣力度分布 ----
  const updLabel = (() => {
    const t = Date.parse(s.lastRun || '');
    if (!Number.isFinite(t)) return (s.lastRun ? ago(s.lastRun) + ' 更新' : '');
    const dt = new Date(t);
    const p2 = (n) => String(n).padStart(2, '0');
    return `${p2(dt.getMonth() + 1)}/${p2(dt.getDate())} 更新`;
  })();
  const topDisc = top ? Math.round(Number(top.discount) || 0) : 0;
  const topMeta = top ? [
    (top.genres || []).slice(0, 2).join(' · ') || '特惠',
    top.discountEnd ? '剩 ' + fromNow(top.discountEnd) : '',
  ].filter(Boolean).join(' · ') : '';
  const topPanel = top ? `
    <section class="side-panel topdeal-panel rv" style="--d:90ms">
      <a class="topdeal" href="${esc(BASE + '/' + top.url)}" title="${esc(top.title)} · ${esc(topMeta)}" aria-label="今日最大折扣：${esc(top.title)}，-${topDisc}%">
        <div class="td-bg" aria-hidden="true">
          ${top.appid ? `<img class="td-art" src="https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${Number(top.appid)}/library_hero.jpg" data-fallback="${esc(top.header || '')}" alt="" fetchpriority="high">` : (top.header ? `<img class="td-art" src="${esc(top.header)}" alt="" fetchpriority="high">` : '')}
        </div>
        <div class="td-veil" aria-hidden="true"></div>
        <div class="td-top">
          <span class="td-badge">${ICON.flame}<span>今日最大折扣</span></span>
          ${updLabel ? `<span class="td-date">${esc(updLabel)}</span>` : ''}
        </div>
        <div class="td-body">
          <div class="td-off">-${topDisc}%</div>
          <div class="td-info">
            <div class="td-name">${esc(top.title)}</div>
            <div class="td-price"><span class="td-now">${esc(money(top.priceLocal, top.currency))}</span>${top.originalLocal ? `<span class="td-was">${esc(money(top.originalLocal, top.currency))}</span>` : ''}</div>
          </div>
          <span class="td-more">查看详情 →</span>
        </div>
      </a>
    </section>` : '';

  const buckets = kpi.buckets || [];
  const maxBucket = Math.max(1, ...buckets.map((b) => b.n));
  const barsPanel = buckets.length ? `
    <section class="side-panel rv" style="--d:170ms">
      <span class="sp-head">折扣力度分布 <span class="rt">${esc(regionName(cn))} · 共 ${esc(num(kpi.deals))} 款</span></span>
      <div class="bars" role="img" aria-label="折扣力度分布柱状图">
        ${buckets.map((b, i) => `<div class="bar-col${b.key >= 8 ? ' hot' : ''}" title="${esc(b.label)}：${esc(b.n)} 款"><i style="height:${Math.max(4, Math.round(b.n / maxBucket * 100))}%;animation-delay:${i * 45}ms"></i><em>${esc(b.label.replace('<', '').replace('%', ''))}</em></div>`).join('')}
      </div>
      <div class="bars-foot"><span>平均折扣 <b>${esc(kpi.avgDiscount != null ? kpi.avgDiscount + '%' : '—')}</b></span><span>·</span><span>≥50% 折扣 <b>${esc(num(buckets.slice(5).reduce((a, b) => a + b.n, 0)))}</b> 款</span>
        <a class="more" style="margin-left:auto" href="${esc(BASE + '/deals?minDiscount=50&region=' + cn)}">看折扣榜 →</a></div>
    </section>` : '';

  // ---- KPI 仪表条 ----
  const tile = (o) => `
    <div class="kpi-tile rv${o.good ? ' good' : ''}" style="--d:${o.d}ms">
      <span class="kt-ic">${o.ic}</span>
      <div class="kt-v">${o.val}</div>
      <div class="kt-l">${o.label}</div>
      ${o.sub ? `<div class="kt-sub">${o.sub}</div>` : ''}
    </div>`;
  const numSpan = (v, extra = '') => (v === null || v === undefined)
    ? '—'
    : `<span data-count="${esc(v)}" ${extra}>${esc(num(v))}</span>`;
  const kpiRow = `
  <div class="kpi-row">
    ${tile({ d: 0, ic: ICON.gamepad, val: numSpan(s.games), label: '收录游戏', sub: s.lastRun ? `更新于 ${esc(ago(s.lastRun))}` : '' })}
    ${tile({ d: 60, ic: ICON.tag, val: numSpan(kpi.deals), label: `${esc(regionShort(cn))}在售特惠`, good: true })}
    ${tile({ d: 120, ic: ICON.chart, val: kpi.avgDiscount != null ? `<span data-count="${esc(kpi.avgDiscount)}" data-dec="1" data-suffix="%">${esc(kpi.avgDiscount)}%</span>` : '—', label: '平均折扣力度' })}
    ${tile({ d: 180, ic: ICON.flame, val: kpi.maxDiscount != null ? `<span data-count="${esc(kpi.maxDiscount)}" data-prefix="-" data-suffix="%">-${esc(kpi.maxDiscount)}%</span>` : '—', label: '本轮最高折扣', good: true })}
    ${tile({ d: 240, ic: ICON.globe, val: numSpan(kpi.crossCheap), label: '跨区更便宜 15%+', sub: '同款对比最低价区' })}
    ${tile({ d: 300, ic: ICON.clock, val: numSpan(kpi.ending72), label: '3 天内结束', sub: `共 ${esc(num(s.priceRows))} 条价格记录` })}
  </div>`;

  // ---- 季节特卖横幅 ----
  let saleBanner = '';
  if (sale && sale.end) {
    const ended = Number(sale.end) <= Date.now();
    // 冬季特卖：横幅用 img/2026-winter-mall.png 压缩出的主视觉做背景（模糊 + 深色渐变蒙层，保证文字可读）
    const winterArt = sale.key === 'winter-2026' || /冬季|冬促/.test(String(sale.name || ''));
    saleBanner = `
    <section class="sale-banner rv${winterArt ? ' has-art' : ''}" id="sl-sale" data-end="${esc(sale.end)}">
      ${winterArt ? '<div class="sale-bg" aria-hidden="true"></div>' : ''}
      <div class="sale-main">
        <div class="sale-kicker"><span class="live">${ended ? '已结束' : '进行中'}</span> STEAM SALE · ${esc(sale.name || '限时特卖')}</div>
        <h2 class="sale-title">${esc(sale.name || '限时特卖')} <em>${ended ? '已结束' : '进行中'}</em></h2>
        <div class="sale-when">${sale.start ? `<b>${esc(fmtSaleTime(sale.start))}</b> 开始 · ` : ''}<b>${esc(fmtSaleTime(sale.end))}</b> 结束（北京时间）· 共 <b>${esc(num(sale.count))}</b> 款参与</div>
        <div class="sale-note">${ended ? '本轮特卖已结束，下一轮大促敬请期待' : `距结束还有 <span id="sale-left">—</span>`} · 折扣与价格定期同步更新</div>
      </div>
      ${ended ? '' : `
      <div class="cd-blocks" id="sale-cd" aria-label="特卖倒计时">
        <div class="cd-b"><b id="cd-d">--</b><span>天</span></div><span class="cd-sep">:</span>
        <div class="cd-b"><b id="cd-h">--</b><span>时</span></div><span class="cd-sep">:</span>
        <div class="cd-b"><b id="cd-m">--</b><span>分</span></div><span class="cd-sep">:</span>
        <div class="cd-b"><b id="cd-s">--</b><span>秒</span></div>
      </div>`}
    </section>`;
  }

  // ---- 这个站能帮你做什么 ----
  const help = `
  <section class="section">
    <div class="section-head"><h2>这个站能帮你做什么</h2><span class="sub">三件事</span></div>
    <div class="help-grid">
      <div class="help-card panel rv" style="--d:0ms">
        <div class="h-ic">${ICON.globe}</div>
        <b>十四区比价</b>
        <p>中国、乌克兰、哈萨克斯坦、印度、印尼、越南、俄罗斯、日本等 14 个区：同一款游戏各区现价一屏看完，最低价区自动标出。</p>
      </div>
      <div class="help-card panel rv" style="--d:80ms">
        <div class="h-ic">${ICON.chart}</div>
        <b>当日汇率折算</b>
        <p>打开页面即按抓取当日汇率把外区价格折算成人民币，折扣力度、原价与省多少一眼可见，不用自己算。</p>
      </div>
      <div class="help-card panel rv" style="--d:160ms">
        <div class="h-ic">${ICON.radar}</div>
        <b>特惠雷达与锁区</b>
        <p>每次抓取汇总冬季特卖等大促的全站折扣：热门打折、即将结束、跨区价差，还有国区未售的锁区游戏名单与外区价格。</p>
      </div>
    </div>
  </section>`;

  const picks = data.picks || [];
  const regionLows = (data.regionLows || []).map((x) => {
    const b = x.best;
    const now = money(x.priceLocal, x.currency);
    return `
    <a class="card rv" href="${esc(BASE + '/' + x.url)}">
      <div class="card-media">
        ${x.header ? `<img loading="lazy" src="${esc(x.header)}" alt="${esc(x.title)}">` : ''}
        ${x.discount > 0 ? `<span class="discount-badge">-${Math.round(x.discount)}%</span>` : ''}
        <span class="chip-region">${esc(regionName(b.region))}</span>
      </div>
      <div class="card-body">
        <div class="card-title">${esc(x.title)}</div>
        <div class="card-meta">${esc(regionShort(x.region))} ${esc(cny(x.priceCny))} → ${esc(regionShort(b.region))} ${esc(cny(b.priceCny))}</div>
        <div class="card-price">
          <span class="price-now">${esc(cny(b.priceCny))}</span>
          <span class="price-low">省 ${esc(cny(b.saveCny))}（-${esc(b.savePct)}%）</span>
        </div>
      </div>
    </a>`;
  }).join('');

  const free = data.free || [];
  const freeSection = free.length ? `
  <section class="section" id="sl-free">
    <div class="section-head"><h2>免费游戏</h2><span class="sub">新上架免费包 · 社区指南「喜加一」· 人气免费开玩</span>
      <a class="more" href="https://steamdb.info/freepackages/?country=CN" target="_blank" rel="noopener">SteamDB 免费包 ↗</a></div>
    <div class="poster-grid">${free.map(freeCard).join('')}</div>
  </section>` : '';
  const upcoming = data.upcoming || [];
  const upSection = upcoming.length ? `
  <section class="section" id="sl-upcoming">
    <div class="section-head"><h2>即将上线</h2><span class="sub">Steam 个人日历里最近发售的游戏 · 按发售日排序</span>
      <a class="more" href="https://store.steampowered.com/personalcalendar/" target="_blank" rel="noopener">Steam 个人日历 ↗</a></div>
    <div class="poster-grid">${upcoming.map(upCard).join('')}</div>
  </section>` : '';

  return `
  <div class="home-hero">
    ${carousel}
    <aside class="hero-side">
      ${topPanel}
      ${barsPanel}
    </aside>
  </div>
  ${kpiRow}
  ${saleBanner}
  ${ranksSection(data, cn)}
  <section class="section">
    <div class="section-head"><h2>本周精选</h2><span class="sub">折扣 × 口碑 × 人气综合排序</span>
      <a class="more" href="${esc(BASE + '/deals?sort=hot&region=' + cn)}">全部折扣 →</a></div>
    <div class="grid cols-4">${picks.map((x, i) => card(x, { delay: (i % 4) * 60 })).join('') || '<div class="empty">暂无数据</div>'}</div>
  </section>

  <section class="section" id="sl-random">
    <div class="section-head"><h2>随机推荐</h2><span class="sub">随机折扣游戏 · 按口碑与热度加权</span>
      <span class="head-links">
        <button class="sl-mini-btn" id="hm-random-more" type="button">换一批</button>
        <a class="more" href="${esc(BASE + '/random?region=' + encodeURIComponent(cn))}">按喜好类型抽 →</a>
      </span></div>
    <div class="grid cols-4 rnd-grid hm-rnd-grid" id="hm-random-grid">${Array.from({ length: 4 }, () => '<div class="sk-card"><div class="skeleton sk-thumb"></div><div class="sk-lines"><div class="skeleton sk-line w80"></div><div class="skeleton sk-line w60"></div><div class="skeleton sk-line w40"></div></div></div>').join('')}</div>
  </section>

  <section class="section">
    <div class="section-head"><h2>热卖打折</h2><span class="sub">按在线人数（Steam 公开榜单）排序</span>
      <a class="more" href="${esc(BASE + '/rank?type=players&region=' + cn)}">完整排行 →</a></div>
    <div class="rows">${(data.hot || []).map((x, i) => regionRow(x, i + 1)).join('') || '<div class="empty">暂无数据</div>'}</div>
  </section>
  ${freeSection}
  ${upSection}
  ${(data.news && data.news.length) ? `
  <section class="section">
    <div class="section-head"><h2>特惠资讯</h2><span class="sub">折扣汇总帖 · 每周自动整理，每篇独立链接可分享</span>
      <a class="more" href="${esc(BASE + '/news')}">全部资讯 →</a></div>
    <div class="news-grid">${data.news.map((n, i) => newsCard(n, { delay: (i % 3) * 70 })).join('')}</div>
  </section>` : ''}

  <section class="section">
    <div class="section-head"><h2>地区低价</h2><span class="sub">比 ${esc(regionName(cn))} 便宜 15% 以上的条目</span>
      <span class="head-links"><a class="more fx-entry" href="${esc(BASE + '/fx')}" title="Steam 汇率换算与报价评估">${ICON.fx}汇率换算</a><a class="more" href="${esc(BASE + '/region?region=' + cn)}">地区总览 →</a></span></div>
    <div class="grid cols-4">${regionLows || '<div class="empty">暂无跨区价差</div>'}</div>
  </section>

  <section class="section">
    <div class="section-head"><h2>即将结束</h2><span class="sub">按折扣截止时间排序</span>
      <a class="more" href="${esc(BASE + '/locked')}">锁区游戏 →</a></div>
    <div class="rows">${(data.ending || []).map((x, i) => regionRow(x, i + 1)).join('') || '<div class="empty">暂无带截止时间的折扣</div>'}</div>
  </section>
  ${help}`;
}

function initCarousel(root) {
  const slides = $$('.hc-slide', root);
  if (slides.length <= 1) return;
  const dots = $$('.hc-dots button', root);
  const prog = $('#hc-progress', root);
  const DUR = 6500;
  let idx = 0;
  let timer = null;
  let t0 = Date.now();
  const reduce = reduceMotion();

  const restartProgress = () => {
    t0 = Date.now();
    if (!prog) return;
    if (reduce) { prog.style.width = '100%'; return; }
    prog.style.transition = 'none';
    prog.style.width = '0%';
    void prog.offsetWidth;
    prog.style.transition = `width ${DUR}ms linear`;
    prog.style.width = '100%';
  };
  const show = (n) => {
    idx = (n + slides.length) % slides.length;
    slides.forEach((s, i) => {
      s.classList.toggle('active', i === idx);
      s.setAttribute('aria-hidden', i === idx ? 'false' : 'true');
    });
    dots.forEach((d, i) => d.classList.toggle('on', i === idx));
    restartProgress();
  };
  const start = () => {
    if (timer || reduce) return;
    timer = setInterval(() => { if (Date.now() - t0 >= DUR) show(idx + 1); }, 200);
  };
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };

  root.addEventListener('mouseenter', stop);
  root.addEventListener('mouseleave', () => { t0 = Date.now(); start(); });
  dots.forEach((d, i) => d.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); show(i); }));
  $$('.hc-arrow', root).forEach((b) => b.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    show(idx + (b.classList.contains('prev') ? -1 : 1));
  }));
  // 触屏滑动
  let tx = 0;
  root.addEventListener('touchstart', (e) => { tx = e.touches[0].clientX; }, { passive: true });
  root.addEventListener('touchend', (e) => {
    const dx = e.changedTouches[0].clientX - tx;
    if (Math.abs(dx) > 40) show(idx + (dx < 0 ? 1 : -1));
  }, { passive: true });
  restartProgress();
  start();
}

function startSaleCountdown() {
  const box = $('#sl-sale');
  if (!box) return;
  const end = Number(box.dataset.end);
  const elD = $('#cd-d'); const elH = $('#cd-h'); const elM = $('#cd-m'); const elS = $('#cd-s');
  const left = $('#sale-left');
  const pad = (n) => String(n).padStart(2, '0');
  const tick = () => {
    const ms = end - Date.now();
    if (ms <= 0) {
      [elD, elH, elM, elS].forEach((el) => { if (el) el.textContent = '00'; });
      if (left) left.textContent = '已结束';
      clearInterval(timer);
      return;
    }
    const d = Math.floor(ms / 86400000);
    const h = Math.floor((ms % 86400000) / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    if (elD) elD.textContent = pad(d);
    if (elH) elH.textContent = pad(h);
    if (elM) elM.textContent = pad(m);
    if (elS) elS.textContent = pad(s);
    if (left) left.textContent = `${d} 天 ${h} 小时 ${m} 分`;
  };
  tick();
  const timer = setInterval(tick, 1000);
}

async function renderHome(pre) {
  const root = $('#sl-main');
  let data;
  try {
    // 首屏数据在 boot() 里已与 /api/meta 并行发起（pre.home）；没有预取时才现拉。骨架屏来自模板静态 HTML，等待期间不清空
    data = await ((pre && pre.home) || api('home?region=' + encodeURIComponent(region())));
  } catch (e) {
    root.innerHTML = `<div class="error">数据暂不可用：${esc(e.message)}</div>`;
    return;
  }
  root.innerHTML = renderHomeSkeleton(data);
  root.removeAttribute('aria-busy');
  const hero = $('#sl-hero');
  if (hero) initCarousel(hero);
  startSaleCountdown();
  initHomeRandom(region());
  initReveal(root);
  initCountUp(root);
}

// ---------------------------------------------------------------------------
// 折扣中心
// ---------------------------------------------------------------------------
const GENRES = ['动作', '冒险', '角色扮演', '策略', '模拟', '独立', '休闲', '体育', '竞速', '大型多人在线'];

async function renderDeals(pre) {
  const root = $('#sl-main');
  const state = dealsInitState();

  root.innerHTML = `
  <div class="section" style="margin-top:22px">
    <div class="section-head"><h2>折扣中心</h2><span class="sub">${esc(regionName(state.region))} 现价 · 支持折扣率滑块、史低与 Steam 社区标签组合筛选</span></div>
    <div class="panel toolbar">
      <input class="search-input" id="f-q" placeholder="游戏名关键字" value="${esc(state.q)}" style="width:180px" aria-label="游戏名关键字">
      <select class="select" id="f-genre" aria-label="商店类型">
        <option value="">全部类型</option>
        ${GENRES.map((g) => `<option value="${esc(g)}"${g === state.genre ? ' selected' : ''}>${esc(g)}</option>`).join('')}
      </select>
      <select class="select" id="f-price" aria-label="价格上限">
        ${[['', '不限价格'], ['25', '≤ ¥25'], ['50', '≤ ¥50'], ['100', '≤ ¥100'], ['200', '≤ ¥200']]
    .map(([v, l]) => `<option value="${v}"${v === state.maxPrice ? ' selected' : ''}>${l}</option>`).join('')}
      </select>
      <select class="select" id="f-sort" aria-label="排序方式">
        ${[['discount', '折扣优先'], ['hot', '口碑热度'], ['price', '价格从低到高'], ['players', '在线人数'], ['rating', '好评率'], ['ends', '最快结束']]
    .map(([v, l]) => `<option value="${v}"${v === state.sort ? ' selected' : ''}>${l}</option>`).join('')}
      </select>
      <button class="select" id="f-go" type="button" style="cursor:pointer;border-color:var(--line-strong);color:var(--txt-strong)">筛选</button>
      <button class="sl-mini-btn" id="f-reset" type="button">重置</button>
      <span class="sub" id="f-count" style="margin-left:auto;color:var(--txt-mute);font-size:12.5px" aria-live="polite"></span>
    </div>
    <div class="panel sl-disc-panel" role="group" aria-label="折扣率筛选">
      <div class="sl-disc-top">
        <button type="button" class="sl-filter-chip${state.lowOnly ? '' : ' on'}" data-disc-mode="all" aria-pressed="${!state.lowOnly}">全部折扣</button>
        <button type="button" class="sl-filter-chip${state.lowOnly ? ' on' : ''}" data-disc-mode="low" aria-pressed="${state.lowOnly}" title="现价不高于本站观测史低">史低在售</button>
        <span class="sl-disc-count" id="f-disc-hint">拖动滑块或点快捷档筛选折扣力度</span>
      </div>
      <div class="sl-disc-slider-row">
        <div class="sl-disc-label">折扣力度 <output id="f-disc-out" for="f-disc-range"></output></div>
        <input type="range" id="f-disc-range" min="1" max="10" step="0.5" value="${state.minDiscount > 0 ? Math.max(1, Math.min(10, 10 - state.minDiscount / 10)) : 10}" aria-label="折扣力度（折数）" aria-describedby="f-disc-out">
        <div class="sl-disc-marks" aria-hidden="true"><span>1 折（省90%）</span><span>5 折（省50%）</span><span>不限</span></div>
        <div class="sl-quick-disc" role="group" aria-label="快捷折扣率">
          <button type="button" data-z="1">1 折</button>
          <button type="button" data-z="3">3 折</button>
          <button type="button" data-z="5">5 折</button>
          <button type="button" data-z="7">7 折</button>
          <button type="button" data-z="10">不限</button>
        </div>
        <div class="sl-maxdisc">
          <label for="f-max-disc">最高折扣率</label>
          <select class="select" id="f-max-disc">
            ${[['', '不限'], ['30', '≤ 30%'], ['50', '≤ 50%'], ['70', '≤ 70%'], ['80', '≤ 80%'], ['90', '≤ 90%']].map(([v, l]) => `<option value="${v}"${String(state.maxDiscount) === v ? ' selected' : ''}>${l}</option>`).join('')}
          </select>
        </div>
      </div>
    </div>
    <div id="f-tag-mount"></div>
    <div id="sl-list">${SK.deals()}</div>
    <div class="pager" id="sl-pager"></div>
  </div>`;

  const rangeEl = $('#f-disc-range');
  const outEl = $('#f-disc-out');
  function currentZ() { return Number(rangeEl.value) || 10; }
  function syncDiscUi() {
    const z = currentZ();
    const pctFill = ((z - 1) / 9 * 100).toFixed(1) + '%';
    rangeEl.style.setProperty('--p', pctFill);
    let text;
    if (state.minDiscount <= 0) {
      text = '<b>不限折扣率</b> <em>显示全部在打折游戏</em>';
    } else {
      const zText = Number((10 - state.minDiscount / 10).toFixed(1));
      text = `<b>≤ ${zText} 折</b> <em>折扣率 ≥ ${Math.round(state.minDiscount)}%</em>`;
    }
    outEl.innerHTML = text;
    rangeEl.setAttribute('aria-valuetext', outEl.textContent);
    mount.querySelectorAll('.sl-quick-disc [data-z]').forEach((b) => {
      const bz = Number(b.dataset.z);
      const on = (state.minDiscount <= 0 && bz === 10) || (state.minDiscount > 0 && Math.abs((10 - state.minDiscount / 10) - bz) < 0.01);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    mount.querySelectorAll('[data-disc-mode]').forEach((b) => {
      const on = (b.dataset.discMode === 'low') === !!state.lowOnly;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  const mount = root;

  const tagPanel = createTagPanel({
    mount: $('#f-tag-mount'),
    state,
    onApply: () => { state.page = 1; load(); },
  });

  const apply = () => {
    const u = new URL(location.href);
    const p = new URLSearchParams();
    p.set('region', state.region);
    if (state.q) p.set('q', state.q);
    if (state.minDiscount) p.set('minDiscount', String(Math.round(state.minDiscount * 100) / 100));
    if (state.maxDiscount !== '' && state.maxDiscount !== null && state.maxDiscount !== undefined) p.set('maxDiscount', String(state.maxDiscount));
    if (state.lowOnly) p.set('lowOnly', '1');
    appendTagQs(p, state);
    if (state.genre) p.set('genre', state.genre);
    if (state.maxPrice) p.set('maxPrice', state.maxPrice);
    if (state.sort && state.sort !== 'hot') p.set('sort', state.sort);
    if (state.page > 1) p.set('page', String(state.page));
    u.search = p.toString();
    history.replaceState(null, '', u.toString());
  };

  const load = async (prePromise) => {
    apply();
    const list = $('#sl-list');
    if (!prePromise) list.innerHTML = SK.deals();
    let data;
    try {
      data = await (prePromise || api('deals?' + dealsQs(state)));
    } catch (e) {
      list.innerHTML = `<div class="error">加载失败：${esc(e.message)}</div>`;
      return;
    }
    root.removeAttribute('aria-busy');
    $('#f-count').textContent = `共 ${num(data.total)} 条`;
    list.innerHTML = data.items.length
      ? `<div class="grid cols-4">${data.items.map((x, i) => card(x, { delay: (i % 8) * 35 })).join('')}</div>`
      : '<div class="empty">没有符合条件的折扣游戏，试试放宽折扣率或标签筛选条件。</div>';
    initReveal(list);
    const pages = Math.max(1, Math.ceil(data.total / data.size));
    $('#sl-pager').innerHTML = pages > 1 ? `
      <button id="pg-prev" ${state.page <= 1 ? 'disabled' : ''}>上一页</button>
      <span class="pg">${state.page} / ${pages}</span>
      <button id="pg-next" ${state.page >= pages ? 'disabled' : ''}>下一页</button>` : '';
    const prev = $('#pg-prev');
    const next = $('#pg-next');
    if (prev) prev.onclick = () => { state.page--; load(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
    if (next) next.onclick = () => { state.page++; load(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  };

  let rangeTimer = null;
  const applyRangeToState = () => {
    const z = currentZ();
    state.minDiscount = z >= 10 ? 0 : Math.round((10 - z) * 10);
    state.page = 1;
    syncDiscUi();
    load();
  };
  rangeEl.addEventListener('input', () => {
    syncDiscUi();
    if (rangeTimer) clearTimeout(rangeTimer);
    rangeTimer = setTimeout(applyRangeToState, 200);
  });
  rangeEl.addEventListener('change', () => {
    if (rangeTimer) { clearTimeout(rangeTimer); rangeTimer = null; }
    applyRangeToState();
  });
  mount.querySelectorAll('.sl-quick-disc [data-z]').forEach((b) => {
    b.addEventListener('click', () => {
      if (rangeTimer) { clearTimeout(rangeTimer); rangeTimer = null; }
      rangeEl.value = b.dataset.z;
      applyRangeToState();
    });
  });
  mount.querySelectorAll('[data-disc-mode]').forEach((b) => {
    b.addEventListener('click', () => {
      const wantLow = b.dataset.discMode === 'low';
      if (state.lowOnly !== wantLow) { state.lowOnly = wantLow; state.page = 1; syncDiscUi(); load(); }
    });
  });
  $('#f-max-disc').onchange = () => { state.maxDiscount = $('#f-max-disc').value; state.page = 1; load(); };
  $('#f-genre').onchange = () => { state.genre = $('#f-genre').value; state.page = 1; load(); };

  $('#f-go').onclick = () => {
    state.q = $('#f-q').value.trim();
    state.genre = $('#f-genre').value;
    state.maxPrice = $('#f-price').value;
    state.sort = $('#f-sort').value;
    state.page = 1;
    load();
  };
  $('#f-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#f-go').click(); });
  $('#f-reset').onclick = () => {
    state.q = ''; state.minDiscount = 0; state.maxDiscount = ''; state.lowOnly = false;
    state.genre = ''; state.maxPrice = ''; state.sort = 'hot'; state.page = 1;
    state.tags = []; state.excludeTags = []; state.tagGroups = []; state.tagMode = 'all';
    $('#f-q').value = ''; $('#f-genre').value = ''; $('#f-price').value = ''; $('#f-sort').value = 'hot';
    rangeEl.value = '10'; $('#f-max-disc').value = '';
    syncDiscUi();
    tagPanel.resetUi();
    tagPanel.syncFromState();
    load();
  };

  syncDiscUi();
  load(pre && pre.deals);
}

// ---------------------------------------------------------------------------
// 排行榜
// ---------------------------------------------------------------------------
async function renderRank(pre) {
  const root = $('#sl-main');
  const state = rankInitState();
  const TABS = [['players', '在线人数'], ['discount', '折扣力度'], ['rating', '好评率'], ['low', '史低在售']];
  // 「史低在售」= 现价达到史低（优先对照 hub 收录的 ITAD 国区全时段史低；无外部参照时按本站观测史低），按热度（评论数）排序
  root.innerHTML = `
  <div class="section" style="margin-top:22px">
    <div class="section-head"><h2>排行榜</h2><span class="sub">在线人数来自 Steam 公开榜单 · 好评率仅统计 ≥500 评价的游戏 · 史低在售按口碑热度排序（对照 ITAD 国区史低）</span></div>
    <div class="toolbar panel">
      <div class="seg" id="sl-tabs">${TABS.map(([k, l]) => `<button data-type="${k}" class="${k === state.type ? 'on' : ''}">${l}</button>`).join('')}</div>
      <span class="sub" style="margin-left:auto;color:var(--txt-mute);font-size:12.5px">${esc(regionName(state.region))}</span>
    </div>
    <div id="sl-rank">${SK.rank()}</div>
  </div>`;

  const load = async (prePromise) => {
    const u = new URL(location.href);
    u.searchParams.set('type', state.type);
    history.replaceState(null, '', u.toString());
    const box = $('#sl-rank');
    box.innerHTML = SK.rank();
    let data;
    try {
      data = await (prePromise || api('rank?' + rankQs(state.type, state.region)));
    } catch (e) {
      box.innerHTML = `<div class="error">加载失败：${esc(e.message)}</div>`;
      return;
    }
    root.removeAttribute('aria-busy');
    box.innerHTML = data.items.length
      ? `<div class="rows">${data.items.map((x, i) => regionRow(x, i + 1)).join('')}</div>`
      : '<div class="empty">该榜单暂无数据（可能需要下一轮抓取）。</div>';
  };
  $('#sl-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-type]');
    if (!btn) return;
    state.type = btn.dataset.type;
    for (const b of $('#sl-tabs').children) b.classList.toggle('on', b.dataset.type === state.type);
    load();
  });
  load(pre && pre.rank);
}

// ---------------------------------------------------------------------------
// 地区低价
// ---------------------------------------------------------------------------
async function renderRegion(pre) {
  const root = $('#sl-main');
  let overview;
  let lows;
  try {
    // 两个接口并行（原先串行两个 RTT）；首屏已在 boot() 预取
    [overview, lows] = await Promise.all([
      (pre && pre.overview) || api('regions'),
      (pre && pre.lows) || api('region-lows?base=' + encodeURIComponent(region()) + '&limit=24'),
    ]);
  } catch (e) {
    root.innerHTML = `<div class="error">加载失败：${esc(e.message)}</div>`;
    return;
  }
  const cards = (overview.items || []).map((r) => `
    <a class="panel region-card rv" href="${esc(BASE + '/deals?region=' + r.cc)}">
      <div class="n">${regionFlag(r.cc, 'flag-lg')}${esc(r.name)}<span class="rc-code">${esc(String(r.cc).toUpperCase())}</span></div>
      <div class="k">${num(r.deals)}</div>
      <div class="l">在售特惠 · 均值 ${esc(cny(r.avgCny))} · ${esc(r.currency || '')}</div>
    </a>`).join('');

  const rows = (lows.items || []).map((x) => `
    <a class="row" href="${esc(BASE + '/' + x.url)}">
      ${x.header ? `<img class="thumb" loading="lazy" src="${esc(x.header)}" alt="">` : ''}
      <span class="grow">
        <span class="t">${esc(x.title)}</span>
        <span class="s">${esc(regionName(x.region))} ${esc(cny(x.priceCny))} → ${esc(regionName(x.best.region))} ${esc(cny(x.best.priceCny))}</span>
      </span>
      <span class="p">
        <span class="now">省 ${esc(cny(x.best.saveCny))}</span><br>
        <span class="save-off">-${esc(x.best.savePct)}%</span>
      </span>
    </a>`).join('');

  root.innerHTML = `
  <div class="section" style="margin-top:22px">
    <div class="section-head"><h2>地区总览</h2><span class="sub">各区在售特惠数量与均价（人民币折算，按当日汇率）</span>
      <span class="head-links"><a class="more fx-entry" href="${esc(BASE + '/fx')}" title="Steam 汇率换算与报价评估">${ICON.fx}汇率换算</a></span></div>
    <div class="region-grid">${cards || '<div class="empty">暂无地区数据</div>'}</div>
  </div>
  <div class="section">
    <div class="section-head"><h2>比 ${esc(regionName(region()))} 更便宜</h2><span class="sub">同一款游戏，最低价区比本区便宜 15% 以上</span>
      <a class="more" href="${esc(BASE + '/deals?region=' + region())}">看本区折扣 →</a></div>
    ${rows ? `<div class="rows">${rows}</div>` : '<div class="empty">当前没有明显跨区价差（或数据尚未覆盖多区）。</div>'}
  </div>
  <div class="section">
    <div class="panel" style="padding:18px 20px">
      <strong style="color:var(--txt-strong)">口径说明</strong>
      <ul style="color:var(--txt-dim);font-size:13px;line-height:1.7;margin:8px 0 0;padding-left:18px">
        <li>跨区折算按 <strong>当日汇率</strong> 折算人民币，不含各国税费差异与支付渠道手续费。</li>
        <li>低价区不代表一定能买到：部分游戏存在<strong>区域限制 / 锁区 / 语言限制</strong>，购买前请自行确认。</li>
        <li>土耳其、阿根廷等区自 2023 年起已由 Steam 改为美元计价，本页按商店实际计价币种展示。</li>
        <li>本站只聚合公开价格信息，<strong>不提供代购、不提供任何账号或支付服务</strong>。</li>
      </ul>
    </div>
  </div>`;
  root.removeAttribute('aria-busy');
  initReveal(root);
}

// ---------------------------------------------------------------------------
// 锁区游戏（国区未售）
// ---------------------------------------------------------------------------
function lockedCard(it) {
  const meta = [];
  if (it.genre) meta.push(esc(it.genre));
  if (it.rating !== null && it.rating !== undefined) meta.push(`${esc(pct(it.rating))} 好评`);
  if (it.reviewCount) meta.push(`${esc(num(it.reviewCount))} 篇评测`);
  if (it.releaseDate) meta.push(esc(String(it.releaseDate).slice(0, 4)) + ' 年');
  const deals = (it.deals || []).slice(0, 4);
  const regions = deals.map((d, i) => `<span class="lp-chip${i === 0 && !d.isFree ? ' min' : ''}">${esc(regionShort(d.region))} <b>${d.isFree ? '免费' : esc(cny(d.priceCny))}</b></span>`).join('');
  const best = it.isFree
    ? '<span class="lc-best free">免费开玩</span>'
    : `<span class="lc-best">${esc(cny(it.minCny))}</span>`;
  const bestLabel = it.isFree
    ? '国区未售 · 外区可免费游玩'
    : `外区最低${it.minRegion ? ' · ' + esc(regionShort(it.minRegion)) : ''}`;
  const badge = it.maxDiscount > 0 ? `<span class="discount-badge">-${Math.round(it.maxDiscount)}%</span>` : '';
  return `
  <a class="lcard rv" href="${esc(BASE + '/game/' + it.appid)}">
    <div class="lc-media">
      ${it.header ? `<img loading="lazy" src="${esc(it.header)}" alt="" onerror="this.style.display='none'">` : ''}
      ${badge}
      <span class="chip-locked">${esc(it.categoryLabel || '国区未售')}</span>
    </div>
    <div class="lc-body">
      <div class="lc-title">${esc(it.title)}</div>
      <div class="lc-meta">${meta.join(' <span class="dot">·</span> ') || '国区商店未售'}</div>
      ${cardTagChipsHtml(it, 3)}
      <div class="lc-price">
        <span class="lp-label">${bestLabel}</span>
        ${best}
      </div>
      ${regions ? `<div class="lc-regions">${regions}${(it.deals || []).length > 4 ? `<span class="lp-chip">+${(it.deals || []).length - 4} 区</span>` : ''}</div>` : ''}
      <div class="lc-foot"><span>查看全部地区对照 →</span></div>
    </div>
  </a>`;
}

function lockedRow(it) {
  const sub = [it.categoryLabel, it.genre,
    it.rating !== null && it.rating !== undefined ? pct(it.rating) + ' 好评' : null,
    it.reviewCount ? num(it.reviewCount) + ' 评测' : null].filter(Boolean).map(esc).join(' · ');
  const price = it.hasPrice
    ? (it.isFree
      ? '<span class="now">免费开玩</span>'
      : `<span class="now">${esc(cny(it.minCny))}</span><br><span class="save-off">${esc(regionShort(it.minRegion || ''))} 最低</span>`)
    : '<span class="noprice">暂无外区实时价</span>';
  return `
  <a class="row" href="${esc(BASE + '/game/' + it.appid)}">
    ${it.header ? `<img class="thumb" loading="lazy" src="${esc(it.header)}" alt="" onerror="this.style.display='none'">` : ''}
    <span class="grow">
      <span class="t">${esc(it.title)}</span>
      <span class="s">${sub || 'Steam App ' + it.appid}</span>
      ${cardTagChipsHtml(it, 3)}
    </span>
    <span class="p">${price}</span>
  </a>`;
}

async function renderLocked(pre) {
  const root = $('#sl-main');
  const state = lockedInitState();
  const defaultSort = () => (state.view === 'priced' ? 'discount' : 'price');
  const SORTS = [['discount', '折扣最大'], ['price', '外区最低价'], ['reviews', '评测最多'], ['rating', '好评最高'], ['name', '名称 A→Z']];

  root.innerHTML = `
  <div class="locked-head rv">
    <div class="lh-kicker">REGION LOCKED · 国区未售</div>
    <h1>锁区游戏 <span class="tag-locked" style="font-size:13px">国区商店未售</span></h1>
    <div class="lh-sub" id="lk-sub"><span class="skeleton sk-line" style="display:inline-block;width:min(300px,70%);height:14px;vertical-align:middle"></span></div>
    <div class="locked-stats" id="lk-stats"></div>
  </div>
  <div class="panel toolbar" style="margin-top:18px">
    <div class="seg" id="lk-view">
      <button type="button" data-view="priced" class="${state.view === 'priced' ? 'on' : ''}">外区有价</button>
      <button type="button" data-view="all" class="${state.view === 'all' ? 'on' : ''}">完整锁区名单</button>
    </div>
    <select class="select" id="lk-cat"><option value="">全部类别</option></select>
    <select class="select" id="lk-genre">
      <option value="">全部类型</option>
      ${GENRES.map((g) => `<option value="${esc(g)}"${g === state.genre ? ' selected' : ''}>${esc(g)}</option>`).join('')}
    </select>
    <select class="select" id="lk-sort">
      ${SORTS.map(([v, l]) => `<option value="${v}"${v === state.sort ? ' selected' : ''}>${l}</option>`).join('')}
    </select>
    <input class="search-input" id="lk-q" placeholder="搜锁区游戏名…" value="${esc(state.q)}" style="width:180px">
    <button class="select" id="lk-go" style="cursor:pointer;border-color:var(--line-strong);color:var(--txt-strong)">筛选</button>
    <span id="lk-count" style="margin-left:auto;color:var(--txt-mute);font-size:12.5px"></span>
  </div>
  <div id="lk-tag-mount"></div>
  <div id="lk-list">${SK.locked(state.view)}</div>
  <div class="pager" id="lk-pager"></div>
  <div class="panel locked-note">
    <strong>口径说明</strong>
    <ul>
      <li><strong>锁区名单</strong>来自公开渠道收录的锁区名单（国区不可购 / 已停售 / 区域变体 / 其他），共数千款；多为老游戏、停售作品或仅在部分区域发行的版本。</li>
      <li><strong>外区有价</strong>指本站抓取时国区商店无价格、但 14 个外区中有实际价格行的游戏；外区最低价按<strong>抓取当日汇率</strong>折算人民币，不含税费与支付手续费。</li>
      <li>名单里大量条目当前<strong>没有外区实时价格</strong>（不在本站抓取候选集内），页面如实显示「暂无外区实时价」，不编造价格。</li>
      <li>锁区游戏能否购买取决于账号所在区、支付方式与商店策略；本站只聚合公开信息，<strong>不提供代购或任何绕过区域限制的服务</strong>。</li>
    </ul>
  </div>`;

  const applyUrl = () => {
    const u = new URL(location.href);
    const p = new URLSearchParams();
    p.set('region', state.region || region());
    if (state.view === 'all') p.set('view', 'all');
    if (state.category) p.set('category', state.category);
    if (state.genre) p.set('genre', state.genre);
    appendTagQs(p, state);
    if (state.sort && state.sort !== defaultSort()) p.set('sort', state.sort);
    if (state.q) p.set('q', state.q);
    if (state.page > 1) p.set('page', String(state.page));
    u.search = p.toString();
    history.replaceState(null, '', u.toString());
  };

  const tagPanel = createTagPanel({
    mount: $('#lk-tag-mount'),
    state,
    onApply: () => { state.page = 1; load(); },
  });

  const fillHeader = (data) => {
    const st = data.stats || {};
    $('#lk-sub').innerHTML = `共 <b>${num(st.unionTotal)}</b> 款 · 国区未售 · 其中 <b>${num(st.withPrice)}</b> 款已同步外区实时价`;
    const chips = [
      `<span class="ls-chip accent">外区有价 <b>${num(st.withPrice)}</b></span>`,
      ...(st.categories || []).map((c) => `<span class="ls-chip">${esc(c.label)} <b>${num(c.count)}</b></span>`),
      `<span class="ls-chip danger">锁区名单合计 <b>${num(st.unionTotal)}</b></span>`,
    ];
    $('#lk-stats').innerHTML = chips.join('');
    const sel = $('#lk-cat');
    if (sel && sel.options.length <= 1) {
      for (const c of (st.categories || [])) {
        const opt = document.createElement('option');
        opt.value = c.key;
        opt.textContent = `${c.label}（${c.count}）`;
        if (c.key === state.category) opt.selected = true;
        sel.appendChild(opt);
      }
    }
  };

  const load = async (prePromise) => {
    applyUrl();
    const box = $('#lk-list');
    // 首屏保留 markup 里已画的骨架；翻页 / 切视图 / 筛选时用骨架替换旧列表
    if (!prePromise) box.innerHTML = SK.locked(state.view);
    let data;
    try {
      data = await (prePromise || api('locked?' + lockedQs(state)));
    } catch (e) {
      box.innerHTML = `<div class="error">加载失败：${esc(e.message)}</div>`;
      return;
    }
    fillHeader(data);
    root.removeAttribute('aria-busy');
    $('#lk-count').textContent = `共 ${num(data.total)} 条`;
    if (!data.items.length) {
      const hasTagFilter = (state.tags && state.tags.length) || (state.excludeTags && state.excludeTags.length) || (state.tagGroups && state.tagGroups.length);
      box.innerHTML = `<div class="empty">没有符合条件的锁区游戏，试试切换「完整锁区名单」或放宽筛选。${hasTagFilter && state.view === 'priced' ? '<div style="margin-top:12px"><button type="button" class="sl-mini-btn" id="lk-expand-all">在完整锁区名单中查看匹配结果</button></div>' : ''}</div>`;
      const expandBtn = $('#lk-expand-all');
      if (expandBtn) expandBtn.onclick = () => {
        state.view = 'all'; state.page = 1;
        document.querySelectorAll('#lk-view button').forEach((b) => b.classList.toggle('on', b.dataset.view === 'all'));
        load();
      };
      $('#lk-pager').innerHTML = '';
      return;
    }
    if (state.view === 'priced') {
      box.innerHTML = `<div class="locked-grid">${data.items.map((x) => lockedCard(x)).join('')}</div>`;
      initReveal(box);
      $('#lk-pager').innerHTML = '';
    } else {
      box.innerHTML = `<div class="rows">${data.items.map((x) => lockedRow(x)).join('')}</div>`;
      const pages = Math.max(1, Math.ceil(data.total / data.size));
      $('#lk-pager').innerHTML = pages > 1 ? `
        <button id="lk-prev" ${state.page <= 1 ? 'disabled' : ''}>上一页</button>
        <span class="pg">${state.page} / ${pages}</span>
        <button id="lk-next" ${state.page >= pages ? 'disabled' : ''}>下一页</button>` : '';
      const prev = $('#lk-prev');
      const next = $('#lk-next');
      if (prev) prev.onclick = () => { state.page--; load(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
      if (next) next.onclick = () => { state.page++; load(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
    }
  };

  const readFilters = () => {
    state.category = $('#lk-cat').value;
    state.genre = $('#lk-genre').value;
    state.sort = $('#lk-sort').value;
    state.q = $('#lk-q').value.trim();
    state.page = 1;
    load();
  };
  $('#lk-go').onclick = readFilters;
  $('#lk-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') readFilters(); });
  $('#lk-cat').onchange = readFilters;
  $('#lk-genre').onchange = readFilters;
  $('#lk-sort').onchange = readFilters;
  $('#lk-view').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-view]');
    if (!btn || btn.dataset.view === state.view) return;
    state.view = btn.dataset.view;
    state.page = 1;
    for (const b of $('#lk-view').children) b.classList.toggle('on', b.dataset.view === state.view);
    // 「完整名单」默认按外区最低价排序也一样合理；「外区有价」没有折扣排序时保持现有排序
    load();
  });
  initReveal(root);
  load(pre && pre.locked);
}

// ---------------------------------------------------------------------------
// 详情
// ---------------------------------------------------------------------------
async function renderGame(pre) {
  const root = $('#sl-main');
  const appid = gameAppid();
  let g;
  try {
    // 模板里的骨架屏保持到数据到达（首屏已在 boot() 与 /api/meta 并行预取）
    g = await ((pre && pre.game) || api('game/' + encodeURIComponent(appid)));
  } catch (e) {
    root.innerHTML = `<div class="error">加载失败：${esc(e.message)}</div>`;
    return;
  }
  if (!g || g.error) {
    root.innerHTML = '<div class="error">没有这款游戏的记录（可能不在本轮抓取的候选集内）。</div>';
    return;
  }
  // 静态镜像的 game.html 是通用壳（抓壳时标题写死），拿到真实游戏后同步修正标签页标题与摘要
  document.title = `${g.title} · 全区价格与折扣 · SteamLive`;
  const descMeta = document.querySelector('meta[name="description"]');
  if (descMeta) descMeta.setAttribute('content', `${g.title} 在 Steam 各区价格、折扣与史低对比，实时汇总国区与全球低价区。`);
  const heroImg = g.hero || g.header || '';
  const lockTxt = g.lockedLabel && g.lockedLabel !== '国区未售' ? '国区未售 · ' + g.lockedLabel : '国区未售';
  const priceHtml = g.locked
    ? `<span class="tag-locked" style="position:static;font-size:13px">${esc(lockTxt)}</span>
       <span class="locked-note">国区商店未售${g.cheapest ? `，外区最低 <b>${esc(regionShort(g.cheapest.region))} ${esc(cny(g.cheapest.priceCny))}</b>` : ''}（共 ${g.prices.length} 个区有价格记录）</span>`
    : (g.isFree
      ? '<span class="free">免费游玩</span>'
      : `<span class="big">${esc(money(g.priceLocal, g.currency || 'CNY'))}</span>
       ${g.originalLocal && g.originalLocal > g.priceLocal ? `<span class="was">${esc(money(g.originalLocal, g.currency || 'CNY'))}</span>` : ''}
       ${g.discount > 0 ? `<span class="discount-badge" style="position:static">-${Math.round(g.discount)}%</span>` : ''}
       ${g.discountEnd ? `<span class="end">剩余 ${esc(fromNow(g.discountEnd))}（${esc(fmtTime(g.discountEnd))} 截止）</span>` : ''}`);

  const rows = (g.prices || []).map((p) => `
    <tr class="${p.isCheapest ? 'best' : ''}">
      <td>${regionFlag(p.region)}<span class="rp-cell">${esc(p.regionName)}</span>${p.isCheapest ? ' <span class="tag-low">最低</span>' : ''}</td>
      <td class="num">${p.isFree ? '免费' : esc(money(p.priceLocal, p.currency))}</td>
      <td class="num">${p.discount > 0 ? '-' + Math.round(p.discount) + '%' : '—'}</td>
      <td class="num">${esc(cny(p.priceCny))}</td>
      <td class="num">${esc(p.lowCny !== null && p.lowCny !== undefined ? cny(p.lowCny) : '—')}</td>
      <td>${p.discountEnd ? esc(fromNow(p.discountEnd)) : '—'}</td>
    </tr>`).join('');

  root.innerHTML = `
  <div class="game-hero">
    ${heroImg ? `<img class="bg" src="${esc(heroImg)}" alt="" ${g.header && g.header !== heroImg ? `onerror="this.onerror=null;this.src='${esc(g.header)}'"` : ''}>` : ''}
    <div class="veil"></div>
    <div class="inner">
      <h1>${esc(g.title)}${g.locked ? ' <span class="tag-locked" style="font-size:13px">国区未售</span>' : ''}</h1>
      <div class="meta">
        ${(g.genresAll || []).slice(0, 4).map((x) => `<span>${esc(x)}</span>`).join('')}
        ${g.rating !== null && g.rating !== undefined ? `<span>${esc(pct(g.rating))} 好评${g.reviewLabel ? '（' + esc(g.reviewLabel) + '）' : ''}</span>` : ''}
        ${g.reviewCount ? `<span>${esc(num(g.reviewCount))} 篇评测</span>` : ''}
        ${g.releaseDate ? `<span>${esc(String(g.releaseDate).slice(0, 10))}</span>` : ''}
        ${g.players ? `<span>${esc(num(g.players))} 人在线</span>` : ''}
      </div>
      ${Array.isArray(g.tagItems) && g.tagItems.length ? `<div class="gd-tag-row"><span class="gd-tag-label">社区标签</span>${g.tagItems.slice(0, 12).map((t) => `<a class="gd-tag-link" href="${esc(BASE + '/deals?tags=' + Number(t.id))}" title="查看「${esc(t.name)}」标签下的折扣游戏">${esc(t.name)}</a>`).join('')}</div>` : ''}
      <div class="price-box">${priceHtml}</div>
    </div>
  </div>

  <div class="section grid cols-2" style="align-items:start">
    <div class="panel" style="padding:18px 20px">
      <strong style="color:var(--txt-strong)">全区价格${g.locked ? '（国区未售 · 无国区价格行）' : ''}</strong>
      <div style="overflow:auto;margin-top:10px">
        <table class="table">
          <thead><tr><th>区域</th><th class="num">本币价</th><th class="num">折扣</th><th class="num">折合 ¥</th><th class="num">史低 ¥</th><th>剩余</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="empty">暂无价格</td></tr>'}</tbody>
        </table>
      </div>
      <div style="color:var(--txt-mute);font-size:12px;margin-top:10px">
        商城原价与折扣取 Steam 商店接口原文；折合人民币按当日汇率；「史低」为本站观测到的最低折合价（不是官方史低）。
      </div>
    </div>
    <div class="panel" style="padding:18px 20px">
      <strong style="color:var(--txt-strong)">简介</strong>
      <p style="color:var(--txt-dim);font-size:13.5px;line-height:1.7">${esc(g.shortDesc || '暂无简介')}</p>
      <div style="color:var(--txt-mute);font-size:13px;line-height:1.9">
        ${(g.developers || []).length ? `<div>开发商：${esc(g.developers.join(' / '))}</div>` : ''}
        ${(g.publishers || []).length ? `<div>发行商：${esc(g.publishers.join(' / '))}</div>` : ''}
        ${g.low ? `<div>本站观测史低：${esc(cny(g.low.cny))}（${esc(regionShort(g.low.region || 'cn'))}）</div>` : ''}
        ${g.cheapest ? `<div>当前最低价区：${esc(regionName(g.cheapest.region))} ${esc(cny(g.cheapest.priceCny))}${g.cheapest.saveCny > 0 ? `（比本区省 ${esc(cny(g.cheapest.saveCny))}）` : ''}</div>` : ''}
        ${g.locked ? `<div>锁区状态：${esc(g.lockedLabel || '国区未售')}</div>` : ''}
      </div>
      <div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
        <a class="select" style="text-decoration:none" href="${esc(g.steamUrl)}" target="_blank" rel="noopener">Steam 商店页 ↗</a>
        <a class="select" style="text-decoration:none" href="${esc(BASE + '/deals?region=' + region())}">返回折扣中心</a>
        ${g.locked ? `<a class="select" style="text-decoration:none" href="${esc(BASE + '/locked')}">返回锁区游戏</a>` : ''}
      </div>
    </div>
  </div>`;
  root.removeAttribute('aria-busy');
}

// ---------------------------------------------------------------------------
// 资讯：折扣汇总帖列表 + 帖子详情（游戏卡片直达 Steam 商店）
// ---------------------------------------------------------------------------
const CATEGORY_LABEL = { digest: '折扣汇总', seasonal: '季节特卖', weekly: '每周精选' };

function newsCard(n, opts = {}) {
  const cat = CATEGORY_LABEL[n.category] || '折扣汇总';
  const cover = n.cover ? `<img loading="lazy" src="${esc(n.cover)}" alt="${esc(n.title)}">` : '';
  const delay = opts.delay ? ` style="--d:${opts.delay}ms"` : '';
  const when = fmtTime(n.publishAt);
  return `
  <a class="ncard rv${opts.big ? ' big' : ''}"${delay} href="${esc(BASE + '/news/' + n.slug)}">
    <div class="nc-media">${cover}<span class="nc-cat">${esc(cat)}</span></div>
    <div class="nc-body">
      <div class="nc-title">${esc(n.title)}</div>
      ${n.subtitle ? `<div class="nc-sub">${esc(n.subtitle)}</div>` : (n.excerpt ? `<div class="nc-excerpt">${esc(n.excerpt)}…</div>` : '')}
      <div class="nc-meta">
        <span>${esc(when)}</span>
        <span class="dot">·</span><span>${esc(num(n.gameCount))} 款游戏</span>
        <span class="nc-more">阅读全文 →</span>
      </div>
    </div>
  </a>`;
}

async function renderNews(pre) {
  const root = $('#sl-main');
  const state = newsInitState();

  const load = async (prePromise) => {
    const u = new URL(location.href);
    if (state.page > 1) u.searchParams.set('page', String(state.page)); else u.searchParams.delete('page');
    history.replaceState(null, '', u.toString());
    let data;
    try {
      if (prePromise) data = await prePromise;
      else {
        root.innerHTML = `<div class="news-head"><div class="nh-kicker">DEALS DIGEST · 特惠资讯</div><h1>Steam 折扣汇总帖</h1></div>${SK.news()}`;
        data = await api('news?' + newsQs(state));
      }
    } catch (e) {
      root.innerHTML = `<div class="error">资讯加载失败：${esc(e.message)}</div>`;
      return;
    }
    const pages = Math.max(1, Math.ceil((data.total || 0) / (data.size || 12)));
    root.innerHTML = `
    <div class="news-head">
      <div class="nh-kicker">DEALS DIGEST · 特惠资讯</div>
      <h1>Steam 折扣汇总帖</h1>
      <p class="nh-sub">每周由后台任务基于当轮折扣数据自动整理：<b>简短导语 + 折扣游戏清单</b>，卡片带封面、价格与折扣标签，点击直达 Steam 商店。每篇帖子都有独立链接，方便分享。目前共 <b>${esc(num(data.total || 0))}</b> 篇。</p>
    </div>
    ${(data.items || []).length
      ? `<div class="news-list">${data.items.map((n, i) => newsCard(n, { delay: (i % 4) * 60, big: true })).join('')}</div>`
      : '<div class="empty">还没有资讯帖子——等第一次折扣汇总帖发布后就会出现在这里。</div>'}
    ${pages > 1 ? `<div class="pager" id="nw-pager">
      <button id="nw-prev" ${state.page <= 1 ? 'disabled' : ''}>上一页</button>
      <span class="pg">${state.page} / ${pages}</span>
      <button id="nw-next" ${state.page >= pages ? 'disabled' : ''}>下一页</button>
    </div>` : ''}`;
    const prev = $('#nw-prev'); const next = $('#nw-next');
    if (prev) prev.onclick = () => { state.page = Math.max(1, state.page - 1); load(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
    if (next) next.onclick = () => { state.page += 1; load(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
    initReveal(root);
    root.removeAttribute('aria-busy');
  };
  load(pre && pre.news);
}

function digestCard(g, i) {
  const off = g.isFree ? '免费' : (g.discount > 0 ? `-${Math.round(g.discount)}%` : '');
  const meta = [g.genre, g.reviewLabel, g.players ? num(g.players) + ' 人在线' : null].filter(Boolean).map(esc).join(' · ');
  const priceHtml = g.isFree
    ? '<span class="dg-now free">免费</span>'
    : `<span class="dg-now">${esc(cny(g.priceCny))}</span>${(g.originalCny !== null && g.originalCny !== undefined && g.originalCny > g.priceCny) ? `<span class="dg-was">${esc(cny(g.originalCny))}</span>` : ''}${g.isLowest ? '<span class="tag-low">史低</span>' : ''}`;
  return `
  <a class="dg-item rv" style="--d:${Math.min(i, 10) * 40}ms" href="${esc(g.steamUrl)}" target="_blank" rel="noopener">
    <span class="dg-idx${i < 3 ? ' top' : ''}">${i + 1}</span>
    <span class="dg-row">
      <span class="dg-media">
        ${g.header ? `<img loading="lazy" src="${esc(g.header)}" alt="${esc(g.title)}">` : ''}
        ${off ? `<span class="discount-badge">${esc(off)}</span>` : ''}
      </span>
      <span class="dg-info">
        <span class="dg-title">${esc(g.title)}</span>
        <span class="dg-meta">${meta}</span>
        <span class="dg-price">${priceHtml}</span>
      </span>
      <span class="dg-side">
        ${g.rating !== null && g.rating !== undefined ? `<span class="dg-rate"><b>${esc(pct(g.rating))}</b> 好评</span>` : ''}
        ${g.reviewCount ? `<span class="dg-rev">${esc(num(g.reviewCount))} 篇评测</span>` : ''}
        <span class="dg-go">Steam 商店 ↗</span>
      </span>
    </span>
  </a>`;
}

function copyShareLink(btn) {
  const url = location.origin + location.pathname;
  const done = (ok) => {
    btn.classList.add('ok');
    btn.innerHTML = ok ? '✓ 链接已复制，去分享吧' : '复制失败，请手动复制地址栏';
    setTimeout(() => { btn.classList.remove('ok'); btn.innerHTML = ICON.share + ' 复制分享链接'; }, 1800);
  };
  const fallback = () => {
    try {
      const ta = document.createElement('textarea');
      ta.value = url; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta); done(ok);
    } catch (e) { done(false); }
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(() => done(true)).catch(fallback);
  } else fallback();
}

async function renderPost(pre) {
  const root = $('#sl-main');
  if (postMissing()) {
    root.innerHTML = `
    <div class="post-missing panel">
      <div class="nh-kicker">404 · NOT FOUND</div>
      <h1>帖子不存在或尚未到发布时间</h1>
      <p>这篇文章可能已经下线，或者是一篇定时发布的折扣汇总帖——到点后会自动出现在资讯栏目。</p>
      <a class="btn-primary" href="${esc(BASE + '/news')}">查看全部资讯 →</a>
    </div>`;
    root.removeAttribute('aria-busy');
    return;
  }
  let p;
  try {
    p = await ((pre && pre.post) || api('news/' + encodeURIComponent(postSlug())));
  } catch (e) {
    root.innerHTML = `<div class="error">帖子加载失败：${esc(e.message)}</div>`;
    return;
  }
  const games = p.games || [];
  const paras = String(p.intro || '').split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  const bodyParas = String(p.body || '').split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  const tags = (p.tags || []).map((t) => `<span class="pt-tag">${esc(t)}</span>`).join('');
  const coverImg = p.cover
    ? `<div class="post-cover"><img src="${esc(p.cover)}" alt="${esc(p.title)}"><div class="pc-veil"></div></div>`
    : '';
  const lowCount = games.filter((g) => g.isLowest).length;

  root.innerHTML = `
  <article class="post-wrap">
    <header class="post-hero">
      <div class="post-crumb"><a href="${esc(BASE + '/news')}">← 返回资讯</a><span class="dot">·</span><span>折扣汇总帖</span></div>
      <div class="pt-tags">${tags}</div>
      <h1>${esc(p.title)}</h1>
      ${p.subtitle ? `<p class="post-sub">${esc(p.subtitle)}</p>` : ''}
      <div class="post-meta">
        <span>${esc(fmtTime(p.publishAt))} 发布</span>
        <span class="dot">·</span><span>${esc(num(p.gameCount || games.length))} 款游戏</span>
        ${lowCount ? `<span class="dot">·</span><span>其中 ${lowCount} 款史低</span>` : ''}
        <button class="share-btn" id="pt-share" type="button">${ICON.share} 复制分享链接</button>
      </div>
    </header>
    ${coverImg}
    <section class="post-intro">
      ${paras.map((t) => `<p>${esc(t)}</p>`).join('')}
    </section>
    <section class="dg-list" aria-label="折扣游戏列表">
      ${games.map((g, i) => digestCard(g, i)).join('') || '<div class="empty">这篇帖子没有游戏卡片</div>'}
    </section>
    ${bodyParas.length ? `<section class="post-body">${bodyParas.map((t) => `<p>${esc(t)}</p>`).join('')}</section>` : ''}
    <div class="post-note">
      <b>价格说明：</b>卡片中的价格为国区折后价快照（抓取当日折合人民币），可能随 Steam 调价或汇率波动变化，购买前请以 Steam 商店页面为准。
      卡片点击后跳转 Steam 商店对应游戏页；促销数据由 SteamLive 定期同步更新。
    </div>
    <div class="post-actions">
      <button class="share-btn" id="pt-share2" type="button">${ICON.share} 复制分享链接</button>
      <a class="btn-ghost" href="${esc(BASE + '/news')}">← 全部资讯</a>
      <a class="btn-ghost" href="${esc(BASE + '/deals?region=' + encodeURIComponent(region()))}">去折扣中心 →</a>
    </div>
  </article>
  <section class="section" id="pt-more"></section>`;
  for (const id of ['pt-share', 'pt-share2']) {
    const b = $('#' + id);
    if (b) b.addEventListener('click', () => copyShareLink(b));
  }
  initReveal(root);
  root.removeAttribute('aria-busy');

  // 「更多资讯」次要区块：不阻塞正文，失败就静默省略
  try {
    const list = await ((pre && pre.newsList) || api('news?page=1&size=4'));
    const more = (list.items || []).filter((n) => n.slug !== p.slug).slice(0, 3);
    const box = $('#pt-more');
    if (box && more.length) {
      box.innerHTML = `<div class="section-head"><h2>更多资讯</h2><span class="sub">每篇独立链接，欢迎分享</span>
        <a class="more" href="${esc(BASE + '/news')}">全部资讯 →</a></div>
        <div class="news-grid">${more.map((n, i) => newsCard(n, { delay: i * 60 })).join('')}</div>`;
      initReveal(box);
    }
  } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------------------
// 随机推荐（/random 独立页 + 首页「随机推荐」栏）
//   · 只抽当前区正在打折的非免费游戏：折扣随机（all）或按喜好类型推荐（type）
//   · 喜好类型保存在 localStorage（sl.rndPrefTypes），只存在本机、不上传；下次访问自动按喜好推荐
//   · 类型词典与数量直接由 /api/random 返回（d.types），不依赖额外的标签目录请求
//   · 牌堆由服务端按 seed 生成：同 seed 跨 offset 翻页不重复，换一批/改类型换新 seed 进入新一轮
// ---------------------------------------------------------------------------
const RND_PREF_KEY = 'sl.rndPrefTypes';
const RND_MAX_TAGS = 20;
const RND_NOTES = {
  all: '折扣随机：只从当前区正在打折的非免费游戏里按口碑（好评率）与热度（评测量、在线人数）加权抽取，同一轮内不重复，不混入原价游戏。',
  type: '按类型推荐：勾选你的喜好类型（可多选，自动记在本机浏览器，下次打开自动按喜好推荐），从当前区打折游戏中按指定类型推荐。',
};
const RND_RULES_HTML = `
  <b>推荐规则</b>
  <ul>
    <li><b>折扣随机</b>：范围限定为当前区正在打折的非免费游戏（不含原价与免费游戏）。按好评率、评测数量与在线人数综合加权：以好评率<sup>2.2</sup> 为口碑系数，叠加在线人数与评测量的对数热度，再取 2.6 次方放大头部差距；口碑好、评测多的打折游戏更容易被抽到。同一轮内不放回，抽完自动进入下一轮。</li>
    <li><b>按类型推荐</b>：勾选喜好类型后，只从当前区打折且属于所选类型的游戏里按同样规则加权抽取。多选时默认「任一类型」（命中你勾的任意一种类型即可），也可切换为「全部满足」（必须同时具备所选全部类型）。</li>
    <li><b>记住喜好</b>：你勾选的类型与匹配方式只保存在当前浏览器 localStorage（键 sl.rndPrefTypes），不上传服务器。下次打开随机推荐会自动按保存的喜好类型出结果；点击「清除」或换类型会同步更新。</li>
    <li><b>为什么不做「猜你喜欢 / 从游戏库抽」</b>：这类功能需要登录并绑定 Steam 账号、读取游戏库；本站不设账号体系，也不读取访问者的 Steam 资料。</li>
    <li><b>价格口径</b>：卡片现价按顶栏所选区域显示；底部一行给出全球最低价区及与本区的价差（按抓取日折合人民币比较，悬停可查看说明）。</li>
  </ul>`;
const RND_ICON = {
  shuffle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h3.2c4.2 0 4.4 10 8.4 10H20M4 17h3.2c1.4 0 2.3-.9 3-2.2M13.2 8.2c.7-1 1.7-1.2 2.4-1.2H20M17 4l3 3-3 3M17 14l3 3-3 3"/></svg>',
};

function newRandomSeed() {
  return Math.floor(Math.random() * 2147483646) + 1;
}

function loadRndPref() {
  try {
    const raw = JSON.parse(localStorage.getItem(RND_PREF_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const v of raw) {
      const n = Number(v);
      if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
      if (out.length >= RND_MAX_TAGS) break;
    }
    return out;
  } catch (e) { return []; }
}

function saveRndPref(list) {
  try { localStorage.setItem(RND_PREF_KEY, JSON.stringify((list || []).slice(0, RND_MAX_TAGS))); } catch (e) { /* 隐私模式忽略 */ }
}

function fmtReleaseShort(s) {
  const m = /^(\d{4})/.exec(String(s || ''));
  return m ? `${m[1]} 年` : '';
}

/** 随机折扣卡片：封面 + 折扣/在线/史低角标 + 标签 + 口碑年份 + 现价划线价 + 全球最低价区价差（紧凑单行） */
function randomCard(item, opts = {}) {
  const rg = opts.region || region();
  const disc = Math.round(Number(item.discount) || 0);
  const badge = item.isFree ? '<span class="discount-badge">免费</span>'
    : (disc > 0 ? `<span class="discount-badge">-${disc}%</span>` : '');
  const online = (item.players !== null && item.players !== undefined)
    ? `<span class="rc-online">${esc(num(item.players))} 在线</span>` : '';
  const low = item.atLow ? '<span class="rc-low">新史低</span>' : '';
  const priceNow = item.isFree ? '免费' : money(item.priceLocal, item.currency);
  const was = (!item.isFree && item.originalLocal && item.originalLocal > item.priceLocal)
    ? `<span class="price-was">${esc(money(item.originalLocal, item.currency))}</span>` : '';
  const tagList = (Array.isArray(item.tagItems) && item.tagItems.length ? item.tagItems.slice(0, 3) : (item.genres || []).slice(0, 3).map((g) => ({ name: g })));
  const tagHtml = tagList.length
    ? `<div class="rc-tags">${tagList.map((t) => `<span class="rc-tag">${esc(t.name)}</span>`).join('')}</div>` : '';
  const reviews = [];
  if (item.rating !== null && item.rating !== undefined && Number(item.rating) > 0) reviews.push(`${pct(item.rating)} 好评`);
  if (item.reviewLabel) reviews.push(item.reviewLabel);
  const rd = fmtReleaseShort(item.releaseDate);
  if (rd) reviews.push(rd);
  let regionHtml = '';
  const c = item.cheapest;
  if (c) {
    const base = regionShort(rg);
    let cmp;
    if (c.isBase) cmp = '<em class="rc-cmp base">本区最低</em>';
    else if (c.saveCny > 0) cmp = `<em class="rc-cmp save" title="比${esc(base)}区省 ${esc(cny(c.saveCny))}">省 ${esc(cny(c.saveCny))}</em>`;
    else if (c.diffCny < 0) cmp = `<em class="rc-cmp more" title="比${esc(base)}区贵 ${esc(cny(Math.abs(c.diffCny)))}">贵 ${esc(cny(Math.abs(c.diffCny)))}</em>`;
    else cmp = `<em class="rc-cmp base" title="与${esc(base)}区同价">同价</em>`;
    regionHtml = `<div class="rc-region" title="全球最低价区：${esc(regionName(c.region))}">${regionFlag(c.region)}<span class="rc-region-name">${esc(regionName(c.region))}</span><span class="rc-region-price">${esc(cny(c.priceCny))}</span>${cmp}</div>`;
  }
  const href = BASE + '/' + item.url;
  const delay = opts.delay ? ` style="--d:${opts.delay}ms"` : '';
  return `
  <article class="rcard rv"${delay}>
    <div class="rcard-media">
      ${item.header ? `<img loading="lazy" src="${esc(item.header)}" alt="${esc(item.title)}">` : ''}
      ${badge}${online}${low}
    </div>
    <div class="rcard-body">
      <a class="rc-title" href="${esc(href)}">${esc(item.title)}</a>
      ${tagHtml}
      ${reviews.length ? `<div class="rc-reviews" title="${esc(reviews.join(' · '))}">${reviews.map(esc).join(' <span class="dot">·</span> ')}</div>` : ''}
      <div class="rc-price"><span class="price-now">${esc(priceNow)}</span>${was}</div>
      ${regionHtml}
    </div>
  </article>`;
}

/** 首页「随机推荐」栏：4 张折扣卡，「换一批」只换这一栏，不重载整页 */
function initHomeRandom(cn) {
  const grid = $('#hm-random-grid');
  const btn = $('#hm-random-more');
  if (!grid) return;
  let seq = 0;
  const loadOne = async () => {
    const my = ++seq;
    if (btn) { btn.disabled = true; btn.textContent = '换一批中…'; }
    try {
      const d = await api('random?region=' + encodeURIComponent(cn) + '&mode=all&size=4&seed=' + newRandomSeed());
      if (my !== seq) return;
      grid.innerHTML = (d.items && d.items.length)
        ? d.items.map((x, i) => randomCard(x, { delay: (i % 4) * 60, region: cn })).join('')
        : '<div class="empty">暂无可抽取的折扣游戏</div>';
      initReveal(grid);
    } catch (e) {
      if (my !== seq) return;
      grid.innerHTML = `<div class="empty">随机推荐暂不可用：${esc(e.message || '加载失败')}</div>`;
    } finally {
      if (my === seq && btn) { btn.disabled = false; btn.textContent = '换一批'; }
    }
  };
  if (btn) btn.addEventListener('click', loadOne);
  loadOne();
}

// ---- /random 页面 ----
function randomInitState() {
  const q = params();
  const modeRaw = q.get('mode');
  const pref = loadRndPref();
  const mode = modeRaw === 'type' ? 'type' : (modeRaw === 'all' ? 'all' : (pref.length ? 'type' : 'all'));
  const rawTags = q.get('tags');
  const tags = rawTags !== null ? parseIdListParam(rawTags, RND_MAX_TAGS) : (mode === 'type' ? pref : []);
  const seedRaw = Number(q.get('seed'));
  return {
    mode,
    tags: mode === 'type' ? tags : [],
    tagMode: q.get('tagMode') === 'all' ? 'all' : 'any',
    seed: Number.isInteger(seedRaw) && seedRaw > 0 && seedRaw <= 2147483647 ? seedRaw : newRandomSeed(),
    offset: 0,
    round: 1,
    size: 24,
  };
}

function randomQs(st) {
  const qs = new URLSearchParams({
    region: region(), mode: st.mode, size: String(st.size), seed: String(st.seed), offset: String(st.offset),
  });
  if (st.mode === 'type') {
    qs.set('tagMode', st.tagMode === 'all' ? 'all' : 'any');
    if (st.tags.length) qs.set('tags', st.tags.join(','));
  }
  return qs.toString();
}

async function renderRandom(pre) {
  const root = $('#sl-main');
  if (!root) return;
  const st = (pre && pre.randomState) || randomInitState();
  let firstPre = pre && pre.randomState ? (pre.random || null) : null;

  let seq = 0;
  let busy = false;
  let last = null;
  let typeList = [];
  let typeQuery = '';
  let typeTimer = null;
  let typeCollapsed = !!(st.mode === 'type' && st.tags.length && window.innerWidth <= 680);

  const skCards = Array.from({ length: 8 }, () => SK.card()).join('');
  root.innerHTML = `
  <div class="rnd-head">
    <div class="section-head"><h2>随机推荐</h2><span class="sub">随机折扣游戏 · 本池可抽 <b id="rnd-pool-total">—</b> 款</span></div>
    <div class="rnd-tabs" role="tablist" aria-label="随机方式">
      <button type="button" class="rnd-tab" role="tab" data-rmode="all">折扣随机</button>
      <button type="button" class="rnd-tab" role="tab" data-rmode="type">按类型推荐 <em data-type-badge hidden>0</em></button>
    </div>
    <p class="rnd-note" id="rnd-note"></p>
  </div>
  <div class="rnd-bar panel">
    <button type="button" class="rnd-shuffle" id="rnd-shuffle">${RND_ICON.shuffle}<span>换一批</span></button>
    <span class="rnd-status" id="rnd-status">正在抽取…</span>
    <button type="button" class="rnd-rules-btn" id="rnd-rules-btn" aria-expanded="false" aria-controls="rnd-rules">▸ 推荐规则</button>
  </div>
  <div class="rnd-rules panel" id="rnd-rules" hidden>${RND_RULES_HTML}</div>
  <section class="rnd-type panel" id="rnd-type" hidden aria-label="喜好类型选择">
    <div class="rnd-type-head">
      <strong>喜好类型</strong>
      <span class="rnd-type-hint">已选 <b id="rnd-type-count">0</b> 种 · 自动记住</span>
      <div class="rnd-match-seg" role="group" aria-label="多选类型匹配方式">
        <button type="button" data-rmatch="any">任一类型</button>
        <button type="button" data-rmatch="all">全部满足</button>
      </div>
      <div class="rnd-type-actions">
        <button type="button" class="sl-mini-btn" id="rnd-type-clear" disabled>清除</button>
        <button type="button" class="sl-mini-btn" id="rnd-type-fold" aria-expanded="true" aria-controls="rnd-type-body">收起</button>
      </div>
    </div>
    <div class="rnd-type-selected" id="rnd-type-selected" hidden></div>
    <div class="rnd-type-body" id="rnd-type-body">
      <div class="rnd-type-tools">
        <input type="search" class="search-input" id="rnd-type-search" placeholder="搜索喜好类型（如：动作 / 开放世界）…" aria-label="搜索喜好类型">
      </div>
      <div class="rnd-type-list" id="rnd-type-list"><span class="rnd-type-empty">正在获取类型列表…</span></div>
    </div>
  </section>
  <div class="grid cols-4 rnd-grid" id="rnd-grid" aria-live="polite">${skCards}</div>`;

  const grid = $('#rnd-grid');
  const shuffleBtn = $('#rnd-shuffle');
  const statusEl = $('#rnd-status');

  function setBusy(b) {
    busy = b;
    if (shuffleBtn) {
      shuffleBtn.disabled = b;
      shuffleBtn.classList.toggle('loading', b);
    }
  }

  function updateStatus(d, override) {
    if (!statusEl) return;
    if (override) { statusEl.textContent = override; return; }
    if (st.mode === 'type' && !st.tags.length) { statusEl.textContent = '请先选择喜好类型'; return; }
    if (!d) { statusEl.textContent = ''; return; }
    statusEl.textContent = `第 ${st.round} 轮 · 本批 ${d.items.length} 款 · 本轮还剩 ${d.remaining} 款`;
  }

  function syncUrl() {
    try {
      const p = new URLSearchParams();
      const rq = params().get('region');
      if (rq) p.set('region', rq);
      if (st.mode !== 'all') p.set('mode', st.mode);
      if (st.mode === 'type' && st.tags.length) {
        p.set('tags', st.tags.join(','));
        if (st.tagMode === 'all') p.set('tagMode', 'all');
      }
      p.set('seed', String(st.seed));
      history.replaceState(null, '', location.pathname + '?' + p.toString());
    } catch (e) { /* ignore */ }
  }

  function renderTypePanel() {
    const listEl = $('#rnd-type-list');
    if (!listEl) return;
    const selEl = $('#rnd-type-selected');
    const cntEl = $('#rnd-type-count');
    const clearBtn = $('#rnd-type-clear');
    const foldBtn = $('#rnd-type-fold');
    const bodyEl = $('#rnd-type-body');
    if (cntEl) cntEl.textContent = String(st.tags.length);
    if (clearBtn) clearBtn.disabled = !st.tags.length;
    if (foldBtn) {
      foldBtn.textContent = typeCollapsed ? '展开' : '收起';
      foldBtn.setAttribute('aria-expanded', typeCollapsed ? 'false' : 'true');
    }
    if (bodyEl) bodyEl.hidden = typeCollapsed;
    root.querySelectorAll('[data-rmatch]').forEach((b) => {
      const on = b.dataset.rmatch === st.tagMode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const names = new Map(typeList.map((t) => [Number(t.id), t.name]));
    if (selEl) {
      selEl.hidden = !st.tags.length;
      selEl.innerHTML = st.tags.map((id) => `<button type="button" class="rnd-sel-chip" data-rtype-remove="${id}" title="点击移除该喜好类型">${esc(names.get(id) || ('#' + id))} <span aria-hidden="true">×</span></button>`).join('');
    }
    const q = typeQuery.trim().toLowerCase();
    const all = typeList.filter((t) => !q
      || String(t.name || '').toLowerCase().includes(q)
      || String(t.id) === q);
    listEl.innerHTML = all.length ? all.map((t) => {
      const on = st.tags.includes(Number(t.id));
      const cnt = Number(t.count) > 0 ? `<em>${esc(num(t.count))}</em>` : '';
      return `<button type="button" class="rnd-type-chip${on ? ' on' : ''}" data-rtype-id="${Number(t.id)}" aria-pressed="${on}">${esc(t.name)}${cnt}</button>`;
    }).join('') : `<span class="rnd-type-empty">${typeList.length ? (q ? `没有匹配「${esc(typeQuery)}」的类型` : '暂无可用类型') : '正在获取类型列表…'}</span>`;
  }

  function syncModeUi() {
    root.querySelectorAll('[data-rmode]').forEach((b) => {
      const on = b.dataset.rmode === st.mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const typeBox = $('#rnd-type');
    if (typeBox) typeBox.hidden = st.mode !== 'type';
    const note = $('#rnd-note');
    if (note) note.textContent = RND_NOTES[st.mode] || '';
    const label = shuffleBtn ? shuffleBtn.querySelector('span') : null;
    if (label) label.textContent = st.mode === 'type' ? '按所选类型换一批' : '换一批折扣';
    const badge = root.querySelector('[data-type-badge]');
    if (badge) {
      badge.hidden = !st.tags.length;
      badge.textContent = String(st.tags.length);
    }
    renderTypePanel();
  }

  function resetDeck(newSeed) {
    st.offset = 0;
    if (newSeed) { st.seed = newRandomSeed(); st.round = 1; }
    last = null;
    firstPre = null;
  }

  async function load() {
    if (typeTimer) { clearTimeout(typeTimer); typeTimer = null; }
    const my = ++seq;
    setBusy(true);
    try {
      let d = null;
      const p = firstPre;
      firstPre = null;
      if (p) { try { d = await p; } catch (e) { d = null; } }
      if (!d || !Array.isArray(d.items) || !Array.isArray(d.types)) d = await api('random?' + randomQs(st));
      if (my !== seq) return;
      last = d;
      if (Array.isArray(d.types) && d.types.length) typeList = d.types;
      const pt = $('#rnd-pool-total');
      if (pt && d.total !== undefined) pt.textContent = num(d.total);
      if (st.mode === 'type' && !st.tags.length) {
        grid.innerHTML = '<div class="empty rnd-empty">请在上方勾选你的喜好类型（可多选），选中后立即按类型推荐当前区打折游戏。</div>';
        updateStatus();
      } else {
        grid.innerHTML = d.items.length
          ? d.items.map((x, i) => randomCard(x, { delay: (i % 4) * 50, region: d.region || region() })).join('')
          : '<div class="empty rnd-empty">没有符合所选类型的打折游戏，试试减少类型数量或切换为「任一类型」。</div>';
        updateStatus(d);
      }
      initReveal(grid);
      syncModeUi();
      syncUrl();
    } catch (e) {
      if (my !== seq) return;
      grid.innerHTML = `<div class="error">随机推荐加载失败：${esc(e.message || '请稍后再试')} <button type="button" class="sl-mini-btn" id="rnd-retry">重试</button></div>`;
      updateStatus(null, '加载失败');
    } finally {
      if (my === seq) setBusy(false);
    }
  }

  function scheduleTypeLoad() {
    if (typeTimer) clearTimeout(typeTimer);
    if (st.mode === 'type' && st.tags.length) updateStatus(null, `已选 ${st.tags.length} 种类型，正在推荐…`);
    else updateStatus(null);
    typeTimer = setTimeout(() => { typeTimer = null; load(); }, 200);
  }

  function setMode(m) {
    m = m === 'type' ? 'type' : 'all';
    if (st.mode === m) return;
    st.mode = m;
    if (m === 'type' && !st.tags.length) st.tags = loadRndPref();
    typeCollapsed = false;
    resetDeck(true);
    syncModeUi();
    load();
  }

  function toggleType(id) {
    if (!Number.isInteger(id) || id <= 0) return;
    if (st.tags.includes(id)) st.tags = st.tags.filter((x) => x !== id);
    else if (st.tags.length < RND_MAX_TAGS) st.tags = st.tags.concat(id);
    else { slToast(`最多同时选择 ${RND_MAX_TAGS} 种类型`); return; }
    saveRndPref(st.tags);
    resetDeck(true);
    syncModeUi();
    scheduleTypeLoad();
  }

  root.addEventListener('click', (e) => {
    const modeBtn = e.target.closest('[data-rmode]');
    if (modeBtn) { setMode(modeBtn.dataset.rmode); return; }
    const chip = e.target.closest('[data-rtype-id]');
    if (chip) { toggleType(Number(chip.dataset.rtypeId)); return; }
    const rm = e.target.closest('[data-rtype-remove]');
    if (rm) { toggleType(Number(rm.dataset.rtypeRemove)); return; }
    const seg = e.target.closest('[data-rmatch]');
    if (seg) {
      const m = seg.dataset.rmatch === 'all' ? 'all' : 'any';
      if (st.tagMode !== m) {
        st.tagMode = m;
        saveRndPref(st.tags);
        resetDeck(true);
        syncModeUi();
        load();
      }
      return;
    }
    if (e.target.closest('#rnd-type-clear')) {
      if (typeTimer) { clearTimeout(typeTimer); typeTimer = null; }
      st.tags = [];
      saveRndPref([]);
      resetDeck(true);
      syncModeUi();
      load();
      return;
    }
    if (e.target.closest('#rnd-type-fold')) {
      typeCollapsed = !typeCollapsed;
      renderTypePanel();
      return;
    }
    if (e.target.closest('#rnd-retry')) { load(); return; }
  });

  const rulesBtn = $('#rnd-rules-btn');
  const rulesBox = $('#rnd-rules');
  if (rulesBtn && rulesBox) {
    rulesBtn.addEventListener('click', () => {
      const open = rulesBox.hidden;
      rulesBox.hidden = !open;
      rulesBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      rulesBtn.textContent = (open ? '▾' : '▸') + ' 推荐规则';
    });
  }

  if (shuffleBtn) {
    shuffleBtn.addEventListener('click', () => {
      if (busy) return;
      if (st.mode === 'type' && !st.tags.length) { slToast('请先勾选至少一种喜好类型'); return; }
      if (last && last.remaining > 0) {
        st.offset = last.offset + last.size;
      } else {
        st.round += 1;
        st.seed = newRandomSeed();
        st.offset = 0;
      }
      firstPre = null;
      load();
    });
  }

  const searchEl = $('#rnd-type-search');
  if (searchEl) {
    let composing = false;
    searchEl.addEventListener('compositionstart', () => { composing = true; });
    searchEl.addEventListener('compositionend', () => { composing = false; typeQuery = searchEl.value; renderTypePanel(); });
    searchEl.addEventListener('input', () => {
      if (composing) return;
      typeQuery = searchEl.value;
      renderTypePanel();
    });
  }

  syncModeUi();
  await load();
  root.removeAttribute('aria-busy');
}

// ---------------------------------------------------------------------------
// 启动：先并行发起「页面首屏 API」与「/api/meta」，不再串行等 meta 回来才去拉页面数据
// ---------------------------------------------------------------------------
(async function boot() {
  const pre = prefetchForPage();
  let meta = null;
  try {
    meta = await apiFetch(BASE + '/api/meta', { headers: { Accept: 'application/json' } }).then((r) => (r.ok ? r.json() : null));
  } catch (e) { meta = null; }
  const regions = (meta && meta.regions) || [];
  // 只存纯名称（不带 emoji 国旗 —— Windows 会把 🇨🇳 渲染成字母 CN）；需要旗帜的地方用 regionFlag(cc) 内联 SVG
  window.__SL_REGIONS__ = Object.fromEntries(regions.map((r) => [r.cc, r.name]));
  window.__SL_META__ = { lastRun: meta && meta.lastRun, firstSeen: Date.now() };
  renderChrome(regions, regions);
  initSpotlight();
  const main = $('#sl-main');
  try {
    if (PAGE === 'home') await renderHome(pre);
    else if (PAGE === 'deals') await renderDeals(pre);
    else if (PAGE === 'rank') await renderRank(pre);
    else if (PAGE === 'region') await renderRegion(pre);
    else if (PAGE === 'locked') await renderLocked(pre);
    else if (PAGE === 'game') await renderGame(pre);
    else if (PAGE === 'news') await renderNews(pre);
    else if (PAGE === 'post') await renderPost(pre);
    else if (PAGE === 'random') await renderRandom(pre);
  } catch (e) {
    main.innerHTML = `<div class="error">页面渲染失败：${esc(e.message)}</div>`;
  }
  main.removeAttribute('aria-busy');
})();