/* 全局设置状态：默认值、持久化（localStorage）、DPR 与度量画布 */
import {NES, KEYS, TYPES, colKeyOk, TRH_L, TRH_O} from './constants.js';
import {clamp} from './util.js';
import {DB, setDB, ORIG, buildDB, dbOk, CHLIST, chansOf} from '../data/demo.js';

/* ch：当前信道频率（Hz，兼容旧状态）；chC / chL：C / L Band 各自选择的信道频率 */
var CH_C0 = chansOf('C')[0] || CHLIST[0], CH_L0 = chansOf('L')[0] || CHLIST[0];
export const DEF = {
    lang: 'en',
    ch: CHLIST[0].f,
    chC: CH_C0.f,
    chL: CH_L0.f,
    src: ['tg', 'sm'],
    ne: NES.slice(),
    keys: [5],
    types: TYPES.slice(),
    iomode: 'all',
    mode: 'line',
    linesL: true,
    linesO: false,
    linesA: false,
    dot: 6,
    den: 100,
    lw: 1,
    la: 90,
    dpr: 'auto',
    valsL: true,
    valsO: true,
    grid: true,
    all: true,
    single: true,
    theme: 'light',
    cur: 1,
    ys: 'auto',
    hs: 2.2,
    trhL: TRH_L.def,
    trhO: TRH_O.def,
    yAd: true,
    yAll: false,
    yOv: {},
    cols: {},
    perBand: true,
    detail: 65,
    bandStep: {},
    hlT: null,
    hlK: null,
    multi: false,
    ols: false,
    olsA: 0.35,
    hlO: null,
    ord: 'PLC',
    gaOn: false,
    gaEd: {g: {}, at: {}, as: {}},
    hlG: null,
    lamOrient: 'v'
};

export function fresh() {
    return JSON.parse(JSON.stringify(DEF));
}

export function normStep(v) {
    if (v && typeof v === 'object' && isFinite(v.s)) return {
        s: +v.s,
        a: (v.a != null && isFinite(v.a)) ? +v.a : null,
        b: (v.b != null && isFinite(v.b)) ? +v.b : null
    };
    var f = parseFloat(v);
    if (isFinite(f)) return {s: f, a: null, b: null};
    return null;
}

/* S 采用 live 绑定导出：内核只读，写入统一走 setState（重置/载入时替换整对象） */
export let S = fresh();

export function setState(next) {
    S = next;
}

export const measCtx = document.createElement('canvas').getContext('2d');

export function releaseMeas() {
    try {
        measCtx.canvas.width = 1;
        measCtx.canvas.height = 1;
    } catch (e) {
    }
}
export function fa(a, u, f) {
    var o = [], i;
    if (a && a.length) for (i = 0; i < a.length; i++) if (u.indexOf(a[i]) >= 0) o.push(a[i]);
    return o.length ? o : f.slice();
}

