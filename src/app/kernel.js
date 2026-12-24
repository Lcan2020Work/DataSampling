/* 应用内核：图表模型构建 → Canvas 渲染 → 交互与 UI 联动
 *
 * 目标：保持与单文件版本逐字等价的行为，同时把数据 / i18n / 状态 / 量表拆到独立模块。
 * 后续迁移 React / Angular 时，只需通过 boot.js 的 mount() 挂载，内核不感知宿主框架。
 */
import {
    SA2,
    MO2,
    TAU,
    KEYS,
    NES,
    MID,
    TYPES,
    TYLB,
    SRC,
    sb,
    kd,
    FREQ,
    bandOf,
    TRH_L,
    TRH_O
} from '../core/constants.js';
import {
    el,
    qs,
    clamp,
    fmt,
    sgn,
    esc,
    rgba,
    hsl,
    h2h,
    pv,
    ab,
    chShort,
    chBand,
    raf,
    caf,
    toast,
    clearToast
} from '../core/util.js';
import {t, tf, i18n} from '../i18n/index.js';
import {S, setState, fresh, load, save, dpr, fa, normStep, releaseMeas} from '../core/state.js';
import {P, fc, ramp, eb, tc, olsCol, resCol, FIX, PAL, bandCol, colHex, gaCol} from '../core/theme.js';
import {
    ROWS,
    DB,
    setDB,
    ORIG,
    buildDB,
    dbOk,
    ridx,
    rvAt,
    svAt,
    sv,
    sr,
    ov,
    OSNRCH,
    osvAt,
    CHLIST,
    POS,
    psk,
    chi,
    curCh,
    chLabel,
    portOf,
    osnrMeta,
    chansOf,
    chiOf,
    setCh,
    setBandCh
} from '../data/demo.js';
import {niceStep, niceUp, axisMetrics, plotUsedPh, makeScale} from '../charts/scale.js';

/* 跨模块共享的可变运行时标记 */
export let CH = {}, DL = 60, PLAY = 0, LOCK = 0, pin = false, hov = false, fsOn = false, fsId = null;
export let RS_LINE = '', HOVTY = null, HOK = null, HOL = null, HOVGA = null, HOVM = null;
export let BANDS = [], BANDS_O = [], BANDS_N = [], BSIG = '', BANDQ = 0, deckHome = null, deckNext = null;

/* 生命周期登记表：监听器 / 定时器 / Blob URL / rAF，dispose() 时统一释放 */
var GLIFE = [], TOUTS = [], BLURLS = [], SR_RAF = 0, DT = 0, DOT_T = 0, JT = 0, FS_T = 0, RZ_T = 0, HASH_T = 0,
    INIT_T = 0;

function gOn(t, ev, fn, opt) {
    t.addEventListener(ev, fn, opt);
    GLIFE.push(function () {
        t.removeEventListener(ev, fn, opt);
    });
}

function keepL(c, t, ev, fn, opt) {
    t.addEventListener(ev, fn, opt);
    c.life.push(function () {
        t.removeEventListener(ev, fn, opt);
    });
}

function setT(fn, ms) {
    var id = setTimeout(function () {
        var ix = TOUTS.indexOf(id);
        if (ix >= 0) TOUTS.splice(ix, 1);
        fn();
    }, ms);
    TOUTS.push(id);
    return id;
}

function clrT(id) {
    if (!id) return;
    clearTimeout(id);
    var ix = TOUTS.indexOf(id);
    if (ix >= 0) TOUTS.splice(ix, 1);
}

/* noTypeFilter：OSNR λ 图默认同时展示 C / L 全部信道（不按顶部类型开关过滤），其 C-Band / L-Band 图例高亮不受 S.types 限制 */
function activeLayer(noTypeFilter) {
    if (HOL) return 'ols-' + HOL;
    if (HOVGA) return 'ga-' + HOVGA;
    if (HOVTY && (noTypeFilter || S.types.indexOf(HOVTY) >= 0)) return HOVTY;
    if (HOK) return HOK === 'target' ? 'tg' : 'sm';
    if (S.hlO) return 'ols-' + S.hlO;
    if (S.hlG) return 'ga-' + S.hlG;
    if (S.hlT && (noTypeFilter || S.types.indexOf(S.hlT) >= 0)) return S.hlT;
    if (S.hlK) return S.hlK === 'target' ? 'tg' : 'sm';
    return null;
}

function srcKey(s) {
    return s.kind === 'target' ? 'tg' : (s.kind === 'sim' ? 'sm' : null);
}

/* 层级排序：波段顺序跟随顶部 PORT L/C 顺序切换（ordBands），Port 等其它数据点排最后；同波段内源层级 Target 优先于 Sim */
function srcRank(k) {
    return k === 'target' ? 0 : k === 'sim' ? 1 : 2;
}

function tyRank(t) {
    var k = (t === 'L' || t === 'C') ? ordBands().indexOf(t) : -1;
    return k >= 0 ? k : 2;
}

function matchData(s, K) {
    return !!K && (K === srcKey(s) || K === s.ty || (!!s.ga && K === 'ga-' + s.ga));
}

/* 系列是否属于类型/波段 t（仅按自身 ty 判定） */
function tyHit(s, t) {
    return !!t && s.ty === t;
}

/* 波段/来源层级排序适用图：LINK（Port·C/L + C/L-Band）与 OSNR（四线 / 全信道频率 / 全量 Channel λ × 网元） */
function ordKind(M) {
    return M.kind === 'linkAll' || M.kind === 'linkKey' || M.kind === 'osnr' || M.kind === 'osnrAll' || M.kind === 'osnrLam';
}

/* GA 叠层可见性：顶部开关默认控制；即使开关关闭，图例 hover/点击锁定也可单独显示对应折线 */
function gaVis(s) {
    return !s.ga || S.gaOn || HOVGA === s.ga || S.hlG === s.ga;
}

function serCount(M) {
    var n = 0, i;
    for (i = 0; i < M.ser.length; i++) {
        if (!M.ser[i].ga || gaVis(M.ser[i])) n++;
    }
    return n;
}

function matchOls(s, K) {
    return !!K && K === 'ols-' + srcKey(s);
}

function assocOls(s, K) {
    return !!K && (K === s.ty || K === srcKey(s));
}

function hlNow(noTypeFilter) {
    if (HOVTY && (noTypeFilter || S.types.indexOf(HOVTY) >= 0)) return HOVTY;
    return S.hlT && (noTypeFilter || S.types.indexOf(S.hlT) >= 0) ? S.hlT : null;
}

function hkNow() {
    if (HOK) return HOK;
    return (S.hlK === 'target' || S.hlK === 'sim') ? S.hlK : null;
}

var DEFS = [{id: 'link', sec: 'link', n: '01', kind: 'linkAll', h: 470, mh: 340, tk: 'sLink', sk: 'cLinkSub'}];
(function () {
    var i;
    for (i = 0; i < KEYS.length; i++) DEFS.push({
        id: 'kk' + KEYS[i],
        sec: 'keys',
        n: (i + 2 < 10 ? '0' : '') + (i + 2),
        kind: 'linkKey',
        key: KEYS[i],
        h: 320,
        mh: 300,
        sk: 'cKeySub',
        kl: KEYS[i]
    });
})();
DEFS.push({id: 'osnr', sec: 'osnr', n: '11', kind: 'osnr', h: 330, mh: 300, tk: 'cOsnr', sk: 'cOsnrSub'});
DEFS.push({id: 'osnrf', sec: 'osnr', n: '11b', kind: 'osnrAll', h: 330, mh: 300, tk: 'cOsnrAll', sk: 'cOsnrAllSub'});
DEFS.push({id: 'osnrm', sec: 'osnr', n: 'OSNR λ', kind: 'osnrLam', h: 330, mh: 300, tk: 'cOsnrLam', sk: 'cOsnrLamSub'});
DEFS.push({id: 'ocm', sec: 'ocm', n: '12', kind: 'ocmAll', h: 470, mh: 340, tk: 'cOcm', sk: 'cOcmSub'});
(function () {
    var i;
    for (i = 0; i < KEYS.length; i++) DEFS.push({
        id: 'oc' + KEYS[i],
        sec: 'ock',
        n: String(i + 13),
        kind: 'ocmKey',
        key: KEYS[i],
        h: 310,
        mh: 300,
        sk: 'cOckSub',
        kl: KEYS[i]
    });
})();

function dtitle(d) {
    if (d.tk) return t(d.tk);
    var l = d.kl > 0 ? '+' + d.kl : String(d.kl);
    return tf(d.kind === 'linkKey' ? 'cKeyT' : 'cOckT', l);
}

function nm(k) {
    return {
        kind: k,
        cats: [],
        t2: [],
        regs: [],
        ser: [],
        yn: 'dBm',
        zoom: false,
        mode: 'line',
        empty: null,
        meta: null,
        two: false,
        tr: 1,
        ms: 8,
        axis: null,
        tops: null,
        noAdapt: false,
        noCtl: false,
        pfx: ''
    };
}

function vpos() {
    var o = [], i, p;
    for (i = 0; i < POS.length; i++) {
        p = POS[i];
        if (S.ne.indexOf(p.ne) < 0) continue;
        if (S.iomode !== 'all') {
            if (p.an) continue;
            if (p.ne === 'S1' || p.ne === 'S6') continue;
            if (S.iomode === 'in' && p.dir !== 'IN') continue;
            if (S.iomode === 'out' && p.dir !== 'OUT') continue;
        }
        o.push(p);
    }
    return o;
}

function regs(L) {
    var r = [], i, l;
    for (i = 0; i < L.length; i++) {
        l = r[r.length - 1];
        if (l && l.ne === L[i].ne) l.end = i; else r.push({ne: L[i].ne, start: i, end: i, label: L[i].ne});
    }
    return r;
}

function sk() {
    return S.keys.slice().sort(function (a, b) {
        return a - b;
    });
}

/* 双波段 LINK 辅助：位置 → 槽位 / 对应行 / 横坐标双标签（C 与 L 同时展示） */
function slotFor(p, T) {
    if (p.an) return p.id;
    if (p.mask === 'P') return p.ne + '.PORT.' + p.dir;
    if (p.mask === 'E') return p.slot;
    return psk(p, T);
}

function srOf(slot, band) {
    var i = slot ? ridx(slot, band) : -1;
    return i < 0 ? null : ROWS[i];
}

/* 横坐标双波段标签：顺序随展示顺序（默认 PORT→L→C，即 L 在前、C 在后），与 Δ 矩阵单元格行序保持一致
 * 全部取自当前波段真实数据行（OCH 显示真实名称，放大器 / 光层 Port 取各波段行真实名称去重） */
function posT2(p) {
    var OB = ordBands(), a = [], i, q, rest = [];
    if (p.an) {
        /* OCH：真实端口名后附波段与当前信道频率（如 OCH-1-2-L1 (L-186.15) / OCH-1-3-L1 (C-196.05)） */
        for (i = 0; i < OB.length; i++) {
            q = srOf(p.id, OB[i]);
            a.push(q ? q.nm + ' (' + OB[i] + '-' + chShort(CHLIST[bandCi(OB[i])].f) + ')' : chLabel(CHLIST[bandCi(OB[i])]));
        }
        return a.length ? a : (p.t2 ? p.t2.slice() : []);
    }
    if (p.mask === 'P' || p.mask === 'E') {
        for (i = 0; i < OB.length; i++) {
            q = portOf(p.id, OB[i]);
            if (q) a.push(q + ' (' + OB[i] + ')');
        }
        return a.length ? a : (p.t2 ? p.t2.slice() : []);
    }
    /* 其它位置（放大器 / 光层 Port）：先取光层公共端口行（psk(p,'PORT')），再按展示顺序取各波段放大器等行真实名（去重） */
    var lp = psk(p, 'PORT');
    if (lp) {
        q = srOf(lp, OB[0]);
        if (q) rest.push(q.nm);
    }
    for (i = 0; i < OB.length; i++) {
        var as = psk(p, OB[i]);
        if (!as) continue;
        q = srOf(as, OB[i]);
        if (q && rest.indexOf(q.nm) < 0) rest.push(q.nm);
    }
    if (!rest.length && p.t2) rest = p.t2.slice();
    return rest;
}

/* LINK 交互高亮配色（悬浮/点击图例时把对应类型置顶调为图例主色）：Port 紫 · C 暖金黄 · L Coherent 亮天青蓝；Target 原色 / Sim 浅一档，按 KEY 调明度 */
function lnCol(kind, band, ki, sub) {
    var a, q = ki / 8, u = S.theme === 'light';
    if (band === 'PORT') {
        /* Port 用类型色紫；Port·C / Port·L 按所属波段微调色相与明度以便区分 */
        a = h2h(tc('PORT'));
        if (sub === 'C') a = [((a[0] + 18) % 360), a[1], clamp(a[2] + 3, 0, 95)];
        else if (sub === 'L') a = [((a[0] - 24 + 360) % 360), a[1], clamp(a[2] - 5, 0, 95)];
    } else a = h2h(tc(band));
    if (kind === 'sim') a = [a[0], clamp(a[1] - (u ? 16 : 8), 0, 100), clamp(a[2] + (u ? 18 : 12), 0, 92)];
    return hsl(a[0], a[1], clamp(a[2] + (q - .5) * 18, 16, 94));
}

/* ===== LINK / OSNR Multi 多线配色 =====
 * 按波段色系为每条线生成差异化色阶：L-Band 蓝系（Coherent 蓝）、C-Band 金系、Port 紫系（原色）；
 * 色相/明度主参数由 KEY（ki）在色带内铺开，源（Target / Sim）与 Port 子波段仅做交错微调；
 * Target / Sim 只是大类（实线/虚线、实心/空心），颜色不按源分组，每条线各自独立可区分 */
var MC_L = {
    L: {light: [38, 24], dark: [54, 20]},
    C: {light: [34, 24], dark: [54, 20]},
    PORT: {light: [34, 24], dark: [52, 22]}
};
var MC_D = {
    L: {hs: 30, tint: 8, tl: 8, sat: 96},
    C: {hs: 12, tint: 5, tl: 8, sat: 98},
    PORT: {hs: 26, sub: 6, tint: 7, tl: 8, sat: 86}
};

export function multiCol(kind, band, ki, sub) {
    var key = band === 'PORT' ? 'PORT' : band, d = MC_D[key];
    if (!d) return null;
    var bh = h2h(tc(key))[0], q = clamp((ki == null ? 4 : ki) / 8, 0, 1), sg = kind === 'sim' ? 1 : -1,
        u = S.theme === 'light';
    var m = MC_L[key][u ? 'light' : 'dark'];
    var h = bh - d.hs / 2 + q * d.hs + sg * d.tint;
    if (band === 'PORT') {
        if (sub === 'C') h += d.sub; else if (sub === 'L') h -= d.sub;
    }
    var l = m[0] + q * m[1] + sg * d.tl;
    return hsl((h % 360 + 360) % 360, d.sat, u ? clamp(l, 28, 68) : clamp(l, 44, 84));
}

/* 单条序列的 Multi 专属色：按 ty（C / L / PORT）取各自波段色系内的差异化色阶 */
function multiOf(s) {
    if (!s || !s.lk || !s.ty) return null;
    return multiCol(s.kind, s.ty, s.ki, s.sub);
}

/* Multi 多线配色是否作用于当前图：LINK（总览 / 分 KEY）与 OSNR（四线 / 全信道频率）；S.multi 锁定，或悬停对应 Multi 图例按钮临时预览 */
function multiOnM(M) {
    return !!M && (M.kind === 'linkAll' || M.kind === 'linkKey' || M.kind === 'osnr' || M.kind === 'osnrAll') && (S.multi === true || (!!HOVM && HOVM === M.kind));
}

/* 折线显隐：OSNR 全信道图（S6）由图例折线按钮 S.linesA 控制（默认仅圆点）；OCM 用 S.linesO；其余用 S.linesL */
function linesOn(M) {
    return M && M.kind === 'osnrAll' ? S.linesA === true : (M && M.axis === 'ocm' ? S.linesO : S.linesL);
}

function bLink(d) {
    var M = nm(d.kind), L = vpos(), KS, i, j, q, si, k, ki, s, T, ti, key, bd, ci, any = false, tr = 1,
        OTS = ordTypes(), OB = ordBands(), BDS = ['C', 'L'];
    var cch = curCh();
    M.pfx = '';
    if (!L.length) {
        M.empty = t('eNe');
        return M;
    }
    if (!S.src.length) {
        M.empty = t('eSrc');
        return M;
    }
    KS = d.kind === 'linkAll' ? sk() : [d.key];
    for (i = 0; i < L.length; i++) {
        var t2 = posT2(L[i]);
        M.cats.push(L[i].t1);
        M.t2.push(t2);
        if (t2.length > tr) tr = t2.length;
    }
    M.two = true;
    M.tr = tr;
    M.zoom = true;
    M.ms = 4;
    M.regs = regs(L);
    M.mode = S.mode;
    M.ch = cch.f;
    /* C / L 双波段常驻同屏：每个波段各读各表（C 读 C 表、L 读 L 表），不再随下拉切换断线 / 隐藏 */
    for (si = 0; si < SRC.length; si++) {
        s = SRC[si];
        if (S.src.indexOf(s.id) < 0) continue;
        for (j = 0; j < KS.length; j++) {
            k = KS[j];
            ki = k + 3;
            for (ti = 0; ti < OTS.length; ti++) {
                T = OTS[ti];
                if (S.types.indexOf(T) < 0) continue;
                if (T === 'PORT') {
                    /* 光层 Port：C / L 两波段各一条（两表数值不同），仅 S2.OUT–S5.IN 的 6 个位置有值 */
                    for (var bi = 0; bi < BDS.length; bi++) {
                        bd = BDS[bi];
                        ci = bandCi(bd);
                        var lvP = [], lmP = [];
                        for (q = 0; q < L.length; q++) {
                            key = psk(L[q], 'PORT');
                            var vvP = key ? svAt(s.id, ci, key, ki) : null;
                            lvP.push(vvP);
                            lmP.push(key ? srOf(key, bd) : null);
                            if (vvP !== null) any = true;
                        }
                        /* 默认曲线用源色（Target 蓝 / Sim 暖黄），仅悬浮/点击图例时置顶调为图例主色；Port 等其它数据点层最低 */
                        M.ser.push({
                            nm: s.sh + '·k' + k + '·Port·' + bd,
                            c: ramp(s.id, ki),
                            dash: kd(s.kind),
                            kind: s.kind,
                            vals: lvP,
                            meta: lmP,
                            sym: 1,
                            mul: 1,
                            lab: {},
                            lk: 1,
                            ki: ki,
                            sub: bd,
                            ty: 'PORT',
                            gap: true,
                            thin: 1,
                            z: s.kind === 'target' ? 3 : 2
                        });
                    }
                } else {
                    /* C-Band / L-Band：整条链 14 点（OCH + 电层端口 + 放大器 / 光层 Port）各自成线 */
                    bd = T;
                    ci = bandCi(bd);
                    var bv = [], bm = [];
                    for (q = 0; q < L.length; q++) {
                        var slot = slotFor(L[q], bd);
                        var vv = slot ? svAt(s.id, ci, slot, ki) : null;
                        bv.push(vv);
                        bm.push(slot ? srOf(slot, bd) : null);
                        if (vv !== null) any = true;
                    }
                    /* 默认曲线用源色；z 层级按顶部 C/L 波段顺序（ordBands[0] 在 ordBands[1] 之上），同波段内 Target 在 Sim 上 */
                    M.ser.push({
                        nm: s.sh + '·k' + k + '·' + TYLB[bd],
                        c: ramp(s.id, ki),
                        dash: kd(s.kind),
                        kind: s.kind,
                        vals: bv,
                        meta: bm,
                        sym: 1,
                        mul: 1,
                        lab: {},
                        lk: 1,
                        ki: ki,
                        ty: bd,
                        gap: true,
                        thin: 1,
                        z: (s.kind === 'target' ? 15 : 14) - 2 * Math.max(0, OB.indexOf(bd))
                    });
                }
            }
        }
    }
    if (!any) {
        M.empty = t('eData');
        M.ser = [];
    }
    return M;
}

/* C / L Band 各自的当前信道索引（供 OSNR 四线读取顶部下拉框选择） */
function bandCi(band) {
    var f = band === 'C' ? S.chC : S.chL, ix = chiOf(f), a;
    if (ix >= 0 && CHLIST[ix].b === band) return ix;
    a = chansOf(band);
    return a.length ? chiOf(a[0].f) : 0;
}

/* 波段当前信道频率（THz 两位小数） */
function bandFreq(bd) {
    return chShort(CHLIST[bandCi(bd)].f);
}

/* 展示层统一特殊标记名：Target|Sim C-Band|L-Band|Port <频率> · k<N>（如 Target C-Band 196.05 · k5）
 * 内部 s.nm 保持不变；LINK 取波段当前信道频率，OCM / OSNR 全信道取悬停列实际频率 */
function dispNm(s, M, ix) {
    if (!s) return '';
    if (s.kind !== 'target' && s.kind !== 'sim') return s.nm;
    var m = /^[TS]·k(-?\d+)·(.+)$/.exec(s.nm);
    if (!m) return s.nm;
    var pfx = s.kind === 'target' ? 'Target' : 'Sim', kt = m[1], rest = m[2], bd = null, fr = null;
    if (rest === 'C-Band') bd = 'C';
    else if (rest === 'L-Band') bd = 'L';
    else if (rest === 'Port·C') bd = 'C';
    else if (rest === 'Port·L') bd = 'L';
    else if (/^S[1-6]·OCH·[CL]$/.test(rest) || /^S[1-6]·[CL]$/.test(rest)) bd = rest.slice(-1);
    else if (/^\d+(\.\d+)?$/.test(rest)) fr = rest;
    if (!bd && fr == null) return s.nm;
    if (fr == null) {
        if (M && M.cats && /^\d+(\.\d+)?$/.test(M.cats[ix])) fr = M.cats[ix];
        if (fr == null && bd) fr = bandFreq(bd);
    }
    if (fr == null) return s.nm;
    if (!bd) bd = parseFloat(fr) < 191 ? 'L' : 'C';
    return pfx + ' ' + TYLB[bd] + ' ' + fr + ' · k' + kt;
}

/* OSNR：Target C-Band / Sim C-Band / Target L-Band / Sim L-Band 四线（附各自信道频率），随 C / L Band 信道下拉切换（不随 -3→+5 KEY 变化）
 * 默认四线均用 Target / Sim 源色（Target 蓝 / Sim 暖黄，图例层级最高），仅悬浮/点击图例时对应源或 C/L 波段临时置顶并切为图例主色；
 * Multi 开启时四线在 C 金 / L 蓝色系内各自区分（Target / Sim 仅大类） */
function bOsnr() {
    var M = nm('osnr'), i, j, vl, any = false, OB = ordBands(), FC = bandFreq('C'), FL = bandFreq('L');
    var lines = [
        {id: 'tg', kind: 'target', band: 'C', lb: 'Target C-Band ' + FC, ci: bandCi('C'), dash: kd('target'), tagDy: -13},
        {id: 'sm', kind: 'sim', band: 'C', lb: 'Sim C-Band ' + FC, ci: bandCi('C'), dash: kd('sim'), tagDy: 13},
        {id: 'tg', kind: 'target', band: 'L', lb: 'Target L-Band ' + FL, ci: bandCi('L'), dash: kd('target'), tagDy: -13},
        {id: 'sm', kind: 'sim', band: 'L', lb: 'Sim L-Band ' + FL, ci: bandCi('L'), dash: kd('sim'), tagDy: 13}
    ];
    M.pfx = '';
    if (!S.src.length) {
        M.empty = t('eSrc');
        return M;
    }
    for (i = 0; i < KEYS.length; i++) M.cats.push(String(KEYS[i]));
    M.yn = 'dB';
    M.mode = 'line';
    M.noAdapt = true;
    M.noCtl = true;
    for (i = 0; i < lines.length; i++) {
        var ln = lines[i];
        if (S.src.indexOf(ln.id) < 0) continue;
        /* OSNR 行按波段从拆分后的 ROWS 取各自真实行（C / L OCH 名称可能不同），作为悬停提示的端口元信息 */
        var idx = ridx('OSNR', ln.band), rw = idx >= 0 ? ROWS[idx] : null, mt0 = [];
        vl = [];
        for (j = 0; j < KEYS.length; j++) {
            var v = rvAt(ln.id, ln.ci, idx, KEYS[j] + 3);
            vl.push(v);
            mt0.push(rw);
            if (v != null) any = true;
        }
        /* 默认源色；z 层级按顶部 C/L 波段顺序（默认 L 在 C 上），同波段内 Target 在 Sim 上 */
        M.ser.push({
            nm: ln.lb,
            c: fc(ln.id),
            dash: ln.dash,
            kind: ln.kind,
            vals: vl,
            meta: mt0,
            sym: 1,
            mul: 1,
            lab: {},
            lk: 1,
            ki: 4,
            ty: ln.band,
            z: (ln.kind === 'target' ? 15 : 14) - 2 * Math.max(0, OB.indexOf(ln.band)),
            ep: ln.lb,
            tagDy: ln.tagDy
        });
    }
    if (!any) {
        M.empty = t('eData');
        M.ser = [];
    }
    return M;
}

/* OSNR · 全信道频率汇总：X=OSNR C / L 源表全部 10 个信道频率（升序，C+L），Y=S6 的 OSNR 值（DB.osnr，与 11c「OSNR λ」同源）；随 KEY(−3→+5) 变化，不随 C / L Band 信道下拉变化
 * OSNR 源表仅 KEY=+5 有值；Target 仅 S6 有值，C 波段 191.40 源表为空 → 自动断线；
 * 按 源 × KEY × 波段 各自成线（该波段无任何有效值时不建空线）：默认源色层级最高，悬浮/点击图例时对应源或 C/L 波段临时置顶并切为图例主色；
 * 不绘制跨波段（L ↔ C）连接线（各波段独立成段）；Multi 开启时波段线按 L 蓝 / C 金色系区分；折线显隐由图例折线按钮控制（S.linesA，默认仅圆点） */
function bOsnrAll() {
    var M = nm('osnrAll'), i, j, q, s, k, ki, KS = sk(), chs = [], any = false, v, OB = ordBands(), bi, bd,
        ne6 = NES[NES.length - 1], om;
    M.pfx = '';
    if (!S.src.length) {
        M.empty = t('eSrc');
        return M;
    }
    if (!OSNRCH.length) {
        M.empty = t('eData');
        return M;
    }
    for (i = 0; i < OSNRCH.length; i++) chs.push({f: OSNRCH[i], b: chBand(OSNRCH[i]), ci: i});
    chs.sort(function (a, b) {
        return a.f - b.f;
    });
    for (i = 0; i < chs.length; i++) {
        M.cats.push(chShort(chs[i].f));
        M.t2.push([TYLB[chs[i].b]]);
    }
    M.two = true;
    M.yn = 'dB';
    M.mode = 'line';
    M.noAdapt = true;
    M.noCtl = true;
    for (i = 0; i < SRC.length; i++) {
        s = SRC[i];
        if (S.src.indexOf(s.id) < 0) continue;
        for (j = 0; j < KS.length; j++) {
            k = KS[j];
            ki = k + 3;
            var av = [];
            for (q = 0; q < chs.length; q++) {
                v = osvAt(s.id, chs[q].ci, ne6, ki);
                av.push(v);
                if (v != null) any = true;
            }
            for (bi = 0; bi < OB.length; bi++) {
                bd = OB[bi];
                var vl = [], vm = [], bAny = false;
                om = osnrMeta(bd, ne6);
                for (q = 0; q < chs.length; q++) {
                    vl.push(chs[q].b === bd ? av[q] : null);
                    vm.push(chs[q].b === bd ? om : null);
                    if (chs[q].b === bd && av[q] != null) bAny = true;
                }
                if (!bAny) continue;
                M.ser.push({
                    nm: s.sh + '·k' + k + '·' + TYLB[bd],
                    c: ramp(s.id, ki),
                    dash: kd(s.kind),
                    kind: s.kind,
                    vals: vl,
                    meta: vm,
                    sym: 1,
                    mul: 1,
                    lab: {},
                    lk: 1,
                    ki: ki,
                    ty: bd,
                    z: (s.kind === 'target' ? 15 : 14) - 2 * Math.max(0, OB.indexOf(bd))
                });
            }
        }
    }
    if (!any) {
        M.empty = t('eData');
        M.ser = [];
    }
    return M;
}

/* OSNR 全量 Channel λ × 网元图：每个 KEY 下每个 Channel λ 一条折线（S1→S6 连线，缺失自动断线）
 * 固定规则：Sim 可有 S1–S6 任意值；Target 仅 S6 有值（S1–S5 Target 忽略），以实心菱形 + 实线 + Target 色系区别显示；
 * 同源同 KEY 下按信道频率升序在源色内平移明度区分各 Channel λ */
