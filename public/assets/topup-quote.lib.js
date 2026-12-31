/*
 * topup-quote.lib.js —— Steam 充值报价归一化 / 公平性分层 / 风险计算 / 群报价文本解析
 * ===========================================================================
 *  canonical 位置：shared/topup-quote.lib.js（本仓库）
 *  纯函数、零依赖（不 require fx-core，汇率方向语义在本库内自洽：
 *  USD 枢纽表 rates[CODE]=「1 USD = ? CODE」，1 单位外币的 CNY 单价 = rates.CNY/rates.CODE）。
 *
 * 报价口径（行规）：「每 100 美金钱包余额收多少人民币」，不是实时汇率。
 *   r_impl      = payCny / face           —— 隐含的 CNY/单位钱包币
 *   ratio_anchor = r_impl / anchorRate    —— 相对某锚点的比例（1=公平，<1=让利，>1=溢价）
 *   到账率风险（受限区）：
 *     eff(%)  = payCny / (face × p)       —— 按到账率 p 调整后的实际成本（CNY/单位）
 *     p*      = payCny / (face × anchorRate) —— 盈亏平衡到账率（实际到账低于它就比牌价贵）
 *
 * 风险色带（2026-11-05 校准，可在 evaluate 覆盖）：
 *   ratio ≥ 0.93  绿  正常让利（批量/代理 5~7% 折让可解释）
 *   0.85–0.93     黄  挂刀/折扣带（89 折挂刀=0.89 落在带内；Steam 市场手续费后成本线 ~0.85）
 *   < 0.85        红  异常低价（低于挂刀成本线，只可能是低价区套利或黑卡，红信封号来源）
 *   ≥ 1.00        灰  溢价
 *   无汇率数据    灰蓝 unknown —— unknown≠0，缺锚点绝不硬算色带
 * ===========================================================================
 */
