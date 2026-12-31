/* ===========================================================================
   SteamLive · 汇率换算页脚本（/fx）
   ---------------------------------------------------------------------------
   参考 steam-tools/fx-tool/index.html 的内联脚本改写：
     · 汇率引擎 window.FxCore / 报价评估 window.TopupQuote 用 both 共享库的逐字节副本
     · 主题跟随站点（html[data-theme]），样式全部走 app.css 的 token；本页不单独切主题
     · 本地缓存键加 `sl.fx.` 前缀，避免与其它工具 / 站点设置串键
     · 国旗用 app.js 暴露的 window.SL_FLAGS.svg(code)
     · 新增「SteamLive 折算快照」卡：读 /api/fx（站点抓取阶段折算人民币用的汇率表）
   口径：unknown ≠ 0 —— 缺汇率显示「—」，绝不拿 0 或过时数据冒充。
   =========================================================================== */
(function () {
  'use strict';

  var BASE = new URL(document.baseURI).pathname.replace(/\/$/, '');
  var LS_PREFIX = 'sl.fx.';
  var LS_MAIN = LS_PREFIX + 'main';

  // 币种元数据（符号 + 中文名）—— 与 fx-tool 一致
  var CURS = {
    CNY: { n: '人民币', s: '¥' }, USD: { n: '美元', s: '$' }, EUR: { n: '欧元', s: '€' },
    GBP: { n: '英镑', s: '£' }, JPY: { n: '日元', s: '¥' }, KRW: { n: '韩元', s: '₩' },
    RUB: { n: '俄罗斯卢布', s: '₽' }, INR: { n: '印度卢比', s: '₹' }, UAH: { n: '乌克兰格里夫纳', s: '₴' },
    TRY: { n: '土耳其里拉', s: '₺' }, BRL: { n: '巴西雷亚尔', s: 'R$' }, ARS: { n: '阿根廷比索', s: '$' },
    MXN: { n: '墨西哥比索', s: '$' }, CAD: { n: '加拿大元', s: 'C$' }, AUD: { n: '澳大利亚元', s: 'A$' },
    CHF: { n: '瑞士法郎', s: 'Fr' }, SEK: { n: '瑞典克朗', s: 'kr' }, NOK: { n: '挪威克朗', s: 'kr' },
    DKK: { n: '丹麦克朗', s: 'kr' }, PLN: { n: '波兰兹罗提', s: 'zł' }, CZK: { n: '捷克克朗', s: 'Kč' },
    HUF: { n: '匈牙利福林', s: 'Ft' }, RON: { n: '罗马尼亚列伊', s: 'lei' }, HKD: { n: '港元', s: 'HK$' },
    TWD: { n: '新台币', s: 'NT$' }, SGD: { n: '新加坡元', s: 'S$' }, MYR: { n: '马来西亚林吉特', s: 'RM' },
    THB: { n: '泰铢', s: '฿' }, VND: { n: '越南盾', s: '₫' }, IDR: { n: '印尼盾', s: 'Rp' },
    PHP: { n: '菲律宾比索', s: '₱' }, ZAR: { n: '南非兰特', s: 'R' }, AED: { n: '阿联酋迪拉姆', s: 'د.إ' },
    SAR: { n: '沙特里亚尔', s: '﷼' }, ILS: { n: '以色列新谢克尔', s: '₪' }, KZT: { n: '哈萨克斯坦坚戈', s: '₸' },
    GEL: { n: '格鲁吉亚拉里', s: '₾' }, NGN: { n: '尼日利亚奈拉', s: '₦' }, EGP: { n: '埃及镑', s: '£' },
  };
  var BOARD_CODES = ['CNY', 'USD', 'EUR', 'GBP', 'JPY', 'KRW', 'RUB', 'INR', 'UAH', 'TRY', 'BRL', 'ARS', 'MXN', 'CAD', 'AUD', 'CHF', 'PLN', 'HKD', 'TWD', 'SGD', 'THB', 'VND', 'IDR', 'PHP', 'ZAR', 'AED', 'KZT'];
  var ZERO_DEC = { JPY: 0, KRW: 0, VND: 0, IDR: 0, CLP: 0 };

  // ---------- 依赖注入：把共享库接到浏览器（不发请求时零依赖） ----------
  var fx = window.FxCore.create({
    wideTable: true, // 宽表：合并多源以覆盖 RUB/TRY/UAH/VND 等 ECB 不公布的币种
    gmGet: function (k, d) {
      try { var v = localStorage.getItem(LS_PREFIX + k); return v ? JSON.parse(v) : d; } catch (e) { return d; }
    },
    gmSet: function (k, v) {
      try { localStorage.setItem(LS_PREFIX + k, JSON.stringify(v)); } catch (e) { /* 隐私模式忽略 */ }
    },
    fetchJson: function (url, opts) {
      var timeout = (opts && opts.timeout) || 6000;
      var ctl = (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(timeout) : undefined;
      return fetch(url, { signal: ctl }).then(function (r) {
        if (!r.ok) throw new Error('http ' + r.status);
        return r.json();
      });
    },
    log: function () { /* 静默 */ },
  });
  var TQ = window.TopupQuote;

  var state = { mem: null, main: 'CNY', from: 'USD', to: 'CNY', busy: false };

  function $(id) { return document.getElementById(id); }
  function flag(code) {
    try { return (window.SL_FLAGS && window.SL_FLAGS.svg) ? window.SL_FLAGS.svg(code) : ''; } catch (e) { return ''; }
  }
  function hasFlag(code) {
    try { return !!(window.SL_FLAGS && window.SL_FLAGS.has && window.SL_FLAGS.has(code)); } catch (e) { return false; }
  }

  function fmt(n, code, opt) {
    if (n === null || n === undefined || !isFinite(n)) return '—';
    var dec = ZERO_DEC[code];
    if (dec === undefined) {
      var a = Math.abs(n);
      dec = a >= 1000 ? 2 : a >= 1 ? 4 : 6;
    }
    if (opt && typeof opt.dec === 'number') dec = opt.dec;
    try {
      return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: dec, minimumFractionDigits: 0 }).format(n);
    } catch (e) { return String(n); }
  }
  function pct(n) {
    if (n === null || n === undefined || !isFinite(n)) return '—';
    var v = (n * 100);
    return (v > 0 ? '+' : '') + v.toFixed(2) + '%';
  }
  function dateText(ms) {
    if (!ms) return '接口未提供日期';
    var d = new Date(ms);
    return isNaN(d.getTime()) ? '—' : d.toISOString().slice(0, 10);
  }
  function dateTimeText(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    if (isNaN(d.getTime())) return '';
    var p = function (x) { return (x < 10 ? '0' : '') + x; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  // ---------- 下拉选项 ----------
  function fillSelect(sel, codes, selected) {
    if (!sel) return;
    sel.innerHTML = '';
    codes.forEach(function (c) {
      var m = CURS[c] || { n: c, s: '' };
      var o = document.createElement('option');
      o.value = c;
      o.textContent = c + ' · ' + m.n;
      if (c === selected) o.selected = true;
      sel.appendChild(o);
    });
  }
  function initSelects() {
    var codes = Object.keys(CURS);
    fillSelect($('fxMainCcy'), codes, state.main);
    fillSelect($('fxFrom'), codes, state.from);
    fillSelect($('fxTo'), codes, state.to);
    fillSelect($('fxQCcy'), codes, 'USD');

    var chips = $('fxChips');
    [1, 10, 100, 1000].forEach(function (a) {
      var b = document.createElement('button');
      b.className = 'fx-chip'; b.type = 'button'; b.textContent = fmt(a, 'USD') + ' ' + state.from;
      b.addEventListener('click', function () { $('fxAmount').value = String(a); renderConvert(); });
      chips.appendChild(b);
    });
  }
  function refreshChipLabels() {
    var chips = $('fxChips').querySelectorAll('.fx-chip');
    [1, 10, 100, 1000].forEach(function (a, i) {
      if (chips[i]) chips[i].textContent = fmt(a, 'USD') + ' ' + state.from;
    });
  }

  // ---------- 渲染：状态 ----------
  function renderStatus() {
    var mem = state.mem;
    var dot = $('fxDot');
    if (!mem) { dot.className = 'dot'; return; }
    var hasSpot = !!(mem.spot && mem.spot.rates);
    var hasSteam = !!(mem.steam && mem.steam.rates);
    dot.className = 'dot ' + (hasSpot || hasSteam ? 'live' : 'err');
    $('fxStatusText').textContent = hasSpot || hasSteam ? '汇率已就绪' : '汇率不可用（显示旧快照）';
    $('fxSpotSrc').textContent = hasSpot
      ? (mem.spot.label || mem.spot.source) + ' · ' + dateText(mem.spot.rateDate)
      : '—';
    $('fxSteamSrc').textContent = hasSteam
      ? (mem.steam.label || mem.steam.source) + ' · ' + dateText(mem.steam.rateDate)
      : '—';
    var warns = (mem.warnings || []).filter(function (w) { return w.reason === 'stale' || w.reason === 'rescue'; });
    $('fxWarn').textContent = warns.length
      ? '· 注意：' + warns.map(function (w) { return w.source + '(' + w.reason + ')'; }).join('、')
      : '';
  }

  // ---------- 渲染：换算器 ----------
  function spotRates() { return state.mem && state.mem.spot && state.mem.spot.rates; }
  function steamRates() { return state.mem && state.mem.steam && state.mem.steam.rates; }

  function renderConvert() {
    var amt = Number($('fxAmount').value);
    var rates = spotRates();
    var from = state.from, to = state.to;
    $('fxResultCap').textContent = fmt(amt, from) + ' ' + from + ' → ' + to + ' · ' + (CURS[from] ? CURS[from].n : '') + ' 兑 ' + (CURS[to] ? CURS[to].n : '');
    if (!isFinite(amt) || amt < 0) {
      $('fxResultVal').textContent = '—'; $('fxResultRev').textContent = '请输入有效金额'; return;
    }
    if (!rates) {
      $('fxResultVal').textContent = '—'; $('fxResultRev').textContent = '尚无可用汇率，请点「刷新汇率」'; return;
    }
    var v = fx.convert(amt, from, to, rates);
    if (v === null) {
      $('fxResultVal').textContent = '—';
      $('fxResultRev').textContent = '该币种暂无汇率（缺项不等于 0）';
      return;
    }
    var m = CURS[to] || { s: '' };
    $('fxResultVal').innerHTML = flag(to) + '<span>' + (m.s ? m.s + ' ' : '') + fmt(v, to) + '</span>';
    var back = fx.convert(1, to, from, rates);
    $('fxResultRev').textContent = '1 ' + from + ' = ' + fmt(fx.convert(1, from, to, rates), to) + ' ' + to +
      (back !== null ? ' · 1 ' + to + ' = ' + fmt(back, from) + ' ' + from : '');
  }

  // ---------- 渲染：报价评估 ----------
  function renderQuote() {
    var ccy = $('fxQCcy').value;
    var face = Number($('fxQFace').value);
    var pay = Number($('fxQPay').value);
    var arriveRaw = $('fxQArrive').value.trim();
    var arrive = arriveRaw === '' ? null : Number(arriveRaw);

    var quote = TQ.normalize({ kind: 'per', ccy: ccy, face: face, pay: pay, arriveExp: arrive });
    var bandEl = $('fxQBand'), hintEl = $('fxQBandHint'), metrics = $('fxQMetrics');

    if (!quote) {
      bandEl.className = 'fx-band tq-band-unknown'; bandEl.textContent = '输入无效';
      hintEl.textContent = '请填写有效的面值与报价';
      metrics.innerHTML = ''; return;
    }
    var rates = { spot: spotRates(), steam: steamRates() };
    var res = TQ.evaluate(quote, rates);
    if (!res) {
      bandEl.className = 'fx-band tq-band-unknown'; bandEl.textContent = '缺汇率';
      hintEl.textContent = '等待汇率数据'; metrics.innerHTML = ''; return;
    }

    bandEl.className = 'fx-band ' + res.band.cls;
    bandEl.innerHTML = flag(ccy) + '<span>' + res.band.text + '</span>';
    hintEl.textContent = res.band.hint + (res.band.basis === 'steam' ? '（基准：Steam 参考价）' :
      res.band.basis === 'spot' ? '（基准：即期牌价）' : '');

    function cls(n) { return n > 0 ? 'pos' : (n < 0 ? 'neg' : ''); }
    var rows = [];
    rows.push(['隐含汇率（CNY / 单位）', fmt(res.rImpl, 'CNY', { dec: 4 }), '']);
    rows.push(['Steam 参考汇率', fmt(res.steam && res.steam.rate, 'CNY', { dec: 4 }), '']);
    rows.push(['即期牌价', fmt(res.spot && res.spot.rate, 'CNY', { dec: 4 }), '']);

    var sr = res.steam && res.steam.ratio;
    rows.push(['相对 Steam 偏离', pct(sr !== null && sr !== undefined ? sr - 1 : null), cls(sr !== null && sr !== undefined ? sr - 1 : 0)]);
    var pr = res.spot && res.spot.ratio;
    rows.push(['相对即期偏离', pct(pr !== null && pr !== undefined ? pr - 1 : null), cls(pr !== null && pr !== undefined ? pr - 1 : 0)]);

    if (res.steam) rows.push(['按 Steam 应付（公平价）', '¥ ' + fmt(res.steam.fair, 'CNY'), '']);
    if (res.steam) rows.push(['价差（实付 − 公平价）', '¥ ' + fmt(res.steam.diff, 'CNY'), cls(res.steam.diff)]);

    if (res.arrival) {
      rows.push(['盈亏平衡到账率（Steam）', pct(res.arrival.breakEvenSteam), '']);
      rows.push(['到账风险评估', ({ low: '低', mid: '中', high: '高' })[res.arrival.risk] || '—', '']);
    }

    metrics.innerHTML = rows.map(function (r) {
      return '<div class="fx-metric"><span class="k">' + r[0] + '</span><span class="v ' + r[2] + '">' + r[1] + '</span></div>';
    }).join('');
  }

  // ---------- 渲染：全币种看板 ----------
  function renderBoard() {
    var rates = spotRates();
    var main = state.main;
    var mainName = CURS[main] ? CURS[main].n : main;
    $('fxBoardNote').textContent = '1 单位外币 = ? ' + main + '（' + mainName + '）· 即期中间价';
    if (!rates) { $('fxBoard').innerHTML = '<div class="fx-cu"><div class="rate">—</div></div>'; return; }
    var html = BOARD_CODES.filter(function (c) { return c !== main; }).map(function (c) {
      var v = fx.convert(1, c, main, rates);
      var m = CURS[c] || { n: c, s: '' };
      var tile = hasFlag(c) ? flag(c) : '<span class="sym">' + m.s + '</span>';
      return '<div class="fx-cu">' +
        '<div class="fl">' + tile + '</div>' +
        '<div class="nm">' + m.n + '<em>' + c + '</em></div>' +
        '<div class="rate">' + (v === null ? '—' : fmt(v, main)) + '</div>' +
        '</div>';
    }).join('');
    $('fxBoard').innerHTML = html || '<div class="fx-cu"><div class="rate">—</div></div>';
  }

  // ---------- 渲染：本站折算快照（/api/fx） ----------
  function renderSnap(data) {
    var list = $('fxSnapList');
    var note = $('fxSnapNote');
    var items = (data && data.items) || [];
    if (!items.length) {
      list.innerHTML = '<span class="fx-snap-empty">暂无折算快照（抓取尚未写入 fx 表）</span>';
      return;
    }
    list.innerHTML = items.map(function (it) {
      var name = CURS[it.ccy] ? CURS[it.ccy].n : it.ccy;
      return '<span class="fx-snap-chip" title="' + name + '">' + flag(it.ccy) +
        '<b>1 ' + it.ccy + '</b> = ¥' + fmt(it.cnyPerUnit, 'CNY', { dec: 4 }) + '</span>';
    }).join('');
    if (data.updatedAt) {
      note.textContent = '每次数据抓取时写入折算汇率（1 外币单位折合人民币）· 最近写入 ' + dateTimeText(data.updatedAt);
    }
  }
  function loadSnap() {
    (window.SLApiFetch ? window.SLApiFetch(BASE + '/api/fx', { headers: { Accept: 'application/json' } }) : fetch(BASE + '/api/fx', { headers: { Accept: 'application/json' } }))
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (d) { renderSnap(d); })
      .catch(function () { $('fxSnapList').innerHTML = '<span class="fx-snap-empty">折算快照读取失败（不影响上面的实时换算）</span>'; });
  }

  function renderAll() {
    renderStatus(); renderConvert(); renderQuote(); renderBoard();
  }

  // ---------- 加载 ----------
  function load(force) {
    if (state.busy) return;
    state.busy = true;
    var btn = $('fxRefresh'); btn.disabled = true;
    $('fxStatusText').textContent = force ? '正在强制刷新汇率…' : '正在获取汇率…';
    fx.load(force).then(function (mem) {
      state.mem = mem; state.busy = false; btn.disabled = false;
      renderAll();
    }).catch(function (e) {
      state.busy = false; btn.disabled = false;
      $('fxStatusText').textContent = '汇率获取失败：' + (e && e.message ? e.message : '未知错误');
      $('fxDot').className = 'dot err';
    });
  }

  // ---------- 事件 ----------
  function bind() {
    $('fxMainCcy').addEventListener('change', function () {
      state.main = this.value;
      try { localStorage.setItem(LS_MAIN, state.main); } catch (e) { /* ignore */ }
      // 目标币种跟随主货币
      state.to = state.main; $('fxTo').value = state.main;
      renderAll();
    });
    $('fxFrom').addEventListener('change', function () { state.from = this.value; refreshChipLabels(); renderConvert(); });
    $('fxTo').addEventListener('change', function () { state.to = this.value; renderConvert(); });
    $('fxAmount').addEventListener('input', renderConvert);
    $('fxSwap').addEventListener('click', function () {
      var f = state.from, t = state.to;
      state.from = t; state.to = f;
      $('fxFrom').value = state.from; $('fxTo').value = state.to;
      refreshChipLabels(); renderConvert();
    });
    ['fxQCcy', 'fxQFace', 'fxQPay', 'fxQArrive'].forEach(function (id) {
      $(id).addEventListener('input', renderQuote);
      $(id).addEventListener('change', renderQuote);
    });
    $('fxRefresh').addEventListener('click', function () { load(true); });
  }

  // ---------- 启动 ----------
  function init() {
    if (!window.FxCore || !window.TopupQuote) {
      var main = $('fxStatusText');
      if (main) main.textContent = '汇率引擎脚本未加载（fx-core.lib.js / topup-quote.lib.js）';
      return;
    }
    var savedMain = null;
    try { savedMain = localStorage.getItem(LS_MAIN); } catch (e) { /* ignore */ }
    if (savedMain && CURS[savedMain]) {
      state.main = savedMain; state.to = savedMain;
    }
    initSelects(); bind();
    $('fxFrom').value = state.from;
    $('fxTo').value = state.to;
    renderAll();
    load(false);
    loadSnap();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();