function lamCol(id, ki, ci, nCh) {
    var a = h2h(ramp(id, ki));
    var lo = clamp(a[2] - 11, 16, 88), hi = clamp(a[2] + 11, 16, 88);
    var l = nCh > 1 ? lo + (hi - lo) * ci / (nCh - 1) : a[2];
    return hsl(a[0], a[1], l);
}

function bOsnrLam() {
    var M = nm('osnrLam'), i, j, q, s, k, ki, any = false, v, OB = ordBands(), chs = [], KS = sk();
    M.pfx = 'LAM:';
    if (!S.src.length) {
        M.empty = t('eSrc');
        return M;
    }
    if (!OSNRCH.length) {
        M.empty = t('eData');
        return M;
    }
    for (i = 0; i < NES.length; i++) M.cats.push(NES[i]);
    /* 自适应 Y / 折叠空白 / 顶部 OSNR λ 分区精度组与 LINK · OCM 一致可用；M.pfx='LAM:' 隔离分区步长 */
    M.yn = 'dB';
    M.mode = 'line';
    M.regs = NES.map(function (ne, ix) {
        return {ne: ne, start: ix, end: ix, label: ne};
    });
    /* 横坐标第二行：每个网元取 OSNR 源表真实端口元信息（OSNM，C / L 来自各自表格）
   * 同名跨波段合并为 nm (L/C)（波段按展示顺序），不同名分别列出（如 S1 L=OCH-1-2-L1 / C=OCH-1-3-L1） */
    var t2a = [], trc = 1;
    for (i = 0; i < NES.length; i++) {
        var groups = [], bi2, bdd, omi, gi, g2;
        for (bi2 = 0; bi2 < OB.length; bi2++) {
            bdd = OB[bi2];
            omi = osnrMeta(bdd, NES[i]);
            if (!omi || !omi.nm) continue;
            g2 = null;
            for (gi = 0; gi < groups.length; gi++) if (groups[gi].nm === omi.nm) {
                g2 = groups[gi];
                break;
            }
            if (!g2) {
                g2 = {nm: omi.nm, bands: []};
                groups.push(g2);
            }
            if (g2.bands.indexOf(bdd) < 0) g2.bands.push(bdd);
        }
        var tl2 = [];
        for (gi = 0; gi < groups.length; gi++) tl2.push(groups[gi].nm + ' (' + groups[gi].bands.join('/') + ')');
        if (tl2.length > trc) trc = tl2.length;
        t2a.push(tl2);
    }
    M.two = true;
    M.tr = trc;
    M.t2 = t2a;
    for (i = 0; i < OSNRCH.length; i++) chs.push({f: OSNRCH[i], ci: i});
    chs.sort(function (a, b) {
        return a.f - b.f;
    });
    /* 同网元内各 Channel λ 的 OSNR 值常接近甚至相同：chs 按频率升序（小→大）→ 默认纵向自下而上由小到大（小值 +yo 在下方，10px 步长）；图例可切换横向自左向右由小到大（类别宽度内 ±0.24 类宽），避免数据点与标签完全重叠 */
    var nCh = chs.length, xStep = Math.min(0.12, 0.72 / Math.max(1, nCh - 1)), hOrient = S.lamOrient === 'h';
    for (i = 0; i < SRC.length; i++) {
        s = SRC[i];
        if (S.src.indexOf(s.id) < 0) continue;
        for (j = 0; j < KS.length; j++) {
            k = KS[j];
            ki = k + 3;
            for (q = 0; q < chs.length; q++) {
                var ch = chs[q], bd = chBand(ch.f), midQ = q - (nCh - 1) / 2, xo = hOrient ? midQ * xStep : 0,
                    yo = hOrient ? 0 : (midQ ? -midQ * 10 : 0);
                /* 系列端口元信息（提示行）：按信道所属波段取 OSNR 源表真实端口名 / metric（C / L 各自命名） */
                var mmL = [];
                for (var nm2 = 0; nm2 < NES.length; nm2++) {
                    var omk = osnrMeta(bd, NES[nm2]);
                    mmL.push(omk ? {nm: omk.nm + ' (' + bd + ')', mt: omk.mt || 'OSNR'} : null);
                }
                if (s.id === 'sm') {
                    var svv = [], sAny = false;
                    for (var ni = 0; ni < NES.length; ni++) {
                        v = osvAt('sm', ch.ci, ni, ki);
                        svv.push(v);
                        if (v != null) {
                            sAny = true;
                            any = true;
                        }
                    }
                    if (sAny) M.ser.push({
                        nm: s.sh + '·k' + k + '·' + chShort(ch.f),
                        flab: chShort(ch.f),
                        c: lamCol('sm', ki, q, chs.length),
                        dash: kd('sim'),
                        kind: 'sim',
                        vals: svv,
                        meta: mmL,
                        sym: 1,
                        mul: 1,
                        lab: {},
                        lk: 1,
                        ki: ki,
                        ty: bd,
                        xo: xo,
                        yo: yo,
                        cq: q,
                        z: 14 - 2 * Math.max(0, OB.indexOf(bd))
                    });
                } else {
                    var tv = [], v6 = osvAt('tg', ch.ci, NES.length - 1, ki);
                    for (var ti = 0; ti < NES.length; ti++) tv.push(ti === NES.length - 1 ? v6 : null);
                    if (v6 != null) any = true;
                    M.ser.push({
                        nm: s.sh + '·k' + k + '·' + chShort(ch.f),
                        flab: chShort(ch.f),
                        c: lamCol('tg', ki, q, chs.length),
                        dash: kd('target'),
                        kind: 'target',
                        vals: tv,
                        meta: mmL,
                        sym: 1,
                        mul: 1.7,
                        mk: 'dia',
                        lab: {},
                        lk: 1,
                        ki: ki,
                        ty: bd,
                        xo: xo,
                        yo: yo,
                        cq: q,
                        z: 15 - 2 * Math.max(0, OB.indexOf(bd))
                    });
                }
            }
        }
    }
    if (!any) {
        M.empty = t('eData');
        M.ser = [];
    }
    return M;
}

var OCHPAD = 21, OCHMID = 10, OCHSP = 5;
/* ===== OCM Gain-tilt / Actual-tilt：展示顺序、默认值、OLS 计算与覆盖值 =====
 * ordTypes()/ordBands()：S.ord 控制 PORT → L → C（默认）与 PORT → C → L 的展示顺序
 * Gain-tilt 固定默认值（T/S 共用同一份数据；参考网元面板，按物理波段映射）：
 *   S2 L=-0.01 C=0.01 · S3 L=-2.2 C=-4 · S4 L=-0.99 C=-4 · S5 L=-2.51 C=-4
 * Actual-tilt T/S 独立：对应网元 L/C 板块 OLS 拟合直线起点值 − 末点值（T 取 Target，S 取 Sim）
 * 覆盖值存于 S.gaEd：g（Gain 共用）/ at（Actual-T）/ as（Actual-S）
 */
var GA_NES = ['S2', 'S3', 'S4', 'S5'];
var GA_DEF = {S2: {L: -0.01, C: 0.01}, S3: {L: -2.2, C: -4}, S4: {L: -0.99, C: -4}, S5: {L: -2.51, C: -4}};

function ordTypes() {
    return S.ord === 'PCL' ? ['PORT', 'C', 'L'] : ['PORT', 'L', 'C'];
}

function ordBands() {
    return S.ord === 'PCL' ? ['C', 'L'] : ['L', 'C'];
}

function gaKey() {
    var ks = sk();
    return ks.indexOf(S.cur) >= 0 ? S.cur : ks[0];
}

function gaFit(ne, band, key, srcId) {
    var ki = key + 3, vl = [], i, f;
    for (i = 0; i < FREQ.length; i++) {
        f = FREQ[i];
        if (bandOf(f) !== band) continue;
        vl.push(ov(srcId, ne, f, ki));
    }
    var fit = olsFit(vl, 0, vl.length - 1);
    if (!fit) return null;
    return (fit.m * fit.za + fit.c) - (fit.m * fit.zb + fit.c);
}

function gaHasEd(kind, ne, band) {
    var o = S.gaEd && S.gaEd[kind];
    return !!o && Object.prototype.hasOwnProperty.call(o, ne + '|' + band);
}

function gaVal(kind, ne, band, key) {
    if (gaHasEd(kind, ne, band)) return S.gaEd[kind][ne + '|' + band];
    if (kind === 'g') return GA_DEF[ne] ? GA_DEF[ne][band] : null;
    var k = key == null ? gaKey() : key;
    if (kind === 'at') return gaFit(ne, band, k, 'tg');
    if (kind === 'as') return gaFit(ne, band, k, 'sm');
    return null;
}

/* Gain-tilt 固定 2 位小数、Actual-tilt 固定 3 位小数（避免 -4 / -2.2 与 0.018 精度不齐） */
function gaTxt(v, kind) {
    if (v == null || !isFinite(v)) return '';
    var s = (+v).toFixed(kind === 'g' ? 2 : 3);
    return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s;
}

function oLay() {
    var cats = [], rg = [], meta = [], tops = [], i, j, ne, bd, s0, f, first = true;
    var vis = [];
    for (i = 0; i < NES.length; i++) if (S.ne.indexOf(NES[i]) >= 0) vis.push(NES[i]);
    for (i = 0; i < vis.length; i++) {
        ne = vis[i];
        if (ne === 'S1' || ne === 'S6') {
            /* S1/S6 OCH：与 LINK 一致同时展示 C / L 双波段（按展示顺序取已启用波段，各占一个槽位；仅启用单波段时居中） */
            s0 = cats.length;
            var OB0 = ordBands(), obs = [], obi, oSlots = [];
            for (obi = 0; obi < OB0.length; obi++) if (S.types.indexOf(OB0[obi]) >= 0) obs.push(OB0[obi]);
            if (obs.length >= 2) {
                oSlots[OCHMID - OCHSP] = obs[0];
                oSlots[OCHMID + OCHSP] = obs[1];
            } else if (obs.length === 1) oSlots[OCHMID] = obs[0];
            for (var pc = 0; pc < OCHPAD; pc++) {
                var obd = oSlots[pc];
                if (obd) {
                    var of = CHLIST[bandCi(obd)].f;
                    cats.push(chShort(of));
                    meta.push({ne: ne, f: of, band: obd, och: 1});
                } else {
                    cats.push('');
                    meta.push({ne: ne});
                }
            }
            rg.push({ne: ne, band: 'OCH', start: s0, end: s0 + OCHPAD - 1, sep: first ? null : 'ne'});
        } else {
            /* OCM 内部分块顺序与展示顺序一致：默认 PORT → L → C（OCM 无 PORT，因此先 L 后 C） */
            var nf = true, OTS = ordTypes();
            for (j = 0; j < OTS.length; j++) {
                bd = OTS[j];
                if (bd === 'PORT' || S.types.indexOf(bd) < 0) continue;
                s0 = cats.length;
                var f0 = null, f1 = null;
                for (var q = 0; q < FREQ.length; q++) {
                    f = FREQ[q];
                    if (bandOf(f) !== bd) continue;
                    if (f0 === null) f0 = f;
                    f1 = f;
                    cats.push((f / 1000).toFixed(2));
                    meta.push({ne: ne, f: f, band: bd});
                }
                if (s0 < cats.length) {
                    rg.push({
                        ne: ne,
                        band: bd,
                        start: s0,
                        end: cats.length - 1,
                        sep: first ? null : (nf ? 'ne' : 'band')
                    });
                    nf = false;
                }
            }
        }
        first = false;
    }
    for (i = 0; i < rg.length; i++) {
        var r0 = rg[i];
        if (!tops.length || tops[tops.length - 1].ne !== r0.ne) tops.push({ne: r0.ne, start: r0.start, end: r0.end});
        else tops[tops.length - 1].end = r0.end;
    }
    return {cats: cats, regs: rg, meta: meta, tops: tops};
}

function olsFit(vl, za, zb) {
    var n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, z, v;
    for (z = za; z <= zb; z++) {
        v = vl[z];
        if (v == null) continue;
        n++;
        sx += z;
        sy += v;
        sxx += z * z;
        sxy += z * v;
    }
    if (n < 3) return null;
    var den = n * sxx - sx * sx;
    if (den === 0) return null;
    var m = (n * sxy - sx * sy) / den, c = (sy - m * sx) / n, ym = sy / n, sst = 0, sse = 0;
    for (z = za; z <= zb; z++) {
        v = vl[z];
        if (v == null) continue;
        var fv = m * z + c;
        sse += (v - fv) * (v - fv);
        sst += (v - ym) * (v - ym);
    }
    return {m: m, c: c, r2: sst > 0 ? 1 - sse / sst : 1, n: n, za: za, zb: zb};
}

function bOcm(d) {
    var M = nm(d.kind), KS, L = oLay(), i, j, q, z, k, ki, s, r, vl, mm, col, any = false, m2, OB = ordBands(), bq, bd2,
        och, parts, ci2, ovv, fit;
    M.pfx = 'O:';
    KS = d.kind === 'ocmKey' ? [d.key] : sk();
    if (!L.regs.length) {
        M.empty = t('eReg');
        return M;
    }
    if (!S.src.length) {
        M.empty = t('eSrc');
        return M;
    }
    M.cats = L.cats;
    M.regs = L.regs;
    M.meta = L.meta;
    M.tops = L.tops;
    M.zoom = true;
    M.axis = 'ocm';
    for (i = 0; i < SRC.length; i++) {
        s = SRC[i];
        if (S.src.indexOf(s.id) < 0) continue;
        for (j = 0; j < KS.length; j++) {
            k = KS[j];
            ki = k + 3;
            for (q = 0; q < L.regs.length; q++) {
                r = L.regs[q];
                och = r.band === 'OCH';
                /* S1/S6 OCH：与 LINK 一致按 C / L 波段各成一条系列，数值取本波段信道与本波段源表（不随当前活动信道切换） */
                parts = och ? OB.filter(function (b) {
                    return S.types.indexOf(b) >= 0;
                }) : [r.band];
                for (bq = 0; bq < parts.length; bq++) {
                    bd2 = parts[bq];
                    vl = [];
                    mm = [];
                    for (z = 0; z < L.cats.length; z++) {
                        vl.push(null);
                        mm.push(null);
                    }
                    col = ramp(s.id, ki);
                    ci2 = bandCi(bd2);
                    for (z = r.start; z <= r.end; z++) {
                        m2 = L.meta[z];
                        if (!m2) continue;
                        if (m2.och) {
                            if (m2.band !== bd2) continue;
                            ovv = svAt(s.id, ci2, m2.ne + '.OCH', ki);
                            /* OCH 真实端口名 / metric 取当前波段数据行（C / L 命名可能不同） */
                            var orow = srOf(m2.ne + '.OCH', bd2);
                            vl[z] = ovv;
                            mm[z] = orow ? {
                                nm: orow.nm,
                                mt: orow.mt
                            } : {nm: 'OCH ' + chShort(m2.f) + ' ' + (m2.ne === 'S1' ? 'OUT' : 'IN'), mt: 'OCH-POWER'};
                            if (ovv !== null) any = true;
                            continue;
                        }
                        if (m2.f === undefined) continue;
                        vl[z] = ov(s.id, r.ne, m2.f, ki);
                        mm[z] = {nm: 'OCM-' + (m2.f * 1000), mt: 'OPTICAL-POWER'};
                        if (vl[z] !== null) any = true;
                    }
                    fit = och ? null : olsFit(vl, r.start, r.end);
                    M.ser.push({
                        nm: s.sh + '·k' + k + '·' + r.ne + '·' + (och ? 'OCH·' + bd2 : r.band),
                        c: col,
                        dash: kd(s.kind),
                        kind: s.kind,
                        vals: vl,
                        meta: mm,
                        sym: 1,
                        mul: .9,
                        lab: {},
                        ty: och ? bd2 : r.band,
                        ols: fit,
                        z: s.kind === 'target' ? 4 : 3
                    });
                }
            }
        }
    }
    /* Gain-tilt / Actual-tilt 叠层：每个 S2–S5 的 L/C 板块中心一个点，按 X 顺序连成折线（共四条）
   * Gain-tilt-T / Gain-tilt-S 共用同一份增益数据（S 以虚线与空心点区分）；Actual-tilt-T / Actual-tilt-S 分别取 Target / Sim 的 OLS 拟合
   * 始终构建进 M.ser；是否绘制由 gaVis() 决定（顶部开关关闭时仍可通过图例 hover/点击临时显示） */
    if (any) {
        var GK = d.kind === 'ocmKey' ? d.key : gaKey();
        var GKINDS = [
            {ga: 'g', kind: 'g', pair: 't', nm: 'gaGT', dash: null, tagDy: -9, z: 6.9},
            {ga: 'g', kind: 'g', pair: 's', nm: 'gaGS', dash: [5, 3], tagDy: -20, z: 6.8},
            {ga: 'a', kind: 'at', pair: 't', nm: 'gaAT', dash: null, tagDy: 9, z: 6.7},
            {ga: 'a', kind: 'as', pair: 's', nm: 'gaAS', dash: [5, 3], tagDy: 20, z: 6.6}
        ];
        for (i = 0; i < GKINDS.length; i++) {
            var gk3 = GKINDS[i], gd = gk3.ga, gv = [], gm = [], gp = [];
            for (z = 0; z < L.cats.length; z++) {
                gv.push(null);
                gm.push(null);
            }
            for (q = 0; q < L.regs.length; q++) {
                r = L.regs[q];
                if (r.band !== 'L' && r.band !== 'C') continue;
                if (GA_NES.indexOf(r.ne) < 0) continue;
                var gval = gaVal(gk3.kind, r.ne, r.band, GK);
                if (gval == null || !isFinite(gval)) continue;
                var gix = Math.round((r.start + r.end) / 2);
                gv[gix] = gval;
                gp.push(gix);
            }
            if (!gp.length) continue;
            M.ser.push({
                nm: t(gk3.nm),
                c: gaCol(gd),
                dash: gk3.dash,
                kind: 'ga',
                ga: gd,
                pair: gk3.pair,
                vals: gv,
                meta: gm,
                sym: 1,
                mul: 1,
                lab: {},
                ty: null,
                z: gk3.z,
                pts: gp,
                tagDy: gk3.tagDy
            });
        }
    }
    if (!any) {
        M.empty = t('eData');
        M.ser = [];
    }
    return M;
}

function build(d) {
    return d.kind === 'osnr' ? bOsnr() : d.kind === 'osnrAll' ? bOsnrAll() : d.kind === 'osnrLam' ? bOsnrLam() : d.kind === 'linkAll' || d.kind === 'linkKey' ? bLink(d) : bOcm(d);
}

function plan(vl, i0, i1, pp, all, ms) {
    var runs = [], cur = null, i, out = [], tot = 0, r, R, st, seen, k, u = [];
    for (i = i0; i <= i1; i++) {
        if (vl[i] == null) {
            if (cur) {
                runs.push(cur);
                cur = null;
            }
            continue;
        }
        if (!cur) cur = {a: i, b: i}; else cur.b = i;
    }
    if (cur) runs.push(cur);
    for (r = 0; r < runs.length; r++) {
        R = runs[r];
        tot += R.b - R.a + 1;
        if (all) {
            for (i = R.a; i <= R.b; i++) out.push(i);
            continue;
        }
        st = Math.max(1, Math.ceil(ms / Math.max(pp, .001)));
        seen = {};
        seen[R.a] = 1;
        seen[R.b] = 1;
        for (i = R.a; i <= R.b; i += st) seen[i] = 1;
        for (k in seen) if (seen.hasOwnProperty(k)) out.push(+k);
    }
    out.sort(function (a, b) {
        return a - b;
    });
    for (i = 0; i < out.length; i++) if (!i || out[i] !== out[i - 1]) u.push(out[i]);
    return {idx: u, total: tot};
}

function rrect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
}

function segDist(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy;
    if (!L2) return Math.hypot(px - x1, py - y1);
    var tt = ((px - x1) * dx + (py - y1) * dy) / L2;
    tt = clamp(tt, 0, 1);
    return Math.hypot(px - (x1 + tt * dx), py - (y1 + tt * dy));
}

/* 数据点路径：普通系列为圆，s.mk==='dia'（OSNR 全量 Channel λ 图的 Target 单点）为实心菱形 */
function markPath(g, dia, cx, cy, r) {
    g.beginPath();
    if (dia) {
        g.moveTo(cx, cy - r);
        g.lineTo(cx + r, cy);
        g.lineTo(cx, cy + r);
        g.lineTo(cx - r, cy);
        g.closePath();
    } else g.arc(cx, cy, r, 0, TAU);
}

/* OCM 横坐标频率标签布局（纯计算，可独立测试）：
 * - 每个 C/L-Band 段的起始频率贴住段落左边界、终点频率贴住右边界，固定展示；
 * - 中间频率按当前分辨率（每类像素宽 sw）动态决定展示数量并均匀分布，互不重叠；
 * - OCH 各波段频率（S1/S6 C / L 双点）居中展示，同一行冲突时换到下一行（最多两行），仍冲突则让位。 */
export function ocmAxisLabels(regs, meta, X, sw, plotL, plotR, measure) {
    var out = [], boxes = [], edgePad = 2, gap = 5, segs = [], i, k, j, r, mc, t, w, cx, bc, rw;

    function txt(m) {
        return (m.och ? m.f / 1e6 : m.f / 1000).toFixed(2);
    }

    function hit(b, pad, row) {
        var rr = row || 0;
        for (var q = 0; q < boxes.length; q++) {
            if ((boxes[q][2] || 0) !== rr) continue;
            if (b[0] - pad < boxes[q][1] && b[1] + pad > boxes[q][0]) return true;
        }
        return false;
    }

    /* 1) 固定端点：C/L-Band 起始频率左对齐贴左边界，终点频率贴右边界 */
    for (i = 0; i < regs.length; i++) {
        r = regs[i];
        if (r.band === 'OCH') continue;
        var seg = {r: r, x1: null, x2: null};
        segs.push(seg);
        var m0 = meta[r.start], xL = X(r.start) - sw / 2;
        if (m0 && m0.f !== undefined && xL >= plotL - 0.01 && xL <= plotR) {
            t = txt(m0);
            w = measure(t);
            var px = Math.min(Math.max(xL + edgePad, plotL), Math.max(plotL, plotR - w));
            if (!hit([px, px + w], 1)) {
                boxes.push([px, px + w]);
                out.push({x: px, t: t, al: 'left'});
                seg.x1 = px + w;
            }
        }
        var m1 = meta[r.end], xR = X(r.end) + sw / 2;
        if (m1 && m1.f !== undefined && xR <= plotR + 0.01 && xR >= plotL) {
            t = txt(m1);
            w = measure(t);
            var ex = Math.max(Math.min(xR - edgePad, plotR) - w, plotL);
            if (!hit([ex, ex + w], 1)) {
                boxes.push([ex, ex + w]);
                out.push({x: ex, t: t, al: 'left'});
                seg.x2 = ex;
            }
        }
    }
    /* 2) OCH 频率（S1/S6 各波段槽位）：居中展示，同行冲突时换到下一行（最多两行），仍冲突则让位 */
    for (i = 0; i < regs.length; i++) {
        r = regs[i];
        if (r.band !== 'OCH') continue;
        for (k = r.start; k <= r.end; k++) {
            mc = meta[k];
            if (!mc || !mc.och || mc.f === undefined) continue;
            t = txt(mc);
            w = measure(t);
            cx = X(k);
            if (cx < plotL || cx > plotR) continue;
            cx = Math.min(Math.max(cx, plotL + w / 2), plotR - w / 2);
            bc = [cx - w / 2, cx + w / 2];
            for (rw = 0; rw <= 1; rw++) {
                if (hit(bc, gap / 2, rw)) continue;
                boxes.push([bc[0], bc[1], rw]);
                out.push({x: cx, t: t, al: 'center', row: rw});
                break;
            }
        }
    }
    /* 3) 中间频率：按可用像素宽度自适应挑点并均匀分布 */
    for (i = 0; i < segs.length; i++) {
        r = segs[i].r;
        var limL = Math.max(plotL, segs[i].x1 != null ? segs[i].x1 + gap : plotL);
        var limR = Math.min(plotR, segs[i].x2 != null ? segs[i].x2 - gap : plotR);
        var span = limR - limL, cs = [], wMax = 0;
        if (!(span > 0)) continue;
        for (k = r.start + 1; k < r.end; k++) {
            var mk = meta[k];
            if (!mk || mk.f === undefined) continue;
            var xk = X(k);
            if (xk < plotL || xk > plotR) continue;
            var tk = txt(mk), wk = measure(tk);
            if (wk > wMax) wMax = wk;
            cs.push({x: xk, t: tk, w: wk});
        }
        if (!cs.length || !(span > wMax)) continue;
        var cMax = Math.min(cs.length, Math.floor((span + gap) / (wMax + gap)));
        for (var cn = cMax; cn >= 1; cn--) {
            var gE = (span - cn * wMax) / (cn + 1), used = {}, picks = [], ok = gE >= gap - 0.01;
            for (j = 1; ok && j <= cn; j++) {
                var tgx = limL + j * (gE + wMax) - wMax / 2, bi = -1, bd = 1e9;
                for (k = 0; k < cs.length; k++) {
                    if (used[k]) continue;
                    var dd = Math.abs(cs[k].x - tgx);
                    if (dd < bd) {
                        bd = dd;
                        bi = k;
                    }
                }
                if (bi < 0) ok = false; else {
                    used[bi] = 1;
                    picks.push(bi);
                }
            }
            if (!ok) continue;
            var nb = [];
            for (k = 0; k < picks.length; k++) {
                var cd = cs[picks[k]], bl = cd.x - cd.w / 2, br = cd.x + cd.w / 2;
                if (bl < limL - 0.01 || br > limR + 0.01) {
                    ok = false;
                    break;
                }
                nb.push({b: [bl, br], x: cd.x, t: cd.t});
            }
            if (!ok) continue;
            nb.sort(function (a, b) {
                return a.b[0] - b.b[0];
            });
            for (k = 0; k < nb.length; k++) {
                if (k && nb[k].b[0] - nb[k - 1].b[1] < 1.5) {
                    ok = false;
                    break;
                }
                if (hit(nb[k].b, 1)) {
                    ok = false;
                    break;
                }
            }
            if (!ok) continue;
            for (k = 0; k < nb.length; k++) {
                boxes.push(nb[k].b);
                out.push({x: nb[k].x, t: nb[k].t, al: 'center'});
            }
            break;
        }
    }
    out.sort(function (a, b) {
        return a.x - b.x;
    });
    return out;
}

function drawAxis(g, W, H, M, view, AM, bg) {
    var p = P();
    if (bg) {
        g.fillStyle = bg;
        g.fillRect(0, 0, W, H);
    } else {
        g.clearRect(0, 0, W, H);
    }
    var N = M.cats.length, a = view.a, b = view.b, sp = Math.max(1e-6, b - a);
    var i0 = Math.max(0, Math.floor(a)), i1 = Math.min(N - 1, Math.ceil(b));

    function X(ix) {
        return AM.L + (ix + .5 - a) / sp * AM.pw;
    }

    var sw = AM.sw, i;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.globalAlpha = 1;
    g.setLineDash([]);
    if (M.axis === 'ocm') {
        var y1 = 8, y2 = 22, y3 = 34;
        g.textBaseline = 'top';
        for (i = 0; i < M.tops.length; i++) {
            var tp = M.tops[i], tx1 = Math.max(AM.L, X(tp.start) - sw / 2),
                tx2 = Math.min(AM.L + AM.pw, X(tp.end) + sw / 2);
            g.fillStyle = p.bt;
            g.font = '800 10.5px ' + MO2;
            g.textAlign = 'center';
            g.fillText(tp.ne, (tx1 + tx2) / 2, y1);
        }
        for (i = 0; i < M.regs.length; i++) {
            var rr = M.regs[i], rx1 = X(rr.start) - sw / 2, rx2 = X(rr.end) + sw / 2, cx = (rx1 + rx2) / 2;
            g.fillStyle = rr.band === 'OCH' ? p.mt : tc(rr.band);
            g.font = '700 9.5px ' + MO2;
            g.textAlign = 'center';
            g.fillText(rr.band === 'OCH' ? 'OCH' : TYLB[rr.band], cx, y2);
        }
        g.font = '600 9px ' + MO2;
        var flabs = ocmAxisLabels(M.regs, M.meta, X, sw, AM.L, AM.L + AM.pw, function (tx2) {
            return g.measureText(tx2).width;
        });
        g.fillStyle = p.tick;
        g.textBaseline = 'top';
        for (var li = 0; li < flabs.length; li++) {
            g.textAlign = flabs[li].al;
            g.fillText(flabs[li].t, flabs[li].x, y3 + 1 + (flabs[li].row || 0) * 11);
        }
    } else {
        for (i = i0; i <= i1; i++) {
            var lx = X(i);
            if (lx < AM.L - 6 || lx > AM.L + AM.pw + 6) continue;
            if (AM.rot) {
                g.save();
                g.translate(lx, 10);
                g.rotate(-Math.PI / 4.2);
                g.textAlign = 'right';
                g.textBaseline = 'top';
                g.fillStyle = p.tick;
                g.font = '700 9.5px ' + MO2;
                g.fillText(M.cats[i], 0, 0);
                g.restore();
            } else {
                g.textAlign = 'center';
                g.textBaseline = 'top';
                g.fillStyle = p.tick;
                g.font = '700 10.5px ' + MO2;
                g.fillText(M.cats[i], lx, 6);
                if (M.two && M.t2[i] && M.t2[i].length) {
                    var rr2 = M.t2[i], show = rr2.length > 5 ? rr2.slice(0, 4).concat(['…+' + (rr2.length - 4)]) : rr2,
                        mw = 0, j2;
                    g.font = '600 9.5px ' + MO2;
                    for (j2 = 0; j2 < show.length; j2++) {
                        var w2 = g.measureText(ab(show[j2])).width;
                        if (w2 > mw) mw = w2;
                    }
                    if (mw <= sw + 30 && mw <= 210) {
                        g.fillStyle = p.name;
                        for (j2 = 0; j2 < show.length; j2++) g.fillText(ab(show[j2]), lx, 20 + j2 * 12);
                    }
                    g.font = '700 10.5px ' + MO2;
                }
            }
        }
    }
}