(function () {
    'use strict';

    var DEFAULT_BANDS = { green: 0.93, yellow: 0.85 };

    var BAND_INFO = {
        gray: { id: 'gray', text: '溢价', cls: 'tq-band-gray', hint: '报价不低于参考汇率，没有价格优势' },
        green: { id: 'green', text: '正常让利', cls: 'tq-band-green', hint: '5~7% 内的折让，批量/代理渠道可解释' },
        yellow: { id: 'yellow', text: '挂刀/折扣带', cls: 'tq-band-yellow', hint: '与市场余额(挂刀)成本线接近，注意渠道资质' },
        red: { id: 'red', text: '异常低价·警惕黑卡', cls: 'tq-band-red', hint: '低于挂刀成本线，可能是黑卡扣款/钱包清零/红信封号' },
        unknown: { id: 'unknown', text: '缺汇率', cls: 'tq-band-unknown', hint: '缺少该币种的汇率锚点，无法评估' },
    };

    function num(v) {
        var n = Number(v);
        return Number.isFinite(n) ? n : NaN;
    }

    /** 归一化报价；非法返回 null（调用方不许拿 null 继续算） */
    function normalize(input) {
        if (!input || typeof input !== 'object') return null;
        var pay = num(input.pay);
        if (!(pay > 0)) return null;

        if (input.kind === 'factor') {
            var f = num(input.factor);
            if (!(f > 0) || f > 1) return null;
            return { kind: 'factor', ccy: 'CNY', face: 1, payCny: f,
                arriveExp: in01(input.arriveExp), arriveLo: in01(input.arriveLo), arriveHi: in01(input.arriveHi),
                label: input.label || '', raw: input.raw || '', confidence: input.confidence || 'hi' };
        }
        if (input.kind === 'same') {
            var faceS = num(input.face);
            if (!(faceS > 0)) return null;
            return { kind: 'same', ccy: 'CNY', face: faceS, payCny: pay,
                arriveExp: in01(input.arriveExp), arriveLo: in01(input.arriveLo), arriveHi: in01(input.arriveHi),
                label: input.label || '', raw: input.raw || '', confidence: input.confidence || 'hi' };
        }
        // 默认 per：每 face 单位外币收 pay 人民币
        var faceP = num(input.face);
        if (!(faceP > 0)) faceP = 100;
        var ccy = String(input.ccy || 'USD').toUpperCase();
        return { kind: 'per', ccy: ccy, face: faceP, payCny: pay,
            arriveExp: in01(input.arriveExp), arriveLo: in01(input.arriveLo), arriveHi: in01(input.arriveHi),
            label: input.label || '', raw: input.raw || '', confidence: input.confidence || 'hi',
            altCcy: input.altCcy ? String(input.altCcy).toUpperCase() : null };
    }

    function in01(v) {
        if (v === undefined || v === null || v === '') return null;
        var n = Number(v);
        if (!Number.isFinite(n)) return null;
        if (n > 1) n = n / 100; // 容忍百分数输入 85 → 0.85
        return (n > 0 && n <= 1) ? n : null;
    }

    /** USD 枢纽表 → 1 单位 code 的 CNY 单价（方向冻结，缺项 null） */
    function cnyPerUnit(code, rates) {
        if (!rates || typeof rates !== 'object') return null;
        code = String(code || '').toUpperCase();
        if (code === 'CNY' || code === 'RMB') return 1;
        var base = Number(rates.USD);
        if (!(base > 0)) return null;
        var cny = Number(rates.CNY);
        var v = Number(rates[code]);
        if (!(cny > 0) || !(v > 0)) return null;
        return cny / v;
    }

    function rateSet(anchor) {
        if (!anchor) return null;
        return anchor.rates || anchor;
    }

    function compareAnchor(q, rate) {
        if (!(rate > 0)) return null;
        var ratio = q.rImpl / rate;
        return {
            rate: rate,
            ratio: ratio,
            fair: q.face * rate,          // 按锚点本该付的人民币
            diff: q.payCny - q.face * rate,
            diffPct: ratio - 1,
        };
    }

    var EPS = 1e-9; // 边界浮点容差（666.92×0.85 这类构造值可能落在 0.8499999…）
    function bandOf(ratio, bands) {
        if (!(Number(ratio) > 0)) return { id: 'unknown', basis: null };
        var b = bands || DEFAULT_BANDS;
        if (ratio >= 1 - EPS) return { id: 'gray', basis: true };
        if (ratio >= b.green - EPS) return { id: 'green', basis: true };
        if (ratio >= b.yellow - EPS) return { id: 'yellow', basis: true };
        return { id: 'red', basis: true };
    }

    function arrivalEval(q, cmp) {
        var hasRange = q.arriveLo !== null && q.arriveHi !== null;
        var pExp = q.arriveExp !== null ? q.arriveExp : (hasRange ? (q.arriveLo + q.arriveHi) / 2 : null);
        if (pExp === null) return null;

        function effAt(p) { return q.payCny / (q.face * p); }
        function effCmp(rate) {
            if (!(rate > 0)) return null;
            return {
                exp: effAt(pExp) / rate,          // 期望到账时实际成本相对锚点
                lo: hasRange ? effAt(q.arriveHi) / rate : null,  // 到账最多→成本最低
                hi: hasRange ? effAt(q.arriveLo) / rate : null,  // 到账最少→成本最高
            };
        }
        var breakEven = function (rate) {
            return rate > 0 ? q.payCny / (q.face * rate) : null;
        };
        var beSteam = cmp.steam ? breakEven(cmp.steam.rate) : null;
        var beSpot = cmp.spot ? breakEven(cmp.spot.rate) : null;
        // 风险以更严格的平衡到账率为准（哪个锚点低，哪个先触发亏损）
        var beMax = [beSteam, beSpot].filter(function (x) { return x !== null; }).sort(function (a, b) { return b - a; })[0];
        var risk = 'low';
        if (beMax !== null) {
            if (beMax >= 0.95) risk = 'high';
            else if (beMax >= 0.85) risk = 'mid';
        }
        return {
            pExp: pExp,
            lo: hasRange ? q.arriveLo : null,
            hi: hasRange ? q.arriveHi : null,
            effRateExp: effAt(pExp),
            effRateLo: hasRange ? effAt(q.arriveHi) : null,
            effRateHi: hasRange ? effAt(q.arriveLo) : null,
            effSteam: effCmp(cmp.steam ? cmp.steam.rate : 0),
            effSpot: effCmp(cmp.spot ? cmp.spot.rate : 0),
            breakEvenSteam: beSteam,
            breakEvenSpot: beSpot,
            risk: risk,
        };
    }

    /**
     * 评估一条报价。
     * @param q  normalize() 的产物，或可直接 normalize 的输入
     * @param tables {spot:{rates}|rates, steam:{rates}|rates, cost:{rates}|rates}
     * @param opts {bands:{green,yellow}, costRate?}
     */
    function evaluate(q, tables, opts) {
        var quote = (q && q.payCny !== undefined && q.face !== undefined) ? q : normalize(q);
        if (!quote) return null;
        quote.rImpl = quote.payCny / quote.face;
        tables = tables || {};
        opts = opts || {};

        var spotRates = rateSet(tables.spot);
        var steamRates = rateSet(tables.steam);
        var costRates = rateSet(tables.cost);

        var spotRate = cnyPerUnit(quote.ccy, spotRates);
        var steamRate = cnyPerUnit(quote.ccy, steamRates);
        var costRate = cnyPerUnit(quote.ccy, costRates);

        var cmp = {
            spot: compareAnchor(quote, spotRate),
            steam: compareAnchor(quote, steamRate),
            cost: compareAnchor(quote, costRate),
        };

        // 色带以 Steam 参考为优先基准，缺失时退即期牌价；都没有 → unknown
        var basisRate = steamRate || spotRate;
        var band = bandOf(basisRate ? quote.rImpl / basisRate : 0, opts.bands);
        if (!basisRate) band = { id: 'unknown', basis: null };
        else band.basis = steamRate ? 'steam' : 'spot';

        var arrival = arrivalEval(quote, cmp);

        return {
            quote: quote,
            rImpl: quote.rImpl,
            spot: cmp.spot,
            steam: cmp.steam,
            cost: cmp.cost,
            band: {
                id: band.id, basis: band.basis,
                text: BAND_INFO[band.id].text, hint: BAND_INFO[band.id].hint, cls: BAND_INFO[band.id].cls,
            },
            arrival: arrival,
        };
    }

    /** 反算：充 amount 单位 ccy，按某 CNY/单位 汇率应付多少人民币 */
    function payable(amount, ccy, rates) {
        var a = num(amount);
        if (!(a > 0)) return null;
        var rate = cnyPerUnit(ccy, rates);
        if (rate === null) return null;
        return { amount: a, ccy: String(ccy).toUpperCase(), rate: rate, cny: a * rate };
    }

    // ==================== 群报价文本解析 ====================

    var TITLE_RE = /【([^】]+)】|\[([^\]]+)\]/;
    var SAME_RE = /(\d+(?:\.\d+)?)\s*R\s*[=＝]\s*(\d+(?:\.\d+)?)/i;
    var FACTOR_RE = /(\d+(?:\.\d+)?)\s*折/;
    var ARRIVE_RANGE_RE = /(\d+(?:\.\d+)?)\s*[~～\-—至]\s*(\d+(?:\.\d+)?)/;
    var ARRIVE_CTX_RE = /到|账|只能|未到/;
    var CTX_KW = /充|折|刀|美金|美元|欧元|乌克|印度|俄区|巴区|区\b|余额|R\s*[=＝]/;
    var BARE_LINE_RE = /^\s*(\d+(?:\.\d+)?)\s*$/;
    var UNIT_AFTER = /^\s*(?:美金|美刀|美元|欧元|欧|刀|R|以上)/;

    function titleOf(line) {
        var m = line.match(TITLE_RE);
        return m ? (m[1] || m[2]) : '';
    }

    /** 行尾候选报价数字：排除「300美金」「100刀」这类面值数字 */
    function trailingQuoteNumber(line) {
        var re = /\d+(?:\.\d+)?/g;
        var m;
        var candidates = [];
        while ((m = re.exec(line)) !== null) {
            var after = line.slice(m.index + m[0].length);
            if (UNIT_AFTER.test(after)) continue;
            candidates.push({ value: parseFloat(m[0]), index: m.index });
        }
        return candidates.length ? candidates[candidates.length - 1].value : null;
    }

    function inferCcy(line) {
        var euro = /欧元|€/.test(line);
        var usd = /美金|美刀|美元|纯美|\d\s*刀/.test(line);
        var mixed = /混充|多币?种/.test(line);
        var region = /乌克|印度|UAH|INR/.test(line);
        if (euro && mixed) return { ccy: 'USD', confidence: 'lo', altCcy: 'EUR' };
        if (euro && !usd) return { ccy: 'EUR', confidence: 'hi' };
        if (usd) return { ccy: 'USD', confidence: 'hi' };
        if (region) return { ccy: 'USD', confidence: 'lo', region: true };
        return { ccy: 'USD', confidence: 'lo' };
    }

    function parseArrival(line) {
        var m = line.match(ARRIVE_RANGE_RE);
        if (!m) return null;
        var lo = parseFloat(m[1]);
        var hi = parseFloat(m[2]);
        if (!(lo > 0 && hi > 0 && lo <= 100 && hi <= 100 && lo <= hi)) return null;
        // 区间前后 10 字内要有到账语境（防止把普通数字范围当成到账率）
        var before = line.slice(Math.max(0, m.index - 10), m.index);
        var after = line.slice(m.index + m[0].length, m.index + m[0].length + 10);
        if (!ARRIVE_CTX_RE.test(before) && !ARRIVE_CTX_RE.test(after)) return null;
        return { lo: lo / 100, hi: hi / 100, index: m.index, len: m[0].length };
    }

    /**
     * 解析群发报价文本 → quote 数组（normalize 输入形状，evaluate 可直接消费）。
     * 不认识的行不产出（unknown≠0）；低置信度行（混充/区域口径）打 confidence:'lo'。
     */
    function parseQuoteText(text) {
        if (!text || typeof text !== 'string') return [];
        var lines = text.split(/\r?\n/);
        var quotes = [];
        var ctx = null;   // {label, ccy, confidence, altCcy, age}

        function emit(q) {
            var lastIdx = quotes.length - 1;
            if (q.arriveLo === undefined) {
                q.arriveLo = null;
                q.arriveHi = null;
            }
            quotes.push(q);
            return quotes[quotes.length - 1];
        }

        for (var i = 0; i < lines.length; i++) {
            var raw = lines[i];
            var line = raw.trim();
            if (!line) continue;
            if (ctx) ctx.age++;

            var title = titleOf(line);
            if (title && (!ctx || ctx.title !== title)) {
                ctx = { title: title, label: title, age: 0 };
            }

            // 1) 国区同币「500R=472」
            var same = line.match(SAME_RE);
            if (same) {
                var qs = normalize({
                    kind: 'same', face: parseFloat(same[1]), pay: parseFloat(same[2]),
                    label: title || ctxLabel(ctx) || ('国区 ' + same[0]),
                    raw: line, confidence: 'hi',
                });
                if (qs) { emit(qs); ctx = ctx || { age: 0 }; continue; }
            }

            // 2) 折扣「89折」（89折/8.9折/0.89折 都归 0.89）
            var fac = line.match(FACTOR_RE);
            if (fac && !/R\s*[=＝]/.test(line)) {
                var n = parseFloat(fac[1]);
                var factor = n >= 10 ? n / 100 : (n >= 1 ? n / 10 : n);
                var qf = normalize({
                    kind: 'factor', pay: factor, factor: factor,
                    label: title || ctxLabel(ctx) || (factor * 10 + '折'),
                    raw: line, confidence: 'hi',
                });
                if (qf) { emit(qf); continue; }
            }

            // 3) 到账区间提示（70~100）：先把区间片段从行里剜掉，
            //    避免「下单100刀只能到70~100之间」里的数字被误当报价
            var arr = parseArrival(line);
            var stripped = arr
                ? line.slice(0, arr.index) + line.slice(arr.index + arr.len)
                : line;
            var looksChannel = /充|折|刀|美金|美元|欧元|乌克|印度|余额/.test(stripped);
            if (arr && trailingQuoteNumber(stripped) === null) {
                var last = quotes[quotes.length - 1];
                if (last) {
                    last.arriveLo = arr.lo;
                    last.arriveHi = arr.hi;
                    if (last.arriveExp === null || last.arriveExp === undefined) {
                        last.arriveExp = (arr.lo + arr.hi) / 2;
                    }
                }
                continue;
            }

            // 4) 行尾自带报价数字（610 / 600 / 590 与描述同行；区间数字已剜除）
            var n2 = trailingQuoteNumber(stripped);
            if (n2 !== null && looksChannel) {
                var inf = inferCcy(line);
                var qp = normalize({
                    kind: 'per', pay: n2, face: 100, ccy: inf.ccy,
                    label: title || ctxLabel(ctx) || line.slice(0, 12),
                    raw: line, confidence: inf.confidence,
                    altCcy: inf.altCcy || null,
                });
                if (qp) {
                    if (arr) { qp.arriveLo = arr.lo; qp.arriveHi = arr.hi; qp.arriveExp = (arr.lo + arr.hi) / 2; }
                    emit(qp);
                    if (ctx) ctx.age = 0;
                    continue;
                }
            }

            // 5) 独立数字行（「大额300美金以上起充」换行后的 590）
            var bare = line.match(BARE_LINE_RE);
            if (bare && ctx && ctx.age <= 2) {
                var inf2 = { ccy: ctx.ccy || 'USD', confidence: ctx.confidence || 'lo', altCcy: ctx.altCcy || null };
                var qb = normalize({
                    kind: 'per', pay: parseFloat(bare[1]), face: 100, ccy: inf2.ccy,
                    label: ctx.label || line, raw: line,
                    confidence: inf2.confidence, altCcy: inf2.altCcy,
                });
                if (qb) { emit(qb); ctx.age = 0; continue; }
            }

            // 6) 更新上下文（含关键词的描述行）
            if (looksChannel) {
                var inf3 = inferCcy(line);
                ctx = {
                    title: title || (ctx && ctx.title) || '',
                    label: title || (ctx && ctx.label) || line.slice(0, 12),
                    ccy: inf3.ccy, confidence: inf3.confidence, altCcy: inf3.altCcy || null,
                    age: 0,
                };
            }
        }
        return quotes;
    }

    function ctxLabel(ctx) {
        return ctx && ctx.label ? ctx.label : '';
    }

    var api = {
        DEFAULT_BANDS: DEFAULT_BANDS,
        BAND_INFO: BAND_INFO,
        normalize: normalize,
        evaluate: evaluate,
        parseQuoteText: parseQuoteText,
        payable: payable,
        cnyPerUnit: cnyPerUnit,
        bandOf: bandOf,
        _internals: { trailingQuoteNumber: trailingQuoteNumber, inferCcy: inferCcy, parseArrival: parseArrival },
    };

    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.TopupQuote = api;
    if (typeof self !== 'undefined' && !self.TopupQuote) self.TopupQuote = api;
})();
