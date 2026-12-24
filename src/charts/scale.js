/* 自适应 Y 轴：空隙折叠、分段精度、刻度生成（纯计算，可独立复用） */
import {S, measCtx} from '../core/state.js';
import {MO2} from '../core/constants.js';
import {clamp, fmt} from '../core/util.js';

export function niceStep(x) {
    if (!(x > 0)) return 1;
    var p = Math.pow(10, Math.floor(Math.log(x) / Math.LN10)), r = x / p;
    return (r >= 5 ? 5 : r >= 2 ? 2 : 1) * p;
}

export function niceUp(x) {
    if (!(x > 0)) return 1;
    var p = Math.pow(10, Math.floor(Math.log(x) / Math.LN10)), r = x / p;
    var m = r <= 1 ? 1 : r <= 2 ? 2 : r <= 5 ? 5 : 10;
    return m * p;
}

export function axisMetrics(M, view, W) {
    var N = M.cats.length, a = view.a, b = view.b, sp = Math.max(1e-6, b - a);
    var ocm = M.axis === 'ocm';
    var i0 = Math.max(0, Math.floor(a)), i1 = Math.min(N - 1, Math.ceil(b));
    var mn = Infinity, mx = -Infinity, i, j, s, v;
    for (j = 0; j < M.ser.length; j++) {
        s = M.ser[j];
        for (i = i0; i <= i1; i++) {
            v = s.vals[i];
            if (v == null) continue;
            if (v < mn) mn = v;
            if (v > mx) mx = v;
        }
    }
    if (!isFinite(mn)) {
        mn = 0;
        mx = 1;
    }
    if (M.mode === 'group') {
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
    measCtx.font = '700 11.5px ' + MO2;
    var yw = Math.max(measCtx.measureText(fmt(mn)).width, measCtx.measureText(fmt(mx)).width);
    var L = Math.ceil(yw) + 20, Rt = ocm ? 14 : 20, T = ocm ? 26 : 28;
    var pw = W - L - Rt, sw = pw / sp;
    var rot = M.two && sw < 72;
    var trc = Math.min(M.tr || 1, 5);
    var axisH = ocm ? 64 : (rot ? 88 : (M.two ? 20 + trc * 12 : 36));
    return {L: L, pw: pw, sw: sw, rot: rot, T: T, axisH: axisH, mn: mn, mx: mx, i0: i0, i1: i1, ocm: ocm, sp: sp, a: a};
}

export function plotUsedPh(M, AM, phNom) {
    var vals = [], i, j, s;
    for (j = 0; j < M.ser.length; j++) {
        s = M.ser[j];
        for (i = AM.i0; i <= AM.i1; i++) {
            var v = s.vals[i];
            if (v != null) vals.push(v);
        }
    }
    if (!vals.length) return phNom;
    var sc = makeScale(vals, AM.mn, AM.mx, phNom, S.yAd && M.mode !== 'group' && !M.noAdapt, !M.noCtl, M.pfx);
    return sc.usedPh;
}

export function makeScale(vals, mn, mx, ph, adaptive, ctl, pfx) {
    var span = mx - mn, i, j;
    pfx = pfx || '';
    if (!(span > 0)) {
        mn -= 1;
        mx += 1;
        span = 2;
    }
    var segs = [];
    if (adaptive && vals.length > 3 && ph > 150) {
        var nb = clamp(Math.round(span / niceStep(span / 70)), 6, 90), bin = span / nb, occ = [], oc2 = [];
        for (i = 0; i < nb; i++) occ.push(false);
        for (i = 0; i < vals.length; i++) {
            var ix = clamp(Math.floor((vals[i] - mn) / bin), 0, nb - 1);
            occ[ix] = true;
        }
        for (i = 0; i < nb; i++) oc2.push(!!(occ[i] || (i > 0 && occ[i - 1]) || (i < nb - 1 && occ[i + 1])));
        i = 0;
        while (i < nb) {
            var o = oc2[i];
            j = i;
            while (j < nb && oc2[j] === o) j++;
            segs.push({a: mn + i * bin, b: mn + j * bin, occ: o});
            i = j;
        }
        for (i = 1; i < segs.length - 1; i++) if (!segs[i].occ && (segs[i].b - segs[i].a) < bin * 2.6) segs[i].occ = true;
        var mg = [];
        for (i = 0; i < segs.length; i++) {
            var last = mg[mg.length - 1];
            if (last && last.occ === segs[i].occ) last.b = segs[i].b; else mg.push({
                a: segs[i].a,
                b: segs[i].b,
                occ: segs[i].occ
            });
        }
        segs = mg.length > 1 ? mg : [];
    }
    if (!segs.length) segs = [{a: mn, b: mx, occ: true, one: 1}];
    for (i = 0; i < segs.length; i++) {
        var s0 = segs[i];
        s0.key = s0.a.toFixed(3) + '~' + s0.b.toFixed(3);
        s0.open = s0.one ? true : (S.yAll ? true : (S.yOv.hasOwnProperty(s0.key) ? !!S.yOv[s0.key] : s0.occ));
        s0.cnt = 0;
    }
    for (i = 0; i < vals.length; i++) {
        for (j = 0; j < segs.length; j++) {
            if (vals[i] >= segs[j].a && vals[i] <= segs[j].b) {
                segs[j].cnt++;
                break;
            }
        }
    }
    var closed = 0, openW = 0, det = (S.perBand ? clamp(S.detail, 0, 100) / 100 : 0);
    for (i = 0; i < segs.length; i++) {
        var g0 = segs[i];
        if (!g0.open) {
            closed++;
            g0.w = 0;
            continue;
        }
        var sp0 = g0.b - g0.a;
        g0.w = Math.pow(sp0, 1 - 0.62 * det) * Math.pow(g0.cnt + 1, 0.55 * det);
        if (!(g0.w > 0)) g0.w = sp0;
        openW += g0.w;
    }
    if (openW <= 0) {
        for (i = 0; i < segs.length; i++) {
            segs[i].open = true;
            segs[i].w = segs[i].b - segs[i].a;
            openW += segs[i].w;
        }
        closed = 0;
    }
    var ch = clamp(ph * 0.032, 9, 18);
    if (closed * ch > ph * 0.38) ch = Math.max(6, ph * 0.38 / closed);
    var avail = ph - closed * ch;
    var gmin = (ctl && S.ys !== 'auto') ? parseFloat(S.ys) : 0;

    function ovStep(q) {
        if (!ctl) return 0;
        var pre = pfx;
        var exact = S.bandStep[pre + q.key];
        if (exact && isFinite(exact.s)) return +exact.s;
        for (var kk in S.bandStep) {
            if (kk.indexOf(pre) !== 0) continue;
            if (!pre && kk.indexOf(':') >= 0) continue; /* 前缀隔离：O: / LAM: 分区步长不串入 LINK */
            var e = S.bandStep[kk];
            if (!e || !isFinite(e.s)) continue;
            if (e.a == null || e.b == null) continue;
            var m = (e.a + e.b) / 2;
            if (m >= q.a && m <= q.b) return +e.s;
        }
        return 0;
    }

    function baseStep(q, ppu) {
        var o = ovStep(q);
        if (o) return o;
        var stt = niceUp(20 / Math.max(ppu, .001));
        if (gmin > 0) stt = Math.max(stt, gmin);
        return stt;
    }

    for (i = 0; i < segs.length; i++) {
        var g = segs[i];
        if (!g.open) {
            g.h = ch;
        } else {
            g.h = avail * (g.w / openW);
            if (!(g.h > 1)) g.h = 1;
        }
    }
    var MTP = 14, CAPSEG = 6000;
    for (i = 0; i < segs.length; i++) {
        var q = segs[i];
        if (!q.open) continue;
        var ovr = ovStep(q) || (gmin > 0 ? gmin : 0);
        if (!ovr) continue;
        var spanq = q.b - q.a;
        var minH = Math.min(CAPSEG, spanq * MTP / Math.max(ovr, 1e-9));
        if (q.h < minH) q.h = minH;
    }
    var y = 0, finest = 0;
    for (i = segs.length - 1; i >= 0; i--) {
        var g2 = segs[i];
        g2.ppu = g2.open ? g2.h / (g2.b - g2.a || 1) : 0;
        if (g2.ppu > finest) finest = g2.ppu;
        g2.y0 = y;
        y += g2.h;
        g2.y1 = y;
    }
    var usedPh = y;
    return {
        mn: mn, mx: mx, segs: segs, ppu: finest, closed: closed, adaptive: segs.length > 1, usedPh: usedPh,
        Y: function (v) {
            for (var k = 0; k < segs.length; k++) {
                var q = segs[k];
                if (v >= q.a && v <= q.b) return q.y0 + (q.b - v) / (q.b - q.a || 1) * q.h;
            }
            if (v > mx) return -(v - mx) * (finest || 1);
            return y + (mn - v) * (finest || 1);
        },
        stepFor: function (q) {
            return baseStep(q, q.ppu);
        },
        ticks: function () {
            var out = [];
            for (var k = 0; k < segs.length; k++) {
                var q = segs[k];
                if (!q.open) continue;
                var st = this.stepFor(q);
                var spacing = st * q.ppu;
                if (spacing < 12) st = st * Math.ceil(12 / spacing);
                var spanq = q.b - q.a || 1;
                var n0 = Math.ceil(q.a / st - 1e-9), n1 = Math.floor(q.b / st + 1e-9);
                if (n1 - n0 > 8000) continue;
                var cnt = 0, prev = 1e9;
                for (var n = n0; n <= n1; n++) {
                    var v = n * st;
                    var yy = q.y0 + (q.b - v) / spanq * q.h;
                    if (prev - yy < 12) continue;
                    prev = yy;
                    out.push({v: Math.round(v * 1e4) / 1e4, y: yy});
                    cnt++;
                }
                if (cnt < 2) {
                    var hasA = false, hasB = false, w, q2;
                    for (w = 0; w < out.length; w++) {
                        q2 = out[w];
                        if (Math.abs(q2.y - q.y0) < 1) hasA = true;
                        if (Math.abs(q2.y - q.y1) < 1) hasB = true;
                    }
                    if (!hasA) out.push({v: Math.round(q.a * 1e4) / 1e4, y: q.y0});
                    if (!hasB) out.push({v: Math.round(q.b * 1e4) / 1e4, y: q.y1});
                }
            }
            out.sort(function (a, b) {
                return a.y - b.y;
            });
            return out;
        }
    };
}