function draw(g, W, H, M, view, hi, bg, opt) {
    var p = P(), i, j, s, v, showL = !opt || opt.lines !== false, R = dpr(), hbi = opt && opt.hb != null ? opt.hb : -1;
    var lamNoType = M.kind === 'osnrLam';
    var AK = activeLayer(lamNoType), ocm = M.axis === 'ocm';
    var HT = hlNow(lamNoType), HS = opt && opt.hsr != null ? opt.hsr : -1, HK = hkNow();
    var GAK = (AK && AK.indexOf('ga-') === 0) ? AK.slice(3) : null;
    /* LINK / OSNR 图：默认曲线/标记用源色（Target 蓝 / Sim 暖黄，图例颜色层级最高），仅悬浮/点击图例时对应类型置顶调为图例主色；挤压/悬浮排序跟随顶部 C/L 波段顺序（ordBands）
   * LINK / OSNR 图开启 Multi 多线配色（或悬停 Multi 图例预览）时：每条波段线改用波段色系内的独立色阶（baseCol）；源 / 波段图例高亮层级规则保持不变 */
    var linkOrd = !ocm && ordKind(M), multiOn = multiOnM(M);
    for (j = 0; j < M.ser.length; j++) M.ser[j]._i = j;
    if (multiOn) for (j = 0; j < M.ser.length; j++) {
        s = M.ser[j];
        if (s.lk && s.ty) s._mc = multiOf(s);
    }

    function baseCol(ss) {
        return (multiOn && ss._mc) ? ss._mc : ss.c;
    }

    function isHiS(ss) {
        return tyHit(ss, HT) || (ss._i === HS) || (HK && ss.kind === HK) || !!(GAK && ss.ga && ss.ga === GAK);
    }

    /* 颜色规则：仅图例 hover / 点击锁定（HT）时按 C / L / Port 图例主色着色；画布 hover 数据点 / 折线（HS）只置顶圈选强调，保持当前状态默认色（Target / Sim 源色或 Multi 专属色阶），与提示圆点及图例一致 */
    function hiCol(ss) {
        if (tyHit(ss, HT)) return ss.lk ? lnCol(ss.kind, HT, ss.ki == null ? 4 : ss.ki, ss.sub) : tc(HT);
        return baseCol(ss);
    }

    var active = !!HT || HS >= 0 || !!HK || !!GAK;

    function SN(x) {
        return Math.round(x * R) / R;
    }

    g.clearRect(0, 0, W, H);
    g.fillStyle = bg || p.bg;
    g.fillRect(0, 0, W, H);
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.globalAlpha = 1;
    g.setLineDash([]);
    if (M.empty || !M.ser.length) {
        g.fillStyle = p.mt;
        g.font = '700 13px ' + SA2;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(M.empty || t('noData'), W / 2, H / 2);
        return null;
    }
    var N = M.cats.length, a = view.a, b = view.b, sp = Math.max(1e-6, b - a), i0 = Math.max(0, Math.floor(a)),
        i1 = Math.min(N - 1, Math.ceil(b));
    var isBar = M.mode === 'group', mn = Infinity, mx = -Infinity, vals = [];
    for (j = 0; j < M.ser.length; j++) {
        s = M.ser[j];
        if (s.ga && !gaVis(s)) continue;
        for (i = i0; i <= i1; i++) {
            v = s.vals[i];
            if (v == null) continue;
            if (v < mn) mn = v;
            if (v > mx) mx = v;
            vals.push(v);
        }
    }
    if (!isFinite(mn) || !isFinite(mx)) {
        g.fillStyle = p.mt;
        g.font = '700 13px ' + SA2;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(t('eWin'), W / 2, H / 2);
        return null;
    }
    if (isBar) {
        mn = Math.min(mn, 0);
        mx = Math.max(mx, 0);
    }
    if (mn === mx) {
        mn -= 1;
        mx += 1;
    }
    var pad = (mx - mn) * 0.05;
    mn -= pad;
    mx += pad;
    g.font = '700 11.5px ' + MO2;
    var yw = Math.max(g.measureText(fmt(mn)).width, g.measureText(fmt(mx)).width);
    var L = Math.ceil(yw) + 20, Rt = ocm ? 14 : 20, T = ocm ? 26 : 28;
    var pw = W - L - Rt, sw = pw / sp;
    var rot = M.two && sw < 72;
    var phNom = H - T;
    if (pw < 60 || phNom < 80) return null;

    /* xo：11c 全量 Channel λ 图按信道序号在类别宽度内的横向错开比例（其它图无 xo → 列中心） */
    function X(ix, ss) {
        return L + (ix + .5 - a) / sp * pw + (ss && ss.xo ? ss.xo * sw : 0);
    }

    var sc = makeScale(vals, mn, mx, (opt && opt.phNom) || phNom, S.yAd && !isBar && !M.noAdapt, !M.noCtl, M.pfx);
    var ph = Math.max(phNom, sc.usedPh);
    /* OSNR λ 图：同网元内各信道数据点按 yo 纵向错开、顶部还有网元区域标题，需在绘图区顶部 / 底部预留空白，
   * 再将自适应 Y 结果统一压缩映射到 [T+padT, T+ph-padB]，保证最高/最低数据点与数值标签都完整落在显示范围内 */
    var lamPad = null;
    if (lamNoType) {
        var mUp = 0, mDn = 0;
        for (j = 0; j < M.ser.length; j++) {
            s = M.ser[j];
            if (s.cq == null || !s.yo) continue;
            if (-s.yo > mUp) mUp = -s.yo;
            if (s.yo > mDn) mDn = s.yo;
        }
        var mR = S.dot * 1.7 * 1.35 / 2 + 6, labH = 13;
        var padT = Math.ceil(mUp + mR + labH + 25), padB = Math.ceil(mDn + mR + labH + 10);
        var maxPad = ph * 0.5;
        if (padT + padB > maxPad) {
            var pk = maxPad / (padT + padB);
            padT = Math.floor(padT * pk);
            padB = Math.floor(padB * pk);
        }
        lamPad = {padT: padT, padB: padB, ratio: Math.max(0.05, (ph - padT - padB) / ph)};
    }

    function SY(y) {
        return lamPad ? lamPad.padT + y * lamPad.ratio : y;
    }

    /* yo：11c 纵向排列时按信道序号在网元列内的纵向像素偏移（其它图无 yo → 0）；无第二参数调用保持网元中心坐标兼容既有测试/交互 */
    function Y(vv, ss) {
        var yv = T + SY(sc.Y(vv)) + (ss && ss.yo ? ss.yo : 0);
        return yv < T ? T : yv > T + ph ? T + ph : yv;
    }

    var tkRaw = sc.ticks(), tk = [], lastKY = -1e9, foldYs = [], fi, tky;
    for (fi = 0; fi < sc.segs.length; fi++) {
        if (!sc.segs[fi].open) {
            foldYs.push(T + SY(sc.segs[fi].y0), T + SY(sc.segs[fi].y1));
        }
    }
    for (i = 0; i < tkRaw.length; i++) {
        var nearFold = false;
        tky = T + SY(tkRaw[i].y);
        for (fi = 0; fi < foldYs.length; fi++) {
            if (Math.abs(tky - foldYs[fi]) < 4) {
                nearFold = true;
                break;
            }
        }
        if (nearFold) continue;
        if (tky - lastKY >= 12) {
            tk.push({v: tkRaw[i].v, y: SY(tkRaw[i].y)});
            lastKY = tky;
        }
    }

    /* 折线端点标签（LINK 波段/来源 · OSNR 四线 · GA T/S）：与所有数值标签共享 placed 碰撞表（相互避让、互不压盖），可选障碍矩形（如端点数据点）
   * LINK 同一端点上的多组特殊标记按当前优先级自上而下统一成列，并在与端点数据点重叠时自动避开点簇（放在点簇上方或下方） */
    function tagBox(txt) {
        g.font = '800 7.5px ' + MO2;
        return g.measureText(txt).width + 6;
    }

    function tagHit(x, y, w, h, obs) {
        var x1 = x - 1, y1 = y - 1, x2 = x + w + 1, y2 = y + h + 1, q2, b2, i2;
        for (i2 = 0; i2 < placed.length; i2++) {
            q2 = placed[i2];
            if (q2.k === 'L') continue;
            if (x1 < q2.x + q2.w && x2 > q2.x && y1 < q2.y + q2.h && y2 > q2.y) return true;
        }
        if (obs) for (i2 = 0; i2 < obs.length; i2++) {
            b2 = obs[i2];
            if (x1 < b2[2] && x2 > b2[0] && y1 < b2[3] && y2 > b2[1]) return true;
        }
        return false;
    }

    function putTag(x, y, w, txt, col, alpha2) {
        placed.push({x: x - 1, y: y - 1, w: w + 2, h: 11, k: 'T'});
        g.save();
        g.font = '800 7.5px ' + MO2;
        g.globalAlpha = alpha2;
        g.fillStyle = col;
        rrect(g, x, y, w, 9, 3);
        g.fill();
        g.fillStyle = S.theme === 'dark' ? '#06121c' : '#fff';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(txt, x + w / 2, y + 5);
        g.restore();
    }

    function gaTag(px, py, side, txt, col, alpha2, dy2, obs) {
        var wd2 = tagBox(txt), hh2 = 9, dOff = [0], oi, ty3, tx3;
        for (oi = 1; oi <= 12; oi++) dOff.push(-oi * 12, oi * 12);
        tx3 = side < 0 ? px - wd2 - 7 : px + 7;
        if (tx3 < L + 2) tx3 = L + 2;
        if (tx3 + wd2 > L + pw - 2) tx3 = L + pw - 2 - wd2;
        var by3 = py + dy2 - hh2 / 2;
        if (by3 < T + 2) by3 = T + 2;
        if (by3 + hh2 > T + ph - 2) by3 = T + ph - 2 - hh2;
        ty3 = by3;
        for (oi = 0; oi < dOff.length; oi++) {
            ty3 = by3 + dOff[oi];
            if (ty3 < T + 2) ty3 = T + 2;
            if (ty3 + hh2 > T + ph - 2) ty3 = T + ph - 2 - hh2;
            if (!tagHit(tx3, ty3, wd2, hh2, obs)) break;
        }
        putTag(tx3, ty3, wd2, txt, col, alpha2);
    }

    var endObsCache = {};

    function endObs(idx4) {
        if (endObsCache[idx4]) return endObsCache[idx4];
        var arr = [], dr = S.dot * .7 + 2, q5;
        for (q5 = 0; q5 < M.ser.length; q5++) {
            var s5 = M.ser[q5];
            if (s5.ga || s5.noLine) continue;
            var v5 = s5.vals[idx4];
            if (v5 == null) continue;
            var ox5 = X(idx4, s5), oy5 = Y(v5, s5);
            arr.push([ox5 - dr, oy5 - dr, ox5 + dr, oy5 + dr]);
        }
        endObsCache[idx4] = arr;
        return arr;
    }

    function endTags(reqs) {
        if (!reqs.length) return;
        var byIdx = {}, keys = [], q5, r5;
        for (q5 = 0; q5 < reqs.length; q5++) {
            r5 = reqs[q5];
            r5.w = tagBox(r5.txt);
            r5.tx = r5.side < 0 ? r5.px - r5.w - 7 : r5.px + 7;
            if (r5.tx < L + 2) r5.tx = L + 2;
            if (r5.tx + r5.w > L + pw - 2) r5.tx = L + pw - 2 - r5.w;
            if (!byIdx[r5.idx]) {
                byIdx[r5.idx] = [];
                keys.push(r5.idx);
            }
            byIdx[r5.idx].push(r5);
        }
        for (q5 = 0; q5 < keys.length; q5++) {
            var gp2 = byIdx[keys[q5]], obs = endObs(keys[q5]), i3, j3, k3;
            /* 仅当端点数据点坐标重叠（同一 x 且 y 像素重合）时，将重叠点上的多组特殊标记按优先级（现行 C/L 波段顺序 → Target 优先 Sim）排序成列展示；
       * 其余标记按各自数据点/连线位置单独避让摆放（gaTag），不固定整组排在一起 */
            var cls = [];
            for (i3 = 0; i3 < gp2.length; i3++) {
                var r6 = gp2[i3], cl6 = null;
                for (k3 = 0; k3 < cls.length; k3++) {
                    if (Math.abs(cls[k3].py - r6.py) <= 2) {
                        cl6 = cls[k3];
                        break;
                    }
                }
                if (cl6) cl6.reqs.push(r6);
                else cls.push({py: r6.py, reqs: [r6]});
            }
            for (k3 = 0; k3 < cls.length; k3++) {
                var gp3 = cls[k3].reqs, n = gp3.length;
                if (n === 1) {
                    var r0 = gp3[0];
                    gaTag(r0.px, r0.py, r0.side, r0.txt, r0.col, r0.al, r0.dy, obs);
                    continue;
                }
                /* 重叠数据点：该点上的多组特殊标记按顺序自上而下成列（避让点簇与已放置标记） */
                var step = 12, stackH = n * step - 3, cy = 0, dotTop = 1e9, dotBot = -1e9, xOv = false, minX = 1e9,
                    maxX = -1e9;
                for (i3 = 0; i3 < n; i3++) {
                    cy += gp3[i3].py;
                    if (gp3[i3].tx < minX) minX = gp3[i3].tx;
                    if (gp3[i3].tx + gp3[i3].w > maxX) maxX = gp3[i3].tx + gp3[i3].w;
                }
                cy /= n;
                for (i3 = 0; i3 < obs.length; i3++) {
                    var bO = obs[i3];
                    if (bO[1] < dotTop) dotTop = bO[1];
                    if (bO[3] > dotBot) dotBot = bO[3];
                    if (minX < bO[2] && maxX > bO[0]) xOv = true;
                }
                var stackTop;
                if (xOv) {
                    var aTop = dotTop - 6 - stackH, bTop = dotBot + 6, okA = aTop >= T + 2,
                        okB = bTop + stackH <= T + ph - 2;
                    if (okA && okB) stackTop = Math.abs(aTop + stackH / 2 - cy) <= Math.abs(bTop + stackH / 2 - cy) ? aTop : bTop;
                    else if (okA) stackTop = aTop; else if (okB) stackTop = bTop;
                    else stackTop = clamp(cy - stackH / 2, T + 2, T + ph - 2 - stackH);
                } else stackTop = clamp(cy - stackH / 2, T + 2, T + ph - 2 - stackH);
                /* 若与其它已放置标记冲突，整体上下平移避让 */
                var shifts = [0, step, -step, 2 * step, -2 * step, 3 * step, -3 * step, 4 * step, -4 * step, 5 * step, -5 * step, 6 * step, -6 * step];
                for (i3 = 0; i3 < shifts.length; i3++) {
                    var sh = stackTop + shifts[i3];
                    if (sh < T + 2 || sh + stackH > T + ph - 2) continue;
                    var hitS = false;
                    for (j3 = 0; j3 < n && !hitS; j3++) if (tagHit(gp3[j3].tx, sh + j3 * step, gp3[j3].w, 9, null)) hitS = true;
                    if (!hitS) {
                        stackTop = sh;
                        break;
                    }
                }
                for (i3 = 0; i3 < n; i3++) putTag(gp3[i3].tx, stackTop + i3 * step, gp3[i3].w, gp3[i3].txt, gp3[i3].col, gp3[i3].al);
            }
        }
    }

    /* OSNR λ 图（osnrLam）端频标签：每条线在起始位置 / 终点位置标注信道频率（如 186.15·S / 196.05·T），替代 C-Band / L-Band 波段·来源标签
   * 列内等势保序最小位移堆叠（PAVA + 10px 步长）：纵向排列时与 10px 错开的数据点逐一对齐成列，同一端点 Sim 贴近点簇内列、Target 向外侧列；横向排列时合并成频率升序列置于端点簇外侧 */
    function stackCenters(arr, step, minC, maxC) {
        var n = arr.length, bs = [], i7, b7, ys = [], i8, k8, bl;
        for (i7 = 0; i7 < n; i7++) {
            bs.push({sum: arr[i7].py - i7 * step, cnt: 1, lo: i7, hi: i7});
            while (bs.length > 1) {
                b7 = bs.length;
                var a7 = bs[b7 - 2], c7 = bs[b7 - 1];
                if (a7.sum / a7.cnt <= c7.sum / c7.cnt + 1e-9) break;
                a7.sum += c7.sum;
                a7.cnt += c7.cnt;
                a7.hi = c7.hi;
                bs.pop();
            }
        }
        for (i8 = 0; i8 < bs.length; i8++) {
            bl = bs[i8];
            var mn8 = bl.sum / bl.cnt;
            for (k8 = bl.lo; k8 <= bl.hi; k8++) ys[k8] = mn8 + k8 * step;
        }
        if (n) {
            var prev = minC - step;
            for (i8 = 0; i8 < n; i8++) {
                if (ys[i8] < prev + step) ys[i8] = prev + step;
                prev = ys[i8];
            }
            if (ys[n - 1] > maxC) {
                ys[n - 1] = maxC;
                for (i8 = n - 2; i8 >= 0; i8--) if (ys[i8] > ys[i8 + 1] - step) ys[i8] = ys[i8 + 1] - step;
            }
        }
        return ys;
    }

    function lamEndTags() {
        var reqs = [], i9, s9, j9, f9, l9, txt9, al9, col9, q6, r6, k6, r9, dk9;
        for (i9 = 0; i9 < M.ser.length; i9++) {
            s9 = M.ser[i9];
            if (s9.cq == null) continue;
            f9 = -1;
            l9 = -1;
            for (j9 = i0; j9 <= i1; j9++) {
                if (s9.vals[j9] != null) {
                    if (f9 < 0) f9 = j9;
                    l9 = j9;
                }
            }
            if (f9 < 0) continue;
            txt9 = (s9.flab != null ? s9.flab : String(s9.nm).split('·').pop()) + '·' + (s9.kind === 'target' ? 'T' : 'S');
            al9 = (HT && HT !== s9.ty) ? 0.25 : 0.95;
            col9 = (HT && s9.ty === HT) ? hiCol(s9) : baseCol(s9);
            /* 多值线：起始点左侧 + 终点右侧各一枚；单点线（Target 仅 S6）：在点右侧标一枚 */
            if (l9 !== f9) reqs.push({
                idx: f9,
                side: -1,
                px: X(f9, s9),
                py: Y(s9.vals[f9], s9),
                txt: txt9,
                col: col9,
                al: al9,
                kind: s9.kind,
                cq: s9.cq,
                cur: s9.ki === S.cur + 3,
                i: i9
            });
            reqs.push({
                idx: l9,
                side: 1,
                px: X(l9, s9),
                py: Y(s9.vals[l9], s9),
                txt: txt9,
                col: col9,
                al: al9,
                kind: s9.kind,
                cq: s9.cq,
                cur: s9.ki === S.cur + 3,
                i: i9
            });
        }
        if (!reqs.length) return;
        /* 同位置同文本重复标签去重（如 All KEYs 下各 KEY 同值 Target 点完全重叠），优先当前 KEY */
        var uq = {}, dq = [];
        for (i9 = 0; i9 < reqs.length; i9++) {
            r9 = reqs[i9];
            dk9 = r9.idx + '|' + r9.side + '|' + r9.kind + '|' + r9.txt + '|' + Math.round(r9.px) + '|' + Math.round(r9.py);
            if (!uq[dk9]) {
                uq[dk9] = r9;
                dq.push(r9);
            } else if (r9.cur && !uq[dk9].cur) {
                dq[dq.indexOf(uq[dk9])] = r9;
                uq[dk9] = r9;
            }
        }
        reqs = dq;
        for (i9 = 0; i9 < reqs.length; i9++) reqs[i9].w = tagBox(reqs[i9].txt);
        var step5 = 10, minC5 = T + (M.kind === 'osnrLam' ? 25 : 6.5), maxC5 = T + ph - 6.5;
        if (S.lamOrient !== 'h') {
            /* 纵向排列：按 端点列|左右侧|来源 分组，每组一列；列内按点 y 升序保序堆叠；同端点同侧多来源时首组（Sim）贴近数据点，后续列（Target）向外侧顺延 */
            var gs = [], gm = {}, g6, mw, minPx, maxPx, p6, tx6, arr6, ys6, r10, px10;
            for (q6 = 0; q6 < reqs.length; q6++) {
                r6 = reqs[q6];
                k6 = r6.idx + '|' + r6.side + '|' + r6.kind;
                if (!gm[k6]) {
                    gm[k6] = {idx: r6.idx, side: r6.side, kind: r6.kind, reqs: []};
                    gs.push(gm[k6]);
                }
                gm[k6].reqs.push(r6);
            }
            gs.sort(function (a7, b7) {
                return (a7.idx - b7.idx) || (a7.side - b7.side) || ((a7.kind === 'sim' ? 0 : 1) - (b7.kind === 'sim' ? 0 : 1));
            });
            var colUse = {};
            for (q6 = 0; q6 < gs.length; q6++) {
                g6 = gs[q6];
                mw = 0;
                minPx = 1e9;
                maxPx = -1e9;
                for (p6 = 0; p6 < g6.reqs.length; p6++) {
                    if (g6.reqs[p6].w > mw) mw = g6.reqs[p6].w;
                    if (g6.reqs[p6].px < minPx) minPx = g6.reqs[p6].px;
                    if (g6.reqs[p6].px > maxPx) maxPx = g6.reqs[p6].px;
                }
                tx6 = g6.side < 0 ? minPx - mw - 7 : maxPx + 7;
                if (tx6 < L + 2) tx6 = L + 2;
                if (tx6 + mw > L + pw - 2) tx6 = L + pw - 2 - mw;
                var uk = g6.idx + '|' + g6.side, cu = colUse[uk];
                if (cu) {
                    if (g6.side > 0) {
                        tx6 = cu.x2 + 4;
                        if (tx6 + mw > L + pw - 2) tx6 = minPx - mw - 7;
                    } else {
                        tx6 = cu.x1 - 4 - mw;
                        if (tx6 < L + 2) tx6 = maxPx + 7;
                    }
                    if (tx6 < L + 2) tx6 = L + 2;
                    if (tx6 + mw > L + pw - 2) tx6 = L + pw - 2 - mw;
                }
                colUse[uk] = cu ? {x1: Math.min(cu.x1, tx6), x2: Math.max(cu.x2, tx6 + mw)} : {x1: tx6, x2: tx6 + mw};
                arr6 = g6.reqs.slice().sort(function (a7, b7) {
                    return (a7.py - b7.py) || (a7.i - b7.i);
                });
                ys6 = stackCenters(arr6, step5, minC5, maxC5);
                for (p6 = 0; p6 < arr6.length; p6++) {
                    r10 = arr6[p6];
                    px10 = tx6 + (mw - r10.w) / 2;
                    putTag(px10, ys6[p6] - 4.5, r10.w, r10.txt, r10.col, r10.al);
                    ltOut.push({
                        txt: r10.txt,
                        x: px10,
                        y: ys6[p6] - 4.5,
                        w: r10.w,
                        idx: r10.idx,
                        side: r10.side,
                        kind: r10.kind,
                        cq: r10.cq
                    });
                }
            }
            return;
        }
        /* 横向排列：同端点同侧标签合并成一列，列序按信道频率升序（同频 Target 先、Sim 后，与提示行序一致），置于端点簇外侧（起始侧优先簇右、终点侧优先簇左，越界换另一侧） */
        var hcol = {}, hks = [], q7, r11, kk7, n7, mw7, minPx7, maxPx7, sumPy7, p7, tx7, pref7, alt7, cy7, span7, y07,
            r12, yy12, px12;
        for (q7 = 0; q7 < reqs.length; q7++) {
            r11 = reqs[q7];
            kk7 = r11.idx + '|' + r11.side;
            if (!hcol[kk7]) {
                hcol[kk7] = {idx: r11.idx, side: r11.side, reqs: []};
                hks.push(hcol[kk7]);
            }
            hcol[kk7].reqs.push(r11);
        }
        hks.sort(function (a7, b7) {
            return (a7.idx - b7.idx) || (a7.side - b7.side);
        });
        for (q7 = 0; q7 < hks.length; q7++) {
            var hg = hks[q7];
            arr6 = hg.reqs.slice().sort(function (a7, b7) {
                return (a7.cq - b7.cq) || ((a7.kind === 'target' ? 0 : 1) - (b7.kind === 'target' ? 0 : 1));
            });
            n7 = arr6.length;
            mw7 = 0;
            minPx7 = 1e9;
            maxPx7 = -1e9;
            sumPy7 = 0;
            for (p7 = 0; p7 < n7; p7++) {
                if (arr6[p7].w > mw7) mw7 = arr6[p7].w;
                if (arr6[p7].px < minPx7) minPx7 = arr6[p7].px;
                if (arr6[p7].px > maxPx7) maxPx7 = arr6[p7].px;
                sumPy7 += arr6[p7].py;
            }
            pref7 = hg.side < 0 ? maxPx7 + 8 : minPx7 - mw7 - 8;
            alt7 = hg.side < 0 ? minPx7 - mw7 - 8 : maxPx7 + 8;
            tx7 = (pref7 >= L + 2 && pref7 + mw7 <= L + pw - 2) ? pref7 : ((alt7 >= L + 2 && alt7 + mw7 <= L + pw - 2) ? alt7 : pref7);
            if (tx7 < L + 2) tx7 = L + 2;
            if (tx7 + mw7 > L + pw - 2) tx7 = L + pw - 2 - mw7;
            cy7 = sumPy7 / n7;
            span7 = (n7 - 1) * step5;
            y07 = clamp(cy7 - span7 / 2, minC5, Math.max(minC5, maxC5 - span7));
            for (p7 = 0; p7 < n7; p7++) {
                r12 = arr6[p7];
                yy12 = y07 + p7 * step5;
                px12 = tx7 + (mw7 - r12.w) / 2;
                putTag(px12, yy12 - 4.5, r12.w, r12.txt, r12.col, r12.al);
                ltOut.push({
                    txt: r12.txt,
                    x: px12,
                    y: yy12 - 4.5,
                    w: r12.w,
                    idx: r12.idx,
                    side: r12.side,
                    kind: r12.kind,
                    cq: r12.cq
                });
            }
        }
    }

    var force = S.all || !showL || (S.ne.length === 1 && S.single), msp = 46 * (1 - S.den / 100), la = S.la / 100;
    if (ocm) {
        for (i = 0; i < M.regs.length; i++) {
            var r = M.regs[i], x1 = Math.max(L, X(r.start) - sw / 2), x2 = Math.min(L + pw, X(r.end) + sw / 2);
            if (x2 <= x1) continue;
            g.fillStyle = bandCol(r.ne);
            g.fillRect(x1, T, x2 - x1, ph);
        }
        for (i = 0; i < M.regs.length; i++) {
            var r2 = M.regs[i];
            if (!r2.sep) continue;
            var sx = SN(X(r2.start) - sw / 2) + .5 / R;
            g.strokeStyle = p.axis;
            g.lineWidth = 1.2;
            g.setLineDash(r2.sep === 'band' ? [5, 4] : []);
            g.beginPath();
            g.moveTo(sx, T);
            g.lineTo(sx, T + ph);
            g.stroke();
            g.setLineDash([]);
        }
    } else {
        for (i = 0; i < M.regs.length; i++) {
            var r3 = M.regs[i], x3 = Math.max(L, X(r3.start) - sw / 2), x4 = Math.min(L + pw, X(r3.end) + sw / 2);
            if (x4 <= x3) continue;
            g.fillStyle = bandCol(r3.ne);
            g.fillRect(x3, T, x4 - x3, ph);
            g.strokeStyle = p.bb;
            g.lineWidth = 1;
            g.strokeRect(SN(x3) + .5 / R, SN(T) + .5 / R, Math.max(1, SN(x4 - x3) - 1 / R), SN(ph) - 1 / R);
            if (x4 - x3 > 60 && !rot) {
                g.fillStyle = p.bt;
                g.font = '700 10.5px ' + SA2;
                g.textAlign = 'center';
                g.textBaseline = 'top';
                g.fillText(r3.label, (x3 + x4) / 2, T + 6);
            }
        }
    }
    var hatch = null;
    if (sc.closed > 0) {
        try {
            var hc = document.createElement('canvas');
            hc.width = 7;
            hc.height = 7;
            var hg = hc.getContext('2d');
            hg.strokeStyle = p.foldln;
            hg.lineWidth = 1;
            hg.beginPath();
            hg.moveTo(-1, 6);
            hg.lineTo(6, -1);
            hg.moveTo(1, 8);
            hg.lineTo(8, 1);
            hg.stroke();
            hatch = g.createPattern(hc, 'repeat');
        } catch (e) {
            hatch = null;
        }
    }
    for (i = 0; i < sc.segs.length; i++) {
        var sg2 = sc.segs[i], sy0 = T + SY(sg2.y0), sy1 = T + SY(sg2.y1);
        if (!sg2.open) {
            g.fillStyle = p.fold;
            g.fillRect(L, sy0, pw, sy1 - sy0);
            if (hatch) {
                g.globalAlpha = .5;
                g.fillStyle = hatch;
                g.fillRect(L, sy0, pw, sy1 - sy0);
                g.globalAlpha = 1;
            }
            g.strokeStyle = p.foldln;
            g.lineWidth = 1;
            g.setLineDash([5, 4]);
            g.beginPath();
            g.moveTo(L, SN(sy0) + .5 / R);
            g.lineTo(L + pw, SN(sy0) + .5 / R);
            g.moveTo(L, SN(sy1) + .5 / R);
            g.lineTo(L + pw, SN(sy1) + .5 / R);
            g.stroke();
            g.setLineDash([]);
            g.fillStyle = p.mt;
            g.font = '700 9px ' + MO2;
            g.textAlign = 'left';
            g.textBaseline = 'middle';
            g.globalAlpha = .85;
            g.fillText((sg2.b - sg2.a).toFixed(2), L + 6, (sy0 + sy1) / 2);
            g.globalAlpha = 1;
        } else if (sc.adaptive && i < sc.segs.length - 1) {
            g.strokeStyle = p.bb;
            g.lineWidth = 1;
            g.setLineDash([2, 4]);
            g.beginPath();
            g.moveTo(L, SN(sy0) + .5 / R);
            g.lineTo(L + pw, SN(sy0) + .5 / R);
            g.stroke();
            g.setLineDash([]);
        }
    }
    if (hbi >= 0 && hbi < sc.segs.length && sc.adaptive) {
        var hb = sc.segs[hbi], hby0 = T + SY(hb.y0), hby1 = T + SY(hb.y1);
        g.fillStyle = p.hi;
        g.fillRect(2, hby0, L - 4, hby1 - hby0);
        g.fillRect(L, hby0, pw, hby1 - hby0);
    }
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    for (i = 0; i < tk.length; i++) {
        var ty = SN(T + tk[i].y);
        if (ty < T - 1 || ty > T + ph + 1) continue;
        if (S.grid) {
            g.strokeStyle = p.grid;
            g.lineWidth = 1;
            g.beginPath();
            g.moveTo(L, ty + .5 / R);
            g.lineTo(L + pw, ty + .5 / R);
            g.stroke();
        }
        g.fillStyle = p.tick;
        g.font = '700 11.5px ' + MO2;
        g.fillText(fmt(tk[i].v), L - 9, ty);
    }
    if (isBar && mn < 0 && mx > 0) {
        var zy = SN(Y(0));
        g.strokeStyle = p.axis;
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(L, zy + .5 / R);
        g.lineTo(L + pw, zy + .5 / R);
        g.stroke();
    }
    g.fillStyle = p.name;
    g.font = '700 11px ' + MO2;
    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.fillText(M.yn, 6, 7);
    var labs = [], dc = 0, dt = 0, bc = 0, barMeta = null, ltOut = [];
    var placed = [];

    function paintLabels(arr) {
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        arr.sort(function (u, w) {
            /* LINK 挤压排序：按当前 C/L 波段顺序（跟随顶部顺序切换），同波段内 Target 优先于 Sim；其它（Port 等）按原分布位置（自上而下） */
            if (linkOrd) {
                var tu = tyRank(u.ty) - tyRank(w.ty);
                if (tu) return tu;
                if (tyRank(u.ty) < 2) {
                    var su = srcRank(u.kind) - srcRank(w.kind);
                    if (su) return su;
                }
                if (Math.abs(u.y - w.y) > 0.5) return u.y - w.y;
            }
            return w.z - u.z;
        });
        var lob = null;

        function lamObs() {
            if (lob) return lob;
            lob = [];
            for (var q2 = 0; q2 < M.ser.length; q2++) {
                var s2 = M.ser[q2];
                if (s2.cq == null || s2.ga || s2.noLine) continue;
                var dr2 = S.dot * (s2.mul || 1) * .5 + 2.5;
                for (var j2 = i0; j2 <= i1; j2++) {
                    var v2 = s2.vals[j2];
                    if (v2 == null) continue;
                    var px2 = X(j2, s2), py2 = Y(v2, s2);
                    lob.push([px2 - dr2, py2 - dr2, px2 + dr2, py2 + dr2]);
                }
            }
            return lob;
        }

        function tryLab(tx2, ty2, lw2, lh2, extra) {
            var r2 = {x: tx2 - 1, y: ty2 - lh2 / 2 - 1, w: lw2 + 2, h: lh2 + 2, k: 'L'}, w2, q2, b2;
            if (r2.x < L + 1 || r2.x + r2.w > W - 2 || r2.y < 2 || r2.y + r2.h > H - 2) return null;
            for (w2 = 0; w2 < placed.length; w2++) {
                q2 = placed[w2];
                if (r2.x < q2.x + q2.w && r2.x + r2.w > q2.x && r2.y < q2.y + q2.h && r2.y + r2.h > q2.y) return null;
            }
            if (extra) for (w2 = 0; w2 < extra.length; w2++) {
                b2 = extra[w2];
                if (r2.x < b2[2] && r2.x + r2.w > b2[0] && r2.y < b2[3] && r2.y + r2.h > b2[1]) return null;
            }
            return r2;
        }

        for (var q = 0; q < arr.length; q++) {
            var L2 = arr[q];
            g.font = '700 ' + L2.fs + 'px ' + MO2;
            var lw = g.measureText(L2.tx).width, lh = L2.fs + 3, cd = ['right', 'left', 'top', 'bottom'], pr = null, ci,
                rc, tx2, ty2;
            if (L2.lam) {
                /* 11c 信道错开点标签：按信道序号奇偶交替先上/下再左右，并逐层外扩堆叠；同时避开所有 lam 数据点与已放标签 */
                var lob2 = lamObs(),
                    dord = ((L2.cq || 0) % 2) ? ['bottom', 'top', 'right', 'left'] : ['top', 'bottom', 'right', 'left'],
                    di, lay, ext, po;
                for (lay = 0; lay < 6 && !pr; lay++) {
                    ext = lay * (lh + 3);
                    for (di = 0; di < 4 && !pr; di++) {
                        po = dord[di];
                        if (po === 'top') {
                            tx2 = L2.x - lw / 2;
                            ty2 = L2.y - L2.r - 6 - lh / 2 - ext;
                        } else if (po === 'bottom') {
                            tx2 = L2.x - lw / 2;
                            ty2 = L2.y + L2.r + 6 + lh / 2 + ext;
                        } else if (po === 'right') {
                            tx2 = L2.x + L2.r + 6 + ext;
                            ty2 = L2.y;
                        } else {
                            tx2 = L2.x - L2.r - 6 - lw - ext;
                            ty2 = L2.y;
                        }
                        rc = tryLab(tx2, ty2, lw, lh, lob2);
                        if (rc && rc.y < T + 20) rc = null;
                        if (rc) pr = {rc: rc, tx: tx2, ty: ty2};
                    }
                }
            } else {
                for (ci = 0; ci < 4; ci++) {
                    var po2 = cd[ci];
                    if (po2 === 'right') {
                        tx2 = L2.x + L2.r + 6;
                        ty2 = L2.y;
                    } else if (po2 === 'left') {
                        tx2 = L2.x - L2.r - 6 - lw;
                        ty2 = L2.y;
                    } else if (po2 === 'top') {
                        tx2 = L2.x - lw / 2;
                        ty2 = L2.y - L2.r - 6 - lh / 2;
                    } else {
                        tx2 = L2.x - lw / 2;
                        ty2 = L2.y + L2.r + 6 + lh / 2;
                    }
                    rc = tryLab(tx2, ty2, lw, lh, null);
                    if (!rc) continue;
                    pr = {rc: rc, tx: tx2, ty: ty2};
                    break;
                }
            }
            if (!pr) continue;
            placed.push(pr.rc);
            g.lineWidth = 3.2;
            g.strokeStyle = p.halo;
            g.strokeText(L2.tx, pr.tx, pr.ty);
            g.fillStyle = L2.col || p.lab;
            g.fillText(L2.tx, pr.tx, pr.ty);
        }
    }

    function paintSeries(s, top) {
        var md = matchData(s, AK);
        var dim = AK ? (md ? 1 : 0.30) : 1;
        var isHi = isHiS(s);
        var colH = hiCol(s);
        if (showL && !s.noLine) {
            g.strokeStyle = hiCol(s);
            g.lineWidth = S.lw * (top ? 2 : (isHi ? 2 : 1));
            g.setLineDash(s.dash || []);
            g.globalAlpha = la * dim * (active && !isHi && !top ? 0.6 : 1);
            g.lineJoin = 'round';
            g.lineCap = 'round';
            g.beginPath();
            var pen = false;
            for (var j = Math.max(0, i0 - 1); j <= Math.min(N - 1, i1 + 1); j++) {
                var v = s.vals[j];
                if (s.brk && s.brk[j]) pen = false;
                if (v == null) {
                    if (!s.gap) pen = false;
                    continue;
                }
                var xx = X(j, s), yy = Y(v, s);
                if (!pen) {
                    g.moveTo(xx, yy);
                    pen = true;
                } else g.lineTo(xx, yy);
            }
            g.stroke();
            g.setLineDash([]);
            g.globalAlpha = 1;
        }
        if (!s.sym) return;
        var pl = plan(s.vals, i0, i1, sw, force, msp);
        var ad = pl.idx.length > 2600 ? .74 : pl.idx.length > 1200 ? .88 : 1;
        for (var q = 0; q < pl.idx.length; q++) {
            var ji = pl.idx[q], jv = s.vals[ji];
            if (jv == null) continue;
            dt++;
            var labCol = (top || isHi) ? colH : baseCol(s);
            var rad = S.dot * (s.mul || 1) * ad * (top ? 1.35 : (isHi ? 1.4 : 1)) / 2;
            if (ji === hi) rad *= 1.25;
            var cx = X(ji, s), cy2 = Y(jv, s), dia = s.mk === 'dia';
            g.globalAlpha = 1;
            markPath(g, dia, cx, cy2, rad + 2);
            g.fillStyle = p.halo;
            g.fill();
            g.globalAlpha = dim;
            /* LINK 默认数据点用源色（Target 蓝实心 / Sim 暖黄空心）；仅悬浮/点击图例时与折线一起置顶切为对应图例主色；Multi 多线配色时用各自色阶 */
            var dotCol = linkOrd ? ((top || isHi) ? colH : baseCol(s)) : colH;
            markPath(g, dia, cx, cy2, rad);
            if (s.kind === 'target') {
                g.fillStyle = dotCol;
                g.fill();
            } else {
                g.fillStyle = p.halo;
                g.fill();
                g.lineWidth = Math.max(1.8, rad * .5);
                g.strokeStyle = dotCol;
                g.stroke();
            }
            if (top || isHi) {
                markPath(g, dia, cx, cy2, rad + 3.5);
                g.lineWidth = 1.3;
                g.strokeStyle = rgba(dotCol, .5);
                g.stroke();
            }
            if (ji === hi) {
                markPath(g, dia, cx, cy2, rad + 5);
                g.lineWidth = 1.3;
                g.strokeStyle = dotCol;
                g.globalAlpha = .6;
                g.stroke();
            }
            g.globalAlpha = 1;
            dc++;
            if (dim > 0.6 && (ocm ? S.valsO : S.valsL) && labs.length < 4000) labs.push({
                x: cx,
                y: cy2,
                r: rad,
                tx: fmt(jv),
                col: labCol,
                fs: top ? 10 : (isHi ? 10 : 9.5),
                z: s.z + 1 + (top ? 40 : (isHi ? 40 : 0)),
                top: !!top,
                kind: s.kind,
                ty: s.ty,
                lam: s.cq != null ? 1 : 0,
                cq: s.cq || 0
            });
        }
    }

    function paintOls(s, mode) {
        if (!s.ols) return;
        var oc = olsCol(s.kind);
        var xA = X(s.ols.za), xB = X(s.ols.zb);
        var yA = Y(s.ols.m * s.ols.za + s.ols.c), yB = Y(s.ols.m * s.ols.zb + s.ols.c);
        var olsA = +S.olsA;
        if (!isFinite(olsA)) olsA = 0.35;
        if (olsA < 0) olsA = 0;
        if (olsA > 1) olsA = 1;
        var alpha = mode === 'top' ? 1 : (AK && mode !== 'assoc' ? olsA * 0.35 : olsA);
        if (!(alpha > 0)) return;
        var width = mode === 'top' ? 3.6 : 2.6;
        g.setLineDash([]);
        g.lineCap = 'round';
        g.globalAlpha = 1;
        g.strokeStyle = rgba(oc, (mode === 'top' ? 0.26 : (mode === 'assoc' ? 0.10 : 0.08)) * Math.min(1, alpha * 2.2));
        g.lineWidth = mode === 'top' ? 9 : 6;
        g.beginPath();
        g.moveTo(xA, yA);
        g.lineTo(xB, yB);
        g.stroke();
        g.strokeStyle = oc;
        g.globalAlpha = alpha;
        g.lineWidth = width;
        g.beginPath();
        g.moveTo(xA, yA);
        g.lineTo(xB, yB);
        g.stroke();
        g.fillStyle = oc;
        var er = mode === 'top' ? 3.6 : 2.6;
        g.beginPath();
        g.arc(xA, yA, er, 0, TAU);
        g.fill();
        g.beginPath();
        g.arc(xB, yB, er, 0, TAU);
        g.fill();
        if (mode === 'top') {
            g.strokeStyle = resCol();
            g.lineWidth = 1.5;
            g.globalAlpha = .92;
            for (var j = s.ols.za; j <= s.ols.zb; j++) {
                var v = s.vals[j];
                if (v == null) continue;
                var fy = s.ols.m * j + s.ols.c;
                g.beginPath();
                g.moveTo(X(j), Y(v));
                g.lineTo(X(j), Y(fy));
                g.stroke();
            }
            g.globalAlpha = 1;
            var eq = 'ŷ=' + s.ols.c.toFixed(2) + (s.ols.m >= 0 ? '+' : '−') + Math.abs(s.ols.m).toFixed(3) + 'x · R²=' + s.ols.r2.toFixed(3);
            g.font = '800 10px ' + MO2;
            var ew = g.measureText(eq).width + 14;
            var ex = clamp(xA + 8, L + 2, L + pw - ew - 2), ey = clamp(Math.min(yA, yB) - 22, T + 2, T + ph - 18);
            g.fillStyle = rgba(oc, 0.95);
            rrect(g, ex, ey, ew, 16, 5);
            g.fill();
            g.fillStyle = (s.kind === 'sim' || S.theme === 'dark') ? '#06121c' : '#ffffff';
            g.textAlign = 'left';
            g.textBaseline = 'middle';
            g.fillText(eq, ex + 7, ey + 8.5);
        }
        g.globalAlpha = 1;
    }

    /* Gain-tilt / Actual-tilt 叠层：菱形(G)/方形(A) 数据点 + 连线，不受 LINK/OCM 折线开关影响 */
    function paintGA(s, top) {
        var md = matchData(s, AK);
        var dim = AK ? (md ? 1 : 0.22) : 1;
        var isHi = isHiS(s);
        var colH = hiCol(s);
        var pts = s.pts || [];
        if (!pts.length) return;
        var cx = 0, cy2 = 0;

        function gpth(r2) {
            if (s.ga === 'g') {
                g.beginPath();
                g.moveTo(cx, cy2 - r2);
                g.lineTo(cx + r2, cy2);
                g.lineTo(cx, cy2 + r2);
                g.lineTo(cx - r2, cy2);
                g.closePath();
            } else {
                g.beginPath();
                g.rect(cx - r2, cy2 - r2, r2 * 2, r2 * 2);
            }
        }

        g.setLineDash(s.dash || []);
        g.strokeStyle = colH;
        g.lineWidth = top ? 2.8 : (isHi ? 2.4 : 1.8);
        g.globalAlpha = dim * (active && !isHi && !top ? 0.55 : 1);
        g.lineJoin = 'round';
        g.lineCap = 'round';
        g.beginPath();
        var pen = false, q, ji, jv, xx, yy;
        for (q = 0; q < pts.length; q++) {
            ji = pts[q];
            jv = s.vals[ji];
            if (jv == null) continue;
            xx = X(ji);
            yy = Y(jv);
            if (!pen) {
                g.moveTo(xx, yy);
                pen = true;
            } else g.lineTo(xx, yy);
        }
        g.stroke();
        g.setLineDash([]);
        g.globalAlpha = 1;
        for (q = 0; q < pts.length; q++) {
            ji = pts[q];
            jv = s.vals[ji];
            if (jv == null) continue;
            cx = X(ji);
            cy2 = Y(jv);
            var rad = (S.dot * 0.9 + 4) / 2 * (top ? 1.35 : (isHi ? 1.3 : 1));
            g.globalAlpha = 1;
            gpth(rad + 2);
            g.fillStyle = p.halo;
            g.fill();
            g.globalAlpha = dim;
            gpth(rad);
            /* Gain-tilt-S / Actual-tilt-S 用空心点区分（与 T 的实心点对照） */
            if (s.pair === 's') {
                g.fillStyle = p.halo;
                g.fill();
                g.lineWidth = Math.max(1.5, rad * 0.42);
                g.strokeStyle = colH;
                g.stroke();
            } else {
                g.fillStyle = colH;
                g.fill();
                g.lineWidth = 1.2;
                g.strokeStyle = p.halo;
                g.stroke();
            }
            if (top || isHi) {
                g.globalAlpha = dim;
                gpth(rad + 3.5);
                g.lineWidth = 1.3;
                g.strokeStyle = rgba(colH, .55);
                g.stroke();
            }
            g.globalAlpha = 1;
            if (dim > 0.6 && S.valsO && labs.length < 4000) labs.push({
                x: cx,
                y: cy2,
                r: rad + 1.5,
                tx: fmt(jv),
                col: colH,
                fs: top ? 10 : (isHi ? 10 : 9.5),
                z: s.z + 1 + (top ? 40 : (isHi ? 40 : 0)),
                top: !!top,
                kind: s.kind,
                ty: s.ty
            });
        }
    }

    g.save();
    g.beginPath();
    g.rect(L - 3, T - 3, pw + 6, ph + 6);
    g.clip();
    if (!isBar) {
        /* 默认层级：先数据点/折线，OLS 拟合线绘制在最上层；Gain-tilt / Actual-tilt 叠层位于普通数据之上；hover/锁定数据层时该项临时置顶（+40 压过所有默认 z，Port 也置顶），取消后恢复 OLS 置顶 */
        var ord = M.ser.slice().sort(function (u, w) {
            return (u.z + (isHiS(u) ? 40 : 0)) - (w.z + (isHiS(w) ? 40 : 0));
        });
        var olsOn = ocm && S.ols;
        for (i = 0; i < ord.length; i++) {
            s = ord[i];
            if (s.ga && !gaVis(s)) continue;
            if (AK && matchData(s, AK)) continue;
            if (olsOn && s._i === HS) continue;
            if (s.ga) paintGA(s, false); else paintSeries(s, false);
        }
        if (!ocm) {
            if (M.kind === 'osnrLam') {
                /* OSNR λ 图不用 C-Band / L-Band 波段·来源标签，改为每条线首尾的频率标签 */
                lamEndTags();
            } else {
                var grp = {};
                for (i = 0; i < M.ser.length; i++) {
                    s = M.ser[i];
                    if (s.ep || !s.ty || s.noLine) continue;
                    var f2 = -1, l2 = -1;
                    for (j = i0; j <= i1; j++) {
                        if (s.vals[j] != null) {
                            if (f2 < 0) f2 = j;
                            l2 = j;
                        }
                    }
                    if (f2 < 0 || f2 === l2) continue;
                    var gk3 = s.ty + '|' + s.kind;
                    if (!grp[gk3]) grp[gk3] = {ty: s.ty, kind: s.kind, f: f2, l: l2, ser: []};
                    else {
                        if (f2 < grp[gk3].f) grp[gk3].f = f2;
                        if (l2 > grp[gk3].l) grp[gk3].l = l2;
                    }
                    grp[gk3].ser.push(s);
                }
                var gks = [];
                for (var gk4 in grp) if (grp.hasOwnProperty(gk4)) gks.push(gk4);
                /* 端点标签按同一层级排序：按当前 C/L 波段顺序，同波段内 Target 优先于 Sim；其它（Port）最后；排序后的优先级同时决定同端点多标记的统一列顺序 */
                gks.sort(function (a2, b2) {
                    var A = grp[a2], B = grp[b2];
                    return (tyRank(A.ty) - tyRank(B.ty)) || (srcRank(A.kind) - srcRank(B.kind));
                });
                var tagReqsLR = [[], []], gi3, ei, G3, al3, ends3, idx4, rep, repCur, j4, dyE;
                for (gi3 = 0; gi3 < gks.length; gi3++) {
                    G3 = grp[gks[gi3]];
                    al3 = (HT && HT !== G3.ty) ? 0.25 : 0.95;
                    ends3 = [G3.f, G3.l];
                    for (ei = 0; ei < 2; ei++) {
                        idx4 = ends3[ei];
                        rep = null;
                        repCur = false;
                        for (j4 = 0; j4 < G3.ser.length; j4++) {
                            var s4 = G3.ser[j4];
                            if (s4.vals[idx4] == null) continue;
                            var isCur = s4.nm.indexOf('·k' + S.cur + '·') >= 0;
                            if (!rep) {
                                rep = s4;
                                repCur = isCur;
                            } else if (isCur && !repCur) {
                                rep = s4;
                                repCur = true;
                            }
                        }
                        if (!rep) continue;
                        dyE = G3.kind === 'target' ? -8 : 8;
                        if (G3.ty === 'L') dyE += G3.kind === 'target' ? -13 : 13;
                        tagReqsLR[ei].push({
                            idx: idx4,
                            px: X(idx4, rep),
                            py: Y(rep.vals[idx4], rep),
                            side: ei === 0 ? -1 : 1,
                            txt: (G3.kind === 'target' ? 'Target' : 'Sim') + ' ' + TYLB[G3.ty] + ' ' + bandFreq(G3.ty === 'PORT' ? (rep.sub === 'L' ? 'L' : 'C') : G3.ty),
                            col: (HT && G3.ty === HT) ? hiCol(rep) : baseCol(rep),
                            al: al3,
                            dy: dyE
                        });
                    }
                }
                endTags(tagReqsLR[0]);
                endTags(tagReqsLR[1]);
            }
            /* 标记系列（OSNR 四线）：折线首尾标注统一系列名（Target|Sim C-Band|L-Band <频率>） */
            for (i = 0; i < M.ser.length; i++) {
                s = M.ser[i];
                if (!s.ep) continue;
                var f4 = -1, l4 = -1;
                for (j = i0; j <= i1; j++) {
                    if (s.vals[j] != null) {
                        if (f4 < 0) f4 = j;
                        l4 = j;
                    }
                }
                if (f4 < 0) continue;
                var al4 = (AK && !matchData(s, AK)) ? 0.25 : 0.95;
                var dy4 = s.tagDy != null ? s.tagDy : -8;
                var ec4 = hiCol(s);
                gaTag(X(f4), Y(s.vals[f4]), -1, s.ep, ec4, al4, dy4);
                if (l4 !== f4) gaTag(X(l4), Y(s.vals[l4]), 1, s.ep, ec4, al4, dy4);
            }
        }
    } else {
        var bars = M.ser.slice(), nC = bars.length, y0 = Y(clamp(0, mn, mx));
        for (i = i0; i <= i1; i++) {
            var bx = X(i), gw = Math.min(sw * .78, 84), lf = bx - gw / 2, bw = gw / Math.max(1, nC);
            for (j = 0; j < bars.length; j++) {
                s = bars[j];
                v = s.vals[i];
                if (v == null) continue;
                var b2 = lf + j * bw, yv = Y(v), tp2 = Math.min(yv, y0), hh = Math.max(1, Math.abs(yv - y0));
                var isHiB = isHiS(s);
                var demB = active && !isHiB ? 0.25 : 1;
                g.globalAlpha = demB * (s.kind === 'target' ? 1 : .85);
                g.fillStyle = hiCol(s);
                g.fillRect(b2, tp2, Math.max(.8, bw * .86), hh);
                if (isHiB) {
                    g.globalAlpha = 1;
                    g.lineWidth = 1.2;
                    g.strokeStyle = rgba(hiCol(s), .95);
                    g.strokeRect(b2 + .5, tp2 + .5, Math.max(.8, bw * .86) - 1, Math.max(1, hh) - 1);
                }
                g.globalAlpha = 1;
                bc++;
            }
        }
        barMeta = {sw: sw, y0: y0, nC: nC};
    }
    g.restore();
    paintLabels(labs.filter(function (l) {
        return !l.top;
    }));
    /* 默认最高层级：OLS 拟合线绘制在所有数据点/折线与数值文本之上 */
    if (!isBar && ocm && S.ols) {
        g.save();
        g.beginPath();
        g.rect(L - 3, T - 3, pw + 6, ph + 6);
        g.clip();
        for (i = 0; i < ord.length; i++) {
            s = ord[i];
            if (!s.ols) continue;
            if (AK && matchOls(s, AK)) continue;
            if (AK && assocOls(s, AK)) continue;
            paintOls(s, 'base');
        }
        g.restore();
    }
    if (!isBar && (AK || (ocm && S.ols && HS >= 0))) {
        g.save();
        g.beginPath();
        g.rect(L - 3, T - 3, pw + 6, ph + 6);
        g.clip();
        if (AK) {
            if (AK.indexOf('ols-') === 0) {
                for (i = 0; i < M.ser.length; i++) {
                    s = M.ser[i];
                    if (matchOls(s, AK)) paintOls(s, 'top');
                }
            } else {
                /* LINK / OSNR 顶层高亮按 z 序绘制 */
                var topSeq = ordKind(M) ? (ord || M.ser) : M.ser;
                for (i = 0; i < topSeq.length; i++) {
                    s = topSeq[i];
                    if (!matchData(s, AK)) continue;
                    if (ocm && S.ols && s.ols) paintOls(s, 'assoc');
                }
                for (i = 0; i < topSeq.length; i++) {
                    s = topSeq[i];
                    if (!matchData(s, AK)) continue;
                    if (s.ga) {
                        if (gaVis(s)) paintGA(s, true);
                    } else paintSeries(s, true);
                }
            }
        }
        /* OCM 开启 OLS 时，画布 hover 命中的数据点/折线也临时置顶（压过默认置顶的 OLS） */
        if (ocm && S.ols && HS >= 0) {
            for (i = 0; i < M.ser.length; i++) {
                s = M.ser[i];
                if (s._i !== HS) continue;
                if (AK && matchData(s, AK)) continue;
                if (s.ga) {
                    if (gaVis(s)) paintGA(s, true);
                } else paintSeries(s, true);
            }
        }
        g.restore();
        paintLabels(labs.filter(function (l) {
            return l.top;
        }));
    }
    /* Gain-tilt / Actual-tilt 折线端点特殊标记（左侧首点 / 右侧末点，类似 LINK 内部 C-Band / L-Band 标签） */
    if (ocm) {
        for (i = 0; i < M.ser.length; i++) {
            s = M.ser[i];
            if (!s.ga || !gaVis(s)) continue;
            var gpts = s.pts || [], gf = -1, gl = -1, gq, gix2;
            for (gq = 0; gq < gpts.length; gq++) {
                gix2 = gpts[gq];
                if (gix2 < i0 || gix2 > i1) continue;
                if (s.vals[gix2] == null) continue;
                if (gf < 0) gf = gix2;
                gl = gix2;
            }
            if (gf < 0) continue;
            var gal = (!AK || (GAK && GAK === s.ga)) ? 0.95 : 0.25;
            var gdy = s.tagDy != null ? s.tagDy : (s.ga === 'g' ? -8 : 8);
            gaTag(X(gf), Y(s.vals[gf]), -1, s.nm, s.c, gal, gdy);
            if (gl !== gf) gaTag(X(gl), Y(s.vals[gl]), 1, s.nm, s.c, gal, gdy);
        }
    }
    if (hi >= i0 && hi <= i1) {
        var hx = SN(X(hi));
        g.strokeStyle = p.axis;
        g.lineWidth = 1;
        g.setLineDash([4, 4]);
        g.beginPath();
        g.moveTo(hx + .5 / R, T);
        g.lineTo(hx + .5 / R, T + ph);
        g.stroke();
        g.setLineDash([]);
    }
    var by = SN(T + ph) + .5 / R;
    g.strokeStyle = p.axis;
    g.lineWidth = 1.2;
    g.beginPath();
    g.moveTo(L, by);
    g.lineTo(L + pw, by);
    g.moveTo(SN(L) + .5 / R, T);
    g.lineTo(SN(L) + .5 / R, T + ph);
    g.stroke();
    var bands = [];
    var padRatio = lamPad ? lamPad.ratio : 1;
    for (i = 0; i < sc.segs.length; i++) {
        var qq = sc.segs[i], qy0 = T + SY(qq.y0), qy1 = T + SY(qq.y1);
        bands.push({
            y0: qy0,
            y1: qy1,
            open: qq.open,
            key: qq.key,
            a: qq.a,
            b: qq.b,
            ppu: qq.ppu * padRatio,
            cnt: qq.cnt,
            step: qq.open ? sc.stepFor(qq) : 0
        });
    }
    return {
        pxL: L,
        pw: pw,
        pyT: T,
        ph: ph,
        usedPh: sc.usedPh,
        dots: dc,
        total: dt,
        bars: bc,
        all: force,
        ppu: sc.ppu * padRatio,
        closed: sc.closed,
        adaptive: sc.adaptive,
        bands: bands,
        barMeta: barMeta,
        tags: ltOut,
        X: X,
        Y: Y
    };
}