export function load() {
    try {
        localStorage.removeItem('c1v93d');
        localStorage.removeItem('c1v94d');
        localStorage.removeItem('c1v95');
        localStorage.removeItem('c1v96');
    } catch (e) {
    }
    try {
        var raw = localStorage.getItem('c1v97');
        if (!raw) return;
        var o = JSON.parse(raw), d = fresh();
        d.lang = o.lang === 'zh' ? 'zh' : 'en';
        d.src = fa(o.src, ['tg', 'sm'], ['tg', 'sm']);
        d.ne = fa(o.ne, NES, NES);
        d.keys = fa(o.keys, KEYS, [5]);
        d.types = fa(o.types, TYPES, TYPES);
        if (['all', 'in', 'out'].indexOf(o.iomode) >= 0) d.iomode = o.iomode;
        if (['line', 'group'].indexOf(o.mode) >= 0) d.mode = o.mode;
        if (['auto', '1', '2', '3', '4'].indexOf(String(o.dpr)) >= 0) d.dpr = String(o.dpr);
        if (KEYS.indexOf(o.cur) >= 0) d.cur = o.cur;
        d.ch = CHLIST[0].f;
        for (var ci = 0; ci < CHLIST.length; ci++) if (CHLIST[ci].f === +o.ch) {
            d.ch = CHLIST[ci].f;
            break;
        }
        var cs = chansOf('C'), ls = chansOf('L'), cj;
        d.chC = (cs[0] || CHLIST[0]).f;
        d.chL = (ls[0] || CHLIST[0]).f;
        for (cj = 0; cj < cs.length; cj++) if (cs[cj].f === +o.chC) {
            d.chC = cs[cj].f;
            break;
        }
        for (cj = 0; cj < ls.length; cj++) if (ls[cj].f === +o.chL) {
            d.chL = ls[cj].f;
            break;
        }
        d.theme = o.theme === 'dark' ? 'dark' : 'light';
        d.linesL = o.linesL !== false;
        d.linesO = o.linesO === true;
        d.linesA = o.linesA === true;
        d.valsL = o.valsL !== false;
        d.valsO = o.valsO !== false;
        d.ols = o.ols === true;
        var oaa = +o.olsA;
        d.olsA = clamp((typeof o.olsA === 'number' && isFinite(o.olsA)) ? oaa : 0.35, 0, 1);
        d.perBand = o.perBand !== false;
        d.detail = clamp(o.detail === undefined ? 65 : +o.detail, 0, 100);
        d.dot = clamp(+o.dot || 6, 6, 20);
        d.den = clamp(o.den === undefined ? 100 : +o.den, 0, 100);
        d.lw = clamp(+o.lw || 1, 1, 3);
        d.la = clamp(+o.la || 90, 15, 100);
        d.hs = clamp(+o.hs || 2.2, .8, 10);
        d.trhL = clamp(+o.trhL || TRH_L.def, TRH_L.min, TRH_L.max);
        d.trhO = clamp(+o.trhO || TRH_O.def, TRH_O.min, TRH_O.max);
        if (o.ys !== undefined) d.ys = String(o.ys);
        d.grid = o.grid !== false;
        d.all = o.all !== false;
        d.single = o.single !== false;
        d.yAd = o.yAd !== false;
        d.yAll = !!o.yAll;
        if (o.yOv && typeof o.yOv === 'object') for (var q in o.yOv) if (o.yOv.hasOwnProperty(q)) d.yOv[q] = !!o.yOv[q];
        if (o.bandStep && typeof o.bandStep === 'object') for (var q2 in o.bandStep) {
            if (!o.bandStep.hasOwnProperty(q2)) continue;
            var ns = normStep(o.bandStep[q2]);
            if (ns) d.bandStep[q2] = ns;
        }
        if (o.cols && typeof o.cols === 'object') for (var k in o.cols) if (o.cols.hasOwnProperty(k) && /^#[0-9a-f]{6}$/i.test(o.cols[k]) && colKeyOk(k)) d.cols[k] = o.cols[k];
        if (['PORT', 'C', 'L'].indexOf(o.hlT) >= 0) d.hlT = o.hlT;
        if (['target', 'sim'].indexOf(o.hlK) >= 0) d.hlK = o.hlK;
        d.multi = o.multi === true;
        if (['tg', 'sm'].indexOf(o.hlO) >= 0) d.hlO = o.hlO;
        d.ord = o.ord === 'PCL' ? 'PCL' : 'PLC';
        d.gaOn = o.gaOn === true;
        /* 覆盖值：g（Gain-tilt T/S 共用）/ at（Actual-tilt-T = Target OLS）/ as（Actual-tilt-S = Sim OLS） */
        d.gaEd = {g: {}, at: {}, as: {}};
        if (o.gaEd && typeof o.gaEd === 'object') {
            var gks = ['g', 'at', 'as'];
            for (var gk = 0; gk < gks.length; gk++) {
                var kd2 = gks[gk], src2 = o.gaEd[kd2];
                if (!src2 || typeof src2 !== 'object') continue;
                for (var ke in src2) {
                    if (!src2.hasOwnProperty.call(src2, ke) || !/^S[2-5]\|[LC]$/.test(ke)) continue;
                    var nv = +src2[ke];
                    if (isFinite(nv)) d.gaEd[kd2][ke] = nv;
                }
            }
            /* 旧版单一 Actual-tilt（a）基于当前源计算（默认 Target），迁移到 at 避免丢失用户编辑 */
            if (o.gaEd.a && typeof o.gaEd.a === 'object') {
                for (var ke2 in o.gaEd.a) {
                    if (!o.gaEd.a.hasOwnProperty.call(o.gaEd.a, ke2) || !/^S[2-5]\|[LC]$/.test(ke2)) continue;
                    var nv2 = +o.gaEd.a[ke2];
                    if (isFinite(nv2) && !Object.prototype.hasOwnProperty.call(d.gaEd.at, ke2)) d.gaEd.at[ke2] = nv2;
                }
            }
        }
        if (o.hlG === 'g' || o.hlG === 'a') d.hlG = o.hlG;
        d.lamOrient = o.lamOrient === 'h' ? 'h' : 'v';
        S = d;
    } catch (e) {
        S = fresh();
    }
    try {
        var db = localStorage.getItem('c1v95d');
        if (db) {
            var p = JSON.parse(db);
            if (dbOk(p)) setDB(p);
        }
    } catch (e) {
    }
    if (!dbOk(DB)) {
        try {
            localStorage.removeItem('c1v95d');
        } catch (e) {
        }
        try {
            setDB(JSON.parse(ORIG));
        } catch (e) {
            setDB(buildDB());
        }
    }
    for (var kk in S.bandStep) {
        if (S.bandStep.hasOwnProperty(kk)) {
            var nn = normStep(S.bandStep[kk]);
            if (nn) S.bandStep[kk] = nn; else delete S.bandStep[kk];
        }
    }
}

export function save() {
    try {
        localStorage.setItem('c1v97', JSON.stringify(S));
    } catch (e) {
    }
    try {
        if (dbOk(DB)) localStorage.setItem('c1v95d', JSON.stringify(DB)); else localStorage.removeItem('c1v95d');
    } catch (e) {
    }
}

export function dpr() {
    if (S.dpr !== 'auto') return clamp(Math.round((window.devicePixelRatio || 1) * 1.25), 2, 4);
    return clamp(Math.round(+S.dpr) || 2, 1, 4);
}
