/*
 * fx-core.lib.js —— 双锚点汇率引擎（Steam 充值报价参考的取数地基）
 * ===========================================================================
 *  canonical 位置：shared/fx-core.lib.js（本仓库）
 *  消费方式：① Node/测试：require('./fx-core.lib.js')
 *           ② 油猴脚本：原样内联（见 steam-price-converter 的 inline 标记块）
 *
 * 为什么不是「一个接口一张表」：
 *   充值报价评估需要两个口径分开的锚点 ——
 *     steam：Steam 参考结算价（AugmentedSteam 交叉表，跟随 Steam 建议汇率）
 *     spot ：即期市场中间价（Frankfurter=ECB → jsDelivr currency-api → er-api）
 *   两个锚点各自独立取数、独立缓存、独立标注来源与日期；一个挂了不污染另一个。
 *
 * 血的教训（2026-11-05 实测）：
 *   open.er-api.com 免费档会返回 result:"success" + HTTP 200，但 time_last_update
 *   停在 2022-05-09。只看「有没有 rates 字段」就会把 4 年前的牌价当实时汇率。
 *   → 所有源必须做 payload 级新鲜度校验，陈旧即弃并记录 stale 来源。
 *
 * 表的形状（冻结语义，方向不许含糊）：
 *   USD 枢纽表 rates：rates[CODE] = 「1 USD 能换多少 CODE」，rates.USD === 1。
 *   CODE→CNY 的单价 = rates.CNY / rates.CODE（convert 内部走 USD 枢纽）。
 *
 * 缓存键：
 *   fxcore_spot_v1 / fxcore_steam_v1  带 1h TTL 的锚点缓存
 *   fxcore_snap_v1                    无 TTL 快照 {spot,steam,ts}，接口全挂时兜底
 *   只读救援键（不写）：swe_fx_cache / swe_fx_snap_v1 / spc_fx_snap_v1 / spc_fx_v1
 *   —— 与愿望单侧边栏、个人日历两个插件的既有 FX 链互救，快照时间如实保留。
 *
 * 宽表模式（2026-11-06 新增，opt-in，默认关）：
 *   create({ wideTable: true }) → spot 锚把多个源按优先级**逐币种合并**，
 *   而不是「取第一个成功的源」。原因：ECB(frankfurter) 只有 ~30 个币种，
 *   **RUB/TRY/UAH/VND/PHP/NOK/SEK/PLN 全都没有**（ECB 2022 年后不公布卢布），
 *   只取第一个成功的源 → 这些币种一个都拿不到。
 *   合并后 rateDate 取各源里最旧的那个（保守），source 标记 merged:<源列表>。
 *   默认关 → 其余三个插件（个人日历 / 价格换算 / 市场增强的老调用方）行为完全不变。
 * ===========================================================================
 */