var PE = !!window.PointerEvent, ED = PE ? 'pointerdown' : 'mousedown', EM = PE ? 'pointermove' : 'mousemove',
    EU = PE ? 'pointerup' : 'mouseup', ELV = PE ? 'pointerleave' : 'mouseleave';

function chH(d) {
    return Math.round(((window.innerWidth || 1024) <= 720 ? d.mh * .8 : d.h) * S.hs);
}

function cview(c) {
    var N = Math.max(1, c.M.cats.length), ms = c.M.ms || 8, sp = clamp(c.view.b - c.view.a, Math.min(ms, N), N),
        a = clamp(c.view.a, 0, N - sp);
    c.view = {a: a, b: a + sp};
}

function sched(c) {
    if (c.raf) return;
    c.raf = raf(function () {
        c.raf = 0;
        c.render();
    });
}

function szoom(c) {
    if (!c.zb || !c.M) return;
    var N = Math.max(1, c.M.cats.length);
    c.zw.style.left = (c.view.a / N * 100) + '%';
    c.zw.style.width = ((c.view.b - c.view.a) / N * 100) + '%';
}

function mkzoom(c) {
    var b = document.createElement('div');
    b.className = 'zs';
    b.innerHTML = '<div class="zw"><i class="zh l"></i><i class="zh r"></i></div>';
    c.wrap.appendChild(b);
    c.zb = b;
    c.zw = b.querySelector('.zw');
    var md = null, sx = 0, va = 0, vb = 0;
    keepL(c, b, ED, function (e) {
        e.preventDefault();
        e.stopPropagation();
        var cn = String(e.target.className);
        md = cn.indexOf('zh l') >= 0 ? 'l' : cn.indexOf('zh r') >= 0 ? 'r' : 'm';
        sx = e.clientX;
        va = c.view.a;
        vb = c.view.b;
        if (PE) {
            try {
                b.setPointerCapture(e.pointerId);
            } catch (x) {
            }
        }
    });
    keepL(c, window, EM, function (e) {
        if (md === null || !c.M) return;
        var N = Math.max(1, c.M.cats.length), tw = Math.max(1, b.clientWidth), d = (e.clientX - sx) / tw * N,
            ms = c.M.ms || 8;
        if (md === 'm') {
            var sp = vb - va, a = clamp(va + d, 0, N - sp);
            c.view = {a: a, b: a + sp};
        } else if (md === 'l') c.view = {a: clamp(va + d, 0, vb - ms), b: vb};
        else c.view = {a: va, b: clamp(vb + d, va + ms, N)};
        cview(c);
        sched(c);
        szoom(c);
    });
    keepL(c, window, EU, function () {
        md = null;
    });
}

function tipHTML(head, sub, rows, mcol, actS) {
    var p = P(), u = S.theme === 'light',
        h = '<div style="font:800 12px ' + MO2 + ';color:' + p.tick + ';margin-bottom:5px">' + esc(head) + (sub ? '<div style="font:600 10.5px ' + MO2 + ';color:' + p.name + ';margin-top:3px">' + esc(sub) + '</div>' : '') + '</div>',
        i;
    for (i = 0; i < rows.length; i++) {
        var s = rows[i].s, m = rows[i].m;
        /* LINK / OSNR 行圆点默认用源色（与图例 Target 蓝实心 / Sim 琥珀空心一致），数值沿用系列类型色；Multi 多线配色开启时随各线专属色阶 */
        var mc = mcol ? multiOf(s) : null;
        var dc = mc || ((s.lk && srcKey(s)) ? fc(srcKey(s)) : s.c);
        var act = !!actS && s === actS;
        var dot = s.ga
            ? '<span style="width:10px;height:10px;background:' + s.c + ';flex:none;' + (s.ga === 'g' ? 'transform:rotate(45deg);margin:0 1px' : '') + '"></span>'
            : (s.mk === 'dia'
                ? '<span style="width:9px;height:9px;background:' + dc + ';flex:none;transform:rotate(45deg);margin:0 2px"></span>'
                : '<span style="width:11px;height:11px;border-radius:50%;background:' + (s.kind === 'target' ? dc : p.halo) + ';border:2.6px solid ' + dc + ';flex:none"></span>');
        var rw = '<div style="display:flex;align-items:center;gap:7px;line-height:1.65">' + dot + '<span style="color:' + p.tick + ';font-size:11.5px">' + esc(rows[i].dn || s.nm) + '</span><b style="margin-left:auto;font:800 12px ' + MO2 + ';padding-left:14px;color:' + (mc || s.c) + '">' + fmt(rows[i].v) + '</b></div>';
        if (m && m.nm) rw += '<div style="font:600 10.5px ' + MO2 + ';color:' + p.name + ';margin:0 0 3px 18px">' + esc(m.nm) + ' · ' + esc(m.mt || '') + '</div>';
        if (rows[i].o) rw += '<div style="font:700 10.5px ' + MO2 + ';color:' + olsCol(rows[i].s.kind) + ';margin:0 0 3px 18px">OLS ŷ=' + fmt(rows[i].o) + ' · resid ' + sgn(rows[i].v - rows[i].o) + '</div>';
        /* 当前悬浮/图例确定的数据点对应行加特殊背景高亮（颜色随该点圆点色）；其余行套同一 .tiprow 内边距保持排版稳定 */
        h += '<div class="tiprow' + (act ? ' act' : '') + '"' + (act ? ' style="background:' + rgba(dc, u ? 0.16 : 0.26) + ';box-shadow:inset 0 0 0 1px ' + rgba(dc, u ? 0.55 : 0.65) + '"' : '') + '>' + rw + '</div>';
    }
    return h;
}

function placeTip(c, mx, my) {
    var e = c.tip;
    e.style.display = 'block';
    var W = c.pv.clientWidth, H = c.pv.clientHeight, tw = e.offsetWidth, th = e.offsetHeight, lx = mx + 18,
        ly = my - th - 14;
    if (lx + tw > W - 6) lx = mx - tw - 18;
    if (lx < 6) lx = 6;
    if (ly < 6) ly = my + 20;
    if (ly + th > H - 6) ly = Math.max(6, H - th - 6);
    e.style.left = Math.round(lx) + 'px';
    e.style.top = Math.round(ly) + 'px';
}

function bandAt(g, y) {
    if (!g || !g.bands) return -1;
    for (var i = 0; i < g.bands.length; i++) if (y >= g.bands[i].y0 && y <= g.bands[i].y1) return i;
    return -1;
}

function toggleBand(c, idx) {
    var g = c.geom;
    if (!g || !g.adaptive || idx < 0 || idx >= g.bands.length) return;
    var b = g.bands[idx];
    S.yAll = false;
    S.yOv[b.key] = !b.open;
    BSIG = '';
    toast(tf(b.open ? 'tFold' : 'tUnfold', (b.b - b.a).toFixed(2)));
    save();
    dotsOnly();
}

function bind(c) {
    var cv = c.cv, down = false, lx = 0, moved = false;
    c.hser = -1;
    c.scrollY = 0;
    keepL(c, c.pv, 'scroll', function () {
        c.scrollY = c.pv.scrollTop;
        if (c.tip) c.tip.style.display = 'none';
    });
    keepL(c, cv, ED, function (e) {
        down = true;
        moved = false;
        lx = e.offsetX;
        if (PE) {
            try {
                cv.setPointerCapture(e.pointerId);
            } catch (x) {
            }
        }
        if (c.M && c.M.zoom) c.tip.style.display = 'none';
    });
    keepL(c, cv, EM, function (e) {
        var g = c.geom, x = e.offsetX, y = e.offsetY;
        if (down && c.M && c.M.zoom && g) {
            var dx = x - lx;
            lx = x;
            if (Math.abs(dx) > 2) moved = true;
            if (dx) {
                var sp = c.view.b - c.view.a, sh = dx / g.pw * sp;
                c.view = {a: c.view.a - sh, b: c.view.b - sh};
                cview(c);
                sched(c);
                szoom(c);
            }
            return;
        }
        if (!g || !c.M || c.M.empty) {
            if (c.hover !== -1 || c.hb !== -1 || c.hser !== -1) {
                c.hover = -1;
                c.hb = -1;
                c.hser = -1;
                c.tip.style.display = 'none';
                sched(c);
            }
            cv.style.cursor = 'default';
            return;
        }
        if (x < g.pxL && y >= g.pyT && y <= g.pyT + g.ph) {
            var bi = bandAt(g, y);
            cv.style.cursor = g.adaptive ? 'pointer' : 'default';
            if (c.hover !== -1) {
                c.hover = -1;
                sched(c);
            }
            if (c.hser !== -1) {
                c.hser = -1;
                sched(c);
            }
            if (bi !== c.hb) {
                c.hb = bi;
                sched(c);
            }
            if (bi >= 0) {
                var b = g.bands[bi], sp2 = (b.b - b.a).toFixed(2);
                c.tip.innerHTML = '<div style="font:800 12px ' + MO2 + ';color:' + P().tick + '">' + fmt(b.a) + ' … ' + fmt(b.b) + ' dB</div><div style="font:600 11.5px ' + SA2 + ';color:' + P().name + ';margin-top:4px">' + esc(g.adaptive ? tf(b.open ? 'yTipFold' : 'yTipUnfold', sp2) : t('yTipLin')) + (b.open ? ' · ' + b.ppu.toFixed(0) + ' px/dB · ' + b.step + ' dB' : '') + '</div>';
                placeTip(c, x, y);
            } else c.tip.style.display = 'none';
            return;
        }
        if (c.hb !== -1) {
            c.hb = -1;
            sched(c);
        }
        var fb = bandAt(g, y);
        if (x < g.pxL || x > g.pxL + g.pw || y < g.pyT || y > g.pyT + g.ph) {
            if (c.hover !== -1 || c.hser !== -1) {
                c.hover = -1;
                c.hser = -1;
                c.tip.style.display = 'none';
                sched(c);
            }
            cv.style.cursor = 'default';
            return;
        }
        var N = c.M.cats.length, sp3 = c.view.b - c.view.a,
            ix = clamp(Math.round(c.view.a + (x - g.pxL) / g.pw * sp3 - .5), 0, N - 1);
        if (c.hover !== ix) {
            c.hover = ix;
            sched(c);
        }
        var M = c.M, hs2 = -1, i2, AKh = activeLayer(M.kind === 'osnrLam');
        if (M.mode === 'group' && g.barMeta) {
            var bm = g.barMeta, bx2 = g.X(ix), gw2 = Math.min(bm.sw * .78, 84), lf2 = bx2 - gw2 / 2,
                bw2 = gw2 / Math.max(1, bm.nC);
            for (i2 = 0; i2 < M.ser.length; i2++) {
                var seB = M.ser[i2];
                if (seB.ga && !gaVis(seB)) continue;
                var vb2 = seB.vals[ix];
                if (vb2 == null) continue;
                var x1b = lf2 + i2 * bw2, x2b = x1b + Math.max(.8, bw2 * .86);
                if (x < x1b - 1 || x > x2b + 1) continue;
                var yv2 = g.Y(vb2), t2b = Math.min(yv2, bm.y0), h2b = Math.max(1, Math.abs(yv2 - bm.y0));
                if (y >= t2b - 2 && y <= t2b + h2b + 2) {
                    hs2 = i2;
                    break;
                }
            }
        } else {
            var bestD = 11;
            if (ordKind(c.M)) {
                /* LINK / OSNR 重叠点命中：视觉重叠（≤2px）时按当前 C/L 波段顺序统一命中（跟随顶部顺序切换，同波段内 Target 优先 Sim），否则取最近点 */
                var cands = [];
                for (i2 = 0; i2 < M.ser.length; i2++) {
                    var seL = M.ser[i2], vvL = seL.vals[ix];
                    if (vvL == null) continue;
                    if (seL.ga && !gaVis(seL)) continue;
                    var dxL = Math.abs(g.X(ix, seL) - x), dyL = Math.abs(g.Y(vvL, seL) - y);
                    if (dyL >= 11) continue;
                    /* 错开点（11c 信道）：按点到指针的二维距离取最近一簇，簇内再按波段 / 源层级；重叠点（≤2px）等价于原优先级排序 */
                    var dL = Math.sqrt(dxL * dxL + dyL * dyL);
                    cands.push({i: i2, dx: dxL, dy: dyL, d: dL, r: tyRank(seL.ty) * 8 + srcRank(seL.kind), s: seL});
                }
                if (cands.length) {
                    /* 图例指定（hover / 点击锁定波段或源）：命中优先归属当前高亮层的序列，与视觉置顶一致 */
                    if (AKh) {
                        var candA = cands.filter(function (q2) {
                            return matchData(q2.s, AKh);
                        });
                        if (candA.length) cands = candA;
                    }
                    var minD = 1e9, ci2;
                    for (ci2 = 0; ci2 < cands.length; ci2++) if (cands[ci2].d < minD) minD = cands[ci2].d;
                    var near = cands.filter(function (q2) {
                        return q2.d <= minD + 2;
                    });
                    near.sort(function (a2, b2) {
                        return (a2.r - b2.r) || (a2.d - b2.d) || (a2.dx - b2.dx) || (a2.dy - b2.dy);
                    });
                    hs2 = near[0].i;
                }
            } else {
                var bestAK = 11, hsAK = -1;
                for (i2 = 0; i2 < M.ser.length; i2++) {
                    var se = M.ser[i2], vv2 = se.vals[ix];
                    if (vv2 == null) continue;
                    if (se.ga && !gaVis(se)) continue;
                    var dy2 = Math.abs(g.Y(vv2) - y);
                    if (dy2 < bestD) {
                        bestD = dy2;
                        hs2 = i2;
                    }
                    if (AKh && dy2 < bestAK && matchData(se, AKh)) {
                        bestAK = dy2;
                        hsAK = i2;
                    }
                }
                if (hsAK >= 0) hs2 = hsAK;
            }
            if (hs2 < 0) {
                var bd2 = 6, bdAK = 6, hsAK2 = -1;
                for (i2 = 0; i2 < M.ser.length; i2++) {
                    var se2 = M.ser[i2];
                    if (se2.noLine) continue;
                    if (se2.ga && !gaVis(se2)) continue;
                    for (var jj = Math.max(0, ix - 1); jj < ix + 1; jj++) {
                        var v1 = se2.vals[jj], v2 = se2.vals[jj + 1];
                        if (v1 == null || v2 == null) continue;
                        var dd = segDist(x, y, g.X(jj, se2), g.Y(v1, se2), g.X(jj + 1, se2), g.Y(v2, se2));
                        if (dd < bd2) {
                            bd2 = dd;
                            hs2 = i2;
                        }
                        if (AKh && dd < bdAK && matchData(se2, AKh)) {
                            bdAK = dd;
                            hsAK2 = i2;
                        }
                    }
                }
                if (hsAK2 >= 0) hs2 = hsAK2;
            }
        }
        if (hs2 !== c.hser) {
            c.hser = hs2;
            sched(c);
        }
        cv.style.cursor = hs2 >= 0 ? 'pointer' : ((fb >= 0 && g.adaptive && !g.bands[fb].open) ? 'pointer' : (c.M.zoom ? 'grab' : 'default'));
        var head = M.cats[ix] || '', sub = '', rows = [], i3;
        if (M.two && M.t2[ix] && M.t2[ix].length) sub = M.t2[ix].map(ab).join(' · ');
        if (M.meta) {
            var mm = M.meta[ix];
            if (mm && mm.f !== undefined) {
                var ochR = mm.och ? srOf(mm.ne + '.OCH', mm.band) : null;
                head = mm.ne + ' · ' + (mm.och ? (ochR && ochR.nm ? ochR.nm : 'OCH ' + chShort(mm.f) + ' ' + chBand(mm.f)) : (mm.band === 'L' ? 'L-Band' : mm.band === 'C' ? 'C-Band' : '')) + ' · ' + head + ' THz';
                sub = '';
            } else if (mm) {
                head = mm.ne;
                sub = '';
            }
        } else if (M.kind === 'osnr') head = 'S6 · KEY ' + head;
        else if (M.kind === 'osnrAll') {
            head = 'S6 · ' + head + ' THz';
            sub = (M.t2[ix] ? M.t2[ix].map(ab).join(' · ') + ' · ' : '') + 'OSNR';
        } else if (M.kind === 'osnrLam') head = head + ' · OSNR';
        for (i3 = 0; i3 < M.ser.length; i3++) {
            var se3 = M.ser[i3];
            if (se3.ga && !gaVis(se3)) continue;
            if (se3.vals[ix] != null) {
                rows.push({
                    s: se3,
                    v: se3.vals[ix],
                    dn: dispNm(se3, M, ix),
                    m: se3.meta && se3.meta[ix],
                    o: (se3.ols && ix >= se3.ols.za && ix <= se3.ols.zb) ? (se3.ols.m * ix + se3.ols.c) : null
                });
            }
        }
        if (!rows.length) {
            c.tip.style.display = 'none';
            return;
        }
        /* LINK / OSNR 悬浮提示排序：按当前 C/L 波段顺序（跟随顶部顺序切换）统一排序，同波段内 Target 优先于 Sim；其它数据点按原分布位置（自上而下）
     * OSNR λ 图（osnrLam）提示行序跟随图上点的空间排列，避免列表与图面方向相反造成误读：纵向（默认 · 自下而上由小到大）→ 列表自上而下由大到小；横向（自左向右由小到大）→ 列表自上而下由小到大 */
        if (ordKind(M)) {
            for (i3 = 0; i3 < rows.length; i3++) rows[i3].i = i3;
            var lamDesc = M.kind === 'osnrLam' && S.lamOrient !== 'h';
            rows.sort(function (a2, b2) {
                if (M.kind === 'osnrLam' && a2.s.cq != null && b2.s.cq != null) {
                    var cq3 = lamDesc ? (b2.s.cq - a2.s.cq) : (a2.s.cq - b2.s.cq);
                    if (cq3) return cq3;
                }
                var r2 = tyRank(a2.s.ty) - tyRank(b2.s.ty);
                if (r2) return r2;
                if (tyRank(a2.s.ty) < 2) {
                    var r1 = srcRank(a2.s.kind) - srcRank(b2.s.kind);
                    if (r1) return r1;
                }
                if (Math.abs(b2.v - a2.v) > 1e-9) return b2.v - a2.v;
                return a2.i - b2.i;
            });
        }
        /* Gain-tilt / Actual-tilt 行靠前，避免多 KEY 时被 12 行上限截断 */
        if (rows.length > 12) rows = rows.filter(function (r2) {
            return !!r2.s.ga;
        }).concat(rows.filter(function (r2) {
            return !r2.s.ga;
        }));
        /* 当前悬浮/命中的数据点（图例指定时优先归属高亮层）必在提示中展示并高亮：超出 12 行上限时移至首行 */
        var actS = (c.hser >= 0 && c.hser < M.ser.length) ? M.ser[c.hser] : null, actRow = null, ia;
        if (actS) {
            for (ia = 0; ia < rows.length; ia++) if (rows[ia].s === actS) {
                actRow = rows[ia];
                break;
            }
        }
        if (actRow && rows.length > 12) {
            var ai = rows.indexOf(actRow);
            if (ai > 0) {
                rows.splice(ai, 1);
                rows.unshift(actRow);
            }
        }
        var extra = rows.length > 12 ? rows.length - 12 : 0;
        c.tip.innerHTML = tipHTML(head, sub, rows.slice(0, 12), multiOnM(M), actRow ? actRow.s : null) + (extra ? '<div style="color:' + P().name + ';font-size:10.5px;margin-top:4px">… ' + extra + '</div>' : '');
        placeTip(c, x, y);
    });
    keepL(c, window, EU, function () {
        down = false;
    });
    keepL(c, cv, 'click', function (e) {
        if (moved) return;
        var g = c.geom;
        if (!g || !g.adaptive) return;
        var x = e.offsetX, y = e.offsetY, bi = bandAt(g, y);
        if (bi < 0) return;
        if (x < g.pxL || !g.bands[bi].open) toggleBand(c, bi);
    });
    keepL(c, cv, ELV, function () {
        if (!down) {
            c.hover = -1;
            c.hb = -1;
            c.hser = -1;
            c.tip.style.display = 'none';
            cv.style.cursor = 'default';
            sched(c);
        }
    });

    function wheelFn(e) {
        if (!c.M || !c.M.zoom || !c.geom) return;
        e.preventDefault();
        var g = c.geom, N = Math.max(1, c.M.cats.length), sp = c.view.b - c.view.a, f = e.deltaY > 0 ? 1.18 : 1 / 1.18,
            ns = clamp(sp * f, Math.min(c.M.ms || 8, N), N);
        var rect = cv.getBoundingClientRect();
        var ox = e.clientX - rect.left;
        var an = c.view.a + (ox - g.pxL) / g.pw * sp, a = an - (an - c.view.a) * ns / sp;
        c.view = {a: a, b: a + ns};
        cview(c);
        sched(c);
        szoom(c);
    }

    keepL(c, cv, 'wheel', wheelFn, {passive: false});
    if (c.cvX) keepL(c, c.cvX, 'wheel', wheelFn, {passive: false});

    function dblFn() {
        if (!c.M || !c.M.zoom) return;
        c.view = {a: 0, b: Math.max(1, c.M.cats.length)};
        c.render();
        szoom(c);
    }

    keepL(c, cv, 'dblclick', dblFn);
    if (c.cvX) keepL(c, c.cvX, 'dblclick', dblFn);
}

function buildDeltaTable() {
    var host = el('dtable');
    if (!host) {
        var cw = el('ch-link');
        if (cw && cw.parentNode) {
            host = document.createElement('div');
            host.className = 'dtw';
            host.id = 'dtable';
            cw.parentNode.appendChild(host);
        } else return;
    }
    var L = vpos(), p = P();
    if (!L.length || S.src.indexOf('tg') < 0 || S.src.indexOf('sm') < 0) {
        host.innerHTML = '';
        return;
    }
    /* 固定内部行槽位：按展示顺序（默认 PORT → L → C，可切换）取当前可见类型，保证各列同类型数据水平对齐 */
    var slots = [], i, j, k, q2, OTS = ordTypes(), BDS = ['C', 'L'];
    var ciC = bandCi('C'), ciL = bandCi('L');
    for (j = 0; j < OTS.length; j++) if (S.types.indexOf(OTS[j]) >= 0) slots.push(OTS[j]);
    if (!slots.length) slots = OTS.slice();
    var mid = Math.floor(slots.length / 2);

    function ph() {
        return '<span class="cl ph">&nbsp;</span>';
    }

    function lineHTML(ln) {
        if (!ln) return ph();
        if (ln.t === 'OCH') {
            /* OCH 行与 C/L 行同构：明确带波段字母，避免首末列出现无归属的裸数值 */
            var eOC = p.err[eb(Math.abs(ln.d))];
            return '<span class="cl" style="color:' + tc(ln.bd) + ';background:' + rgba(eOC, 0.10) + '"><b>' + ln.bd + '</b> ' + sgn(ln.d) + '</span>';
        }
        if (ln.t === 'PORT' && ln.pair) {
            /* 光层 Port：同一槽位并排给出 L / C 两波段 Δ（顺序随展示顺序，默认 L 在前、C 在后），每个子值带波段字母，悬停查看完整说明 */
            var mx = 0, ps = '', tip = '', pn = 0, pi, pl;
            for (pi = 0; pi < ln.pair.length; pi++) {
                pl = ln.pair[pi];
                if (Math.abs(pl.d) > mx) mx = Math.abs(pl.d);
            }
            var eP = p.err[eb(mx)];
            for (pi = 0; pi < ln.pair.length; pi++) {
                pl = ln.pair[pi];
                if (pn) {
                    ps += '/';
                    tip += ' · ';
                }
                ps += '<span class="ppb" style="color:' + tc(pl.b) + '"><b>' + pl.b + '</b> ' + sgn(pl.d) + '</span>';
                tip += pl.b + ': ' + sgn(pl.d);
                pn++;
            }
            return '<span class="cl pp" title="' + esc(tip) + '" style="color:' + tc('PORT') + ';background:' + rgba(eP, 0.10) + '"><b>P</b> <span>' + ps + '</span></span>';
        }
        var ec = p.err[eb(Math.abs(ln.d))], tcol = tc(ln.t);
        var letter = ln.t === 'PORT' ? 'P' : ln.t;
        return '<span class="cl" style="color:' + tcol + ';background:' + rgba(ec, 0.10) + '"><b>' + letter + '</b> ' + sgn(ln.d) + '</span>';
    }

    var h = '<div class="dcap">' + esc(tf('dtCap', chShort(CHLIST[ciC].f), chShort(CHLIST[ciL].f))) + '</div><table class="dlt"><thead><tr><th class="rh">' + esc(t('thV')) + '</th>';
    for (i = 0; i < L.length; i++) {
        var pos0 = L[i], t20 = posT2(pos0);
        h += '<th>' + esc(pos0.t1);
        var show0 = t20.length > 4 ? t20.slice(0, 3).concat(['…+' + (t20.length - 3)]) : t20;
        for (q2 = 0; q2 < show0.length; q2++) h += '<span class="h2">' + esc(ab(show0[q2])) + '</span>';
        h += '</th>';
    }
    h += '</tr></thead><tbody>';
    for (k = 0; k < KEYS.length; k++) {
        var ki = KEYS[k] + 3;
        h += '<tr><td class="rh">' + (KEYS[k] > 0 ? '+' + KEYS[k] : KEYS[k]) + '</td>';
        for (i = 0; i < L.length; i++) {
            var pos = L[i], cell = {}, bi2, bd2, ci2;
            if (pos.an) {
                /* OCH：C / L 两波段各取本波段信道与本波段表（各占一个 solo 槽位，颜色区分波段） */
                for (bi2 = 0; bi2 < 2; bi2++) {
                    bd2 = BDS[bi2];
                    ci2 = bd2 === 'C' ? ciC : ciL;
                    var tv0 = svAt('tg', ci2, pos.id, ki), xv0 = svAt('sm', ci2, pos.id, ki);
                    if (tv0 != null && xv0 != null) cell[bd2] = {t: 'OCH', d: xv0 - tv0, bd: bd2};
                }
            } else {
                for (j = 0; j < OTS.length; j++) {
                    var T = OTS[j];
                    if (S.types.indexOf(T) < 0) continue;
                    if (T === 'PORT') {
                        /* 光层 Port 行：C / L 两波段各自取数后合并为一个 P 双值槽位 */
                        var pslot = psk(pos, 'PORT');
                        if (!pslot) continue;
                        var pair = [], bi3, bd3, ci3, OB3 = ordBands();
                        for (bi3 = 0; bi3 < OB3.length; bi3++) {
                            bd3 = OB3[bi3];
                            ci3 = bd3 === 'C' ? ciC : ciL;
                            var tvP = svAt('tg', ci3, pslot, ki), xvP = svAt('sm', ci3, pslot, ki);
                            if (tvP != null && xvP != null) pair.push({b: bd3, d: xvP - tvP});
                        }
                        if (pair.length) cell.PORT = {t: 'PORT', pair: pair};
                    } else {
                        /* C / L 行：电层位置按各自波段取端口行与对应信道（C：2SIG/2A/M1D1 + C 表；L：1SIG/1A/M33D33 + L 表） */
                        var slot = null, elec = 0;
                        if (pos.mask === 'P') {
                            slot = pos.ne + '.PORT.' + pos.dir;
                            elec = 1;
                        } else if (pos.mask === 'E') {
                            slot = pos.slot;
                            elec = 1;
                        } else slot = psk(pos, T);
                        if (!slot) continue;
                        var ci4 = T === 'C' ? ciC : ciL;
                        var t2 = svAt('tg', ci4, slot, ki), x2 = svAt('sm', ci4, slot, ki);
                        if (t2 != null && x2 != null) cell[T] = {t: T, d: x2 - t2, elec: elec};
                    }
                }
            }
            var out = [], has = false;
            for (j = 0; j < slots.length; j++) {
                var ln2 = cell[slots[j]];
                if (ln2) has = true;
                out.push(lineHTML(ln2));
            }
            if (!has) out[mid] = '<span class="cl solo" style="color:' + p.mt + '">—</span>';
            h += '<td>' + out.join('') + '</td>';
        }
        h += '</tr>';
    }
    h += '</tbody></table>';
    host.innerHTML = h;
}