(function () {
    'use strict';

    var BASE = 'USD';
    var TTL_MS = 60 * 60 * 1000;          // 锚点缓存 1 小时
    var REQ_TIMEOUT = 6000;               // 单请求超时
    var ANCHOR_BUDGET = 7000;             // 单锚点所有源合计预算
    var SPOT_MAX_AGE_MS = 5 * 24 * 3600 * 1000; // 即期牌价最多容忍 5 天（ECB 周末/长假不更新）
    var ERAPI_MAX_AGE_MS = 72 * 3600 * 1000;

    var K_SPOT = 'fxcore_spot_v1';
    var K_STEAM = 'fxcore_steam_v1';
    var K_SNAP = 'fxcore_snap_v1';
    // 他脚本的缓存/快照：只读，用于接口全挂时的最后一层救援
    var RESCUE_KEYS = ['swe_fx_cache', 'swe_fx_snap_v1', 'spc_fx_snap_v1', 'spc_fx_v1'];

    function isValidTable(rates) {
        return !!rates && typeof rates === 'object' && Number(rates[BASE]) > 0;
    }

    /**
     * 交叉表 {USD:{CNY:6.67}, INR:{CNY:0.070}, ...}（语义：1 单位 X = ? CNY）
     * 折成 USD 枢纽表。真实返回里没有查询币种自己，必须补 rates[quote]。
     * 缺 USD 基准 → null（不硬凑一张比例错的表）。
     */
    function ratesFromCross(data, quoteId) {
        if (!data || typeof data !== 'object') return null;
        var quote = quoteId || 'CNY';
        var baseRow = data[BASE];
        var usdToQuote = baseRow ? Number(baseRow[quote]) : 0;
        if (!usdToQuote || usdToQuote <= 0) return null;
        var out = {};
        Object.keys(data).forEach(function (id) {
            var row = data[id];
            var perQuote = row ? Number(row[quote]) : 0;
            if (!perQuote || perQuote <= 0) return;
            out[id] = usdToQuote / perQuote;
        });
        if (!out[quote]) out[quote] = usdToQuote;
        return Object.keys(out).length ? out : null;
    }

    /** 'YYYY-MM-DD'（UTC）→ ms；非法返回 0 */
    function dateOnlyToMs(s) {
        if (typeof s !== 'string') return 0;
        var m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!m) return 0;
        return Date.UTC(+m[1], +m[2] - 1, +m[3]);
    }

    function ageOk(dateMs, maxAgeMs, now) {
        return dateMs > 0 && (now - dateMs) <= maxAgeMs && dateMs <= now + 24 * 3600 * 1000;
    }

    /** 小写键表 → 大写键表（currency-api 的 usd 对象键是小写） */
    function lowerTableToUpper(lower) {
        var out = {};
        Object.keys(lower).forEach(function (k) {
            var v = Number(lower[k]);
            if (Number.isFinite(v) && v > 0) out[k.toUpperCase()] = v;
        });
        out[BASE] = 1;
        return out;
    }

    // ---- 源定义：parse(data, ctx) 返回 {rates, dateMs} | {stale:true, dateMs} | null ----
    var STEAM_SOURCES = [
        {
            id: 'augmented',
            label: 'api.augmentedsteam.com',
            url: 'https://api.augmentedsteam.com/rates/v1?to=CNY',
            parse: function (data) {
                var rates = ratesFromCross(data, 'CNY');
                if (!rates) return null;
                // AS 交叉表不带日期，dateMs 留空（UI 上显示「接口未提供日期」）
                return { rates: rates, dateMs: 0 };
            },
        },
    ];

    var SPOT_SOURCES = [
        {
            id: 'frankfurter',
            label: 'frankfurter.dev (ECB)',
            // 2026-11-06 实测：api.frankfurter.app 已 301 迁移到 api.frankfurter.dev/v1/latest
            // （路径也多了一层 /v1）。直接用新域名，不再靠重定向活着。
            url: 'https://api.frankfurter.dev/v1/latest?from=USD',
            parse: function (data, ctx) {
                var r = data && data.rates;
                if (!r) return null;
                var rates = Object.assign({}, r);
                rates[BASE] = 1;
                if (!isValidTable(rates)) return null;
                var d = dateOnlyToMs(data.date);
                if (!ageOk(d, SPOT_MAX_AGE_MS, ctx.now)) {
                    return d > 0 ? { stale: true, dateMs: d } : null;
                }
                return { rates: rates, dateMs: d };
            },
        },
        {
            id: 'frankfurter-legacy',
            label: 'frankfurter.app (ECB, 旧域名)',
            url: 'https://api.frankfurter.app/latest?from=USD',
            parse: function (data, ctx) {
                var r = data && data.rates;
                if (!r) return null;
                var rates = Object.assign({}, r);
                rates[BASE] = 1;
                if (!isValidTable(rates)) return null;
                var d = dateOnlyToMs(data.date);
                if (!ageOk(d, SPOT_MAX_AGE_MS, ctx.now)) {
                    return d > 0 ? { stale: true, dateMs: d } : null;
                }
                return { rates: rates, dateMs: d };
            },
        },
        {
            id: 'jsdelivr',
            label: 'cdn.jsdelivr.net currency-api',
            url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json',
            parse: function (data, ctx) {
                var u = data && data.usd;
                if (!u) return null;
                var d = dateOnlyToMs(data.date);
                if (!ageOk(d, SPOT_MAX_AGE_MS, ctx.now)) {
                    return d > 0 ? { stale: true, dateMs: d } : null;
                }
                var rates = lowerTableToUpper(u);
                return isValidTable(rates) ? { rates: rates, dateMs: d } : null;
            },
        },
        {
            id: 'erapi',
            label: 'open.er-api.com',
            url: 'https://open.er-api.com/v6/latest/USD',
            parse: function (data, ctx) {
                var rates = data && data.rates;
                if (!rates) return null;
                var d = Number(data.time_last_update_unix) * 1000;
                // 免费档实测会返回 2022 年的陈旧数据却自称 success —— 这里是专门的闸门
                if (!ageOk(d, ERAPI_MAX_AGE_MS, ctx.now)) {
                    return d > 0 ? { stale: true, dateMs: d } : null;
                }
                return isValidTable(rates) ? { rates: rates, dateMs: d } : null;
            },
        },
    ];

    function defaultDeps() {
        return {
            now: function () { return Date.now(); },
            gmGet: function (k, d) {
                try { return (typeof GM_getValue === 'function') ? GM_getValue(k, d) : d; }
                catch (e) { return d; }
            },
            gmSet: function (k, v) {
                try { if (typeof GM_setValue === 'function') GM_setValue(k, v); } catch (e) { /* ignore */ }
            },
            fetchJson: function (url, opts) {
                return new Promise(function (resolve, reject) {
                    if (typeof GM_xmlhttpRequest !== 'function') { reject(new Error('no GM_xmlhttpRequest')); return; }
                    GM_xmlhttpRequest({
                        method: 'GET', url: url, timeout: (opts && opts.timeout) || REQ_TIMEOUT,
                        onload: function (res) {
                            if (res.status >= 200 && res.status < 300) {
                                try { resolve(JSON.parse(res.responseText)); }
                                catch (e) { reject(new Error('bad json: ' + url)); }
                            } else reject(new Error('http ' + res.status));
                        },
                        onerror: function () { reject(new Error('network error: ' + url)); },
                        ontimeout: function () { reject(new Error('timeout: ' + url)); },
                    });
                });
            },
            log: function () {},
            // 宽表模式（默认关）：spot 锚把多个源按优先级逐币种合并，
            // 用来补上 ECB 不公布的币种（RUB/TRY/UAH/VND/PHP/NOK/SEK/PLN…）。
            // 开了它一次刷新会打多个源，且 rateDate 取各源里最旧的那个。
            wideTable: false,
        };
    }

    // ---- 无状态纯函数（实例与顶层 API 共用，方向语义冻结，见文件头） ----

    /** amount 单位 fromCur → toCur，USD 枢纽：from→USD→to；缺项返回 null */
    function convert(amount, fromCur, toCur, rates) {
        var v = Number(amount);
        if (!Number.isFinite(v)) return null;
        if (!fromCur || !toCur || fromCur === toCur) return v;
        if (!isValidTable(rates)) return null;
        var fr = Number(rates[fromCur]);
        var tr = Number(rates[toCur]);
        if (!(fr > 0) || !(tr > 0)) return null;
        return (v / fr) * tr;
    }

    /**
     * 手动汇率覆盖（购汇成本锚点用），不修改原表。
     * per='usd'：value = 「1 USD = value 个 currency」
     * per='cur'：value = 「1 currency = value USD」
     * 非法值 → {ok:false}，调用方必须回退，绝不拿错的数去算报价。
     */
    function applyManualRate(rates, manual) {
        if (!isValidTable(rates)) return { ok: false, reason: 'noTable' };
        if (!manual) return { ok: false, reason: 'noManual' };
        var currency = manual.currency;
        var value = Number(manual.value);
        if (!currency || !Number.isFinite(value) || value <= 0) return { ok: false, reason: 'badValue' };
        var next = Object.assign({}, rates);
        next[currency] = manual.per === 'cur' ? 1 / value : value;
        return { ok: true, rates: next };
    }

    /** 1 单位 code 合多少 CNY（方向冻结：CNY per unit）；CNY/RMB→1；缺项 null */
    function cnyPerUnit(code, rates) {
        if (!code) return null;
        code = String(code).toUpperCase();
        if (code === 'CNY' || code === 'RMB') return 1;
        if (!isValidTable(rates)) return null;
        var cny = Number(rates.CNY);
        var v = Number(rates[code]);
        if (!(cny > 0) || !(v > 0)) return null;
        return cny / v;
    }

    function create(injected) {
        var deps = Object.assign(defaultDeps(), injected || {});
        var wideTable = !!deps.wideTable;
        // mem：{ spot:entry|null, steam:entry|null, ts, warnings:[] }
        // entry = { rates, source, label, rateDate, ts, stale? }
        var mem = { spot: null, steam: null, ts: 0, warnings: [] };
        var inflight = null;   // 单飞的 in-flight Promise

        function readCache(key) {
            try {
                var c = deps.gmGet(key, null);
                if (c && isValidTable(c.rates) && c.ts && (deps.now() - c.ts) < TTL_MS) return c;
            } catch (e) { /* ignore */ }
            return null;
        }

        function writeCache(key, entry) {
            try { deps.gmSet(key, { rates: entry.rates, ts: entry.ts, source: entry.source, rateDate: entry.rateDate || 0 }); }
            catch (e) { /* ignore */ }
        }

        function readSnapshotBuckets() {
            var out = { spot: null, steam: null };
            try {
                var snap = deps.gmGet(K_SNAP, null);
                if (snap) {
                    if (snap.spot && isValidTable(snap.spot.rates)) out.spot = snap.spot;
                    if (snap.steam && isValidTable(snap.steam.rates)) out.steam = snap.steam;
                }
            } catch (e) { /* ignore */ }
            return out;
        }

        function writeSnapshot(spotEntry, steamEntry) {
            var cur = { spot: null, steam: null, ts: deps.now() };
            try {
                var old = deps.gmGet(K_SNAP, null);
                if (old) cur = old;
            } catch (e) { /* ignore */ }
            if (spotEntry) cur.spot = spotEntry;
            if (steamEntry) cur.steam = steamEntry;
            cur.ts = deps.now();
            try { deps.gmSet(K_SNAP, cur); } catch (e) { /* ignore */ }
        }

        /** 救援：他脚本的通用 USD 表快照（来源无法区分锚点，标记 snapshot） */
        function genericRescue(anchorId) {
            for (var i = 0; i < RESCUE_KEYS.length; i++) {
                try {
                    var c = deps.gmGet(RESCUE_KEYS[i], null);
                    if (c && isValidTable(c.rates)) {
                        return {
                            rates: c.rates, source: 'snapshot:' + RESCUE_KEYS[i],
                            label: RESCUE_KEYS[i], rateDate: c.rateDate || 0, ts: c.ts || deps.now(),
                            rescued: true, anchor: anchorId,
                        };
                    }
                } catch (e) { /* next */ }
            }
            return null;
        }

        function fetchAnchor(anchorId, sources) {
            var warnings = [];
            var deadline = deps.now() + ANCHOR_BUDGET;
            function next(i) {
                if (i >= sources.length) return Promise.resolve(null);
                var src = sources[i];
                var left = deadline - deps.now();
                if (left <= 0) return Promise.resolve(null);
                return deps.fetchJson(src.url, { timeout: Math.min(REQ_TIMEOUT, left) })
                    .then(function (data) {
                        var parsed;
                        try { parsed = src.parse(data, { now: deps.now() }); }
                        catch (e) { parsed = null; }
                        if (parsed && parsed.stale) {
                            warnings.push({ anchor: anchorId, source: src.id, reason: 'stale', dateMs: parsed.dateMs });
                            return next(i + 1);
                        }
                        if (parsed && parsed.rates) {
                            return {
                                rates: parsed.rates, source: src.id, label: src.label,
                                rateDate: parsed.dateMs || 0, ts: deps.now(),
                            };
                        }
                        return next(i + 1);
                    })
                    .catch(function () { return next(i + 1); });
            }
            return next(0).then(function (entry) {
                return { entry: entry, warnings: warnings };
            });
        }

        /**
         * 宽表模式（opt-in，默认关）：不取「第一个成功的源」，而是把**所有**源按优先级
         * 逐币种合并 —— 先到的源优先，后来���源只补前面缺的币种。
         *
         * 为什么需要：ECB(frankfurter) 只有 ~30 个币种，**RUB/TRY/UAH/VND/PHP/NOK/SEK/PLN
         * 全都没有**（ECB 2022 年后不公布卢布）；而 currency-api 有 339 个、er-api 有 166 个。
         * 只取第一个成功的源 → 这些币种全部拿不到汇率。
         *
         * 语义变化（只影响开了 wideTable 的调用方）：
         *   · 一次刷新会打多个源（受 ANCHOR_BUDGET 约束，打不完就只用已到的那些）
         *   · rateDate 取各源里**最旧**的那个（保守：合并表里最不鲜的那个币种决定新鲜度）
         *   · source 标记为 merged:<源1>+<源2>，UI 上要如实显示是宽表
         */
        function fetchAnchorMerged(anchorId, sources) {
            var warnings = [];
            var deadline = deps.now() + ANCHOR_BUDGET;
            var merged = null;
            var primary = null;
            var usedSources = [];
            var oldestDate = 0;
            var seenDate = false;

            function step(i) {
                if (i >= sources.length) return Promise.resolve(null);
                var src = sources[i];
                var left = deadline - deps.now();
                if (left <= 0) return Promise.resolve(null);
                return deps.fetchJson(src.url, { timeout: Math.min(REQ_TIMEOUT, left) })
                    .then(function (data) {
                        var parsed;
                        try { parsed = src.parse(data, { now: deps.now() }); }
                        catch (e) { parsed = null; }
                        if (parsed && parsed.stale) {
                            warnings.push({ anchor: anchorId, source: src.id, reason: 'stale', dateMs: parsed.dateMs });
                            return step(i + 1);
                        }
                        if (parsed && parsed.rates) {
                            if (!merged) { merged = {}; primary = src; }
                            var codes = Object.keys(parsed.rates);
                            for (var k = 0; k < codes.length; k++) {
                                if (merged[codes[k]] === undefined) merged[codes[k]] = parsed.rates[codes[k]];
                            }
                            usedSources.push(src.id);
                            var d = parsed.dateMs || 0;
                            if (!seenDate || d < oldestDate) { oldestDate = d; seenDate = true; }
                        }
                        return step(i + 1);
                    })
                    .catch(function () { return step(i + 1); });
            }

            return step(0).then(function () {
                if (!merged || !Object.keys(merged).length) return { entry: null, warnings: warnings };
                return {
                    entry: {
                        rates: merged,
                        source: 'merged:' + usedSources.join('+'),
                        label: (primary ? primary.label : 'merged') + ' + 宽表',
                        rateDate: oldestDate,
                        ts: deps.now(),
                        merged: true,
                        mergedSources: usedSources.slice(),
                    },
                    warnings: warnings,
                };
            });
        }

        /**
         * 取双锚点汇率。force=true 无视 TTL 强刷（F3）。
         * 返回 { spot, steam, ts, warnings }；任一锚点可能为 null（unknown≠0，绝不伪造）。
         */
        function load(force) {
            var now = deps.now();
            if (!force && mem.ts && (now - mem.ts) < TTL_MS && (mem.spot || mem.steam)) {
                return Promise.resolve(mem);
            }
            // 单飞：并发调用共享同一次刷新（多个页面同时要汇率时不会打出一串重复请求）
            if (!inflight) {
                inflight = doLoad(force).then(function (r) { inflight = null; return r; },
                    function (e) { inflight = null; throw e; });
            }
            return inflight;
        }

        function doLoad(force) {
            var now = deps.now();
            var warnings = [];
            var startSpot = null;
            var startSteam = null;
            if (!force) {
                var cs = readCache(K_SPOT);
                var ce = readCache(K_STEAM);
                if (cs) startSpot = cacheToEntry(cs, K_SPOT);
                if (ce) startSteam = cacheToEntry(ce, K_STEAM);
            }
            if (!force && startSpot && startSteam) {
                mem = { spot: startSpot, steam: startSteam, ts: now, warnings: [] };
                return Promise.resolve(mem);
            }

            return Promise.all([
                startSpot ? Promise.resolve({ entry: startSpot, warnings: [] })
                    : (wideTable ? fetchAnchorMerged('spot', SPOT_SOURCES) : fetchAnchor('spot', SPOT_SOURCES)),
                startSteam ? Promise.resolve({ entry: startSteam, warnings: [] }) : fetchAnchor('steam', STEAM_SOURCES),
            ]).then(function (results) {
                var spot = results[0].entry;
                var steam = results[1].entry;
                warnings = warnings.concat(results[0].warnings, results[1].warnings);

                // 网络成功 → 写锚点缓存 + 合并写快照
                if (spot) writeCache(K_SPOT, spot);
                if (steam) writeCache(K_STEAM, steam);
                if (spot || steam) writeSnapshot(spot, steam);

                // 网络全挂的锚点：先找自己的无 TTL 快照，再找他脚本快照救援
                var buckets = readSnapshotBuckets();
                if (!spot) spot = buckets.spot || genericRescue('spot');
                if (!steam) steam = buckets.steam || genericRescue('steam');

                if (spot && spot.rescued) warnings.push({ anchor: 'spot', source: spot.source, reason: 'rescue' });
                if (steam && steam.rescued) warnings.push({ anchor: 'steam', source: steam.source, reason: 'rescue' });
                if (!spot) warnings.push({ anchor: 'spot', reason: 'unavailable' });
                if (!steam) warnings.push({ anchor: 'steam', reason: 'unavailable' });

                mem = { spot: spot, steam: steam, ts: now, warnings: warnings };
                return mem;
            });
        }

        function cacheToEntry(c, key) {
            return {
                rates: c.rates, source: c.source || 'cache', label: c.source || key,
                rateDate: c.rateDate || 0, ts: c.ts, cached: true,
            };
        }

        return {
            BASE: BASE,
            load: load,
            convert: convert,
            applyManualRate: applyManualRate,
            cnyPerUnit: cnyPerUnit,
            ratesFromCross: ratesFromCross,
            isValidTable: isValidTable,
            wideTable: wideTable,
            getMem: function () { return mem; },
            /** 同步取汇率（只读内存里的 spot 锚，不发请求）；取不到返回 null（unknown≠0） */
            getRate: function (fromCur, toCur) {
                var m = mem.spot;
                if (!m || !m.rates) return null;
                var v = convert(1, fromCur, toCur, m.rates);
                return (v === null || !Number.isFinite(v)) ? null : v;
            },
            // 暴露给测试
            _internals: { dateOnlyToMs: dateOnlyToMs, ageOk: ageOk, lowerTableToUpper: lowerTableToUpper, TTL_MS: TTL_MS },
        };
    }

    var api = {
        BASE: BASE,
        create: create,
        ratesFromCross: ratesFromCross,
        isValidTable: isValidTable,
        convert: convert,
        applyManualRate: applyManualRate,
        cnyPerUnit: cnyPerUnit,
    };

    // UMD-lite：Node 测试走 require；油猴内联时挂 window 并由 var 声明直接可见
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.FxCore = api;
    if (typeof self !== 'undefined' && !self.FxCore) self.FxCore = api;
})();