/* ===== OCM 总图下方：Gain-tilt / Actual-tilt 表格（S2–S5 × L/C × T/S，可二次修改与重置） ===== */
function gaTblHTML() {
    var GK = gaKey(), ord = ordBands(), h = '', i, j, b, ne, band, v, si, sub;
    h = '<div class="dcap gacap">' + esc(t('dtCapG')) + '<button class="mini" id="ogrst" type="button" title="' + esc(t('gaResetTip')) + '">' + esc(t('gaReset')) + '</button></div>';
    h += '<table class="dlt gat"><thead><tr><th class="rh gth" colspan="2" rowspan="2">' + esc(t('thTilt')) + '</th>';
    for (i = 0; i < GA_NES.length; i++) h += '<th class="gane" colspan="' + ord.length + '">' + GA_NES[i] + '</th>';
    h += '</tr><tr>';
    for (i = 0; i < GA_NES.length; i++) for (j = 0; j < ord.length; j++) {
        var bd = ord[j];
        h += '<th class="gab" data-b="' + bd + '" style="color:' + tc(bd) + '">' + TYLB[bd] + '</th>';
    }
    h += '</tr></thead><tbody>';
    /* 行分组（参考 S2–S5 面板）：Gain-tilt T/S 共用同一份数据（存储键 g）；Actual-tilt T=Target(OLS) / S=Sim(OLS) 各自独立（at / as） */
    var groups = [
        {nm: 'gaG', subs: [['t', 'g'], ['s', 'g']]},
        {nm: 'gaA', subs: [['t', 'at'], ['s', 'as']]}
    ];
    for (i = 0; i < groups.length; i++) {
        for (si = 0; si < groups[i].subs.length; si++) {
            sub = groups[i].subs[si];
            h += '<tr>';
            if (si === 0) h += '<td class="rh ggrp" rowspan="' + groups[i].subs.length + '">' + esc(t(groups[i].nm)) + '</td>';
            h += '<td class="gsub ' + sub[0] + '" title="' + (sub[0] === 't' ? 'Target' : 'Sim') + '">' + sub[0].toUpperCase() + '</td>';
            for (j = 0; j < GA_NES.length; j++) for (b = 0; b < ord.length; b++) {
                ne = GA_NES[j];
                band = ord[b];
                v = gaVal(sub[1], ne, band, GK);
                h += '<td class="gac"><input class="gav' + (gaHasEd(sub[1], ne, band) ? ' mod' : '') + '" data-k="' + sub[1] + '|' + ne + '|' + band + '" data-p="' + sub[0] + '" value="' + esc(gaTxt(v, sub[1])) + '" placeholder="—"></td>';
            }
            h += '</tr>';
        }
    }
    return h + '</tbody></table>';
}

function gaTableWire(host) {
    if (host._gw) return;
    host._gw = 1;
    gOn(host, 'change', function (e) {
        var inp = e.target && e.target.closest ? e.target.closest('.gav') : null;
        if (!inp) return;
        var ps = String(inp.dataset.k || '').split('|');
        if (ps.length !== 3) return;
        var kind = ps[0], ne = ps[1], band = ps[2], k = ne + '|' + band;
        if (kind !== 'g' && kind !== 'at' && kind !== 'as') return;
        if (!S.gaEd || typeof S.gaEd !== 'object') S.gaEd = {g: {}, at: {}, as: {}};
        if (!S.gaEd[kind]) S.gaEd[kind] = {};
        var tx = String(inp.value).trim();
        if (tx === '') {
            delete S.gaEd[kind][k];
            toast(t('tGaResetOne'));
        } else {
            var nv = parseFloat(tx);
            if (!isFinite(nv)) {
                inp.value = gaTxt(gaVal(kind, ne, band), kind);
                return;
            }
            S.gaEd[kind][k] = nv;
            toast(tf('tGaEd', t(kind === 'g' ? 'gaG' : kind === 'at' ? 'gaAT' : 'gaAS'), ne + '·' + band, gaTxt(nv, kind)));
        }
        reOcm();
    });
    gOn(host, 'click', function (e) {
        var b = e.target && e.target.closest ? e.target.closest('#ogrst') : null;
        if (!b) return;
        var had = S.gaEd && ((S.gaEd.g && Object.keys(S.gaEd.g).length) || (S.gaEd.at && Object.keys(S.gaEd.at).length) || (S.gaEd.as && Object.keys(S.gaEd.as).length) || (S.gaEd.a && Object.keys(S.gaEd.a).length));
        S.gaEd = {g: {}, at: {}, as: {}};
        reOcm();
        toast(had ? t('tGaReset') : t('gaResetNone'));
    });
}

function buildGaTable() {
    var host = el('otable');
    if (!host) {
        var cw = el('ch-ocm');
        if (cw && cw.parentNode) {
            host = document.createElement('div');
            host.className = 'dtw';
            host.id = 'otable';
            cw.parentNode.appendChild(host);
        } else return;
    }
    gaTableWire(host);
    host.innerHTML = gaTblHTML();
}

/* 仅重建 OCM 图表 + Gain/Actual 表格（不重建 LINK 图表） */
function reOcm() {
    for (var i = 0; i < DEFS.length; i++) {
        var d = DEFS[i];
        if (d.kind !== 'ocmAll' && d.kind !== 'ocmKey') continue;
        var c = CH[d.id];
        if (c && c.mounted) safe(function () {
            c.rebuild();
        }, 'chart');
    }
    safe(buildGaTable, 'otable');
    safeStats();
    save();
}

function bandHostWire(host) {
    if (host._bw) return;
    host._bw = 1;
    host.addEventListener('change', function (e) {
        var s = e.target.closest ? e.target.closest('.bst') : null;
        if (!s) return;
        var key = s.dataset.k, v = s.value;
        var storeKey = (host._pfx || '') + key;
        var band = null, bb = host._bands || [], i2;
        for (i2 = 0; i2 < bb.length; i2++) if (bb[i2].key === key) band = bb[i2];
        var unfolded = false;
        if (v === 'auto') {
            delete S.bandStep[storeKey];
        } else {
            S.bandStep[storeKey] = {s: parseFloat(v), a: band ? band.a : null, b: band ? band.b : null};
            if (band && !band.open) {
                S.yAll = false;
                S.yOv[key] = true;
                unfolded = true;
            }
        }
        s.blur();
        BSIG = '';
        save();
        markBands();
        dotsOnly();
        toast(tf('tBandStep', key, v === 'auto' ? t('auto') : v) + (unfolded ? ' · ' + t('tBandUnfold') : ''));
    });
    host.addEventListener('click', function (e) {
        var f = e.target.closest ? e.target.closest('.fold') : null;
        if (!f) return;
        var key = f.dataset.k;
        S.yAll = false;
        var cur = null, i2, src = (host._bands || []);
        for (i2 = 0; i2 < src.length; i2++) if (src[i2].key === key) cur = src[i2];
        var open = cur ? !cur.open : true;
        S.yOv[key] = open;
        f.blur();
        BSIG = '';
        save();
        markBands();
        dotsOnly();
        if (cur) toast(tf(open ? 'tUnfold' : 'tFold', (cur.b - cur.a).toFixed(2)));
    });
    host.addEventListener('dblclick', function (e) {
        var r = e.target.closest ? e.target.closest('.rg') : null;
        if (!r) return;
        var storeKey = (host._pfx || '') + r.dataset.k;
        if (S.bandStep[storeKey]) {
            delete S.bandStep[storeKey];
            BSIG = '';
            save();
            markBands();
            dotsOnly();
            toast(tf('tBandAuto', r.dataset.k));
        }
    });
}

function buildBandHost(host, bands, pfx) {
    if (!host) return false;
    host._bands = bands;
    host._pfx = pfx || '';
    if (host.contains(document.activeElement)) {
        markBands();
        return false;
    }
    bandHostWire(host);
    if (!bands || !bands.length) {
        host.innerHTML = '<span class="cap">' + esc(t('bandWait')) + '</span>';
        return true;
    }
    var h = '', i;
    for (i = 0; i < bands.length; i++) {
        var b = bands[i];
        var storeKey = host._pfx + b.key;
        var cur = S.bandStep[storeKey];
        var curV = (cur && isFinite(cur.s)) ? String(cur.s) : 'auto';
        h += '<span class="bchip' + (b.open ? '' : ' closed') + '"><span class="rg" data-k="' + esc(b.key) + '" title="' + fmt(b.a) + '…' + fmt(b.b) + '">' + fmt(b.a) + '…' + fmt(b.b) + '</span>';
        if (b.open) h += '<span class="pp">' + b.ppu.toFixed(0) + 'px/dB</span>';
        h += '<select class="bst" data-k="' + esc(b.key) + '">';
        h += '<option value="auto"' + (curV === 'auto' ? ' selected' : '') + '>' + esc(t('auto')) + '</option>';
        var opts = ['2', '1', '0.5', '0.25', '0.1', '0.05', '0.02', '0.01', '0.005', '0.002', '0.001'], j;
        for (j = 0; j < opts.length; j++) h += '<option value="' + opts[j] + '"' + (curV === opts[j] ? ' selected' : '') + '>' + opts[j] + '</option>';
        h += '</select><button class="fold" data-k="' + esc(b.key) + '" title="' + esc(tf(b.open ? 'yTipFold' : 'yTipUnfold', (b.b - b.a).toFixed(2))) + '">' + (b.open ? '⤡' : '⤢') + '</button></span>';
    }
    host.innerHTML = h;
    return true;
}

function markBands() {
    if (BANDQ) return;
    BANDQ = raf(function () {
        BANDQ = 0;
        renderBandPanel();
    });
}

function renderBandPanel() {
    buildBandHost(el('bchips'), BANDS, '');
    buildBandHost(el('bchipsO'), BANDS_O, 'O:');
    buildBandHost(el('bchipsN'), BANDS_N, 'LAM:');
}

function mkChart(d) {
    var wrap = el('ch-' + d.id);
    var c = {
        def: d,
        wrap: wrap,
        mounted: false,
        life: [],
        view: {a: 0, b: 1},
        hover: -1,
        hb: -1,
        hser: -1,
        scrollY: 0,
        M: null,
        cv: null,
        cvX: null,
        pv: null,
        g: null,
        gx: null,
        tip: null,
        zb: null,
        zw: null,
        geom: null,
        raf: 0,
        err: null,
        fs: false,
        home: null,
        homeNext: null
    };
    c.mount = function () {
        if (c.mounted) return;
        c.mounted = true;
        c.home = wrap.parentNode;
        c.homeNext = wrap.nextSibling;
        wrap.innerHTML = '';
        var pv = document.createElement('div');
        pv.className = 'pv';
        var cv = document.createElement('canvas');
        cv.className = 'cv';
        pv.appendChild(cv);
        var tp = document.createElement('div');
        tp.className = 'tip';
        pv.appendChild(tp);
        var cvx = document.createElement('canvas');
        cvx.className = 'cvx';
        wrap.appendChild(pv);
        wrap.appendChild(cvx);
        wrap.style.height = 'auto';
        c.pv = pv;
        c.cv = cv;
        c.cvX = cvx;
        c.g = cv.getContext('2d');
        c.gx = cvx.getContext('2d');
        c.tip = tp;
        if (!c.g) {
            wrap.innerHTML = '<div class="wait">Canvas 2D unsupported</div>';
            return;
        }
        try {
            bind(c);
        } catch (e) {
        }
        c.rebuild();
    };

    function sizeCanvas(cv2, g2, Wpx, Hpx, r) {
        var bw = Math.max(320, Math.round(Wpx * r)), bh = Math.max(20, Math.round(Hpx * r));
        if (cv2.width !== bw || cv2.height !== bh) {
            cv2.width = bw;
            cv2.height = bh;
        }
        cv2.style.width = (bw / r) + 'px';
        cv2.style.height = (bh / r) + 'px';
        g2.setTransform(r, 0, 0, r, 0, 0);
        return {w: bw / r, h: bh / r};
    }

    c.render = function () {
        if (!c.mounted || !c.M || !c.g) return;
        var bd = el('bd-' + d.id);
        try {
            var r = dpr();
            if (!c.M.ser.length || c.M.empty) {
                c.pv.style.height = '170px';
                c.pv.style.overflowY = 'hidden';
                var W0 = c.pv.clientWidth || c.wrap.clientWidth || 960;
                var s0 = sizeCanvas(c.cv, c.g, W0, 170, r);
                c.geom = draw(c.g, s0.w, s0.h, c.M, c.view, c.hover, null, {
                    lines: linesOn(c.M),
                    hb: c.hb,
                    hsr: c.hser
                });
                c.pv.scrollTop = 0;
                var s0x = sizeCanvas(c.cvX, c.gx, W0, 8, r);
                c.gx.clearRect(0, 0, s0x.w, s0x.h);
                if (bd) bd.innerHTML = serCount(c.M) + ' ' + t('series') + ' · ' + t('empty');
                if (c.fs && el('fsbd')) el('fsbd').innerHTML = bd ? bd.innerHTML : '';
                return;
            }
            var W = c.pv.clientWidth || c.wrap.clientWidth || 960;
            var AM = axisMetrics(c.M, c.view, W);
            var ZH = 24;
            var totalAvail = c.fs ? Math.max(340, (c.wrap.clientHeight || 660)) : chH(d);
            var VpAvail = Math.max(240, totalAvail - AM.axisH - ZH);
            var phNom = Math.max(120, VpAvail - AM.T);
            var usedPh = plotUsedPh(c.M, AM, phNom);
            var Hp = AM.T + usedPh;
            var pvH = Math.min(Hp, VpAvail);
            c.pv.style.height = pvH + 'px';
            c.pv.style.overflowY = (Hp > VpAvail + 2) ? 'auto' : 'hidden';
            var s1 = sizeCanvas(c.cv, c.g, W, Hp, r);
            c.geom = draw(c.g, s1.w, s1.h, c.M, c.view, c.hover, null, {
                lines: linesOn(c.M),
                hb: c.hb,
                hsr: c.hser,
                phNom: phNom
            });
            var s2 = sizeCanvas(c.cvX, c.gx, W, AM.axisH, r);
            drawAxis(c.gx, s2.w, s2.h, c.M, c.view, AM, null);
            c.pv.scrollTop = c.scrollY || 0;
            c.err = null;
            var tx;
            if (!c.geom) tx = serCount(c.M) + ' ' + t('series') + ' · ' + t('empty');
            else {
                tx = serCount(c.M) + ' ' + t('series') + ' · <b>' + (c.geom.bars > 0 ? c.geom.bars : c.geom.dots) + '</b> ' + (c.geom.bars > 0 ? t('barsW') : t('dotsW'));
                if (c.geom.bars === 0) tx += '/' + c.geom.total + (c.geom.all ? ' · ' + t('allW') : '');
                tx += ' · <b>' + c.geom.ppu.toFixed(0) + '</b> px/dB';
                if (c.geom.closed > 0) tx += ' · <span class="do">' + c.geom.closed + '⤡</span>';
                if (!linesOn(c.M)) tx += ' · <span class="do">' + t('dotsOnly') + '</span>';
                if (Hp > VpAvail + 2) tx += ' · <span class="do">↕' + Math.round(Hp) + 'px</span>';
            }
            if (bd) bd.innerHTML = tx;
            if (c.fs && el('fsbd')) el('fsbd').innerHTML = tx;
            if (d.id === 'link' && c.geom) {
                el('yinfo').textContent = c.geom.adaptive ? tf('yInfo', c.geom.ppu.toFixed(0), c.geom.bands.length, c.geom.closed, Math.round(c.geom.ph)) : tf('yInfoLin', c.geom.ppu.toFixed(0), Math.round(c.geom.ph));
                BANDS = c.geom.bands;
                markBands();
                safe(buildDeltaTable, 'dtable');
            }
            if (d.id === 'ocm' && c.geom) {
                BANDS_O = c.geom.bands;
                markBands();
            }
            if (d.id === 'osnrm' && c.geom) {
                BANDS_N = c.geom.bands;
                markBands();
            }
        } catch (e) {
            c.err = e.message;
            try {
                c.g.setTransform(1, 0, 0, 1, 0, 0);
                c.g.clearRect(0, 0, c.cv.width, c.cv.height);
                c.g.fillStyle = '#ff6b86';
                c.g.font = '700 13px monospace';
                c.g.textAlign = 'left';
                c.g.textBaseline = 'top';
                c.g.fillText(t('rerr') + ': ' + e.message, 14, 16);
            } catch (x) {
            }
            if (bd) bd.textContent = t('rerr');
            if (window.__dg) window.__dg('chart ' + d.id + ': ' + e.message);
        }
    };
    c.rebuild = function () {
        if (!c.mounted) return;
        try {
            var pv2 = c.M, pn = pv2 ? pv2.cats.length : 0,
                fr = pv2 && pv2.zoom && pn ? {a: c.view.a / pn, b: c.view.b / pn} : null;
            c.M = build(d);
            var N = Math.max(1, c.M.cats.length);
            c.view = c.M.zoom && fr ? {a: fr.a * N, b: fr.b * N} : {a: 0, b: N};
            cview(c);
            if (c.M.zoom && !c.zb) mkzoom(c);
            if (c.zb) c.zb.style.display = c.M.zoom ? '' : 'none';
            c.cv.style.touchAction = c.M.zoom ? 'none' : 'pan-y';
            c.hover = -1;
            c.hb = -1;
            c.hser = -1;
            c.tip.style.display = 'none';
            c.render();
            szoom(c);
            var off = (d.kind === 'linkKey' || d.kind === 'ocmKey') && S.keys.indexOf(d.key) < 0,
                cd = el('card-' + d.id);
            if (cd) {
                if (off) cd.classList.add('off'); else cd.classList.remove('off');
            }
        } catch (e) {
            c.err = e.message;
            c.M = nm(d.kind);
            c.M.empty = t('merr') + ': ' + e.message;
            c.geom = null;
            try {
                c.render();
            } catch (x) {
            }
            var bd = el('bd-' + d.id);
            if (bd) bd.textContent = t('merr');
            if (window.__dg) window.__dg('build ' + d.id + ': ' + e.message);
        }
    };
    return c;
}

function png(c) {
    if (!c || !c.mounted || !c.M) {
        toast(t('tNot'));
        return;
    }
    try {
        var r = dpr(), W = c.pv.clientWidth || c.wrap.clientWidth;
        var AM = axisMetrics(c.M, c.view, W);
        var Hp = c.cv.height / r;
        var sc = 3, cv = document.createElement('canvas');
        cv.width = Math.round(W * sc);
        cv.height = Math.round((Hp + AM.axisH) * sc);
        var g = cv.getContext('2d');
        g.setTransform(sc, 0, 0, sc, 0, 0);
        var phNom = Math.max(120, (Hp - AM.T));
        draw(g, W, Hp, c.M, c.view, -1, P().exp, {
            lines: linesOn(c.M),
            hb: -1,
            hsr: -1,
            phNom: phNom
        });
        g.save();
        g.translate(0, Hp);
        drawAxis(g, W, AM.axisH, c.M, c.view, AM, P().exp);
        g.restore();
        var a = document.createElement('a');
        a.href = cv.toDataURL('image/png');
        a.download = 'case1_' + c.def.id + '.png';
        a.click();
        toast(tf('tExport', c.def.n));
    } catch (e) {
        toast(t('tExpFail'));
    }
}

function safe(fn, label) {
    try {
        fn();
    } catch (e) {
        if (window.__dg) window.__dg((label || 'render') + ': ' + (e && e.message ? e.message : e));
    }
}

function reCharts() {
    for (var i = 0; i < DEFS.length; i++) {
        var c = CH[DEFS[i].id];
        if (c && c.mounted) safe(function () {
            c.rebuild();
        }, 'chart');
    }
}

function safeStats() {
    safe(stats, 'stats');
}

function reAll() {
    safe(texts, 'texts');
    reCharts();
    safe(buildDeltaTable, 'dtable');
    safe(buildGaTable, 'otable');
    safeStats();
    save();
}

function dotsOnly() {
    for (var i = 0; i < DEFS.length; i++) {
        var c = CH[DEFS[i].id];
        if (c && c.mounted) sched(c);
    }
    save();
    clrT(DOT_T);
    DOT_T = setT(function () {
        safe(buildDeltaTable, 'dtable');
        safeStats();
    }, 180);
}

function sy() {
    return window.scrollY || window.pageYOffset || 0;
}

function dmin() {
    if (pin || hov) return false;
    if (fsOn) return true;
    return sy() > 150;
}

function paintRs() {
    var e = el('rs');
    if (!e) return;
    var d = el('deck');
    if (d && d.classList.contains('min')) {
        var h = '<span class="swb"><i style="background:' + fc('tg') + '"></i>Target</span><span class="swb"><i class="ring" style="border-color:' + fc('sm') + '"></i>Sim</span>';
        h += '<span class="nb2">C ' + chShort(S.chC) + ' · L ' + chShort(S.chL) + ' THz</span>';
        h += '<span class="nb2">' + S.ne.join(' ') + '</span>';
        h += '<span class="nb2">' + ordTypes().filter(function (x) {
            return S.types.indexOf(x) >= 0;
        }).map(function (x) {
            return TYLB[x];
        }).join('/') + '</span>';
        h += '<span class="nb2">KEY ' + S.keys.map(function (k) {
            return k > 0 ? '+' + k : k;
        }).join(',') + '</span>';
        h += '<span>▾ ' + t('collapsed') + '</span>';
        e.innerHTML = h;
    } else e.textContent = RS_LINE;
}

function deckApply() {
    var d = el('deck');
    if (!d) return;
    var mn = dmin(), fl = !d.classList.contains('infs') && (sy() > 150 || fsOn);
    d.classList.toggle('min', mn);
    d.classList.toggle('flt', fl);
    var g = el('dt2');
    if (g) g.textContent = mn ? '▾' : '▴';
    paintRs();
    clrT(DT);
    DT = setT(deckH, 320);
}

function srcCount(kind) {
    var c = CH['link'];
    if (!c || !c.M) return 0;
    var n = 0;
    for (var i = 0; i < c.M.ser.length; i++) if (c.M.ser[i].kind === kind) n++;
    return n;
}

function srcSVGs(kind) {
    var p = P();
    /* OSNR λ 图（osnrLam）Target 固定仅 S6 单点，图内为实心菱形：图例同步改用菱形图标（无线段），与图面一致；其余图保持线 + 实心圆 */
    var tIc = kind === 'osnrLam'
        ? '<svg width="14" height="12" viewBox="0 0 14 12"><path d="M7 1.5 L11.5 6 L7 10.5 L2.5 6 Z" fill="currentColor"/></svg>'
        : '<svg width="34" height="12" viewBox="0 0 34 12"><line x1="1" y1="6" x2="33" y2="6" stroke="currentColor" stroke-width="2.4"/><circle cx="17" cy="6" r="4.4" fill="currentColor"/></svg>';
    return '<span class="srci" data-k="target" style="color:' + fc('tg') + '">' + tIc + 'Target</span>' +
        '<span class="srci" data-k="sim" style="color:' + fc('sm') + '"><svg width="34" height="12" viewBox="0 0 34 12"><line x1="1" y1="6" x2="33" y2="6" stroke="currentColor" stroke-width="2.4" stroke-dasharray="7 4"/><circle cx="17" cy="6" r="4" fill="' + p.halo + '" stroke="currentColor" stroke-width="2.4"/></svg>Sim</span>';
}

function srcTipEl() {
    var e = el('srctip');
    if (!e) {
        e = document.createElement('div');
        e.id = 'srctip';
        document.body.appendChild(e);
    }
    return e;
}

function wireSrc(host) {
    var its = host.querySelectorAll('.srci');
    for (var q = 0; q < its.length; q++) (function (bn) {
        var k = bn.dataset.k;
        bn.addEventListener('mouseenter', function () {
            HOK = k;
            bn.classList.add('hot');
            dotsOnly();
            var tip = srcTipEl();
            var cnt = srcCount(k);
            tip.innerHTML = esc(t(k === 'target' ? 'srcTipT' : 'srcTipS')) + (cnt ? ' · ' + cnt + ' ' + t('series') : '');
            tip.style.display = 'block';
        });
        bn.addEventListener('mousemove', function (e) {
            var tip = srcTipEl();
            tip.style.left = (e.clientX + 14) + 'px';
            tip.style.top = (e.clientY + 16) + 'px';
        });
        bn.addEventListener('mouseleave', function () {
            bn.classList.remove('hot');
            if (HOK === k) HOK = null;
            dotsOnly();
            srcTipEl().style.display = 'none';
        });
        bn.addEventListener('click', function () {
            S.hlK = (S.hlK === k) ? null : k;
            HOK = null;
            srcTipEl().style.display = 'none';
            sync();
            dotsOnly();
            save();
            toast(S.hlK ? tf('tHi', S.hlK === 'target' ? 'Target' : 'Sim') : t('tHiOff'));
        });
    })(its[q]);
}

function lgChipsHTML(noPort) {
    var tip = esc(t('lgTip'));
    /* OCM / OSNR 无 PORT 数据，图例仅保留 C-Band / L-Band */
    return (noPort ? '' : '<button class="lgd" data-h="PORT" title="' + tip + '"><i style="background:' + tc('PORT') + '"></i>Port</button>') +
        '<button class="lgd" data-h="C" title="' + tip + '"><i style="background:' + tc('C') + '"></i>C-Band</button>' +
        '<button class="lgd" data-h="L" title="' + tip + '"><i style="background:' + tc('L') + '"></i>L-Band</button>';
}

function multiChipHTML(kind) {
    var tip = esc(t('multiTip'));
    return '<button class="lgd multc' + (S.multi ? ' on' : '') + '" data-m="' + kind + '" title="' + tip + '"><i></i>Multi</button>';
}

/* OSNR 全信道图图例：折线显隐开关（默认仅圆点，C / L 两波段之间不连线） */
function lineChipHTML() {
    var tip = esc(t('lineLgTip'));
    return '<button class="lgd lnc' + (S.linesA ? ' on' : '') + '" data-la="1" title="' + tip + '" aria-pressed="' + (S.linesA ? 'true' : 'false') + '"><i></i>' + esc(t('lineLg')) + '</button>';
}

/* 11c 全量 Channel λ 图例：网元内部信道排列方式切换（纵向排列默认 / 横向排列） */
function lamOrientHTML() {
    var tip = esc(t('lamOrientTip')), vOn = S.lamOrient !== 'h';
    return '<button class="lgd lamc' + (vOn ? ' on' : '') + '" data-lo="v" title="' + tip + '" aria-pressed="' + (vOn ? 'true' : 'false') + '"><span class="lbt">↕ ' + esc(t('lamV')) + '</span></button>' +
        '<button class="lgd lamc' + (vOn ? '' : ' on') + '" data-lo="h" title="' + tip + '" aria-pressed="' + (vOn ? 'false' : 'true') + '"><span class="lbt">↔ ' + esc(t('lamH')) + '</span></button>';
}

function olsChipsHTML() {
    var tip = esc(t('olsTip'));
    return '<button class="lgd olsc" data-o="tg" title="' + tip + '"><i></i>OLS·T</button>' +
        '<button class="lgd olsc" data-o="sm" title="' + tip + '"><i></i>OLS·S</button>';
}

function gaChipsHTML() {
    var tip = esc(t('gaTip'));
    return '<button class="lgd gac" data-g="g" title="' + tip + '"><i></i>Gain-tilt</button>' +
        '<button class="lgd gac" data-g="a" title="' + tip + '"><i></i>Actual-tilt</button>';
}

function wireChips(host, allowBand) {
    var lgs = host.querySelectorAll('.lgd[data-h]');
    for (var q = 0; q < lgs.length; q++) (function (bn) {
        bn.addEventListener('click', function () {
            S.hlT = S.hlT === bn.dataset.h ? null : bn.dataset.h;
            sync();
            dotsOnly();
            toast(S.hlT ? tf('tHi', TYLB[S.hlT]) : t('tHiOff'));
        });
        bn.addEventListener('mouseenter', function () {
            if (!allowBand && S.types.indexOf(bn.dataset.h) < 0) return;
            HOVTY = bn.dataset.h;
            bn.classList.add('hot');
            dotsOnly();
        });
        bn.addEventListener('mouseleave', function () {
            bn.classList.remove('hot');
            if (HOVTY !== bn.dataset.h) return;
            HOVTY = null;
            dotsOnly();
        });
    })(lgs[q]);
    var ols = host.querySelectorAll('.olsc');
    for (q = 0; q < ols.length; q++) (function (bn) {
        bn.addEventListener('mouseenter', function () {
            HOL = bn.dataset.o;
            bn.classList.add('hot');
            dotsOnly();
        });
        bn.addEventListener('mouseleave', function () {
            bn.classList.remove('hot');
            if (HOL !== bn.dataset.o) return;
            HOL = null;
            dotsOnly();
        });
        bn.addEventListener('click', function () {
            S.hlO = (S.hlO === bn.dataset.o) ? null : bn.dataset.o;
            HOL = null;
            sync();
            dotsOnly();
            save();
            toast(S.hlO ? tf('tOlsHi', S.hlO === 'tg' ? 'Target' : 'Sim') : t('tOlsHiOff'));
        });
    })(ols[q]);
    var gas = host.querySelectorAll('.gac');
    for (q = 0; q < gas.length; q++) (function (bn) {
        bn.addEventListener('mouseenter', function () {
            HOVGA = bn.dataset.g;
            bn.classList.add('hot');
            dotsOnly();
        });
        bn.addEventListener('mouseleave', function () {
            bn.classList.remove('hot');
            if (HOVGA !== bn.dataset.g) return;
            HOVGA = null;
            dotsOnly();
        });
        bn.addEventListener('click', function () {
            S.hlG = (S.hlG === bn.dataset.g) ? null : bn.dataset.g;
            HOVGA = null;
            sync();
            dotsOnly();
            save();
            toast(S.hlG ? tf('tHi', t(S.hlG === 'g' ? 'gaG' : 'gaA')) : t('tHiOff'));
        });
    })(gas[q]);
    var mcs = host.querySelectorAll('.multc');
    for (q = 0; q < mcs.length; q++) (function (bn) {
        var mk = bn.dataset.m;
        bn.addEventListener('mouseenter', function () {
            HOVM = mk;
            bn.classList.add('hot');
            dotsOnly();
        });
        bn.addEventListener('mouseleave', function () {
            bn.classList.remove('hot');
            if (HOVM !== mk) return;
            HOVM = null;
            dotsOnly();
        });
        bn.addEventListener('click', function () {
            S.multi = !S.multi;
            HOVM = null;
            sync();
            dotsOnly();
            save();
            toast(t(S.multi ? 'tMultiOn' : 'tMultiOff'));
        });
    })(mcs[q]);
    var lncs = host.querySelectorAll('.lgd.lnc');
    for (q = 0; q < lncs.length; q++) (function (bn) {
        bn.addEventListener('click', function () {
            S.linesA = !S.linesA;
            sync();
            dotsOnly();
            save();
            toast(t(S.linesA ? 'tLinesOn' : 'tLinesOff'));
        });
    })(lncs[q]);
    var lamc = host.querySelectorAll('.lgd.lamc');
    for (q = 0; q < lamc.length; q++) (function (bn) {
        bn.addEventListener('click', function () {
            var lv = bn.dataset.lo === 'h' ? 'h' : 'v';
            if (S.lamOrient === lv) return;
            S.lamOrient = lv;
            BSIG = '';
            sync();
            reAll();
            toast(tf('tLamOrient', t(lv === 'h' ? 'lamH' : 'lamV')));
        });
    })(lamc[q]);
}

function fillLegendRow(host, kind) {
    if (!host) return;
    var isOcm = (kind === 'ocmAll' || kind === 'ocmKey'),
        isOsnr = (kind === 'osnr' || kind === 'osnrAll' || kind === 'osnrLam'), noPort = isOcm || isOsnr,
        isMulti = (kind === 'linkAll' || kind === 'linkKey' || kind === 'osnr' || kind === 'osnrAll');
    host.innerHTML = '<span class="cap">' + esc(t('srcLg')) + '</span><span class="srcwrap">' + srcSVGs(kind) + '</span><span class="vsep"></span>' + lgChipsHTML(noPort) + (kind === 'osnrLam' ? '<span class="vsep"></span>' + lamOrientHTML() : '') + (isOcm ? '<span class="vsep"></span>' + olsChipsHTML() + '<span class="vsep"></span>' + gaChipsHTML() : '') + (isMulti ? '<span class="vsep"></span>' + multiChipHTML(kind) : '') + (kind === 'osnrAll' ? lineChipHTML() : '');
    wireSrc(host);
    wireChips(host, kind === 'osnrLam');
}

function openFS(id) {
    var c = CH[id];
    if (!c || !c.mounted) return;
    if (fsId && fsId !== id) closeFS();
    fsId = id;
    c.home = c.home || c.wrap.parentNode;
    el('fst').textContent = dtitle(c.def);
    el('fso').hidden = false;
    document.body.classList.add('fs');
    el('fsc').appendChild(c.wrap);
    c.wrap.style.height = '100%';
    c.fs = true;
    fsOn = true;
    pin = false;
    var dk = el('deck');
    deckHome = dk.parentNode;
    deckNext = dk.nextSibling;
    el('fsb').insertBefore(dk, el('fsleg'));
    dk.classList.add('infs');
    dk.classList.remove('flt');
    fillLegendRow(el('fsleg'), c.def.kind);
    deckApply();
    if (c.raf) caf(c.raf);
    c.raf = raf(function () {
        c.raf = 0;
        if (c.mounted) {
            c.render();
            szoom(c);
        }
    });
    el('fspng').onclick = function () {
        png(c);
    };
    toast(t('tFs'));
}

function closeFS() {
    if (!fsId) return;
    var c = CH[fsId];
    if (c && c.home) {
        if (c.homeNext && c.homeNext.parentNode === c.home) c.home.insertBefore(c.wrap, c.homeNext);
        else c.home.appendChild(c.wrap);
        c.wrap.style.height = 'auto';
        c.fs = false;
        sched(c);
    }
    fsId = null;
    fsOn = false;
    pin = false;
    var dk = el('deck');
    if (deckHome) {
        deckHome.insertBefore(dk, deckNext);
        deckHome = null;
        deckNext = null;
    }
    dk.classList.remove('infs');
    el('fso').hidden = true;
    el('fsleg').innerHTML = '';
    document.body.classList.remove('fs');
    deckApply();
    deckH();
    toast(t('tBack'));
}

function cards() {
    for (var i = 0; i < DEFS.length; i++) {
        var d = DEFS[i], host = el('grid-' + d.sec), cd = document.createElement('article');
        cd.className = 'card';
        cd.id = 'card-' + d.id;
        cd.style.animationDelay = Math.min(i * 20, 280) + 'ms';
        cd.innerHTML = '<div class="chd"><span class="cn">' + d.n + '</span><div class="ct"><b id="ctb-' + d.id + '"></b></div><span class="badge" id="bd-' + d.id + '">—</span><button class="ib" id="fs-' + d.id + '" title="full">⛶</button><button class="ib" id="png-' + d.id + '" title="PNG 3x">⤓</button></div><div class="lgrow" id="lgr-' + d.id + '"></div><div class="chart" id="ch-' + d.id + '"><div class="wait">' + esc(t('wait')) + '</div></div>' + (d.id === 'link' ? '<div class="dtw" id="dtable"></div>' : (d.kind === 'ocmAll' ? '<div class="dtw" id="otable"></div>' : ''));
        host.appendChild(cd);
        fillLegendRow(el('lgr-' + d.id), d.kind);
        (function (dd) {
            el('png-' + dd.id).addEventListener('click', function () {
                png(CH[dd.id]);
            });
            el('fs-' + dd.id).addEventListener('click', function () {
                openFS(dd.id);
            });
        })(d);
    }
}

function texts() {
    for (var i = 0; i < DEFS.length; i++) {
        var d = DEFS[i], b = el('ctb-' + d.id);
        if (b) b.textContent = dtitle(d);
    }
    el('dbt').textContent = t('dbT');
    if (fsId && CH[fsId]) el('fst').textContent = dtitle(CH[fsId].def);
    staticTxt();
}

function staticTxt() {
    var e = qs('[data-k]'), i, chTxt = 'C ' + S.chC + ' · L ' + S.chL;
    /* .srci 源图例内含 SVG 线型图标，不能整体覆盖 textContent（否则首屏图标丢失、点击后重渲染导致图例跳动） */
    for (i = 0; i < e.length; i++) {
        if (e[i].classList.contains('srci')) continue;
        e[i].textContent = t(e[i].dataset.k);
    }
    el('mt').innerHTML = t('title');
    var sd = el('sDataD');
    if (sd) sd.textContent = tf('sDataD', ROWS.length + MID.length * FREQ.length, CHLIST.length, OSNRCH.length * NES.length);
    var ebc = el('ebch');
    if (ebc) ebc.textContent = chTxt;
    el('dq').placeholder = t('search');
    el('foot').textContent = tf('footer', chTxt);
    document.documentElement.lang = i18n.lang === 'zh' ? 'zh-CN' : 'en';
    document.body.dataset.lang = i18n.lang;
    document.title = (i18n.lang === 'zh' ? 'CASE-1 · 光链路 Target / Sim 分析台 · ' : 'CASE-1 · Optical Link Target / Sim Analyzer · ') + chTxt;
}

function legend() {
    document.body.style.setProperty('--ols-t', olsCol('tg'));
    document.body.style.setProperty('--ols-s', olsCol('sm'));
    document.body.style.setProperty('--ga-g', gaCol('g'));
    document.body.style.setProperty('--ga-a', gaCol('a'));
    var h = '<div class="u"><span class="cap">' + esc(t('legSrc')) + '</span><span class="srcwrap">' + srcSVGs() + '</span></div>';
    h += '<div class="u"><span class="cap">' + esc(t('legKey')) + '</span><span class="rmp">S<span class="bar" style="background:linear-gradient(90deg,' + ramp('sm', 0) + ',' + ramp('sm', 4) + ',' + ramp('sm', 8) + ')"></span></span><span class="rmp">T<span class="bar" style="background:linear-gradient(90deg,' + ramp('tg', 0) + ',' + ramp('tg', 4) + ',' + ramp('tg', 8) + ')"></span></span></div>';
    el('legend').innerHTML = h;
    wireSrc(el('legend'));
    for (var i = 0; i < DEFS.length; i++) {
        var lr = el('lgr-' + DEFS[i].id);
        if (lr) {
            var swp = lr.querySelector('.srcwrap');
            if (swp) {
                swp.innerHTML = srcSVGs(DEFS[i].kind);
                wireSrc(lr);
            }
        }
    }
    if (fsId) {
        var fw = el('fsleg');
        if (fw) {
            var fsw = fw.querySelector('.srcwrap');
            if (fsw) {
                fsw.innerHTML = srcSVGs(CH[fsId] ? CH[fsId].def.kind : '');
                wireSrc(fw);
            }
        }
    }
    var lgs = qs('.lgd[data-h]');
    for (i = 0; i < lgs.length; i++) {
        var tyIc = lgs[i].querySelector('i');
        if (tyIc) tyIc.style.background = tc(lgs[i].dataset.h);
        if (S.hlT === lgs[i].dataset.h) lgs[i].classList.add('on'); else lgs[i].classList.remove('on');
    }
    var ols = qs('.olsc');
    for (i = 0; i < ols.length; i++) {
        if (S.hlO === ols[i].dataset.o) ols[i].classList.add('on'); else ols[i].classList.remove('on');
    }
    var gac = qs('.gac');
    for (i = 0; i < gac.length; i++) {
        if (S.hlG === gac[i].dataset.g) gac[i].classList.add('on'); else gac[i].classList.remove('on');
    }
    var mcc = qs('.multc');
    for (i = 0; i < mcc.length; i++) {
        if (S.multi) mcc[i].classList.add('on'); else mcc[i].classList.remove('on');
    }
    var lnc = qs('.lgd.lnc');
    for (i = 0; i < lnc.length; i++) {
        if (S.linesA) lnc[i].classList.add('on'); else lnc[i].classList.remove('on');
        lnc[i].setAttribute('aria-pressed', S.linesA ? 'true' : 'false');
    }
    var lmc = qs('.lgd.lamc');
    for (i = 0; i < lmc.length; i++) {
        var lv2 = lmc[i].dataset.lo === 'h' ? 'h' : 'v', on2 = (lv2 === 'h') === (S.lamOrient === 'h');
        var lbt = lmc[i].querySelector('.lbt');
        if (lbt) lbt.textContent = (lv2 === 'h' ? '↔ ' : '↕ ') + t(lv2 === 'h' ? 'lamH' : 'lamV');
        if (on2) lmc[i].classList.add('on'); else lmc[i].classList.remove('on');
        lmc[i].setAttribute('aria-pressed', on2 ? 'true' : 'false');
    }
    var sis = qs('.srci');
    for (i = 0; i < sis.length; i++) {
        if (S.hlK === sis[i].dataset.k) sis[i].classList.add('on'); else sis[i].classList.remove('on');
    }
}

function pill(host, cls, html, fn) {
    var b = document.createElement('button');
    b.className = 'pill' + (cls ? ' ' + cls : '');
    b.innerHTML = html;
    b.addEventListener('click', fn);
    host.appendChild(b);
    return b;
}

function tg2(a, v) {
    var i = a.indexOf(v);
    if (i >= 0) a.splice(i, 1); else a.push(v);
}

function toggleType(T) {
    tg2(S.types, T);
    if (!S.types.length) S.types = [T];
    HOVTY = null;
    BSIG = '';
    sync();
    reAll();
    toast(tf('tTy', S.types.map(function (x) {
        return TYLB[x];
    }).join(' / ')));
}

function setKey(k) {
    S.keys = [k];
    S.cur = k;
    HOVTY = null;
    BSIG = '';
    sync();
    reAll();
    toast(tf('tKey', k > 0 ? '+' + k : k));
}

function chOptsHTML(band) {
    var a = chansOf(band), h = '', k;
    for (k = 0; k < a.length; k++) h += '<option value="' + a[k].f + '">CH ' + chShort(a[k].f) + ' THz · ' + band + '</option>';
    return h;
}

function pills() {
    var gs = el('gsrc'), i, gc = el('gchC'), gl = el('gchL');
    if (gc) gc.innerHTML = chOptsHTML('C');
    if (gl) gl.innerHTML = chOptsHTML('L');
    for (i = 0; i < SRC.length; i++) {
        (function (s) {
            var da = s.kind === 'sim' ? ' stroke-dasharray="8 4"' : '';
            var svg = '<svg width="26" height="8" viewBox="0 0 28 8"><line x1="1" y1="4" x2="27" y2="4" stroke="currentColor" stroke-width="2.2"' + da + '/><\/svg>';
            var b = pill(gs, '', svg + '<span>' + s.lb + '</span>', function () {
                tg2(S.src, s.id);
                if (!S.src.length) S.src = [s.id];
                BSIG = '';
                sync();
                reAll();
            });
            b.dataset.id = s.id;
        })(SRC[i]);
    }
    var gn = el('gne');
    for (i = 0; i < NES.length; i++) (function (ne) {
        var b = pill(gn, '', '<span class="nd"></span>' + ne, function () {
            tg2(S.ne, ne);
            if (!S.ne.length) S.ne = [ne];
            BSIG = '';
            sync();
            reAll();
        });
        b.dataset.n = ne;
        b.title = (ne === 'S1' || ne === 'S6') ? tf('neOch', ne, 'C / L') : tf('neMid', ne);
    })(NES[i]);
    var gt = el('gty'), OTS = ordTypes();
    for (i = 0; i < OTS.length; i++) (function (T) {
        var b = pill(gt, '', TYLB[T], function () {
            toggleType(T);
        });
        b.dataset.t = T;
    })(OTS[i]);
    var gk = el('gkey');
    for (i = 0; i < KEYS.length; i++) (function (k) {
        var b = pill(gk, 'kc', k > 0 ? '+' + k : String(k), function () {
            setKey(k);
        });
        b.dataset.y = k;
    })(KEYS[i]);
    var cr = el('crow'), hh2 = '';

    function colIn(k, lb) {
        return '<label><input type="color" data-cid="' + k + '" value="' + colHex(k) + '"><span>' + esc(lb) + '</span></label>';
    }

    hh2 += '<div class="crowline"><span class="cap" data-k="src"></span>';
    for (i = 0; i < SRC.length; i++) hh2 += colIn(SRC[i].id, SRC[i].lb);
    hh2 += '<button class="ib2" id="crst" data-k="resetC"></button></div>';
    hh2 += '<div class="crowline"><span class="cap" data-k="colTy"></span>' + colIn('PORT', TYLB.PORT) + colIn('C', TYLB.C) + colIn('L', TYLB.L) + '</div>';
    hh2 += '<div class="crowline"><span class="cap" data-k="colBg"></span>';
    for (i = 0; i < NES.length; i++) hh2 += colIn('band_' + NES[i], NES[i]);
    hh2 += '</div>';
    hh2 += '<div class="crowline"><span class="cap" data-k="colOls"></span>' + colIn('ols_tg', 'OLS·T') + colIn('ols_sm', 'OLS·S') + '</div>';
    cr.innerHTML = hh2;
    var ins = cr.querySelectorAll('input[type=color]');
    for (i = 0; i < ins.length; i++) ins[i].addEventListener('input', function () {
        var key = this.dataset.cid;
        S.cols[key] = this.value;
        sync();
        if (key === 'tg' || key === 'sm') reAll(); else dotsOnly();
    });
    el('crst').addEventListener('click', function () {
        S.cols = {};
        sync();
        reAll();
        toast(t('tCols'));
    });
}

function colInputs() {
    var ins = qs('#crow input[type=color]'), i;
    for (i = 0; i < ins.length; i++) ins[i].value = colHex(ins[i].dataset.cid);
}

function inv(c, u) {
    var o = [], i;
    for (i = 0; i < u.length; i++) if (c.indexOf(u[i]) < 0) o.push(u[i]);
    return o;
}

function pp(b, on, col) {
    if (on) {
        b.classList.remove('off');
        b.style.color = col;
        b.style.borderColor = rgba(col, .7);
        b.style.background = rgba(col, .14);
    } else {
        b.classList.add('off');
        b.style.color = '';
        b.style.borderColor = '';
        b.style.background = '';
    }
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
}

function sw(id, on) {
    var e = el(id);
    if (!e) return;
    var hero = e.className.indexOf('hero') >= 0, ob = e.className.indexOf('olsb') >= 0,
        gb = e.className.indexOf('gatb') >= 0;
    e.className = (on ? 'sw on' : 'sw') + (hero ? ' hero' : '') + (ob ? ' olsb' : '') + (gb ? ' gatb' : '');
    e.setAttribute('aria-checked', on ? 'true' : 'false');
}

/* 表格行高：LINK Δ 矩阵 / OCM Gain-tilt 表（CSS 变量 --ltrh / --otrh，默认最小值紧凑展示） */
function tblH() {
    var b = document.body.style;
    b.setProperty('--ltrh', clamp(+S.trhL || TRH_L.def, TRH_L.min, TRH_L.max) + 'px');
    b.setProperty('--otrh', clamp(+S.trhO || TRH_O.def, TRH_O.min, TRH_O.max) + 'px');
}

function sync() {
    var i, l;
    l = qs('#gsrc .pill');
    for (i = 0; i < l.length; i++) {
        pp(l[i], S.src.indexOf(l[i].dataset.id) >= 0, fc(l[i].dataset.id));
    }
    l = qs('#gne .pill');
    for (i = 0; i < l.length; i++) {
        pp(l[i], S.ne.indexOf(l[i].dataset.n) >= 0, S.theme === 'light' ? hsl(262, 72, 46) : hsl(258, 92, 76));
    }
    var gtH = el('gty'), OTS = ordTypes();
    if (gtH) for (i = 0; i < OTS.length; i++) {
        var gb2 = gtH.querySelector('.pill[data-t="' + OTS[i] + '"]');
        if (gb2) gtH.appendChild(gb2);
    }
    l = qs('#gty .pill');
    for (i = 0; i < l.length; i++) pp(l[i], S.types.indexOf(l[i].dataset.t) >= 0, tc(l[i].dataset.t));
    l = qs('#gkey .pill');
    for (i = 0; i < l.length; i++) pp(l[i], S.keys.indexOf(+l[i].dataset.y) >= 0, fc('tg'));
    l = qs('#gio button');
    for (i = 0; i < l.length; i++) {
        if (l[i].dataset.io === S.iomode) l[i].classList.add('on'); else l[i].classList.remove('on');
    }
    var sg = [['#gmode button', 'm', 'mode'], ['#theme button', 't', 'theme'], ['#lang button', 'l', 'lang']];
    for (var g = 0; g < sg.length; g++) {
        var es = qs(sg[g][0]);
        for (i = 0; i < es.length; i++) {
            if (es[i].dataset[sg[g][1]] === S[sg[g][2]]) es[i].classList.add('on'); else es[i].classList.remove('on');
        }
    }
    var gcs = el('gchC');
    if (gcs) gcs.value = String(S.chC);
    var gcl = el('gchL');
    if (gcl) gcl.value = String(S.chL);
    var chm = el('chmeta');
    if (chm) chm.textContent = 'C ' + S.chC + ' · L ' + S.chL;
    legend();
    el('sdpr').value = S.dpr;
    el('sys').value = S.ys;
    el('rdot').value = S.dot;
    el('vdot').textContent = S.dot + 'px';
    el('rden').value = S.den;
    el('vden').textContent = S.den;
    el('rlw').value = S.lw;
    el('vlw').textContent = S.lw.toFixed(1);
    el('rla').value = S.la;
    el('vla').textContent = S.la + '%';
    el('rh').value = Math.round(S.hs * 100);
    el('vh').textContent = S.hs.toFixed(1) + '×';
    el('rlrh').value = S.trhL;
    el('vlrh').textContent = S.trhL + 'px';
    el('rorh').value = S.trhO;
    el('vorh').textContent = S.trhO + 'px';
    var lrLb = el('flrh'), orLb = el('forh');
    if (lrLb) lrLb.title = t('rowHTip');
    if (orLb) orLb.title = t('rowHTip');
    tblH();
    sw('wlinesL', S.linesL);
    sw('wlinesO', S.linesO);
    sw('wall', S.all);
    sw('wsingle', S.single);
    sw('wvalsL', S.valsL);
    sw('wvalsO', S.valsO);
    sw('wgrid', S.grid);
    sw('wols', S.ols);
    sw('wga', S.gaOn);
    sw('wYad', S.yAd);
    sw('wper', S.perBand);
    var a = el('fla'), b = el('flw'), anyL = S.linesL || S.linesO;
    if (a) a.classList.toggle('dim', !anyL);
    if (b) b.classList.toggle('dim', !anyL);
    el('kcur').textContent = S.cur > 0 ? '+' + S.cur : S.cur;
    var pb = el('kp');
    if (pb) pb.textContent = PLAY ? t('pause') : t('sweep');
    var ns = [];
    for (i = 0; i < SRC.length; i++) {
        if (S.src.indexOf(SRC[i].id) >= 0) ns.push(SRC[i].lb);
    }
    el('hd').textContent = ns.join(' + ') || t('eSrc');
    var oa2 = el('rolsa'), va2 = el('volsa'), fa2 = el('folsa');
    if (oa2) oa2.value = Math.round(S.olsA * 100);
    if (va2) va2.textContent = Math.round(S.olsA * 100) + '%';
    if (fa2) fa2.title = t('olsOpTip');
    var tb = el('tord');
    if (tb) {
        tb.textContent = '⇄ ' + ordTypes().join(' ');
        tb.title = t('ordTip');
        tb.setAttribute('aria-label', t('ordTip'));
    }
    colInputs();
    paintRs();
}

function stats() {
    var tot = 0, i, j, k, f, ci = chi();
    for (i = 0; i < SRC.length; i++) {
        var d = DB[SRC[i].id];
        var dr0 = (d && d.rows && d.rows[ci]) || [], oc0 = (d && d.ocm && d.ocm[ci]) || null;
        for (j = 0; j < dr0.length; j++) for (k = 0; k < 9; k++) if (dr0[j] && dr0[j][k] != null) tot++;
        if (oc0) for (j = 0; j < MID.length; j++) {
            var o = oc0[MID[j]];
            if (!o) continue;
            for (f in o) if (o.hasOwnProperty(f)) for (k = 0; k < 9; k++) if (o[f] && o[f][k] != null) tot++;
        }
        var os0 = DB.osnr && DB.osnr[SRC[i].id];
        if (os0) for (j = 0; j < os0.length; j++) {
            var och = os0[j];
            if (!och) continue;
            for (f in och) if (och.hasOwnProperty(f)) for (k = 0; k < 9; k++) if (och[f] && och[f][k] != null) tot++;
        }
    }
    el('cc').textContent = t('samples') + ' ' + tot.toLocaleString();
    var dr = 0, tt = 0, ba = 0, mo = 0, bd = 0;
    for (i = 0; i < DEFS.length; i++) {
        var c = CH[DEFS[i].id];
        if (c && c.mounted) {
            mo++;
            if (c.geom) {
                dr += c.geom.dots;
                tt += c.geom.total;
                ba += c.geom.bars;
            }
            if (c.err) bd++;
        }
    }
    var tl = (S.theme === 'light' ? t('light') : t('dark')).replace(/^[◐◍]\s*/, '');
    var AK = activeLayer();
    RS_LINE = 'CH ' + chShort(curCh().f) + ' ' + curCh().b + ' · ' + t('engine') + ' · ' + tl + ' · ' + i18n.lang.toUpperCase() + ' · ' + t(S.iomode === 'all' ? 'ioAll' : S.iomode === 'in' ? 'ioIn' : 'ioOut') + ' · ' + ordTypes().filter(function (x) {
        return S.types.indexOf(x) >= 0;
    }).map(function (x) {
        return TYLB[x];
    }).join('/') + (AK ? ' ▲' + AK : '') + (S.ols ? ' · OLS' : '') + ' · DPR ' + dpr() + '× · H ' + S.hs.toFixed(1) + '× · ' + t('renderW') + ' ' + mo + '/' + DEFS.length + ' · ' + t('dotsW') + ' ' + dr + '/' + tt + (bd ? ' · ' + t('errW') + ' ' + bd : ' · ' + t('noErr'));
    el('rs').textContent = RS_LINE;
    paintRs();
}

var SEC = ['s-link', 's-keys', 's-osnr', 's-ocm', 's-ock', 's-data'];

function dh() {
    return el('deck').offsetHeight || 160;
}

function setAct(id) {
    var l = qs('#nav a'), i;
    for (i = 0; i < l.length; i++) {
        if (l[i].getAttribute('href') === '#' + id) l[i].classList.add('on'); else l[i].classList.remove('on');
    }
}

function maxS() {
    var d = document.documentElement;
    return Math.max(0, d.scrollHeight - (window.innerHeight || d.clientHeight));
}

function jump(id, an) {
    var e = el(id);
    if (!e) return;
    var y = clamp(e.getBoundingClientRect().top + sy() - dh() - 16, 0, maxS());
    LOCK = Date.now() + 1000;
    setAct(id);
    try {
        window.scrollTo({top: y, behavior: 'smooth'});
    } catch (x) {
        window.scrollTo(0, y);
    }
    clrT(JT);
    JT = setT(function () {
        setAct(id);
        prog();
    }, 1020);
    if (an) {
        var l = document.querySelector('#nav a[href="#' + id + '"]');
        toast(tf('tJump', l ? l.textContent : id));
    }
}

function prog() {
    var m = maxS(), y = sy(), pc = m > 0 ? clamp(y / m, 0, 1) * 100 : 0, b = el('pb');
    if (b) b.style.width = pc.toFixed(2) + '%';
}

function spy() {
    prog();
    deckApply();
    if (Date.now() < LOCK) return;
    var y = sy(), m = maxS();
    if (m > 0 && y >= m - 6) {
        setAct(SEC[SEC.length - 1]);
        return;
    }
    var line = dh() + 70, cur = SEC[0], i;
    for (i = 0; i < SEC.length; i++) {
        var e = el(SEC[i]);
        if (e && e.getBoundingClientRect().top <= line) cur = SEC[i];
    }
    setAct(cur);
}

function deckH() {
    var h = dh(), i;
    for (i = 0; i < SEC.length; i++) {
        var e = el(SEC[i]);
        if (e) e.style.scrollMarginTop = (h + 18) + 'px';
    }
}

function recs(id) {
    var o = [], i, j, f, d = DB[id], ci = chi();
    if (!d) return o;
    var dr0 = (d.rows && d.rows[ci]) || [], oc0 = (d.ocm && d.ocm[ci]) || {}, os0 = (DB.osnr && DB.osnr[id]) || [];
    for (i = 0; i < ROWS.length; i++) o.push({
        key: 'r' + i,
        ne: ROWS[i].ne,
        mo: ROWS[i].mo,
        nm: ROWS[i].nm,
        mt: ROWS[i].mt,
        band: ROWS[i].band || ROWS[i].mb || null,
        slot: ROWS[i].slot,
        v: dr0[i] ? dr0[i] : [null, null, null, null, null, null, null, null, null]
    });
    /* OSNR 全量 Channel λ（OSNRCH 升序）× 网元 S1–S6：按当前源读 DB.osnr[id]（不随信道切换）
   * MO / 端口名 / metric 取当前信道所属波段的 OSNR 源表真实元信息（OSNM）；slot 附频率（如 OSNR 196.05）便于与 DataTable 互查 */
    for (j = 0; j < NES.length; j++) for (i = 0; i < OSNRCH.length; i++) {
        f = OSNRCH[i];
        var ovv = os0[i] && os0[i][NES[j]], bdO = bandOf(f / 1000), omO = osnrMeta(bdO, NES[j]);
        o.push({
            key: 'n' + i + '|' + NES[j],
            ne: NES[j],
            mo: omO && omO.mo ? omO.mo : 'OCH',
            nm: omO && omO.nm ? omO.nm : 'OSNR-' + f,
            mt: omO && omO.mt ? omO.mt : 'OSNR',
            band: bdO,
            slot: 'OSNR ' + chShort(f),
            v: ovv && ovv.length === 9 ? ovv : [null, null, null, null, null, null, null, null, null]
        });
    }
    for (i = 0; i < MID.length; i++) for (j = 0; j < FREQ.length; j++) {
        f = FREQ[j];
        o.push({
            key: 'o' + MID[i] + f,
            ne: MID[i],
            mo: 'OCM',
            nm: 'OCM-' + (f * 1000),
            mt: 'OPTICAL-POWER',
            band: bandOf(f),
            slot: null,
            v: (oc0[MID[i]] && oc0[MID[i]][f]) || [null, null, null, null, null, null, null, null, null]
        });
    }
    return o;
}

function table() {
    var id = el('ds').value || 'sm', q = (el('dq').value || '').toLowerCase(), mo = el('dm').value,
        ne = el('dne').value, all = recs(id), rs = [], i, j;
    for (i = 0; i < all.length; i++) {
        var r = all[i];
        if (mo && r.mo !== mo) continue;
        if (ne && r.ne !== ne) continue;
        if (q && (r.ne + ' ' + r.nm + ' ' + r.mt + ' ' + (r.slot || '')).toLowerCase().indexOf(q) < 0) continue;
        rs.push(r);
    }
    var sh = rs.slice(0, DL),
        h = '<thead><tr><th>NE</th><th>MO</th><th>name/index</th><th>metric</th><th>band</th><th>slot</th>';
    for (i = 0; i < KEYS.length; i++) h += '<th style="text-align:center">' + (KEYS[i] > 0 ? '+' + KEYS[i] : KEYS[i]) + '</th>';
    h += '</tr></thead><tbody>';
    for (i = 0; i < sh.length; i++) {
        var r2 = sh[i],
            tc2 = r2.mo === 'OCM' || r2.mo === 'OCH' ? 'o' : r2.band === 'C' ? 'c' : r2.band === 'L' ? 'l' : 'p';
        h += '<tr><td><b>' + r2.ne + '</b></td><td><span class="tag ' + tc2 + '">' + r2.mo + '</span></td><td>' + esc(r2.nm) + '</td><td>' + esc(r2.mt) + '</td><td>' + (r2.band ? '<span class="tag ' + (r2.band === 'C' ? 'c' : 'l') + '">' + r2.band + '</span>' : '—') + '</td><td>' + (r2.slot || '—') + '</td>';
        for (j = 0; j < 9; j++) {
            var v = r2.v[j];
            h += '<td><input class="ev" data-k="' + r2.key + '" data-i="' + j + '" value="' + (v == null ? '' : v) + '" placeholder="—"></td>';
        }
        h += '</tr>';
    }
    el('dtbl').innerHTML = h + '</tbody>';
    el('dn').textContent = sh.length + ' / ' + rs.length + ' ' + t('rows');
    el('dmore').style.display = rs.length > DL ? '' : 'none';
    var ins = qs('#dtbl .ev');
    for (i = 0; i < ins.length; i++) ins[i].addEventListener('change', function () {
        var tx = this.value.trim(), v = tx === '' ? null : parseFloat(tx);
        if (tx !== '' && !isFinite(v)) {
            this.value = '';
            v = null;
        }
        var key = this.dataset.k, ix = +this.dataset.i, d = DB[id], ci = chi();
        if (!d) return;
        if (key.charAt(0) === 'r') {
            var ri2 = +key.slice(1);
            if (d.rows && d.rows[ci] && d.rows[ci][ri2]) d.rows[ci][ri2][ix] = v;
        } else if (key.charAt(0) === 'n') {
            var pt = key.slice(1).split('|'), oi2 = +pt[0], ne2 = pt[1], osr = DB.osnr || (DB.osnr = {});
            if (!osr.ch) osr.ch = OSNRCH.slice();
            var oa = osr[id] || (osr[id] = []), osCh = oa[oi2] || (oa[oi2] = {}),
                osNe = osCh[ne2] || (osCh[ne2] = [null, null, null, null, null, null, null, null, null]);
            osNe[ix] = v;
        } else {
            var n2 = key.slice(1, 3), f = +key.slice(3);
            if (!d.ocm) d.ocm = [];
            if (!d.ocm[ci]) d.ocm[ci] = {};
            if (!d.ocm[ci][n2]) d.ocm[ci][n2] = {};
            if (!d.ocm[ci][n2][f]) d.ocm[ci][n2][f] = [null, null, null, null, null, null, null, null, null];
            d.ocm[ci][n2][f][ix] = v;
        }
        BSIG = '';
        reAll();
    });
}

function doTsv() {
    var id = el('ds').value || 'sm', d = DB[id];
    if (!d) {
        toast(t('eData'));
        return;
    }
    var ci = chi(), dr0 = (d.rows && d.rows[ci]) || [], oc0 = (d.ocm && d.ocm[ci]) || {},
        os0 = (DB.osnr && DB.osnr[id]) || [];
    var ln = ['NE\tMO\tname/index\tleaf/metric\t' + KEYS.join('\t')], i, j, k;
    for (i = 0; i < ROWS.length; i++) {
        var a = [ROWS[i].ne, ROWS[i].mo, ROWS[i].nm, ROWS[i].mt], r = dr0[i];
        for (j = 0; j < 9; j++) a.push(!r || r[j] == null ? '-' : r[j]);
        ln.push(a.join('\t'));
    }
    for (j = 0; j < NES.length; j++) for (i = 0; i < OSNRCH.length; i++) {
        var ox = (os0[i] && os0[i][NES[j]]) || [], bdT = bandOf(OSNRCH[i] / 1000), omT = osnrMeta(bdT, NES[j]);
        var ob = [NES[j], omT && omT.mo ? omT.mo : 'OCH', (omT && omT.nm ? omT.nm : 'OSNR-' + OSNRCH[i]) + ' @' + chShort(OSNRCH[i]), omT && omT.mt ? omT.mt : 'OSNR'];
        for (k = 0; k < 9; k++) ob.push(ox[k] == null ? '-' : ox[k]);
        ln.push(ob.join('\t'));
    }
    for (i = 0; i < MID.length; i++) for (j = 0; j < FREQ.length; j++) {
        var x = oc0[MID[i]] && oc0[MID[i]][FREQ[j]];
        if (!x) continue;
        var b = [MID[i], 'OCM', 'OCM-' + (FREQ[j] * 1000), 'OPTICAL-POWER'];
        for (k = 0; k < 9; k++) b.push(x[k] == null ? '-' : x[k]);
        ln.push(b.join('\t'));
    }
    var bl = new Blob([ln.join('\n')], {type: 'text/tab-separated-values;charset=utf-8'}),
        a2 = document.createElement('a');
    var url = URL.createObjectURL(bl), rec = {u: url, t: 0};
    a2.href = url;
    a2.download = 'case1_' + id + '_ch' + curCh().f + '.tsv';
    a2.click();
    BLURLS.push(rec);
    rec.t = setT(function () {
        try {
            URL.revokeObjectURL(rec.u);
        } catch (e) {
        }
        var ix = BLURLS.indexOf(rec);
        if (ix >= 0) BLURLS.splice(ix, 1);
    }, 2000);
    toast(tf('tTsv', id, ROWS.length + OSNRCH.length * NES.length + MID.length * FREQ.length));
}

function fsResched() {
    clrT(FS_T);
    FS_T = setT(function () {
        var c = fsId ? CH[fsId] : null;
        if (c) sched(c);
    }, 360);
}

function wire() {
    var i;

    function bandChWire(id, band) {
        var e = el(id);
        if (!e) return;
        e.addEventListener('change', function (ev) {
            var c = setBandCh(band, +ev.target.value);
            S.ch = c.f;
            if (band === 'C') S.chC = c.f; else S.chL = c.f;
            BSIG = '';
            HOVTY = null;
            HOK = null;
            HOL = null;
            HOVGA = null;
            sync();
            reAll();
            safe(table, 'table');
            toast(tf('tCh', band + ' · CH ' + chShort(c.f) + ' THz'));
        });
    }

    bandChWire('gchC', 'C');
    bandChWire('gchL', 'L');

    function setA(k, a, m) {
        S[k] = a.slice();
        if (!S[k].length) S[k] = fresh()[k];
        HOVTY = null;
        BSIG = '';
        sync();
        reAll();
        if (m) toast(m);
    }

    el('na').addEventListener('click', function () {
        setA('ne', NES, t('tAll'));
    });
    el('ni').addEventListener('click', function () {
        setA('ne', inv(S.ne, NES), t('tInv'));
    });

    function tyAll() {
        setA('types', TYPES, t('tAll'));
    }

    el('ta').addEventListener('click', tyAll);
    el('ti').addEventListener('click', function () {
        setA('types', inv(S.types, TYPES), t('tInv'));
    });
    el('tord').addEventListener('click', function () {
        S.ord = S.ord === 'PCL' ? 'PLC' : 'PCL';
        HOVGA = null;
        HOVTY = null;
        BSIG = '';
        sync();
        reAll();
        toast(tf('tOrd', ordTypes().join(' → ')));
    });
    el('ka').addEventListener('click', function () {
        setA('keys', KEYS, t('tAll'));
    });
    el('ki').addEventListener('click', function () {
        setA('keys', inv(S.keys, KEYS), t('tInv'));
    });
    var io = qs('#gio button');
    for (i = 0; i < io.length; i++) (function (b) {
        b.addEventListener('click', function () {
            S.iomode = b.dataset.io;
            BSIG = '';
            sync();
            reAll();
            toast(tf('tIo', t(S.iomode === 'all' ? 'ioAll' : S.iomode === 'in' ? 'ioIn' : 'ioOut')));
        });
    })(io[i]);
    el('wlinesL').addEventListener('click', function () {
        S.linesL = !S.linesL;
        sync();
        reAll();
        toast('LINK · ' + t(S.linesL ? 'tLinesOn' : 'tLinesOff'));
    });
    el('wlinesO').addEventListener('click', function () {
        S.linesO = !S.linesO;
        sync();
        reAll();
        toast('OCM · ' + t(S.linesO ? 'tLinesOn' : 'tLinesOff'));
    });
    el('wvalsL').addEventListener('click', function () {
        S.valsL = !S.valsL;
        sync();
        reAll();
        toast('LINK · ' + t(S.valsL ? 'tValsOn' : 'tValsOff'));
    });
    el('wvalsO').addEventListener('click', function () {
        S.valsO = !S.valsO;
        sync();
        reAll();
        toast('OCM · ' + t(S.valsO ? 'tValsOn' : 'tValsOff'));
    });
    el('wols').addEventListener('click', function () {
        S.ols = !S.ols;
        sync();
        dotsOnly();
        toast(S.ols ? t('tOlsOn') : t('tOlsOff'));
    });
    el('wga').addEventListener('click', function () {
        S.gaOn = !S.gaOn;
        sync();
        reOcm();
        toast(S.gaOn ? t('tGaOn') : t('tGaOff'));
    });
    el('rolsa').addEventListener('input', function (e) {
        S.olsA = clamp(+e.target.value / 100, 0, 1);
        el('volsa').textContent = Math.round(S.olsA * 100) + '%';
        dotsOnly();
    });
    el('wYad').addEventListener('click', function () {
        S.yAd = !S.yAd;
        if (S.yAd) {
            S.yAll = false;
            S.yOv = {};
        }
        BSIG = '';
        sync();
        dotsOnly();
        toast(S.yAd ? t('tYadOn') : t('tYadOff'));
    });
    el('wper').addEventListener('click', function () {
        S.perBand = !S.perBand;
        BSIG = '';
        sync();
        dotsOnly();
        toast(S.perBand ? t('tPerOn') : t('tPerOff'));
    });
    el('rdet').addEventListener('input', function (e) {
        S.detail = clamp(+e.target.value, 0, 100);
        el('vdet').textContent = S.detail;
        BSIG = '';
        dotsOnly();
    });
    el('bYall').addEventListener('click', function () {
        S.yAd = true;
        S.yAll = true;
        S.yOv = {};
        BSIG = '';
        sync();
        dotsOnly();
        toast(t('tYall'));
    });
    el('bYfold').addEventListener('click', function () {
        S.yAd = true;
        S.yAll = false;
        S.yOv = {};
        BSIG = '';
        sync();
        dotsOnly();
        toast(t('tYfold'));
    });
    el('bYfine').addEventListener('click', function () {
        S.yAd = true;
        S.perBand = true;
        S.detail = 90;
        S.ys = '0.001';
        S.yAll = false;
        S.yOv = {};
        BSIG = '';
        sync();
        reAll();
        toast(t('tYfine'));
    });
    el('bclr').addEventListener('click', function () {
        S.bandStep = {};
        BSIG = '';
        save();
        markBands();
        dotsOnly();
        toast(t('tBandClr'));
    });
    el('bcol').addEventListener('click', function () {
        var c = el('crow');
        c.style.display = c.style.display === 'none' ? 'flex' : 'none';
        deckH();
    });
    el('by2').addEventListener('click', function () {
        S.hs = 2;
        S.detail = 85;
        BSIG = '';
        sync();
        reAll();
        toast(t('tY2'));
    });
    var dk = el('deck');
    dk.addEventListener('mouseenter', function () {
        hov = true;
        deckApply();
    });
    dk.addEventListener('mouseleave', function () {
        hov = false;
        deckApply();
    });
    el('dt2').addEventListener('click', function (e) {
        e.stopPropagation();
        pin = !pin;
        deckApply();
    });
    dk.addEventListener('click', function (e) {
        if (e.target.closest('a') || e.target.closest('#dt2')) return;
        if (dk.classList.contains('min') && !dk.classList.contains('infs')) {
            pin = true;
            deckApply();
        }
    });
    var fstop = el('fstop');
    if (fstop) {
        fstop.addEventListener('mouseenter', function () {
            if (!fsOn) return;
            pin = true;
            deckApply();
            fsResched();
        });
        fstop.addEventListener('mouseleave', function () {
            if (!fsOn) return;
            pin = false;
            deckApply();
            fsResched();
        });
    }
    el('fsx').addEventListener('click', closeFS);
    el('fso').addEventListener('click', function (e) {
        if (e.target.id === 'fso' || e.target.id === 'fsb') closeFS();
    });
    gOn(document, 'keydown', function (e) {
        if (e.key === 'Escape' && fsId) closeFS();
    });
    var nl = qs('#nav a');
    for (i = 0; i < nl.length; i++) (function (a) {
        a.addEventListener('click', function (e) {
            e.preventDefault();
            var id = a.getAttribute('href').slice(1);
            jump(id, true);
            try {
                history.replaceState(null, '', '#' + id);
            } catch (x) {
            }
        });
    })(nl[i]);
    var es = qs('#gmode button');
    for (i = 0; i < es.length; i++) (function (b) {
        b.addEventListener('click', function () {
            S.mode = b.dataset.m;
            sync();
            reAll();
        });
    })(es[i]);
    var th = qs('#theme button');
    for (i = 0; i < th.length; i++) (function (b) {
        b.addEventListener('click', function () {
            S.theme = b.dataset.t;
            document.body.setAttribute('data-theme', S.theme);
            BSIG = '';
            legend();
            sync();
            reAll();
            markBands();
        });
    })(th[i]);
    var lg = qs('#lang button');
    for (i = 0; i < lg.length; i++) (function (b) {
        b.addEventListener('click', function () {
            if (S.lang === b.dataset.l) return;
            S.lang = b.dataset.l;
            i18n.lang = S.lang;
            BSIG = '';
            legend();
            sync();
            reAll();
            safe(table, 'table');
            markBands();
            toast(t('tLang'));
        });
    })(lg[i]);
    el('sdpr').addEventListener('change', function (e) {
        S.dpr = e.target.value;
        dotsOnly();
    });
    el('sys').addEventListener('change', function (e) {
        S.ys = e.target.value;
        BSIG = '';
        dotsOnly();
    });
    el('rh').addEventListener('input', function (e) {
        S.hs = clamp(+e.target.value / 100, .8, 10);
        el('vh').textContent = S.hs.toFixed(1) + '×';
        BSIG = '';
        dotsOnly();
    });
    el('rlrh').addEventListener('input', function (e) {
        S.trhL = clamp(+e.target.value || TRH_L.def, TRH_L.min, TRH_L.max);
        el('vlrh').textContent = S.trhL + 'px';
        tblH();
        save();
    });
    el('rorh').addEventListener('input', function (e) {
        S.trhO = clamp(+e.target.value || TRH_O.def, TRH_O.min, TRH_O.max);
        el('vorh').textContent = S.trhO + 'px';
        tblH();
        save();
    });
    el('rdot').addEventListener('input', function (e) {
        S.dot = +e.target.value;
        el('vdot').textContent = S.dot + 'px';
        dotsOnly();
    });
    el('rden').addEventListener('input', function (e) {
        S.den = +e.target.value;
        el('vden').textContent = S.den;
        dotsOnly();
    });
    el('rlw').addEventListener('input', function (e) {
        S.lw = clamp(+e.target.value, 1, 3);
        el('vlw').textContent = S.lw.toFixed(1);
        dotsOnly();
    });
    el('rla').addEventListener('input', function (e) {
        S.la = +e.target.value;
        el('vla').textContent = S.la + '%';
        dotsOnly();
    });
    el('wall').addEventListener('click', function () {
        S.all = !S.all;
        sync();
        dotsOnly();
        toast(S.all ? t('tAllOn') : t('tAllOff'));
    });
    el('wsingle').addEventListener('click', function () {
        S.single = !S.single;
        sync();
        dotsOnly();
    });
    el('wgrid').addEventListener('click', function () {
        S.grid = !S.grid;
        sync();
        dotsOnly();
    });
    el('bre').addEventListener('click', function () {
        BSIG = '';
        for (var j = 0; j < DEFS.length; j++) {
            var c = CH[DEFS[j].id];
            if (!c.mounted) c.mount(); else c.rebuild();
        }
        safeStats();
        toast(t('redraw'));
    });
    el('brs').addEventListener('click', function () {
        var kl = S.lang;
        if (fsId) closeFS();
        setState(fresh());
        S.lang = kl;
        i18n.lang = kl;
        S.ch = setCh(S.ch).f;
        pin = false;
        HOVTY = null;
        HOK = null;
        HOL = null;
        HOVGA = null;
        BSIG = '';
        document.body.setAttribute('data-theme', S.theme);
        el('crow').style.display = 'none';
        legend();
        sync();
        reAll();
        safe(table, 'table');
        deckApply();
        deckH();
        toast(t('tReset'));
    });

    function step(d) {
        var ix = KEYS.indexOf(S.cur);
        ix = (ix + d + KEYS.length) % KEYS.length;
        setKey(KEYS[ix]);
    }

    el('kprev').addEventListener('click', function () {
        step(-1);
    });
    el('knext').addEventListener('click', function () {
        step(1);
    });
    el('kp').addEventListener('click', function () {
        var b = this;
        if (PLAY) {
            clearInterval(PLAY);
            PLAY = 0;
            b.textContent = t('sweep');
            return;
        }
        b.textContent = t('pause');
        PLAY = setInterval(function () {
            step(1);
        }, 1100);
    });
    var ds = el('ds'), oh = '';
    for (i = 0; i < SRC.length; i++) oh += '<option value="' + SRC[i].id + '"' + (SRC[i].id === 'sm' ? ' selected' : '') + '>' + SRC[i].lb + '</option>';
    ds.innerHTML = oh;
    var ids = ['ds', 'dq', 'dm', 'dne'];
    for (i = 0; i < ids.length; i++) (function (e) {
        e.addEventListener('change', function () {
            DL = 60;
            safe(table, 'table');
        });
        e.addEventListener('input', function () {
            DL = 60;
            safe(table, 'table');
        });
    })(el(ids[i]));
    el('dmore').addEventListener('click', function () {
        DL += 120;
        safe(table, 'table');
    });
    el('dtsv').addEventListener('click', function () {
        doTsv();
    });
    el('drst').addEventListener('click', function () {
        var sn = JSON.stringify(DB);
        setDB(JSON.parse(ORIG));
        safe(table, 'table');
        reAll();
        toast(t('tRestored'), t('undo'), function () {
            try {
                var p = JSON.parse(sn);
                if (dbOk(p)) setDB(p);
            } catch (e) {
            }
            safe(table, 'table');
            reAll();
        });
    });
}

function destroyChart(c) {
    if (!c) return;
    c.mounted = false;
    if (c.raf) {
        caf(c.raf);
        c.raf = 0;
    }
    if (c.life) {
        for (var i = 0; i < c.life.length; i++) {
            try {
                c.life[i]();
            } catch (e) {
            }
        }
        c.life = [];
    }
    if (c.M) {
        for (var j = 0; j < c.M.ser.length; j++) {
            var s = c.M.ser[j];
            if (s) {
                s.vals = [];
                s.meta = [];
                s.brk = null;
                s.ols = null;
                s.lab = {};
                s.pts = null;
            }
        }
        c.M.ser = [];
        c.M.cats = [];
        c.M.regs = [];
        c.M.meta = null;
        c.M.tops = null;
        c.M = null;
    }
    if (c.cv) {
        c.cv.width = 1;
        c.cv.height = 1;
    }
    if (c.cvX) {
        c.cvX.width = 1;
        c.cvX.height = 1;
    }
    if (c.wrap) c.wrap.innerHTML = '';
    c.g = null;
    c.gx = null;
    c.geom = null;
    c.tip = null;
    c.pv = null;
    c.cv = null;
    c.cvX = null;
    c.zb = null;
    c.zw = null;
    c.home = null;
    c.homeNext = null;
}

export function dispose() {
    var i;
    if (PLAY) {
        clearInterval(PLAY);
        PLAY = 0;
    }
    for (i = 0; i < TOUTS.length; i++) clearTimeout(TOUTS[i]);
    TOUTS = [];
    DT = DOT_T = JT = FS_T = RZ_T = HASH_T = INIT_T = 0;
    if (BANDQ) {
        caf(BANDQ);
        BANDQ = 0;
    }
    if (SR_RAF) {
        caf(SR_RAF);
        SR_RAF = 0;
    }
    for (i = 0; i < BLURLS.length; i++) {
        var b = BLURLS[i];
        if (b.t) clearTimeout(b.t);
        try {
            URL.revokeObjectURL(b.u);
        } catch (e) {
        }
    }
    BLURLS = [];
    for (i = 0; i < GLIFE.length; i++) {
        try {
            GLIFE[i]();
        } catch (e) {
        }
    }
    GLIFE = [];
    for (var id in CH) if (CH.hasOwnProperty(id)) destroyChart(CH[id]);
    CH = {};
    clearToast();
    var st = el('srctip');
    if (st && st.parentNode) st.parentNode.removeChild(st);
    var fp = el('fspng');
    if (fp) fp.onclick = null;
    document.body.classList.remove('fs');
    document.body.style.removeProperty('--ols-t');
    document.body.style.removeProperty('--ols-s');
    document.body.style.removeProperty('--ga-g');
    document.body.style.removeProperty('--ga-a');
    document.body.style.removeProperty('--ltrh');
    document.body.style.removeProperty('--otrh');
    releaseMeas();
    DL = 60;
    LOCK = 0;
    pin = false;
    hov = false;
    fsOn = false;
    fsId = null;
    RS_LINE = '';
    HOVTY = null;
    HOK = null;
    HOL = null;
    HOVGA = null;
    HOVM = null;
    BANDS = [];
    BANDS_O = [];
    BANDS_N = [];
    BSIG = '';
    deckHome = null;
    deckNext = null;
}

export function start() {
    /* 重挂载前复位运行时状态（dispose 后可再次 start） */
    CH = {};
    DL = 60;
    PLAY = 0;
    LOCK = 0;
    pin = false;
    hov = false;
    fsOn = false;
    fsId = null;
    RS_LINE = '';
    HOVTY = null;
    HOK = null;
    HOL = null;
    HOVGA = null;
    HOVM = null;
    BANDS = [];
    BANDS_O = [];
    BANDS_N = [];
    BSIG = '';
    BANDQ = 0;
    deckHome = null;
    deckNext = null;
    GLIFE = [];
    TOUTS = [];
    BLURLS = [];
    SR_RAF = 0;
    DT = 0;
    DOT_T = 0;
    JT = 0;
    FS_T = 0;
    RZ_T = 0;
    HASH_T = 0;
    INIT_T = 0;
    load();
    S.ch = setCh(S.ch).f;
    i18n.lang = S.lang;
    document.body.setAttribute('data-theme', S.theme);
    safe(function () {
        cards();
        pills();
        table();
        renderBandPanel();
        buildDeltaTable();
        buildGaTable();
    }, 'ui');
    safe(function () {
        wire();
    }, 'wire');
    safe(function () {
        legend();
        sync();
        texts();
    }, 'lang');
    safe(function () {
        for (var i = 0; i < DEFS.length; i++) CH[DEFS[i].id] = mkChart(DEFS[i]);
    }, 'engine');
    safe(function () {
        for (var i = 0; i < DEFS.length; i++) {
            var c = CH[DEFS[i].id];
            try {
                c.mount();
            } catch (e) {
                c.err = e.message;
            }
        }
    }, 'mount');
    safe(function () {
        deckH();
        prog();
        deckApply();
        gOn(window, 'resize', function () {
            clrT(RZ_T);
            RZ_T = setT(function () {
                BSIG = '';
                for (var i = 0; i < DEFS.length; i++) sched(CH[DEFS[i].id]);
                deckH();
                spy();
            }, 140);
        });
        gOn(window, 'scroll', function () {
            if (SR_RAF) return;
            SR_RAF = raf(function () {
                SR_RAF = 0;
                spy();
            });
        }, {passive: true});
        gOn(window, 'hashchange', function () {
            var id = (location.hash || '').slice(1);
            if (SEC.indexOf(id) >= 0) jump(id, false);
        });
        spy();
        var hid = (location.hash || '').slice(1);
        if (SEC.indexOf(hid) >= 0) {
            clrT(HASH_T);
            HASH_T = setT(function () {
                jump(hid, false);
            }, 260);
        }
    }, 'enhance');
    safeStats();
    save();
    clrT(INIT_T);
    INIT_T = setT(function () {
        safeStats();
        renderBandPanel();
        safe(buildDeltaTable, 'dtable');
        safe(buildGaTable, 'otable');
        deckH();
        prog();
        deckApply();
    }, 420);

    return {state: () => S, dispose: dispose};
}
