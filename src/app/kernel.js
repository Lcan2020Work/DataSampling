/* 应用内核：图表模型构建 → Canvas 渲染 → 交互与 UI 联动
 *
 * 目标：保持与单文件版本逐字等价的行为，同时把数据 / i18n / 状态 / 量表拆到独立模块。
 * 后续迁移 React / Angular 时，只需通过 boot.js 的 mount() 挂载，内核不感知宿主框架。
 */
import { SA2, MO2, TAU, KEYS, NES, MID, TYPES, TYLB, SRC, sb, kd, FREQ, bandOf, TRH_L, TRH_O } from '../core/constants.js';
import { el, qs, clamp, fmt, sgn, esc, rgba, hsl, h2h, pv, ab, chShort, chBand, raf, caf, toast, clearToast } from '../core/util.js';
import { t, tf, i18n } from '../i18n/index.js';
import { S, setState, fresh, load, save, dpr, fa, normStep, releaseMeas } from '../core/state.js';
import { P, fc, ramp, eb, tc, olsCol, resCol, FIX, PAL, bandCol, colHex, gaCol } from '../core/theme.js';
import { ROWS, DB, setDB, ORIG, buildDB, dbOk, ridx, rvAt, svAt, sv, sr, ov, CHLIST, POS, psk, chi, curCh, chLabel, portOf, chansOf, chiOf, setCh, setBandCh } from '../data/demo.js';
import { niceStep, niceUp, axisMetrics, plotUsedPh, makeScale } from '../charts/scale.js';

/* 跨模块共享的可变运行时标记 */
export let CH = {}, DL = 60, PLAY = 0, LOCK = 0, pin = false, hov = false, fsOn = false, fsId = null;
export let RS_LINE = '', HOVTY = null, HOK = null, HOL = null, HOVGA = null;
export let BANDS = [], BANDS_O = [], BSIG = '', BANDQ = 0, deckHome = null, deckNext = null;

/* 生命周期登记表：监听器 / 定时器 / Blob URL / rAF，dispose() 时统一释放 */
var GLIFE = [], TOUTS = [], BLURLS = [], SR_RAF = 0, DT = 0, DOT_T = 0, JT = 0, FS_T = 0, RZ_T = 0, HASH_T = 0, INIT_T = 0;
function gOn(t, ev, fn, opt) {
  t.addEventListener(ev, fn, opt);
  GLIFE.push(function () { t.removeEventListener(ev, fn, opt); });
}
function keepL(c, t, ev, fn, opt) {
  t.addEventListener(ev, fn, opt);
  c.life.push(function () { t.removeEventListener(ev, fn, opt); });
}
function setT(fn, ms) {
  var id = setTimeout(function () {
    var ix = TOUTS.indexOf(id); if (ix >= 0) TOUTS.splice(ix, 1);
    fn();
  }, ms);
  TOUTS.push(id);
  return id;
}
function clrT(id) {
  if (!id) return;
  clearTimeout(id);
  var ix = TOUTS.indexOf(id); if (ix >= 0) TOUTS.splice(ix, 1);
}

function activeLayer() {
  if (HOL) return 'ols-' + HOL;
  if (HOVGA) return 'ga-' + HOVGA;
  if (HOVTY) return HOVTY;
  if (HOK) return HOK === 'target' ? 'tg' : 'sm';
  if (S.hlO) return 'ols-' + S.hlO;
  if (S.hlG) return 'ga-' + S.hlG;
  if (S.hlT) return S.hlT;
  if (S.hlK) return S.hlK === 'target' ? 'tg' : 'sm';
  return null;
}
function srcKey(s) { return s.kind === 'target' ? 'tg' : (s.kind === 'sim' ? 'sm' : null); }
function matchData(s, K) { return !!K && (K === srcKey(s) || K === s.ty || (!!s.ga && K === 'ga-' + s.ga)); }
/* GA 叠层可见性：顶部开关默认控制；即使开关关闭，图例 hover/点击锁定也可单独显示对应折线 */
function gaVis(s) { return !s.ga || S.gaOn || HOVGA === s.ga || S.hlG === s.ga; }
function serCount(M) { var n = 0, i; for (i = 0; i < M.ser.length; i++) if (!M.ser[i].ga || gaVis(M.ser[i])) n++; return n; }
function matchOls(s, K) { return !!K && K === 'ols-' + srcKey(s); }
function assocOls(s, K) { return !!K && (K === s.ty || K === srcKey(s)); }
function hlNow() { if (HOVTY && S.types.indexOf(HOVTY) >= 0) return HOVTY; return S.hlT && S.types.indexOf(S.hlT) >= 0 ? S.hlT : null; }
function hkNow() { if (HOK) return HOK; return (S.hlK === 'target' || S.hlK === 'sim') ? S.hlK : null; }
var DEFS = [{ id: 'link', sec: 'link', n: '01', kind: 'linkAll', h: 470, mh: 340, tk: 'sLink', sk: 'cLinkSub' }];
(function () { var i; for (i = 0; i < KEYS.length; i++)DEFS.push({ id: 'kk' + KEYS[i], sec: 'keys', n: (i + 2 < 10 ? '0' : '') + (i + 2), kind: 'linkKey', key: KEYS[i], h: 320, mh: 300, sk: 'cKeySub', kl: KEYS[i] }); })();
DEFS.push({ id: 'osnr', sec: 'osnr', n: '11', kind: 'osnr', h: 330, mh: 300, tk: 'cOsnr', sk: 'cOsnrSub' });
DEFS.push({ id: 'osnrf', sec: 'osnr', n: '11b', kind: 'osnrAll', h: 330, mh: 300, tk: 'cOsnrAll', sk: 'cOsnrAllSub' });
DEFS.push({ id: 'ocm', sec: 'ocm', n: '12', kind: 'ocmAll', h: 470, mh: 340, tk: 'cOcm', sk: 'cOcmSub' });
(function () { var i; for (i = 0; i < KEYS.length; i++)DEFS.push({ id: 'oc' + KEYS[i], sec: 'ock', n: String(i + 13), kind: 'ocmKey', key: KEYS[i], h: 310, mh: 300, sk: 'cOckSub', kl: KEYS[i] }); })();
function dtitle(d) { if (d.tk) return t(d.tk); var l = d.kl > 0 ? '+' + d.kl : String(d.kl); return tf(d.kind === 'linkKey' ? 'cKeyT' : 'cOckT', l); }
function nm(k) { return { kind: k, cats: [], t2: [], regs: [], ser: [], yn: 'dBm', zoom: false, mode: 'line', empty: null, meta: null, two: false, tr: 1, ms: 8, axis: null, tops: null, noAdapt: false, noCtl: false, pfx: '' }; }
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
function regs(L) { var r = [], i, l; for (i = 0; i < L.length; i++) { l = r[r.length - 1]; if (l && l.ne === L[i].ne) l.end = i; else r.push({ ne: L[i].ne, start: i, end: i, label: L[i].ne }); } return r; }
function sk() { return S.keys.slice().sort(function (a, b) { return a - b; }); }
/* 双波段 LINK 辅助：位置 → 槽位 / 对应行 / 横坐标双标签（C 与 L 同时展示） */
function slotFor(p, T) {
  if (p.an) return p.id;
  if (p.mask === 'P') return p.ne + '.PORT.' + p.dir;
  if (p.mask === 'E') return p.slot;
  return psk(p, T);
}
function srOf(slot, band) { var i = slot ? ridx(slot, band) : -1; return i < 0 ? null : ROWS[i]; }
/* 横坐标双波段标签：顺序随展示顺序（默认 PORT→L→C，即 L 在前、C 在后），与 Δ 矩阵单元格行序保持一致 */
function posT2(p) {
  var OB = ordBands(), a = [], i, q, pC = null, pL = null, rest = [];
  if (p.an) {
    for (i = 0; i < OB.length; i++) a.push(chLabel(CHLIST[bandCi(OB[i])]));
    return a;
  }
  if (p.mask === 'P' || p.mask === 'E') {
    for (i = 0; i < OB.length; i++) { q = portOf(p.id, OB[i]); if (q) a.push(q + ' (' + OB[i] + ')'); }
    return a.length ? a : (p.t2 ? p.t2.slice() : []);
  }
  var src = p.t2 ? p.t2 : [];
  for (i = 0; i < src.length; i++) {
    q = src[i];
    if (q.indexOf('AMPLIFIER-') === 0 && /C$/.test(q)) pC = q;
    else if (q.indexOf('AMPLIFIER-') === 0 && /L$/.test(q)) pL = q;
    else rest.push(q);
  }
  for (i = 0; i < OB.length; i++) { if (OB[i] === 'C' && pC) a.push(pC); else if (OB[i] === 'L' && pL) a.push(pL); }
  return rest.concat(a);
}
/* C 波段沿用源色（按 KEY 明度），L 波段用 L-Band 紫系深浅（与 OSNR 四线一致），同屏可一眼区分 C / L */
function lnCol(kind, band, ki) {
  if (band === 'C') return ramp(kind === 'target' ? 'tg' : 'sm', ki);
  var a = h2h(osnrCol(kind, band)), q = ki / 8;
  return hsl(a[0], a[1], clamp(a[2] + (q - .5) * 26, 16, 88));
}
function bLink(d) {
  var M = nm(d.kind), L = vpos(), KS, i, j, q, si, k, ki, s, T, ti, key, bd, ci, any = false, tr = 1, OTS = ordTypes(), BDS = ['C', 'L'];
  var cch = curCh();
  M.pfx = '';
  if (!L.length) { M.empty = t('eNe'); return M; }
  if (!S.src.length) { M.empty = t('eSrc'); return M; }
  KS = d.kind === 'linkAll' ? sk() : [d.key];
  for (i = 0; i < L.length; i++) {
    var t2 = posT2(L[i]);
    M.cats.push(L[i].t1); M.t2.push(t2);
    if (t2.length > tr) tr = t2.length;
  }
  M.two = true; M.tr = tr; M.zoom = true; M.ms = 4; M.regs = regs(L); M.mode = S.mode; M.ch = cch.f;
  /* C / L 双波段常驻同屏：每个波段各读各表（C 读 C 表、L 读 L 表），不再随下拉切换断线 / 隐藏 */
  for (si = 0; si < SRC.length; si++) {
    s = SRC[si];
    if (S.src.indexOf(s.id) < 0) continue;
    for (j = 0; j < KS.length; j++) {
      k = KS[j]; ki = k + 3;
      for (ti = 0; ti < OTS.length; ti++) {
        T = OTS[ti];
        if (S.types.indexOf(T) < 0) continue;
        if (T === 'PORT') {
          /* 光层 Port：C / L 两波段各一条（两表数值不同），仅 S2.OUT–S5.IN 的 6 个位置有值 */
          for (var bi = 0; bi < BDS.length; bi++) {
            bd = BDS[bi]; ci = bandCi(bd);
            var lvP = [], lmP = [];
            for (q = 0; q < L.length; q++) {
              key = psk(L[q], 'PORT');
              var vvP = key ? svAt(s.id, ci, key, ki) : null;
              lvP.push(vvP); lmP.push(key ? srOf(key, bd) : null);
              if (vvP !== null) any = true;
            }
            M.ser.push({ nm: s.sh + '·k' + k + '·Port·' + bd, c: lnCol(s.kind, bd, ki), dash: kd(s.kind), kind: s.kind, vals: lvP, meta: lmP, sym: 1, mul: 1, lab: {}, ty: 'PORT', gap: true, thin: 1, z: s.kind === 'target' ? 4 : 3 });
          }
        } else {
          /* C-Band / L-Band：整条链 14 点（OCH + 电层端口 + 放大器 / 光层 Port）各自成线 */
          bd = T; ci = bandCi(bd);
          var bv = [], bm = [];
          for (q = 0; q < L.length; q++) {
            var slot = slotFor(L[q], bd);
            var vv = slot ? svAt(s.id, ci, slot, ki) : null;
            bv.push(vv); bm.push(slot ? srOf(slot, bd) : null);
            if (vv !== null) any = true;
          }
          M.ser.push({ nm: s.sh + '·k' + k + '·' + TYLB[bd], c: lnCol(s.kind, bd, ki), dash: kd(s.kind), kind: s.kind, vals: bv, meta: bm, sym: 1, mul: 1, lab: {}, ty: bd, gap: true, thin: 1, z: s.kind === 'target' ? 5 : 4 });
        }
      }
    }
  }
  if (!any) { M.empty = t('eData'); M.ser = []; }
  return M;
}
/* C / L Band 各自的当前信道索引（供 OSNR 四线读取顶部下拉框选择） */
function bandCi(band) {
  var f = band === 'C' ? S.chC : S.chL, ix = chiOf(f), a;
  if (ix >= 0 && CHLIST[ix].b === band) return ix;
  a = chansOf(band);
  return a.length ? chiOf(a[0].f) : 0;
}
/* OSNR 四线配色：C 用源色（Target 蓝 / Sim 琥珀），L 用 L-Band 紫色系（Target 深 / Sim 浅） */
function osnrCol(kind, band) {
  if (band === 'C') return fc(kind === 'target' ? 'tg' : 'sm');
  if (kind === 'target') return tc('L');
  var a = h2h(tc('L'));
  return hsl(a[0], a[1], clamp(a[2] + (S.theme === 'light' ? -12 : 10), 16, 86));
}
/* OSNR：Target C / Sim C / Target L / Sim L 四线，随 C / L Band 信道下拉切换（不随 -3→+5 KEY 变化） */
function bOsnr() {
  var M = nm('osnr'), i, j, idx = ridx('OSNR'), vl, any = false;
  var lines = [
    { id: 'tg', kind: 'target', band: 'C', lb: 'Target C', ci: bandCi('C'), dash: kd('target'), tagDy: -13, z: 4 },
    { id: 'sm', kind: 'sim', band: 'C', lb: 'Sim C', ci: bandCi('C'), dash: kd('sim'), tagDy: 13, z: 3 },
    { id: 'tg', kind: 'target', band: 'L', lb: 'Target L', ci: bandCi('L'), dash: kd('target'), tagDy: -13, z: 4 },
    { id: 'sm', kind: 'sim', band: 'L', lb: 'Sim L', ci: bandCi('L'), dash: kd('sim'), tagDy: 13, z: 3 }
  ];
  M.pfx = '';
  if (!S.src.length) { M.empty = t('eSrc'); return M; }
  for (i = 0; i < KEYS.length; i++) M.cats.push(String(KEYS[i]));
  M.yn = 'dB'; M.mode = 'line'; M.noAdapt = true; M.noCtl = true;
  for (i = 0; i < lines.length; i++) {
    var ln = lines[i];
    if (S.src.indexOf(ln.id) < 0) continue;
    vl = [];
    for (j = 0; j < KEYS.length; j++) { var v = rvAt(ln.id, ln.ci, idx, KEYS[j] + 3); vl.push(v); if (v != null) any = true; }
    M.ser.push({ nm: ln.lb, c: osnrCol(ln.kind, ln.band), dash: ln.dash, kind: ln.kind, vals: vl, meta: [], sym: 1, mul: 1, lab: {}, ty: null, z: ln.z, ep: ln.lb, tagDy: ln.tagDy });
  }
  if (!any) { M.empty = t('eData'); M.ser = []; }
  return M;
}
/* OSNR · 全信道频率汇总：X=全部信道频率（升序，C+L），Y=当前所选 KEY(−3→+5) 的 OSNR 值；不随 C / L Band 信道下拉变化 */
function bOsnrAll() {
  var M = nm('osnrAll'), i, j, q, s, k, ki, oi = ridx('OSNR'), KS = sk(), chs = [], any = false, v;
  M.pfx = '';
  if (!S.src.length) { M.empty = t('eSrc'); return M; }
  for (i = 0; i < CHLIST.length; i++) chs.push({ f: CHLIST[i].f, b: CHLIST[i].b, ci: i });
  chs.sort(function (a, b) { return a.f - b.f; });
  for (i = 0; i < chs.length; i++) { M.cats.push(chShort(chs[i].f)); M.t2.push([TYLB[chs[i].b]]); }
  M.two = true; M.yn = 'dB'; M.mode = 'line'; M.noAdapt = true; M.noCtl = true;
  for (i = 0; i < SRC.length; i++) {
    s = SRC[i]; if (S.src.indexOf(s.id) < 0) continue;
    for (j = 0; j < KS.length; j++) {
      k = KS[j]; ki = k + 3;
      var vl = [];
      for (q = 0; q < chs.length; q++) { v = rvAt(s.id, chs[q].ci, oi, ki); vl.push(v); if (v != null) any = true; }
      M.ser.push({ nm: s.sh + '·k' + k + '·OSNR', c: ramp(s.id, ki), dash: kd(s.kind), kind: s.kind, vals: vl, meta: [], sym: 1, mul: 1, lab: {}, ty: null, z: s.kind === 'target' ? 4 : 3 });
    }
  }
  if (!any) { M.empty = t('eData'); M.ser = []; }
  return M;
}
var OCHPAD = 7, OCHMID = 3;
/* ===== OCM Gain-tilt / Actual-tilt：展示顺序、默认值、OLS 计算与覆盖值 =====
 * ordTypes()/ordBands()：S.ord 控制 PORT → L → C（默认）与 PORT → C → L 的展示顺序
 * Gain-tilt 固定默认值（T/S 共用同一份数据；参考网元面板，按物理波段映射）：
 *   S2 L=-0.01 C=0.01 · S3 L=-2.2 C=-4 · S4 L=-0.99 C=-4 · S5 L=-2.51 C=-4
 * Actual-tilt T/S 独立：对应网元 L/C 板块 OLS 拟合直线起点值 − 末点值（T 取 Target，S 取 Sim）
 * 覆盖值存于 S.gaEd：g（Gain 共用）/ at（Actual-T）/ as（Actual-S）
 */
var GA_NES = ['S2', 'S3', 'S4', 'S5'];
var GA_DEF = { S2: { L: -0.01, C: 0.01 }, S3: { L: -2.2, C: -4 }, S4: { L: -0.99, C: -4 }, S5: { L: -2.51, C: -4 } };
function ordTypes() { return S.ord === 'PCL' ? ['PORT', 'C', 'L'] : ['PORT', 'L', 'C']; }
function ordBands() { return S.ord === 'PCL' ? ['C', 'L'] : ['L', 'C']; }
function gaKey() { var ks = sk(); return ks.indexOf(S.cur) >= 0 ? S.cur : ks[0]; }
function gaFit(ne, band, key, srcId) {
  var ki = key + 3, vl = [], i, f;
  for (i = 0; i < FREQ.length; i++) { f = FREQ[i]; if (bandOf(f) !== band) continue; vl.push(ov(srcId, ne, f, ki)); }
  var fit = olsFit(vl, 0, vl.length - 1);
  if (!fit) return null;
  return (fit.m * fit.za + fit.c) - (fit.m * fit.zb + fit.c);
}
function gaHasEd(kind, ne, band) { var o = S.gaEd && S.gaEd[kind]; return !!o && Object.prototype.hasOwnProperty.call(o, ne + '|' + band); }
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
  var cats = [], rg = [], meta = [], tops = [], i, j, ne, bd, s0, f, first = true, ch0 = curCh();
  var vis = []; for (i = 0; i < NES.length; i++)if (S.ne.indexOf(NES[i]) >= 0) vis.push(NES[i]);
  for (i = 0; i < vis.length; i++) {
    ne = vis[i];
    if (ne === 'S1' || ne === 'S6') {
      s0 = cats.length;
      for (var pc = 0; pc < OCHPAD; pc++) {
        if (pc === OCHMID) { cats.push(chShort(ch0.f)); meta.push({ ne: ne, f: ch0.f, och: 1 }); }
        else { cats.push(''); meta.push({ ne: ne }); }
      }
      rg.push({ ne: ne, band: 'OCH', start: s0, end: s0 + OCHPAD - 1, sep: first ? null : 'ne' });
    } else {
      /* OCM 内部分块顺序与展示顺序一致：默认 PORT → L → C（OCM 无 PORT，因此先 L 后 C） */
      var nf = true, OTS = ordTypes();
      for (j = 0; j < OTS.length; j++) {
        bd = OTS[j];
        if (bd === 'PORT' || S.types.indexOf(bd) < 0) continue;
        s0 = cats.length;
        var f0 = null, f1 = null;
        for (var q = 0; q < FREQ.length; q++) { f = FREQ[q]; if (bandOf(f) !== bd) continue; if (f0 === null) f0 = f; f1 = f; cats.push((f / 1000).toFixed(2)); meta.push({ ne: ne, f: f, band: bd }); }
        if (s0 < cats.length) { rg.push({ ne: ne, band: bd, start: s0, end: cats.length - 1, sep: first ? null : (nf ? 'ne' : 'band') }); nf = false; }
      }
    }
    first = false;
  }
  for (i = 0; i < rg.length; i++) {
    var r0 = rg[i];
    if (!tops.length || tops[tops.length - 1].ne !== r0.ne) tops.push({ ne: r0.ne, start: r0.start, end: r0.end });
    else tops[tops.length - 1].end = r0.end;
  }
  return { cats: cats, regs: rg, meta: meta, tops: tops };
}
function olsFit(vl, za, zb) {
  var n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, z, v;
  for (z = za; z <= zb; z++) { v = vl[z]; if (v == null) continue; n++; sx += z; sy += v; sxx += z * z; sxy += z * v; }
  if (n < 3) return null;
  var den = n * sxx - sx * sx;
  if (den === 0) return null;
  var m = (n * sxy - sx * sy) / den, c = (sy - m * sx) / n, ym = sy / n, sst = 0, sse = 0;
  for (z = za; z <= zb; z++) { v = vl[z]; if (v == null) continue; var fv = m * z + c; sse += (v - fv) * (v - fv); sst += (v - ym) * (v - ym); }
  return { m: m, c: c, r2: sst > 0 ? 1 - sse / sst : 1, n: n, za: za, zb: zb };
}
function bOcm(d) {
  var M = nm(d.kind), KS, L = oLay(), i, j, q, z, k, ki, s, r, vl, mm, col, any = false, m2;
  M.pfx = 'O:';
  KS = d.kind === 'ocmKey' ? [d.key] : sk();
  if (!L.regs.length) { M.empty = t('eReg'); return M; }
  if (!S.src.length) { M.empty = t('eSrc'); return M; }
  M.cats = L.cats; M.regs = L.regs; M.meta = L.meta; M.tops = L.tops; M.zoom = true; M.axis = 'ocm';
  for (i = 0; i < SRC.length; i++) {
    s = SRC[i]; if (S.src.indexOf(s.id) < 0) continue;
    for (j = 0; j < KS.length; j++) {
      k = KS[j]; ki = k + 3;
      for (q = 0; q < L.regs.length; q++) {
        r = L.regs[q]; vl = []; mm = [];
        for (z = 0; z < L.cats.length; z++) { vl.push(null); mm.push(null); }
        col = ramp(s.id, ki);
        for (z = r.start; z <= r.end; z++) {
          m2 = L.meta[z]; if (!m2) continue;
          if (m2.och) {
            var ovv = sv(s.id, m2.ne + '.OCH', ki);
            vl[z] = ovv; mm[z] = { nm: 'OCH ' + chShort(m2.f) + ' ' + (m2.ne === 'S1' ? 'OUT' : 'IN'), mt: 'OCH-POWER' };
            if (ovv !== null) any = true;
            continue;
          }
          if (m2.f === undefined) continue;
          vl[z] = ov(s.id, r.ne, m2.f, ki); mm[z] = { nm: 'OCM-' + (m2.f * 1000), mt: 'OPTICAL-POWER' };
          if (vl[z] !== null) any = true;
        }
        var fit = (r.band === 'OCH') ? null : olsFit(vl, r.start, r.end);
        M.ser.push({ nm: s.sh + '·k' + k + '·' + r.ne + '·' + r.band, c: col, dash: kd(s.kind), kind: s.kind, vals: vl, meta: mm, sym: 1, mul: .9, lab: {}, ty: r.band === 'OCH' ? null : r.band, ols: fit, z: s.kind === 'target' ? 4 : 3 });
      }
    }
  }
  /* Gain-tilt / Actual-tilt 叠层：每个 S2–S5 的 L/C 板块中心一个点，按 X 顺序连成折线（共四条）
   * Gain-tilt-T / Gain-tilt-S 共用同一份增益数据（S 以虚线与空心点区分）；Actual-tilt-T / Actual-tilt-S 分别取 Target / Sim 的 OLS 拟合
   * 始终构建进 M.ser；是否绘制由 gaVis() 决定（顶部开关关闭时仍可通过图例 hover/点击临时显示） */
  if (any) {
    var GK = d.kind === 'ocmKey' ? d.key : gaKey();
    var GKINDS = [
      { ga: 'g', kind: 'g', pair: 't', nm: 'gaGT', dash: null, tagDy: -9, z: 6.9 },
      { ga: 'g', kind: 'g', pair: 's', nm: 'gaGS', dash: [5, 3], tagDy: -20, z: 6.8 },
      { ga: 'a', kind: 'at', pair: 't', nm: 'gaAT', dash: null, tagDy: 9, z: 6.7 },
      { ga: 'a', kind: 'as', pair: 's', nm: 'gaAS', dash: [5, 3], tagDy: 20, z: 6.6 }
    ];
    for (i = 0; i < GKINDS.length; i++) {
      var gk3 = GKINDS[i], gd = gk3.ga, gv = [], gm = [], gp = [];
      for (z = 0; z < L.cats.length; z++) { gv.push(null); gm.push(null); }
      for (q = 0; q < L.regs.length; q++) {
        r = L.regs[q];
        if (r.band !== 'L' && r.band !== 'C') continue;
        if (GA_NES.indexOf(r.ne) < 0) continue;
        var gval = gaVal(gk3.kind, r.ne, r.band, GK);
        if (gval == null || !isFinite(gval)) continue;
        var gix = Math.round((r.start + r.end) / 2);
        gv[gix] = gval; gp.push(gix);
      }
      if (!gp.length) continue;
      M.ser.push({ nm: t(gk3.nm), c: gaCol(gd), dash: gk3.dash, kind: 'ga', ga: gd, pair: gk3.pair, vals: gv, meta: gm, sym: 1, mul: 1, lab: {}, ty: null, z: gk3.z, pts: gp, tagDy: gk3.tagDy });
    }
  }
  if (!any) { M.empty = t('eData'); M.ser = []; }
  return M;
}
function build(d) { return d.kind === 'osnr' ? bOsnr() : d.kind === 'osnrAll' ? bOsnrAll() : d.kind === 'linkAll' || d.kind === 'linkKey' ? bLink(d) : bOcm(d); }
function plan(vl, i0, i1, pp, all, ms) {
  var runs = [], cur = null, i, out = [], tot = 0, r, R, st, seen, k, u = [];
  for (i = i0; i <= i1; i++) { if (vl[i] == null) { if (cur) { runs.push(cur); cur = null; } continue; } if (!cur) cur = { a: i, b: i }; else cur.b = i; }
  if (cur) runs.push(cur);
  for (r = 0; r < runs.length; r++) { R = runs[r]; tot += R.b - R.a + 1; if (all) { for (i = R.a; i <= R.b; i++)out.push(i); continue; } st = Math.max(1, Math.ceil(ms / Math.max(pp, .001))); seen = {}; seen[R.a] = 1; seen[R.b] = 1; for (i = R.a; i <= R.b; i += st)seen[i] = 1; for (k in seen) if (seen.hasOwnProperty(k)) out.push(+k); }
  out.sort(function (a, b) { return a - b; });
  for (i = 0; i < out.length; i++)if (!i || out[i] !== out[i - 1]) u.push(out[i]);
  return { idx: u, total: tot };
}
function rrect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function segDist(px, py, x1, y1, x2, y2) { var dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy; if (!L2) return Math.hypot(px - x1, py - y1); var tt = ((px - x1) * dx + (py - y1) * dy) / L2; tt = clamp(tt, 0, 1); return Math.hypot(px - (x1 + tt * dx), py - (y1 + tt * dy)); }
/* OCM 横坐标频率标签布局（纯计算，可独立测试）：
 * - 每个 C/L-Band 段的起始频率贴住段落左边界、终点频率贴住右边界，固定展示；
 * - 中间频率按当前分辨率（每类像素宽 sw）动态决定展示数量并均匀分布，互不重叠；
 * - OCH 单点频率居中展示，若与相邻固定端点标签冲突则让位。 */
export function ocmAxisLabels(regs, meta, X, sw, plotL, plotR, measure) {
  var out = [], boxes = [], edgePad = 2, gap = 5, segs = [], i, k, j, r, mc, t, w, cx, bc;
  function txt(m) { return (m.och ? m.f / 1e6 : m.f / 1000).toFixed(2); }
  function hit(b, pad) {
    for (var q = 0; q < boxes.length; q++) if (b[0] - pad < boxes[q][1] && b[1] + pad > boxes[q][0]) return true;
    return false;
  }
  /* 1) 固定端点：C/L-Band 起始频率左对齐贴左边界，终点频率贴右边界 */
  for (i = 0; i < regs.length; i++) {
    r = regs[i];
    if (r.band === 'OCH') continue;
    var seg = { r: r, x1: null, x2: null };
    segs.push(seg);
    var m0 = meta[r.start], xL = X(r.start) - sw / 2;
    if (m0 && m0.f !== undefined && xL >= plotL - 0.01 && xL <= plotR) {
      t = txt(m0); w = measure(t);
      var px = Math.min(Math.max(xL + edgePad, plotL), Math.max(plotL, plotR - w));
      if (!hit([px, px + w], 1)) { boxes.push([px, px + w]); out.push({ x: px, t: t, al: 'left' }); seg.x1 = px + w; }
    }
    var m1 = meta[r.end], xR = X(r.end) + sw / 2;
    if (m1 && m1.f !== undefined && xR <= plotR + 0.01 && xR >= plotL) {
      t = txt(m1); w = measure(t);
      var ex = Math.max(Math.min(xR - edgePad, plotR) - w, plotL);
      if (!hit([ex, ex + w], 1)) { boxes.push([ex, ex + w]); out.push({ x: ex, t: t, al: 'left' }); seg.x2 = ex; }
    }
  }
  /* 2) OCH 单点频率：居中，冲突时让位 */
  for (i = 0; i < regs.length; i++) {
    r = regs[i];
    if (r.band !== 'OCH') continue;
    mc = meta[r.start + OCHMID];
    if (!mc || mc.f === undefined) continue;
    t = txt(mc); w = measure(t);
    cx = X(r.start + OCHMID);
    if (cx < plotL || cx > plotR) continue;
    cx = Math.min(Math.max(cx, plotL + w / 2), plotR - w / 2);
    bc = [cx - w / 2, cx + w / 2];
    if (!hit(bc, gap / 2)) { boxes.push(bc); out.push({ x: cx, t: t, al: 'center' }); }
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
      cs.push({ x: xk, t: tk, w: wk });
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
          if (dd < bd) { bd = dd; bi = k; }
        }
        if (bi < 0) ok = false; else { used[bi] = 1; picks.push(bi); }
      }
      if (!ok) continue;
      var nb = [];
      for (k = 0; k < picks.length; k++) {
        var cd = cs[picks[k]], bl = cd.x - cd.w / 2, br = cd.x + cd.w / 2;
        if (bl < limL - 0.01 || br > limR + 0.01) { ok = false; break; }
        nb.push({ b: [bl, br], x: cd.x, t: cd.t });
      }
      if (!ok) continue;
      nb.sort(function (a, b) { return a.b[0] - b.b[0]; });
      for (k = 0; k < nb.length; k++) {
        if (k && nb[k].b[0] - nb[k - 1].b[1] < 1.5) { ok = false; break; }
        if (hit(nb[k].b, 1)) { ok = false; break; }
      }
      if (!ok) continue;
      for (k = 0; k < nb.length; k++) { boxes.push(nb[k].b); out.push({ x: nb[k].x, t: nb[k].t, al: 'center' }); }
      break;
    }
  }
  out.sort(function (a, b) { return a.x - b.x; });
  return out;
}
function drawAxis(g, W, H, M, view, AM, bg) {
  var p = P();
  if (bg) { g.fillStyle = bg; g.fillRect(0, 0, W, H); } else { g.clearRect(0, 0, W, H); }
  var N = M.cats.length, a = view.a, b = view.b, sp = Math.max(1e-6, b - a);
  var i0 = Math.max(0, Math.floor(a)), i1 = Math.min(N - 1, Math.ceil(b));
  function X(ix) { return AM.L + (ix + .5 - a) / sp * AM.pw; }
  var sw = AM.sw, i;
  g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.globalAlpha = 1; g.setLineDash([]);
  if (M.axis === 'ocm') {
    var y1 = 8, y2 = 22, y3 = 34;
    g.textBaseline = 'top';
    for (i = 0; i < M.tops.length; i++) {
      var tp = M.tops[i], tx1 = Math.max(AM.L, X(tp.start) - sw / 2), tx2 = Math.min(AM.L + AM.pw, X(tp.end) + sw / 2);
      g.fillStyle = p.bt; g.font = '800 10.5px ' + MO2; g.textAlign = 'center';
      g.fillText(tp.ne, (tx1 + tx2) / 2, y1);
    }
    for (i = 0; i < M.regs.length; i++) {
      var rr = M.regs[i], rx1 = X(rr.start) - sw / 2, rx2 = X(rr.end) + sw / 2, cx = (rx1 + rx2) / 2;
      g.fillStyle = rr.band === 'OCH' ? p.mt : tc(rr.band); g.font = '700 9.5px ' + MO2; g.textAlign = 'center';
      g.fillText(rr.band === 'OCH' ? 'OCH' : TYLB[rr.band], cx, y2);
    }
    g.font = '600 9px ' + MO2;
    var flabs = ocmAxisLabels(M.regs, M.meta, X, sw, AM.L, AM.L + AM.pw, function (tx2) { return g.measureText(tx2).width; });
    g.fillStyle = p.tick; g.textBaseline = 'top';
    for (var li = 0; li < flabs.length; li++) { g.textAlign = flabs[li].al; g.fillText(flabs[li].t, flabs[li].x, y3 + 1); }
  } else {
    for (i = i0; i <= i1; i++) {
      var lx = X(i); if (lx < AM.L - 6 || lx > AM.L + AM.pw + 6) continue;
      if (AM.rot) {
        g.save(); g.translate(lx, 10); g.rotate(-Math.PI / 4.2); g.textAlign = 'right'; g.textBaseline = 'top'; g.fillStyle = p.tick; g.font = '700 9.5px ' + MO2; g.fillText(M.cats[i], 0, 0); g.restore();
      } else {
        g.textAlign = 'center'; g.textBaseline = 'top'; g.fillStyle = p.tick; g.font = '700 10.5px ' + MO2; g.fillText(M.cats[i], lx, 6);
        if (M.two && M.t2[i] && M.t2[i].length) {
          var rr2 = M.t2[i], show = rr2.length > 5 ? rr2.slice(0, 4).concat(['…+' + (rr2.length - 4)]) : rr2, mw = 0, j2;
          g.font = '600 9.5px ' + MO2;
          for (j2 = 0; j2 < show.length; j2++) { var w2 = g.measureText(ab(show[j2])).width; if (w2 > mw) mw = w2; }
          if (mw <= sw + 30 && mw <= 210) { g.fillStyle = p.name; for (j2 = 0; j2 < show.length; j2++)g.fillText(ab(show[j2]), lx, 20 + j2 * 12); }
          g.font = '700 10.5px ' + MO2;
        }
      }
    }
  }
}
function draw(g, W, H, M, view, hi, bg, opt) {
  var p = P(), i, j, s, v, showL = !opt || opt.lines !== false, R = dpr(), hbi = opt && opt.hb != null ? opt.hb : -1;
  var AK = activeLayer(), ocm = M.axis === 'ocm';
  var HT = hlNow(), HS = opt && opt.hsr != null ? opt.hsr : -1, HK = hkNow();
  var GAK = (AK && AK.indexOf('ga-') === 0) ? AK.slice(3) : null;
  for (j = 0; j < M.ser.length; j++)M.ser[j]._i = j;
  function isHiS(ss) { return (HT && ss.ty === HT) || (ss._i === HS) || (HK && ss.kind === HK) || !!(GAK && ss.ga && ss.ga === GAK); }
  function hiCol(ss) { if (HT && ss.ty === HT) return tc(HT); if (ss._i === HS) return ss.ty ? tc(ss.ty) : ss.c; return ss.c; }
  var active = !!HT || HS >= 0 || !!HK || !!GAK;
  function SN(x) { return Math.round(x * R) / R; }
  g.clearRect(0, 0, W, H);
  g.fillStyle = bg || p.bg; g.fillRect(0, 0, W, H);
  g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.globalAlpha = 1; g.setLineDash([]);
  if (M.empty || !M.ser.length) { g.fillStyle = p.mt; g.font = '700 13px ' + SA2; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(M.empty || t('noData'), W / 2, H / 2); return null; }
  var N = M.cats.length, a = view.a, b = view.b, sp = Math.max(1e-6, b - a), i0 = Math.max(0, Math.floor(a)), i1 = Math.min(N - 1, Math.ceil(b));
  var isBar = M.mode === 'group', mn = Infinity, mx = -Infinity, vals = [];
  for (j = 0; j < M.ser.length; j++) { s = M.ser[j]; if (s.ga && !gaVis(s)) continue; for (i = i0; i <= i1; i++) { v = s.vals[i]; if (v == null) continue; if (v < mn) mn = v; if (v > mx) mx = v; vals.push(v); } }
  if (!isFinite(mn) || !isFinite(mx)) { g.fillStyle = p.mt; g.font = '700 13px ' + SA2; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t('eWin'), W / 2, H / 2); return null; }
  if (isBar) { mn = Math.min(mn, 0); mx = Math.max(mx, 0); }
  if (mn === mx) { mn -= 1; mx += 1; }
  var pad = (mx - mn) * 0.05; mn -= pad; mx += pad;
  g.font = '700 11.5px ' + MO2;
  var yw = Math.max(g.measureText(fmt(mn)).width, g.measureText(fmt(mx)).width);
  var L = Math.ceil(yw) + 20, Rt = ocm ? 14 : 20, T = ocm ? 26 : 28;
  var pw = W - L - Rt, sw = pw / sp;
  var rot = M.two && sw < 72;
  var phNom = H - T;
  if (pw < 60 || phNom < 80) return null;
  function X(ix) { return L + (ix + .5 - a) / sp * pw; }
  var sc = makeScale(vals, mn, mx, (opt && opt.phNom) || phNom, S.yAd && !isBar && !M.noAdapt, !M.noCtl, M.pfx);
  var ph = Math.max(phNom, sc.usedPh);
  function Y(vv) { return T + sc.Y(vv); }
  var tkRaw = sc.ticks(), tk = [], lastKY = -1e9, foldYs = [], fi;
  for (fi = 0; fi < sc.segs.length; fi++) { if (!sc.segs[fi].open) { foldYs.push(T + sc.segs[fi].y0, T + sc.segs[fi].y1); } }
  for (i = 0; i < tkRaw.length; i++) {
    var nearFold = false;
    for (fi = 0; fi < foldYs.length; fi++) { if (Math.abs(tkRaw[i].y - foldYs[fi]) < 4) { nearFold = true; break; } }
    if (nearFold) continue;
    if (tkRaw[i].y - lastKY >= 12) { tk.push(tkRaw[i]); lastKY = tkRaw[i].y; }
  }
  /* 折线端点标签（LINK 波段/来源 · OSNR 四线 · GA T/S）：与本图已放置标签做矩形碰撞避让，重叠时按上下步进错开（解决右端同值标签完全重叠） */
  var tagRects = [];
  function gaTag(px, py, side, txt, col, alpha2, dy2) {
    g.save();
    g.font = '800 7.5px ' + MO2;
    var wd2 = g.measureText(txt).width + 6, hh2 = 9, dOff = [0, -11, 11, -22, 22, -33, 33], oi, od, tr2, rb2, hit2, ty3, rc;
    var tx3 = side < 0 ? px - wd2 - 7 : px + 7;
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
      rc = [tx3 - 1, ty3 - 1, tx3 + wd2 + 1, ty3 + hh2 + 1];
      hit2 = false;
      for (tr2 = 0; tr2 < tagRects.length; tr2++) {
        rb2 = tagRects[tr2];
        if (rc[0] < rb2[2] && rc[2] > rb2[0] && rc[1] < rb2[3] && rc[3] > rb2[1]) { hit2 = true; break; }
      }
      if (!hit2) break;
    }
    tagRects.push([tx3 - 1, ty3 - 1, tx3 + wd2 + 1, ty3 + hh2 + 1]);
    g.globalAlpha = alpha2; g.fillStyle = col;
    rrect(g, tx3, ty3, wd2, hh2, 3); g.fill();
    g.fillStyle = S.theme === 'dark' ? '#06121c' : '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(txt, tx3 + wd2 / 2, ty3 + hh2 / 2 + 0.5);
    g.restore();
  }
  var force = S.all || !showL || (S.ne.length === 1 && S.single), msp = 46 * (1 - S.den / 100), la = S.la / 100;
  if (ocm) {
    for (i = 0; i < M.regs.length; i++) {
      var r = M.regs[i], x1 = Math.max(L, X(r.start) - sw / 2), x2 = Math.min(L + pw, X(r.end) + sw / 2);
      if (x2 <= x1) continue;
      g.fillStyle = bandCol(r.ne); g.fillRect(x1, T, x2 - x1, ph);
    }
    for (i = 0; i < M.regs.length; i++) {
      var r2 = M.regs[i]; if (!r2.sep) continue;
      var sx = SN(X(r2.start) - sw / 2) + .5 / R;
      g.strokeStyle = p.axis; g.lineWidth = 1.2; g.setLineDash(r2.sep === 'band' ? [5, 4] : []);
      g.beginPath(); g.moveTo(sx, T); g.lineTo(sx, T + ph); g.stroke(); g.setLineDash([]);
    }
  } else {
    for (i = 0; i < M.regs.length; i++) {
      var r3 = M.regs[i], x3 = Math.max(L, X(r3.start) - sw / 2), x4 = Math.min(L + pw, X(r3.end) + sw / 2);
      if (x4 <= x3) continue;
      g.fillStyle = bandCol(r3.ne); g.fillRect(x3, T, x4 - x3, ph);
      g.strokeStyle = p.bb; g.lineWidth = 1; g.strokeRect(SN(x3) + .5 / R, SN(T) + .5 / R, Math.max(1, SN(x4 - x3) - 1 / R), SN(ph) - 1 / R);
      if (x4 - x3 > 60 && !rot) { g.fillStyle = p.bt; g.font = '700 10.5px ' + SA2; g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText(r3.label, (x3 + x4) / 2, T + 6); }
    }
  }
  var hatch = null;
  if (sc.closed > 0) {
    try { var hc = document.createElement('canvas'); hc.width = 7; hc.height = 7; var hg = hc.getContext('2d'); hg.strokeStyle = p.foldln; hg.lineWidth = 1; hg.beginPath(); hg.moveTo(-1, 6); hg.lineTo(6, -1); hg.moveTo(1, 8); hg.lineTo(8, 1); hg.stroke(); hatch = g.createPattern(hc, 'repeat'); } catch (e) { hatch = null; }
  }
  for (i = 0; i < sc.segs.length; i++) {
    var sg2 = sc.segs[i], sy0 = T + sg2.y0, sy1 = T + sg2.y1;
    if (!sg2.open) {
      g.fillStyle = p.fold; g.fillRect(L, sy0, pw, sy1 - sy0);
      if (hatch) { g.globalAlpha = .5; g.fillStyle = hatch; g.fillRect(L, sy0, pw, sy1 - sy0); g.globalAlpha = 1; }
      g.strokeStyle = p.foldln; g.lineWidth = 1; g.setLineDash([5, 4]);
      g.beginPath(); g.moveTo(L, SN(sy0) + .5 / R); g.lineTo(L + pw, SN(sy0) + .5 / R); g.moveTo(L, SN(sy1) + .5 / R); g.lineTo(L + pw, SN(sy1) + .5 / R); g.stroke(); g.setLineDash([]);
      g.fillStyle = p.mt; g.font = '700 9px ' + MO2; g.textAlign = 'left'; g.textBaseline = 'middle'; g.globalAlpha = .85;
      g.fillText((sg2.b - sg2.a).toFixed(2), L + 6, (sy0 + sy1) / 2);
      g.globalAlpha = 1;
    } else if (sc.adaptive && i < sc.segs.length - 1) {
      g.strokeStyle = p.bb; g.lineWidth = 1; g.setLineDash([2, 4]);
      g.beginPath(); g.moveTo(L, SN(sy0) + .5 / R); g.lineTo(L + pw, SN(sy0) + .5 / R); g.stroke(); g.setLineDash([]);
    }
  }
  if (hbi >= 0 && hbi < sc.segs.length && sc.adaptive) { var hb = sc.segs[hbi]; g.fillStyle = p.hi; g.fillRect(2, T + hb.y0, L - 4, hb.h); g.fillRect(L, T + hb.y0, pw, hb.h); }
  g.textAlign = 'right'; g.textBaseline = 'middle';
  for (i = 0; i < tk.length; i++) {
    var ty = SN(T + tk[i].y); if (ty < T - 1 || ty > T + ph + 1) continue;
    if (S.grid) { g.strokeStyle = p.grid; g.lineWidth = 1; g.beginPath(); g.moveTo(L, ty + .5 / R); g.lineTo(L + pw, ty + .5 / R); g.stroke(); }
    g.fillStyle = p.tick; g.font = '700 11.5px ' + MO2; g.fillText(fmt(tk[i].v), L - 9, ty);
  }
  if (isBar && mn < 0 && mx > 0) { var zy = SN(Y(0)); g.strokeStyle = p.axis; g.lineWidth = 1; g.beginPath(); g.moveTo(L, zy + .5 / R); g.lineTo(L + pw, zy + .5 / R); g.stroke(); }
  g.fillStyle = p.name; g.font = '700 11px ' + MO2; g.textAlign = 'left'; g.textBaseline = 'top'; g.fillText(M.yn, 6, 7);
  var labs = [], dc = 0, dt = 0, bc = 0, barMeta = null;
  var placed = [];
  function paintLabels(arr) {
    g.textAlign = 'left'; g.textBaseline = 'middle';
    arr.sort(function (u, w) { return w.z - u.z; });
    for (var q = 0; q < arr.length; q++) {
      var L2 = arr[q]; g.font = '700 ' + L2.fs + 'px ' + MO2;
      var lw = g.measureText(L2.tx).width, lh = L2.fs + 3, cd = ['right', 'left', 'top', 'bottom'], pr = null, ci;
      for (ci = 0; ci < 4; ci++) {
        var po = cd[ci], tx2, ty2;
        if (po === 'right') { tx2 = L2.x + L2.r + 6; ty2 = L2.y; }
        else if (po === 'left') { tx2 = L2.x - L2.r - 6 - lw; ty2 = L2.y; }
        else if (po === 'top') { tx2 = L2.x - lw / 2; ty2 = L2.y - L2.r - 6 - lh / 2; }
        else { tx2 = L2.x - lw / 2; ty2 = L2.y + L2.r + 6 + lh / 2; }
        var rc = { x: tx2 - 1, y: ty2 - lh / 2 - 1, w: lw + 2, h: lh + 2 };
        if (rc.x < L + 1 || rc.x + rc.w > W - 2 || rc.y < 2 || rc.y + rc.h > H - 2) continue;
        var hit = false;
        for (var w2 = 0; w2 < placed.length; w2++) { var q2 = placed[w2]; if (rc.x < q2.x + q2.w && rc.x + rc.w > q2.x && rc.y < q2.y + q2.h && rc.y + rc.h > q2.y) { hit = true; break; } }
        if (hit) continue;
        pr = { rc: rc, tx: tx2, ty: ty2 }; break;
      }
      if (!pr) continue;
      placed.push(pr.rc);
      g.lineWidth = 3.2; g.strokeStyle = p.halo; g.strokeText(L2.tx, pr.tx, pr.ty);
      g.fillStyle = L2.col || p.lab; g.fillText(L2.tx, pr.tx, pr.ty);
    }
  }
  function paintSeries(s, top) {
    var md = matchData(s, AK);
    var dim = AK ? (md ? 1 : 0.30) : 1;
    var isHi = isHiS(s);
    var colH = hiCol(s);
    if (showL && !s.noLine) {
      g.strokeStyle = colH;
      g.lineWidth = S.lw * (top ? 2 : (isHi ? 2 : 1));
      g.setLineDash(s.dash || []);
      g.globalAlpha = la * dim * (active && !isHi && !top ? 0.6 : 1);
      g.lineJoin = 'round'; g.lineCap = 'round'; g.beginPath();
      var pen = false;
      for (var j = Math.max(0, i0 - 1); j <= Math.min(N - 1, i1 + 1); j++) {
        var v = s.vals[j];
        if (s.brk && s.brk[j]) pen = false;
        if (v == null) { if (!s.gap) pen = false; continue; }
        var xx = X(j), yy = Y(v);
        if (!pen) { g.moveTo(xx, yy); pen = true; } else g.lineTo(xx, yy);
      }
      g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
    }
    if (!s.sym) return;
    var pl = plan(s.vals, i0, i1, sw, force, msp);
    var ad = pl.idx.length > 2600 ? .74 : pl.idx.length > 1200 ? .88 : 1;
    for (var q = 0; q < pl.idx.length; q++) {
      var ji = pl.idx[q], jv = s.vals[ji];
      if (jv == null) continue;
      dt++;
      var srcId = srcKey(s);
      var labCol = top ? colH : (s.ep ? s.c : (isHi ? (s.ty ? tc(s.ty) : fc(srcId)) : fc(srcId)));
      var rad = S.dot * (s.mul || 1) * ad * (top ? 1.35 : (isHi ? 1.4 : 1)) / 2;
      if (ji === hi) rad *= 1.25;
      var cx = X(ji), cy2 = Y(jv);
      g.globalAlpha = 1; g.beginPath(); g.arc(cx, cy2, rad + 2, 0, TAU); g.fillStyle = p.halo; g.fill();
      g.globalAlpha = dim;
      g.beginPath(); g.arc(cx, cy2, rad, 0, TAU);
      if (s.kind === 'target') { g.fillStyle = colH; g.fill(); }
      else { g.fillStyle = p.halo; g.fill(); g.lineWidth = Math.max(1.8, rad * .5); g.strokeStyle = colH; g.stroke(); }
      if (top || isHi) { g.beginPath(); g.arc(cx, cy2, rad + 3.5, 0, TAU); g.lineWidth = 1.3; g.strokeStyle = rgba(colH, .5); g.stroke(); }
      if (ji === hi) { g.beginPath(); g.arc(cx, cy2, rad + 5, 0, TAU); g.lineWidth = 1.3; g.strokeStyle = colH; g.globalAlpha = .6; g.stroke(); }
      g.globalAlpha = 1;
      dc++;
      if (dim > 0.6 && (ocm ? S.valsO : S.valsL) && labs.length < 4000) labs.push({ x: cx, y: cy2, r: rad, tx: fmt(jv), col: labCol, fs: top ? 10 : (isHi ? 10 : 9.5), z: s.z + 1 + (top ? 8 : (isHi ? 8 : 0)), top: !!top });
    }
  }
  function paintOls(s, mode) {
    if (!s.ols) return;
    var oc = olsCol(s.kind);
    var xA = X(s.ols.za), xB = X(s.ols.zb);
    var yA = Y(s.ols.m * s.ols.za + s.ols.c), yB = Y(s.ols.m * s.ols.zb + s.ols.c);
    var olsA = +S.olsA; if (!isFinite(olsA)) olsA = 0.35; if (olsA < 0) olsA = 0; if (olsA > 1) olsA = 1;
    var alpha = mode === 'top' ? 1 : (AK && mode !== 'assoc' ? olsA * 0.35 : olsA);
    if (!(alpha > 0)) return;
    var width = mode === 'top' ? 3.6 : 2.6;
    g.setLineDash([]); g.lineCap = 'round';
    g.globalAlpha = 1;
    g.strokeStyle = rgba(oc, (mode === 'top' ? 0.26 : (mode === 'assoc' ? 0.10 : 0.08)) * Math.min(1, alpha * 2.2));
    g.lineWidth = mode === 'top' ? 9 : 6;
    g.beginPath(); g.moveTo(xA, yA); g.lineTo(xB, yB); g.stroke();
    g.strokeStyle = oc;
    g.globalAlpha = alpha;
    g.lineWidth = width;
    g.beginPath(); g.moveTo(xA, yA); g.lineTo(xB, yB); g.stroke();
    g.fillStyle = oc;
    var er = mode === 'top' ? 3.6 : 2.6;
    g.beginPath(); g.arc(xA, yA, er, 0, TAU); g.fill();
    g.beginPath(); g.arc(xB, yB, er, 0, TAU); g.fill();
    if (mode === 'top') {
      g.strokeStyle = resCol(); g.lineWidth = 1.5; g.globalAlpha = .92;
      for (var j = s.ols.za; j <= s.ols.zb; j++) {
        var v = s.vals[j]; if (v == null) continue;
        var fy = s.ols.m * j + s.ols.c;
        g.beginPath(); g.moveTo(X(j), Y(v)); g.lineTo(X(j), Y(fy)); g.stroke();
      }
      g.globalAlpha = 1;
      var eq = 'ŷ=' + s.ols.c.toFixed(2) + (s.ols.m >= 0 ? '+' : '−') + Math.abs(s.ols.m).toFixed(3) + 'x · R²=' + s.ols.r2.toFixed(3);
      g.font = '800 10px ' + MO2;
      var ew = g.measureText(eq).width + 14;
      var ex = clamp(xA + 8, L + 2, L + pw - ew - 2), ey = clamp(Math.min(yA, yB) - 22, T + 2, T + ph - 18);
      g.fillStyle = rgba(oc, 0.95);
      rrect(g, ex, ey, ew, 16, 5); g.fill();
      g.fillStyle = (s.kind === 'sim' || S.theme === 'dark') ? '#06121c' : '#ffffff';
      g.textAlign = 'left'; g.textBaseline = 'middle';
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
      if (s.ga === 'g') { g.beginPath(); g.moveTo(cx, cy2 - r2); g.lineTo(cx + r2, cy2); g.lineTo(cx, cy2 + r2); g.lineTo(cx - r2, cy2); g.closePath(); }
      else { g.beginPath(); g.rect(cx - r2, cy2 - r2, r2 * 2, r2 * 2); }
    }
    g.setLineDash(s.dash || []);
    g.strokeStyle = colH;
    g.lineWidth = top ? 2.8 : (isHi ? 2.4 : 1.8);
    g.globalAlpha = dim * (active && !isHi && !top ? 0.55 : 1);
    g.lineJoin = 'round'; g.lineCap = 'round';
    g.beginPath();
    var pen = false, q, ji, jv, xx, yy;
    for (q = 0; q < pts.length; q++) {
      ji = pts[q]; jv = s.vals[ji];
      if (jv == null) continue;
      xx = X(ji); yy = Y(jv);
      if (!pen) { g.moveTo(xx, yy); pen = true; } else g.lineTo(xx, yy);
    }
    g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
    for (q = 0; q < pts.length; q++) {
      ji = pts[q]; jv = s.vals[ji];
      if (jv == null) continue;
      cx = X(ji); cy2 = Y(jv);
      var rad = (S.dot * 0.9 + 4) / 2 * (top ? 1.35 : (isHi ? 1.3 : 1));
      g.globalAlpha = 1;
      gpth(rad + 2); g.fillStyle = p.halo; g.fill();
      g.globalAlpha = dim;
      gpth(rad);
      /* Gain-tilt-S / Actual-tilt-S 用空心点区分（与 T 的实心点对照） */
      if (s.pair === 's') { g.fillStyle = p.halo; g.fill(); g.lineWidth = Math.max(1.5, rad * 0.42); g.strokeStyle = colH; g.stroke(); }
      else { g.fillStyle = colH; g.fill(); g.lineWidth = 1.2; g.strokeStyle = p.halo; g.stroke(); }
      if (top || isHi) { g.globalAlpha = dim; gpth(rad + 3.5); g.lineWidth = 1.3; g.strokeStyle = rgba(colH, .55); g.stroke(); }
      g.globalAlpha = 1;
      if (dim > 0.6 && S.valsO && labs.length < 4000) labs.push({ x: cx, y: cy2, r: rad + 1.5, tx: fmt(jv), col: colH, fs: top ? 10 : (isHi ? 10 : 9.5), z: s.z + 1 + (top ? 8 : (isHi ? 8 : 0)), top: !!top });
    }
  }
  g.save(); g.beginPath(); g.rect(L - 3, T - 3, pw + 6, ph + 6); g.clip();
  if (!isBar) {
    /* 默认层级：先数据点/折线，OLS 拟合线绘制在最上层；Gain-tilt / Actual-tilt 叠层位于普通数据之上；hover/锁定数据层时该项临时置顶，取消后恢复 OLS 置顶 */
    var ord = M.ser.slice().sort(function (u, w) { return (u.z + (isHiS(u) ? 8 : 0)) - (w.z + (isHiS(w) ? 8 : 0)); });
    var olsOn = ocm && S.ols;
    for (i = 0; i < ord.length; i++) {
      s = ord[i];
      if (s.ga && !gaVis(s)) continue;
      if (AK && matchData(s, AK)) continue;
      if (olsOn && s._i === HS) continue;
      if (s.ga) paintGA(s, false); else paintSeries(s, false);
    }
    if (!ocm) {
      var grp = {};
      for (i = 0; i < M.ser.length; i++) {
        s = M.ser[i]; if (!s.ty || s.noLine) continue;
        var f2 = -1, l2 = -1;
        for (j = i0; j <= i1; j++) { if (s.vals[j] != null) { if (f2 < 0) f2 = j; l2 = j; } }
        if (f2 < 0 || f2 === l2) continue;
        var gk3 = s.ty + '|' + s.kind;
        if (!grp[gk3]) grp[gk3] = { ty: s.ty, kind: s.kind, f: f2, l: l2, ser: [] };
        else { if (f2 < grp[gk3].f) grp[gk3].f = f2; if (l2 > grp[gk3].l) grp[gk3].l = l2; }
        grp[gk3].ser.push(s);
      }
      for (var gk4 in grp) {
        if (!grp.hasOwnProperty(gk4)) continue;
        var G = grp[gk4];
        var al3 = (HT && HT !== G.ty) ? 0.25 : 0.95;
        var ends = [G.f, G.l], ei;
        for (ei = 0; ei < 2; ei++) {
          var idx4 = ends[ei], rep = null, repCur = false, j4;
          for (j4 = 0; j4 < G.ser.length; j4++) {
            var s4 = G.ser[j4];
            if (s4.vals[idx4] == null) continue;
            var isCur = s4.nm.indexOf('·k' + S.cur + '·') >= 0;
            if (!rep) { rep = s4; repCur = isCur; }
            else if (isCur && !repCur) { rep = s4; repCur = true; }
          }
          if (!rep) continue;
          var dyE = G.kind === 'target' ? -8 : 8;
          if (G.ty === 'L') dyE += G.kind === 'target' ? -13 : 13;
          gaTag(X(idx4), Y(rep.vals[idx4]), ei === 0 ? -1 : 1, TYLB[G.ty] + '·' + (G.kind === 'target' ? 'T' : 'S'), rep.c, al3, dyE);
        }
      }
      /* 标记系列（OSNR 四线）：折线首尾标注系列名，区分 Target C / Sim C / Target L / Sim L */
      for (i = 0; i < M.ser.length; i++) {
        s = M.ser[i]; if (!s.ep) continue;
        var f4 = -1, l4 = -1;
        for (j = i0; j <= i1; j++) { if (s.vals[j] != null) { if (f4 < 0) f4 = j; l4 = j; } }
        if (f4 < 0) continue;
        var al4 = (AK && !matchData(s, AK)) ? 0.25 : 0.95;
        var dy4 = s.tagDy != null ? s.tagDy : -8;
        gaTag(X(f4), Y(s.vals[f4]), -1, s.ep, s.c, al4, dy4);
        if (l4 !== f4) gaTag(X(l4), Y(s.vals[l4]), 1, s.ep, s.c, al4, dy4);
      }
    }
  } else {
    var bars = M.ser.slice(), nC = bars.length, y0 = Y(clamp(0, mn, mx));
    for (i = i0; i <= i1; i++) {
      var bx = X(i), gw = Math.min(sw * .78, 84), lf = bx - gw / 2, bw = gw / Math.max(1, nC);
      for (j = 0; j < bars.length; j++) {
        s = bars[j]; v = s.vals[i]; if (v == null) continue;
        var b2 = lf + j * bw, yv = Y(v), tp2 = Math.min(yv, y0), hh = Math.max(1, Math.abs(yv - y0));
        var isHiB = isHiS(s);
        var demB = active && !isHiB ? 0.25 : 1;
        g.globalAlpha = demB * (s.kind === 'target' ? 1 : .85);
        g.fillStyle = hiCol(s);
        g.fillRect(b2, tp2, Math.max(.8, bw * .86), hh);
        if (isHiB) { g.globalAlpha = 1; g.lineWidth = 1.2; g.strokeStyle = rgba(hiCol(s), .95); g.strokeRect(b2 + .5, tp2 + .5, Math.max(.8, bw * .86) - 1, Math.max(1, hh) - 1); }
        g.globalAlpha = 1;
        bc++;
      }
    }
    barMeta = { sw: sw, y0: y0, nC: nC };
  }
  g.restore();
  paintLabels(labs.filter(function (l) { return !l.top; }));
  /* 默认最高层级：OLS 拟合线绘制在所有数据点/折线与数值文本之上 */
  if (!isBar && ocm && S.ols) {
    g.save(); g.beginPath(); g.rect(L - 3, T - 3, pw + 6, ph + 6); g.clip();
    for (i = 0; i < ord.length; i++) {
      s = ord[i]; if (!s.ols) continue;
      if (AK && matchOls(s, AK)) continue;
      if (AK && assocOls(s, AK)) continue;
      paintOls(s, 'base');
    }
    g.restore();
  }
  if (!isBar && (AK || (ocm && S.ols && HS >= 0))) {
    g.save(); g.beginPath(); g.rect(L - 3, T - 3, pw + 6, ph + 6); g.clip();
    if (AK) {
      if (AK.indexOf('ols-') === 0) {
        for (i = 0; i < M.ser.length; i++) { s = M.ser[i]; if (matchOls(s, AK)) paintOls(s, 'top'); }
      } else {
        for (i = 0; i < M.ser.length; i++) {
          s = M.ser[i];
          if (!matchData(s, AK)) continue;
          if (ocm && S.ols && s.ols) paintOls(s, 'assoc');
        }
        for (i = 0; i < M.ser.length; i++) {
          s = M.ser[i];
          if (!matchData(s, AK)) continue;
          if (s.ga) { if (gaVis(s)) paintGA(s, true); } else paintSeries(s, true);
        }
      }
    }
    /* OCM 开启 OLS 时，画布 hover 命中的数据点/折线也临时置顶（压过默认置顶的 OLS） */
    if (ocm && S.ols && HS >= 0) {
      for (i = 0; i < M.ser.length; i++) {
        s = M.ser[i]; if (s._i !== HS) continue;
        if (AK && matchData(s, AK)) continue;
        if (s.ga) { if (gaVis(s)) paintGA(s, true); } else paintSeries(s, true);
      }
    }
    g.restore();
    paintLabels(labs.filter(function (l) { return l.top; }));
  }
  /* Gain-tilt / Actual-tilt 折线端点特殊标记（左侧首点 / 右侧末点，类似 LINK 内部 C-Band / L-Band 标签） */
  if (ocm) {
    for (i = 0; i < M.ser.length; i++) {
      s = M.ser[i]; if (!s.ga || !gaVis(s)) continue;
      var gpts = s.pts || [], gf = -1, gl = -1, gq, gix2;
      for (gq = 0; gq < gpts.length; gq++) { gix2 = gpts[gq]; if (gix2 < i0 || gix2 > i1) continue; if (s.vals[gix2] == null) continue; if (gf < 0) gf = gix2; gl = gix2; }
      if (gf < 0) continue;
      var gal = (!AK || (GAK && GAK === s.ga)) ? 0.95 : 0.25;
      var gdy = s.tagDy != null ? s.tagDy : (s.ga === 'g' ? -8 : 8);
      gaTag(X(gf), Y(s.vals[gf]), -1, s.nm, s.c, gal, gdy);
      if (gl !== gf) gaTag(X(gl), Y(s.vals[gl]), 1, s.nm, s.c, gal, gdy);
    }
  }
  if (hi >= i0 && hi <= i1) { var hx = SN(X(hi)); g.strokeStyle = p.axis; g.lineWidth = 1; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(hx + .5 / R, T); g.lineTo(hx + .5 / R, T + ph); g.stroke(); g.setLineDash([]); }
  var by = SN(T + ph) + .5 / R;
  g.strokeStyle = p.axis; g.lineWidth = 1.2;
  g.beginPath(); g.moveTo(L, by); g.lineTo(L + pw, by); g.moveTo(SN(L) + .5 / R, T); g.lineTo(SN(L) + .5 / R, T + ph); g.stroke();
  var bands = [];
  for (i = 0; i < sc.segs.length; i++) { var qq = sc.segs[i]; bands.push({ y0: T + qq.y0, y1: T + qq.y1, open: qq.open, key: qq.key, a: qq.a, b: qq.b, ppu: qq.ppu, cnt: qq.cnt, step: qq.open ? sc.stepFor(qq) : 0 }); }
  return { pxL: L, pw: pw, pyT: T, ph: ph, usedPh: sc.usedPh, dots: dc, total: dt, bars: bc, all: force, ppu: sc.ppu, closed: sc.closed, adaptive: sc.adaptive, bands: bands, barMeta: barMeta, X: X, Y: Y };
}
var PE = !!window.PointerEvent, ED = PE ? 'pointerdown' : 'mousedown', EM = PE ? 'pointermove' : 'mousemove', EU = PE ? 'pointerup' : 'mouseup', ELV = PE ? 'pointerleave' : 'mouseleave';
function chH(d) { return Math.round(((window.innerWidth || 1024) <= 720 ? d.mh * .8 : d.h) * S.hs); }
function cview(c) { var N = Math.max(1, c.M.cats.length), ms = c.M.ms || 8, sp = clamp(c.view.b - c.view.a, Math.min(ms, N), N), a = clamp(c.view.a, 0, N - sp); c.view = { a: a, b: a + sp }; }
function sched(c) { if (c.raf) return; c.raf = raf(function () { c.raf = 0; c.render(); }); }
function szoom(c) { if (!c.zb || !c.M) return; var N = Math.max(1, c.M.cats.length); c.zw.style.left = (c.view.a / N * 100) + '%'; c.zw.style.width = ((c.view.b - c.view.a) / N * 100) + '%'; }
function mkzoom(c) {
  var b = document.createElement('div'); b.className = 'zs'; b.innerHTML = '<div class="zw"><i class="zh l"></i><i class="zh r"></i></div>';
  c.wrap.appendChild(b); c.zb = b; c.zw = b.querySelector('.zw');
  var md = null, sx = 0, va = 0, vb = 0;
  keepL(c, b, ED, function (e) {
    e.preventDefault(); e.stopPropagation();
    var cn = String(e.target.className);
    md = cn.indexOf('zh l') >= 0 ? 'l' : cn.indexOf('zh r') >= 0 ? 'r' : 'm';
    sx = e.clientX; va = c.view.a; vb = c.view.b;
    if (PE) { try { b.setPointerCapture(e.pointerId); } catch (x) { } }
  });
  keepL(c, window, EM, function (e) {
    if (md === null || !c.M) return;
    var N = Math.max(1, c.M.cats.length), tw = Math.max(1, b.clientWidth), d = (e.clientX - sx) / tw * N, ms = c.M.ms || 8;
    if (md === 'm') { var sp = vb - va, a = clamp(va + d, 0, N - sp); c.view = { a: a, b: a + sp }; }
    else if (md === 'l') c.view = { a: clamp(va + d, 0, vb - ms), b: vb };
    else c.view = { a: va, b: clamp(vb + d, va + ms, N) };
    cview(c); sched(c); szoom(c);
  });
  keepL(c, window, EU, function () { md = null; });
}
function tipHTML(head, sub, rows) {
  var p = P(), h = '<div style="font:800 12px ' + MO2 + ';color:' + p.tick + ';margin-bottom:5px">' + esc(head) + (sub ? '<div style="font:600 10.5px ' + MO2 + ';color:' + p.name + ';margin-top:3px">' + esc(sub) + '</div>' : '') + '</div>', i;
  for (i = 0; i < rows.length; i++) {
    var s = rows[i].s, m = rows[i].m;
    var dot = s.ga
      ? '<span style="width:10px;height:10px;background:' + s.c + ';flex:none;' + (s.ga === 'g' ? 'transform:rotate(45deg);margin:0 1px' : '') + '"></span>'
      : '<span style="width:11px;height:11px;border-radius:50%;background:' + (s.kind === 'target' ? s.c : p.halo) + ';border:2.6px solid ' + s.c + ';flex:none"></span>';
    h += '<div style="display:flex;align-items:center;gap:7px;line-height:1.65">' + dot + '<span style="color:' + p.tick + ';font-size:11.5px">' + esc(s.nm) + '</span><b style="margin-left:auto;font:800 12px ' + MO2 + ';padding-left:14px;color:' + s.c + '">' + fmt(rows[i].v) + '</b></div>';
    if (m && m.nm) h += '<div style="font:600 10.5px ' + MO2 + ';color:' + p.name + ';margin:0 0 3px 18px">' + esc(m.nm) + ' · ' + esc(m.mt || '') + '</div>';
    if (rows[i].o) h += '<div style="font:700 10.5px ' + MO2 + ';color:' + olsCol(rows[i].s.kind) + ';margin:0 0 3px 18px">OLS ŷ=' + fmt(rows[i].o) + ' · resid ' + sgn(rows[i].v - rows[i].o) + '</div>';
  }
  return h;
}
function placeTip(c, mx, my) {
  var e = c.tip; e.style.display = 'block';
  var W = c.pv.clientWidth, H = c.pv.clientHeight, tw = e.offsetWidth, th = e.offsetHeight, lx = mx + 18, ly = my - th - 14;
  if (lx + tw > W - 6) lx = mx - tw - 18; if (lx < 6) lx = 6; if (ly < 6) ly = my + 20; if (ly + th > H - 6) ly = Math.max(6, H - th - 6);
  e.style.left = Math.round(lx) + 'px'; e.style.top = Math.round(ly) + 'px';
}
function bandAt(g, y) { if (!g || !g.bands) return -1; for (var i = 0; i < g.bands.length; i++)if (y >= g.bands[i].y0 && y <= g.bands[i].y1) return i; return -1; }
function toggleBand(c, idx) {
  var g = c.geom; if (!g || !g.adaptive || idx < 0 || idx >= g.bands.length) return;
  var b = g.bands[idx];
  S.yAll = false; S.yOv[b.key] = !b.open; BSIG = '';
  toast(tf(b.open ? 'tFold' : 'tUnfold', (b.b - b.a).toFixed(2)));
  save(); dotsOnly();
}
function bind(c) {
  var cv = c.cv, down = false, lx = 0, moved = false;
  c.hser = -1; c.scrollY = 0;
  keepL(c, c.pv, 'scroll', function () { c.scrollY = c.pv.scrollTop; if (c.tip) c.tip.style.display = 'none'; });
  keepL(c, cv, ED, function (e) { down = true; moved = false; lx = e.offsetX; if (PE) { try { cv.setPointerCapture(e.pointerId); } catch (x) { } } if (c.M && c.M.zoom) c.tip.style.display = 'none'; });
  keepL(c, cv, EM, function (e) {
    var g = c.geom, x = e.offsetX, y = e.offsetY;
    if (down && c.M && c.M.zoom && g) {
      var dx = x - lx; lx = x;
      if (Math.abs(dx) > 2) moved = true;
      if (dx) { var sp = c.view.b - c.view.a, sh = dx / g.pw * sp; c.view = { a: c.view.a - sh, b: c.view.b - sh }; cview(c); sched(c); szoom(c); }
      return;
    }
    if (!g || !c.M || c.M.empty) { if (c.hover !== -1 || c.hb !== -1 || c.hser !== -1) { c.hover = -1; c.hb = -1; c.hser = -1; c.tip.style.display = 'none'; sched(c); } cv.style.cursor = 'default'; return; }
    if (x < g.pxL && y >= g.pyT && y <= g.pyT + g.ph) {
      var bi = bandAt(g, y);
      cv.style.cursor = g.adaptive ? 'pointer' : 'default';
      if (c.hover !== -1) { c.hover = -1; sched(c); }
      if (c.hser !== -1) { c.hser = -1; sched(c); }
      if (bi !== c.hb) { c.hb = bi; sched(c); }
      if (bi >= 0) {
        var b = g.bands[bi], sp2 = (b.b - b.a).toFixed(2);
        c.tip.innerHTML = '<div style="font:800 12px ' + MO2 + ';color:' + P().tick + '">' + fmt(b.a) + ' … ' + fmt(b.b) + ' dB</div><div style="font:600 11.5px ' + SA2 + ';color:' + P().name + ';margin-top:4px">' + esc(g.adaptive ? tf(b.open ? 'yTipFold' : 'yTipUnfold', sp2) : t('yTipLin')) + (b.open ? ' · ' + b.ppu.toFixed(0) + ' px/dB · ' + b.step + ' dB' : '') + '</div>';
        placeTip(c, x, y);
      } else c.tip.style.display = 'none';
      return;
    }
    if (c.hb !== -1) { c.hb = -1; sched(c); }
    var fb = bandAt(g, y);
    if (x < g.pxL || x > g.pxL + g.pw || y < g.pyT || y > g.pyT + g.ph) { if (c.hover !== -1 || c.hser !== -1) { c.hover = -1; c.hser = -1; c.tip.style.display = 'none'; sched(c); } cv.style.cursor = 'default'; return; }
    var N = c.M.cats.length, sp3 = c.view.b - c.view.a, ix = clamp(Math.round(c.view.a + (x - g.pxL) / g.pw * sp3 - .5), 0, N - 1);
    if (c.hover !== ix) { c.hover = ix; sched(c); }
    var M = c.M, hs2 = -1, i2;
    if (M.mode === 'group' && g.barMeta) {
      var bm = g.barMeta, bx2 = g.X(ix), gw2 = Math.min(bm.sw * .78, 84), lf2 = bx2 - gw2 / 2, bw2 = gw2 / Math.max(1, bm.nC);
      for (i2 = 0; i2 < M.ser.length; i2++) {
        var seB = M.ser[i2]; if (seB.ga && !gaVis(seB)) continue;
        var vb2 = seB.vals[ix]; if (vb2 == null) continue;
        var x1b = lf2 + i2 * bw2, x2b = x1b + Math.max(.8, bw2 * .86);
        if (x < x1b - 1 || x > x2b + 1) continue;
        var yv2 = g.Y(vb2), t2b = Math.min(yv2, bm.y0), h2b = Math.max(1, Math.abs(yv2 - bm.y0));
        if (y >= t2b - 2 && y <= t2b + h2b + 2) { hs2 = i2; break; }
      }
    } else {
      var bestD = 11;
      for (i2 = 0; i2 < M.ser.length; i2++) {
        var se = M.ser[i2], vv2 = se.vals[ix];
        if (vv2 == null) continue;
        if (se.ga && !gaVis(se)) continue;
        var dy2 = Math.abs(g.Y(vv2) - y);
        if (dy2 < bestD) { bestD = dy2; hs2 = i2; }
      }
      if (hs2 < 0) {
        var bd2 = 6;
        for (i2 = 0; i2 < M.ser.length; i2++) {
          var se2 = M.ser[i2];
          if (se2.noLine) continue;
          if (se2.ga && !gaVis(se2)) continue;
          for (var jj = Math.max(0, ix - 1); jj < ix + 1; jj++) {
            var v1 = se2.vals[jj], v2 = se2.vals[jj + 1];
            if (v1 == null || v2 == null) continue;
            var dd = segDist(x, y, g.X(jj), g.Y(v1), g.X(jj + 1), g.Y(v2));
            if (dd < bd2) { bd2 = dd; hs2 = i2; }
          }
        }
      }
    }
    if (hs2 !== c.hser) { c.hser = hs2; sched(c); }
    cv.style.cursor = hs2 >= 0 ? 'pointer' : ((fb >= 0 && g.adaptive && !g.bands[fb].open) ? 'pointer' : (c.M.zoom ? 'grab' : 'default'));
    var head = M.cats[ix] || '', sub = '', rows = [], i3;
    if (M.two && M.t2[ix] && M.t2[ix].length) sub = M.t2[ix].map(ab).join(' · ');
    if (M.meta) { var mm = M.meta[ix]; if (mm && mm.f !== undefined) { head = mm.ne + ' · ' + (mm.och ? 'OCH ' + chShort(mm.f) + ' ' + chBand(mm.f) : (mm.band === 'L' ? 'L-Band' : mm.band === 'C' ? 'C-Band' : '')) + ' · ' + head + ' THz'; sub = ''; } else if (mm) { head = mm.ne; sub = ''; } }
    else if (M.kind === 'osnr') head = 'S6 · KEY ' + head;
    else if (M.kind === 'osnrAll') { head = 'S6 · ' + head + ' THz'; sub = (M.t2[ix] ? M.t2[ix].map(ab).join(' · ') + ' · ' : '') + 'OSNR'; }
    for (i3 = 0; i3 < M.ser.length; i3++) {
      var se3 = M.ser[i3];
      if (se3.ga && !gaVis(se3)) continue;
      if (se3.vals[ix] != null) {
        rows.push({ s: se3, v: se3.vals[ix], m: se3.meta && se3.meta[ix], o: (se3.ols && ix >= se3.ols.za && ix <= se3.ols.zb) ? (se3.ols.m * ix + se3.ols.c) : null });
      }
    }
    if (!rows.length) { c.tip.style.display = 'none'; return; }
    /* Gain-tilt / Actual-tilt 行靠前，避免多 KEY 时被 12 行上限截断 */
    if (rows.length > 12) rows = rows.filter(function (r2) { return !!r2.s.ga; }).concat(rows.filter(function (r2) { return !r2.s.ga; }));
    var extra = rows.length > 12 ? rows.length - 12 : 0;
    c.tip.innerHTML = tipHTML(head, sub, rows.slice(0, 12)) + (extra ? '<div style="color:' + P().name + ';font-size:10.5px;margin-top:4px">… ' + extra + '</div>' : '');
    placeTip(c, x, y);
  });
  keepL(c, window, EU, function () { down = false; });
  keepL(c, cv, 'click', function (e) {
    if (moved) return;
    var g = c.geom; if (!g || !g.adaptive) return;
    var x = e.offsetX, y = e.offsetY, bi = bandAt(g, y);
    if (bi < 0) return;
    if (x < g.pxL || !g.bands[bi].open) toggleBand(c, bi);
  });
  keepL(c, cv, ELV, function () { if (!down) { c.hover = -1; c.hb = -1; c.hser = -1; c.tip.style.display = 'none'; cv.style.cursor = 'default'; sched(c); } });
  function wheelFn(e) {
    if (!c.M || !c.M.zoom || !c.geom) return;
    e.preventDefault();
    var g = c.geom, N = Math.max(1, c.M.cats.length), sp = c.view.b - c.view.a, f = e.deltaY > 0 ? 1.18 : 1 / 1.18, ns = clamp(sp * f, Math.min(c.M.ms || 8, N), N);
    var rect = cv.getBoundingClientRect();
    var ox = e.clientX - rect.left;
    var an = c.view.a + (ox - g.pxL) / g.pw * sp, a = an - (an - c.view.a) * ns / sp;
    c.view = { a: a, b: a + ns }; cview(c); sched(c); szoom(c);
  }
  keepL(c, cv, 'wheel', wheelFn, { passive: false });
  if (c.cvX) keepL(c, c.cvX, 'wheel', wheelFn, { passive: false });
  function dblFn() { if (!c.M || !c.M.zoom) return; c.view = { a: 0, b: Math.max(1, c.M.cats.length) }; c.render(); szoom(c); }
  keepL(c, cv, 'dblclick', dblFn);
  if (c.cvX) keepL(c, c.cvX, 'dblclick', dblFn);
}
function buildDeltaTable() {
  var host = el('dtable');
  if (!host) {
    var cw = el('ch-link');
    if (cw && cw.parentNode) { host = document.createElement('div'); host.className = 'dtw'; host.id = 'dtable'; cw.parentNode.appendChild(host); }
    else return;
  }
  var L = vpos(), p = P();
  if (!L.length || S.src.indexOf('tg') < 0 || S.src.indexOf('sm') < 0) { host.innerHTML = ''; return; }
  /* 固定内部行槽位：按展示顺序（默认 PORT → L → C，可切换）取当前可见类型，保证各列同类型数据水平对齐 */
  var slots = [], i, j, k, q2, OTS = ordTypes(), BDS = ['C', 'L'];
  var ciC = bandCi('C'), ciL = bandCi('L');
  for (j = 0; j < OTS.length; j++) if (S.types.indexOf(OTS[j]) >= 0) slots.push(OTS[j]);
  if (!slots.length) slots = OTS.slice();
  var mid = Math.floor(slots.length / 2);
  function ph() { return '<span class="cl ph">&nbsp;</span>'; }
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
      for (pi = 0; pi < ln.pair.length; pi++) { pl = ln.pair[pi]; if (Math.abs(pl.d) > mx) mx = Math.abs(pl.d); }
      var eP = p.err[eb(mx)];
      for (pi = 0; pi < ln.pair.length; pi++) {
        pl = ln.pair[pi];
        if (pn) { ps += '/'; tip += ' · '; }
        ps += '<span class="ppb" style="color:' + tc(pl.b) + '"><b>' + pl.b + '</b> ' + sgn(pl.d) + '</span>';
        tip += pl.b + ': ' + sgn(pl.d); pn++;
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
    for (q2 = 0; q2 < show0.length; q2++)h += '<span class="h2">' + esc(ab(show0[q2])) + '</span>';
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
          bd2 = BDS[bi2]; ci2 = bd2 === 'C' ? ciC : ciL;
          var tv0 = svAt('tg', ci2, pos.id, ki), xv0 = svAt('sm', ci2, pos.id, ki);
          if (tv0 != null && xv0 != null) cell[bd2] = { t: 'OCH', d: xv0 - tv0, bd: bd2 };
        }
      } else {
        for (j = 0; j < OTS.length; j++) {
          var T = OTS[j]; if (S.types.indexOf(T) < 0) continue;
          if (T === 'PORT') {
            /* 光层 Port 行：C / L 两波段各自取数后合并为一个 P 双值槽位 */
            var pslot = psk(pos, 'PORT'); if (!pslot) continue;
            var pair = [], bi3, bd3, ci3, OB3 = ordBands();
            for (bi3 = 0; bi3 < OB3.length; bi3++) {
              bd3 = OB3[bi3]; ci3 = bd3 === 'C' ? ciC : ciL;
              var tvP = svAt('tg', ci3, pslot, ki), xvP = svAt('sm', ci3, pslot, ki);
              if (tvP != null && xvP != null) pair.push({ b: bd3, d: xvP - tvP });
            }
            if (pair.length) cell.PORT = { t: 'PORT', pair: pair };
          } else {
            /* C / L 行：电层位置按各自波段取端口行与对应信道（C：2SIG/2A/M1D1 + C 表；L：1SIG/1A/M33D33 + L 表） */
            var slot = null, elec = 0;
            if (pos.mask === 'P') { slot = pos.ne + '.PORT.' + pos.dir; elec = 1; }
            else if (pos.mask === 'E') { slot = pos.slot; elec = 1; }
            else slot = psk(pos, T);
            if (!slot) continue;
            var ci4 = T === 'C' ? ciC : ciL;
            var t2 = svAt('tg', ci4, slot, ki), x2 = svAt('sm', ci4, slot, ki);
            if (t2 != null && x2 != null) cell[T] = { t: T, d: x2 - t2, elec: elec };
          }
        }
      }
      var out = [], has = false;
      for (j = 0; j < slots.length; j++) { var ln2 = cell[slots[j]]; if (ln2) has = true; out.push(lineHTML(ln2)); }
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
    { nm: 'gaG', subs: [['t', 'g'], ['s', 'g']] },
    { nm: 'gaA', subs: [['t', 'at'], ['s', 'as']] }
  ];
  for (i = 0; i < groups.length; i++) {
    for (si = 0; si < groups[i].subs.length; si++) {
      sub = groups[i].subs[si];
      h += '<tr>';
      if (si === 0) h += '<td class="rh ggrp" rowspan="' + groups[i].subs.length + '">' + esc(t(groups[i].nm)) + '</td>';
      h += '<td class="gsub ' + sub[0] + '" title="' + (sub[0] === 't' ? 'Target' : 'Sim') + '">' + sub[0].toUpperCase() + '</td>';
      for (j = 0; j < GA_NES.length; j++) for (b = 0; b < ord.length; b++) {
        ne = GA_NES[j]; band = ord[b]; v = gaVal(sub[1], ne, band, GK);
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
    if (!S.gaEd || typeof S.gaEd !== 'object') S.gaEd = { g: {}, at: {}, as: {} };
    if (!S.gaEd[kind]) S.gaEd[kind] = {};
    var tx = String(inp.value).trim();
    if (tx === '') { delete S.gaEd[kind][k]; toast(t('tGaResetOne')); }
    else {
      var nv = parseFloat(tx);
      if (!isFinite(nv)) { inp.value = gaTxt(gaVal(kind, ne, band), kind); return; }
      S.gaEd[kind][k] = nv;
      toast(tf('tGaEd', t(kind === 'g' ? 'gaG' : kind === 'at' ? 'gaAT' : 'gaAS'), ne + '·' + band, gaTxt(nv, kind)));
    }
    reOcm();
  });
  gOn(host, 'click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('#ogrst') : null;
    if (!b) return;
    var had = S.gaEd && ((S.gaEd.g && Object.keys(S.gaEd.g).length) || (S.gaEd.at && Object.keys(S.gaEd.at).length) || (S.gaEd.as && Object.keys(S.gaEd.as).length) || (S.gaEd.a && Object.keys(S.gaEd.a).length));
    S.gaEd = { g: {}, at: {}, as: {} };
    reOcm();
    toast(had ? t('tGaReset') : t('gaResetNone'));
  });
}
function buildGaTable() {
  var host = el('otable');
  if (!host) {
    var cw = el('ch-ocm');
    if (cw && cw.parentNode) { host = document.createElement('div'); host.className = 'dtw'; host.id = 'otable'; cw.parentNode.appendChild(host); }
    else return;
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
    if (c && c.mounted) safe(function () { c.rebuild(); }, 'chart');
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
    for (i2 = 0; i2 < bb.length; i2++)if (bb[i2].key === key) band = bb[i2];
    var unfolded = false;
    if (v === 'auto') { delete S.bandStep[storeKey]; }
    else {
      S.bandStep[storeKey] = { s: parseFloat(v), a: band ? band.a : null, b: band ? band.b : null };
      if (band && !band.open) { S.yAll = false; S.yOv[key] = true; unfolded = true; }
    }
    s.blur();
    BSIG = ''; save(); markBands(); dotsOnly();
    toast(tf('tBandStep', key, v === 'auto' ? t('auto') : v) + (unfolded ? ' · ' + t('tBandUnfold') : ''));
  });
  host.addEventListener('click', function (e) {
    var f = e.target.closest ? e.target.closest('.fold') : null;
    if (!f) return;
    var key = f.dataset.k;
    S.yAll = false;
    var cur = null, i2, src = (host._bands || []);
    for (i2 = 0; i2 < src.length; i2++)if (src[i2].key === key) cur = src[i2];
    var open = cur ? !cur.open : true;
    S.yOv[key] = open;
    f.blur();
    BSIG = ''; save(); markBands(); dotsOnly();
    if (cur) toast(tf(open ? 'tUnfold' : 'tFold', (cur.b - cur.a).toFixed(2)));
  });
  host.addEventListener('dblclick', function (e) {
    var r = e.target.closest ? e.target.closest('.rg') : null;
    if (!r) return;
    var storeKey = (host._pfx || '') + r.dataset.k;
    if (S.bandStep[storeKey]) { delete S.bandStep[storeKey]; BSIG = ''; save(); markBands(); dotsOnly(); toast(tf('tBandAuto', r.dataset.k)); }
  });
}
function buildBandHost(host, bands, pfx) {
  if (!host) return false;
  host._bands = bands; host._pfx = pfx || '';
  if (host.contains(document.activeElement)) { markBands(); return false; }
  bandHostWire(host);
  if (!bands || !bands.length) { host.innerHTML = '<span class="cap">' + esc(t('bandWait')) + '</span>'; return true; }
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
    for (j = 0; j < opts.length; j++)h += '<option value="' + opts[j] + '"' + (curV === opts[j] ? ' selected' : '') + '>' + opts[j] + '</option>';
    h += '</select><button class="fold" data-k="' + esc(b.key) + '" title="' + esc(tf(b.open ? 'yTipFold' : 'yTipUnfold', (b.b - b.a).toFixed(2))) + '">' + (b.open ? '⤡' : '⤢') + '</button></span>';
  }
  host.innerHTML = h;
  return true;
}
function markBands() {
  if (BANDQ) return;
  BANDQ = raf(function () { BANDQ = 0; renderBandPanel(); });
}
function renderBandPanel() {
  buildBandHost(el('bchips'), BANDS, '');
  buildBandHost(el('bchipsO'), BANDS_O, 'O:');
}
function mkChart(d) {
  var wrap = el('ch-' + d.id);
  var c = { def: d, wrap: wrap, mounted: false, life: [], view: { a: 0, b: 1 }, hover: -1, hb: -1, hser: -1, scrollY: 0, M: null, cv: null, cvX: null, pv: null, g: null, gx: null, tip: null, zb: null, zw: null, geom: null, raf: 0, err: null, fs: false, home: null, homeNext: null };
  c.mount = function () {
    if (c.mounted) return; c.mounted = true; c.home = wrap.parentNode; c.homeNext = wrap.nextSibling; wrap.innerHTML = '';
    var pv = document.createElement('div'); pv.className = 'pv';
    var cv = document.createElement('canvas'); cv.className = 'cv'; pv.appendChild(cv);
    var tp = document.createElement('div'); tp.className = 'tip'; pv.appendChild(tp);
    var cvx = document.createElement('canvas'); cvx.className = 'cvx';
    wrap.appendChild(pv); wrap.appendChild(cvx);
    wrap.style.height = 'auto';
    c.pv = pv; c.cv = cv; c.cvX = cvx; c.g = cv.getContext('2d'); c.gx = cvx.getContext('2d'); c.tip = tp;
    if (!c.g) { wrap.innerHTML = '<div class="wait">Canvas 2D unsupported</div>'; return; }
    try { bind(c); } catch (e) { }
    c.rebuild();
  };
  function sizeCanvas(cv2, g2, Wpx, Hpx, r) {
    var bw = Math.max(320, Math.round(Wpx * r)), bh = Math.max(20, Math.round(Hpx * r));
    if (cv2.width !== bw || cv2.height !== bh) { cv2.width = bw; cv2.height = bh; }
    cv2.style.width = (bw / r) + 'px'; cv2.style.height = (bh / r) + 'px';
    g2.setTransform(r, 0, 0, r, 0, 0);
    return { w: bw / r, h: bh / r };
  }
  c.render = function () {
    if (!c.mounted || !c.M || !c.g) return;
    var bd = el('bd-' + d.id);
    try {
      var r = dpr();
      if (!c.M.ser.length || c.M.empty) {
        c.pv.style.height = '170px'; c.pv.style.overflowY = 'hidden';
        var W0 = c.pv.clientWidth || c.wrap.clientWidth || 960;
        var s0 = sizeCanvas(c.cv, c.g, W0, 170, r);
        c.geom = draw(c.g, s0.w, s0.h, c.M, c.view, c.hover, null, { lines: c.M.axis === 'ocm' ? S.linesO : S.linesL, hb: c.hb, hsr: c.hser });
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
      c.geom = draw(c.g, s1.w, s1.h, c.M, c.view, c.hover, null, { lines: c.M.axis === 'ocm' ? S.linesO : S.linesL, hb: c.hb, hsr: c.hser, phNom: phNom });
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
        if (!(c.M.axis === 'ocm' ? S.linesO : S.linesL)) tx += ' · <span class="do">' + t('dotsOnly') + '</span>';
        if (Hp > VpAvail + 2) tx += ' · <span class="do">↕' + Math.round(Hp) + 'px</span>';
      }
      if (bd) bd.innerHTML = tx;
      if (c.fs && el('fsbd')) el('fsbd').innerHTML = tx;
      if (d.id === 'link' && c.geom) {
        el('yinfo').textContent = c.geom.adaptive ? tf('yInfo', c.geom.ppu.toFixed(0), c.geom.bands.length, c.geom.closed, Math.round(c.geom.ph)) : tf('yInfoLin', c.geom.ppu.toFixed(0), Math.round(c.geom.ph));
        BANDS = c.geom.bands; markBands(); safe(buildDeltaTable, 'dtable');
      }
      if (d.id === 'ocm' && c.geom) {
        BANDS_O = c.geom.bands; markBands();
      }
    } catch (e) {
      c.err = e.message;
      try { c.g.setTransform(1, 0, 0, 1, 0, 0); c.g.clearRect(0, 0, c.cv.width, c.cv.height); c.g.fillStyle = '#ff6b86'; c.g.font = '700 13px monospace'; c.g.textAlign = 'left'; c.g.textBaseline = 'top'; c.g.fillText(t('rerr') + ': ' + e.message, 14, 16); } catch (x) { }
      if (bd) bd.textContent = t('rerr');
      if (window.__dg) window.__dg('chart ' + d.id + ': ' + e.message);
    }
  };
  c.rebuild = function () {
    if (!c.mounted) return;
    try {
      var pv2 = c.M, pn = pv2 ? pv2.cats.length : 0, fr = pv2 && pv2.zoom && pn ? { a: c.view.a / pn, b: c.view.b / pn } : null;
      c.M = build(d);
      var N = Math.max(1, c.M.cats.length);
      c.view = c.M.zoom && fr ? { a: fr.a * N, b: fr.b * N } : { a: 0, b: N };
      cview(c);
      if (c.M.zoom && !c.zb) mkzoom(c);
      if (c.zb) c.zb.style.display = c.M.zoom ? '' : 'none';
      c.cv.style.touchAction = c.M.zoom ? 'none' : 'pan-y';
      c.hover = -1; c.hb = -1; c.hser = -1; c.tip.style.display = 'none'; c.render(); szoom(c);
      var off = (d.kind === 'linkKey' || d.kind === 'ocmKey') && S.keys.indexOf(d.key) < 0, cd = el('card-' + d.id);
      if (cd) { if (off) cd.classList.add('off'); else cd.classList.remove('off'); }
    } catch (e) {
      c.err = e.message; c.M = nm(d.kind); c.M.empty = t('merr') + ': ' + e.message; c.geom = null;
      try { c.render(); } catch (x) { }
      var bd = el('bd-' + d.id); if (bd) bd.textContent = t('merr');
      if (window.__dg) window.__dg('build ' + d.id + ': ' + e.message);
    }
  };
  return c;
}
function png(c) {
  if (!c || !c.mounted || !c.M) { toast(t('tNot')); return; }
  try {
    var r = dpr(), W = c.pv.clientWidth || c.wrap.clientWidth;
    var AM = axisMetrics(c.M, c.view, W);
    var Hp = c.cv.height / r;
    var sc = 3, cv = document.createElement('canvas');
    cv.width = Math.round(W * sc); cv.height = Math.round((Hp + AM.axisH) * sc);
    var g = cv.getContext('2d'); g.setTransform(sc, 0, 0, sc, 0, 0);
    var phNom = Math.max(120, (Hp - AM.T));
    draw(g, W, Hp, c.M, c.view, -1, P().exp, { lines: c.M.axis === 'ocm' ? S.linesO : S.linesL, hb: -1, hsr: -1, phNom: phNom });
    g.save(); g.translate(0, Hp); drawAxis(g, W, AM.axisH, c.M, c.view, AM, P().exp); g.restore();
    var a = document.createElement('a'); a.href = cv.toDataURL('image/png'); a.download = 'case1_' + c.def.id + '.png'; a.click();
    toast(tf('tExport', c.def.n));
  } catch (e) { toast(t('tExpFail')); }
}
function safe(fn, label) { try { fn(); } catch (e) { if (window.__dg) window.__dg((label || 'render') + ': ' + (e && e.message ? e.message : e)); } }
function reCharts() { for (var i = 0; i < DEFS.length; i++) { var c = CH[DEFS[i].id]; if (c && c.mounted) safe(function () { c.rebuild(); }, 'chart'); } }
function safeStats() { safe(stats, 'stats'); }
function reAll() { safe(texts, 'texts'); reCharts(); safe(buildDeltaTable, 'dtable'); safe(buildGaTable, 'otable'); safeStats(); save(); }
function dotsOnly() { for (var i = 0; i < DEFS.length; i++) { var c = CH[DEFS[i].id]; if (c && c.mounted) sched(c); } save(); clrT(DOT_T); DOT_T = setT(function () { safe(buildDeltaTable, 'dtable'); safeStats(); }, 180); }
function sy() { return window.scrollY || window.pageYOffset || 0; }
function dmin() { if (pin || hov) return false; if (fsOn) return true; return sy() > 150; }
function paintRs() {
  var e = el('rs'); if (!e) return;
  var d = el('deck');
  if (d && d.classList.contains('min')) {
    var h = '<span class="swb"><i style="background:' + fc('tg') + '"></i>Target</span><span class="swb"><i class="ring" style="border-color:' + fc('sm') + '"></i>Sim</span>';
    h += '<span class="nb2">C ' + chShort(S.chC) + ' · L ' + chShort(S.chL) + ' THz</span>';
    h += '<span class="nb2">' + S.ne.join(' ') + '</span>';
    h += '<span class="nb2">' + ordTypes().filter(function (x) { return S.types.indexOf(x) >= 0; }).map(function (x) { return TYLB[x]; }).join('/') + '</span>';
    h += '<span class="nb2">KEY ' + S.keys.map(function (k) { return k > 0 ? '+' + k : k; }).join(',') + '</span>';
    h += '<span>▾ ' + t('collapsed') + '</span>';
    e.innerHTML = h;
  } else e.textContent = RS_LINE;
}
function deckApply() {
  var d = el('deck'); if (!d) return;
  var mn = dmin(), fl = !d.classList.contains('infs') && (sy() > 150 || fsOn);
  d.classList.toggle('min', mn); d.classList.toggle('flt', fl);
  var g = el('dt2'); if (g) g.textContent = mn ? '▾' : '▴';
  paintRs();
  clrT(DT); DT = setT(deckH, 320);
}
function srcCount(kind) {
  var c = CH['link']; if (!c || !c.M) return 0;
  var n = 0; for (var i = 0; i < c.M.ser.length; i++)if (c.M.ser[i].kind === kind) n++;
  return n;
}
function srcSVGs() {
  var p = P();
  return '<span class="srci" data-k="target" style="color:' + fc('tg') + '"><svg width="34" height="12" viewBox="0 0 34 12"><line x1="1" y1="6" x2="33" y2="6" stroke="currentColor" stroke-width="2.4"/><circle cx="17" cy="6" r="4.4" fill="currentColor"/></svg>Target</span>' +
    '<span class="srci" data-k="sim" style="color:' + fc('sm') + '"><svg width="34" height="12" viewBox="0 0 34 12"><line x1="1" y1="6" x2="33" y2="6" stroke="currentColor" stroke-width="2.4" stroke-dasharray="7 4"/><circle cx="17" cy="6" r="4" fill="' + p.halo + '" stroke="currentColor" stroke-width="2.4"/></svg>Sim</span>';
}
function srcTipEl() {
  var e = el('srctip');
  if (!e) { e = document.createElement('div'); e.id = 'srctip'; document.body.appendChild(e); }
  return e;
}
function wireSrc(host) {
  var its = host.querySelectorAll('.srci');
  for (var q = 0; q < its.length; q++)(function (bn) {
    var k = bn.dataset.k;
    bn.addEventListener('mouseenter', function () {
      HOK = k; bn.classList.add('hot'); dotsOnly();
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
      HOK = null; srcTipEl().style.display = 'none';
      sync(); dotsOnly(); save();
      toast(S.hlK ? tf('tHi', S.hlK === 'target' ? 'Target' : 'Sim') : t('tHiOff'));
    });
  })(its[q]);
}
function lgChipsHTML(isOcm) {
  var tip = esc(t('lgTip'));
  /* OCM 无 PORT 数据，图例仅保留 C-Band / L-Band */
  return (isOcm ? '' : '<button class="lgd" data-h="PORT" title="' + tip + '"><i style="background:' + tc('PORT') + '"></i>Port</button>') +
    '<button class="lgd" data-h="C" title="' + tip + '"><i style="background:' + tc('C') + '"></i>C-Band</button>' +
    '<button class="lgd" data-h="L" title="' + tip + '"><i style="background:' + tc('L') + '"></i>L-Band</button>';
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
function wireChips(host) {
  var lgs = host.querySelectorAll('.lgd[data-h]');
  for (var q = 0; q < lgs.length; q++)(function (bn) {
    bn.addEventListener('click', function () { S.hlT = S.hlT === bn.dataset.h ? null : bn.dataset.h; sync(); dotsOnly(); toast(S.hlT ? tf('tHi', TYLB[S.hlT]) : t('tHiOff')); });
    bn.addEventListener('mouseenter', function () { if (S.types.indexOf(bn.dataset.h) < 0) return; HOVTY = bn.dataset.h; bn.classList.add('hot'); dotsOnly(); });
    bn.addEventListener('mouseleave', function () { bn.classList.remove('hot'); if (HOVTY !== bn.dataset.h) return; HOVTY = null; dotsOnly(); });
  })(lgs[q]);
  var ols = host.querySelectorAll('.olsc');
  for (q = 0; q < ols.length; q++)(function (bn) {
    bn.addEventListener('mouseenter', function () { HOL = bn.dataset.o; bn.classList.add('hot'); dotsOnly(); });
    bn.addEventListener('mouseleave', function () { bn.classList.remove('hot'); if (HOL !== bn.dataset.o) return; HOL = null; dotsOnly(); });
    bn.addEventListener('click', function () {
      S.hlO = (S.hlO === bn.dataset.o) ? null : bn.dataset.o;
      HOL = null; sync(); dotsOnly(); save();
      toast(S.hlO ? tf('tOlsHi', S.hlO === 'tg' ? 'Target' : 'Sim') : t('tOlsHiOff'));
    });
  })(ols[q]);
  var gas = host.querySelectorAll('.gac');
  for (q = 0; q < gas.length; q++)(function (bn) {
    bn.addEventListener('mouseenter', function () { HOVGA = bn.dataset.g; bn.classList.add('hot'); dotsOnly(); });
    bn.addEventListener('mouseleave', function () { bn.classList.remove('hot'); if (HOVGA !== bn.dataset.g) return; HOVGA = null; dotsOnly(); });
    bn.addEventListener('click', function () {
      S.hlG = (S.hlG === bn.dataset.g) ? null : bn.dataset.g;
      HOVGA = null; sync(); dotsOnly(); save();
      toast(S.hlG ? tf('tHi', t(S.hlG === 'g' ? 'gaG' : 'gaA')) : t('tHiOff'));
    });
  })(gas[q]);
}
function fillLegendRow(host, kind) {
  if (!host) return;
  var isOcm = (kind === 'ocmAll' || kind === 'ocmKey');
  host.innerHTML = '<span class="cap">' + esc(t('srcLg')) + '</span><span class="srcwrap">' + srcSVGs() + '</span>' + ((kind === 'osnr' || kind === 'osnrAll') ? '' : '<span class="vsep"></span>' + lgChipsHTML(isOcm)) + (isOcm ? '<span class="vsep"></span>' + olsChipsHTML() + '<span class="vsep"></span>' + gaChipsHTML() : '');
  wireSrc(host); wireChips(host);
}
function openFS(id) {
  var c = CH[id]; if (!c || !c.mounted) return;
  if (fsId && fsId !== id) closeFS();
  fsId = id; c.home = c.home || c.wrap.parentNode;
  el('fst').textContent = dtitle(c.def); el('fso').hidden = false;
  document.body.classList.add('fs'); el('fsc').appendChild(c.wrap);
  c.wrap.style.height = '100%'; c.fs = true; fsOn = true; pin = false;
  var dk = el('deck');
  deckHome = dk.parentNode; deckNext = dk.nextSibling;
  el('fsb').insertBefore(dk, el('fsleg'));
  dk.classList.add('infs'); dk.classList.remove('flt');
  fillLegendRow(el('fsleg'), c.def.kind);
  deckApply();
  if (c.raf) caf(c.raf);
  c.raf = raf(function () { c.raf = 0; if (c.mounted) { c.render(); szoom(c); } });
  el('fspng').onclick = function () { png(c); };
  toast(t('tFs'));
}
function closeFS() {
  if (!fsId) return;
  var c = CH[fsId];
  if (c && c.home) {
    if (c.homeNext && c.homeNext.parentNode === c.home) c.home.insertBefore(c.wrap, c.homeNext);
    else c.home.appendChild(c.wrap);
    c.wrap.style.height = 'auto'; c.fs = false; sched(c);
  }
  fsId = null; fsOn = false; pin = false;
  var dk = el('deck');
  if (deckHome) { deckHome.insertBefore(dk, deckNext); deckHome = null; deckNext = null; }
  dk.classList.remove('infs');
  el('fso').hidden = true; el('fsleg').innerHTML = ''; document.body.classList.remove('fs');
  deckApply(); deckH(); toast(t('tBack'));
}
function cards() {
  for (var i = 0; i < DEFS.length; i++) {
    var d = DEFS[i], host = el('grid-' + d.sec), cd = document.createElement('article');
    cd.className = 'card'; cd.id = 'card-' + d.id; cd.style.animationDelay = Math.min(i * 20, 280) + 'ms';
    cd.innerHTML = '<div class="chd"><span class="cn">' + d.n + '</span><div class="ct"><b id="ctb-' + d.id + '"></b></div><span class="badge" id="bd-' + d.id + '">—</span><button class="ib" id="fs-' + d.id + '" title="full">⛶</button><button class="ib" id="png-' + d.id + '" title="PNG 3x">⤓</button></div><div class="lgrow" id="lgr-' + d.id + '"></div><div class="chart" id="ch-' + d.id + '"><div class="wait">' + esc(t('wait')) + '</div></div>' + (d.id === 'link' ? '<div class="dtw" id="dtable"></div>' : (d.kind === 'ocmAll' ? '<div class="dtw" id="otable"></div>' : ''));
    host.appendChild(cd);
    fillLegendRow(el('lgr-' + d.id), d.kind);
    (function (dd) {
      el('png-' + dd.id).addEventListener('click', function () { png(CH[dd.id]); });
      el('fs-' + dd.id).addEventListener('click', function () { openFS(dd.id); });
    })(d);
  }
}
function texts() {
  for (var i = 0; i < DEFS.length; i++) { var d = DEFS[i], b = el('ctb-' + d.id); if (b) b.textContent = dtitle(d); }
  el('dbt').textContent = t('dbT');
  if (fsId && CH[fsId]) el('fst').textContent = dtitle(CH[fsId].def);
  staticTxt();
}
function staticTxt() {
  var e = qs('[data-k]'), i, chTxt = 'C ' + S.chC + ' · L ' + S.chL;
  for (i = 0; i < e.length; i++)e[i].textContent = t(e[i].dataset.k);
  el('mt').innerHTML = t('title');
  var sd = el('sDataD'); if (sd) sd.textContent = tf('sDataD', ROWS.length + MID.length * FREQ.length, CHLIST.length);
  var ebc = el('ebch'); if (ebc) ebc.textContent = chTxt;
  el('dq').placeholder = t('search'); el('foot').textContent = tf('footer', chTxt);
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
    if (lr) { var swp = lr.querySelector('.srcwrap'); if (swp) { swp.innerHTML = srcSVGs(); wireSrc(lr); } }
  }
  if (fsId) { var fw = el('fsleg'); if (fw) { var fsw = fw.querySelector('.srcwrap'); if (fsw) { fsw.innerHTML = srcSVGs(); wireSrc(fw); } } }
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
  var sis = qs('.srci');
  for (i = 0; i < sis.length; i++) {
    if (S.hlK === sis[i].dataset.k) sis[i].classList.add('on'); else sis[i].classList.remove('on');
  }
}
function pill(host, cls, html, fn) { var b = document.createElement('button'); b.className = 'pill' + (cls ? ' ' + cls : ''); b.innerHTML = html; b.addEventListener('click', fn); host.appendChild(b); return b; }
function tg2(a, v) { var i = a.indexOf(v); if (i >= 0) a.splice(i, 1); else a.push(v); }
function toggleType(T) { tg2(S.types, T); if (!S.types.length) S.types = [T]; HOVTY = null; BSIG = ''; sync(); reAll(); toast(tf('tTy', S.types.map(function (x) { return TYLB[x]; }).join(' / '))); }
function setKey(k) { S.keys = [k]; S.cur = k; HOVTY = null; BSIG = ''; sync(); reAll(); toast(tf('tKey', k > 0 ? '+' + k : k)); }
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
      var b = pill(gs, '', svg + '<span>' + s.lb + '</span>', function () { tg2(S.src, s.id); if (!S.src.length) S.src = [s.id]; BSIG = ''; sync(); reAll(); });
      b.dataset.id = s.id;
    })(SRC[i]);
  }
  var gn = el('gne');
  for (i = 0; i < NES.length; i++)(function (ne) { var b = pill(gn, '', '<span class="nd"></span>' + ne, function () { tg2(S.ne, ne); if (!S.ne.length) S.ne = [ne]; BSIG = ''; sync(); reAll(); }); b.dataset.n = ne; b.title = (ne === 'S1' || ne === 'S6') ? tf('neOch', ne, 'C / L') : tf('neMid', ne); })(NES[i]);
  var gt = el('gty'), OTS = ordTypes();
  for (i = 0; i < OTS.length; i++)(function (T) { var b = pill(gt, '', TYLB[T], function () { toggleType(T); }); b.dataset.t = T; })(OTS[i]);
  var gk = el('gkey');
  for (i = 0; i < KEYS.length; i++)(function (k) { var b = pill(gk, 'kc', k > 0 ? '+' + k : String(k), function () { setKey(k); }); b.dataset.y = k; })(KEYS[i]);
  var cr = el('crow'), hh2 = '';
  function colIn(k, lb) { return '<label><input type="color" data-cid="' + k + '" value="' + colHex(k) + '"><span>' + esc(lb) + '</span></label>'; }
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
  for (i = 0; i < ins.length; i++)ins[i].addEventListener('input', function () {
    var key = this.dataset.cid;
    S.cols[key] = this.value;
    sync();
    if (key === 'tg' || key === 'sm') reAll(); else dotsOnly();
  });
  el('crst').addEventListener('click', function () { S.cols = {}; sync(); reAll(); toast(t('tCols')); });
}
function colInputs() { var ins = qs('#crow input[type=color]'), i; for (i = 0; i < ins.length; i++)ins[i].value = colHex(ins[i].dataset.cid); }
function inv(c, u) { var o = [], i; for (i = 0; i < u.length; i++)if (c.indexOf(u[i]) < 0) o.push(u[i]); return o; }
function pp(b, on, col) {
  if (on) { b.classList.remove('off'); b.style.color = col; b.style.borderColor = rgba(col, .7); b.style.background = rgba(col, .14); }
  else { b.classList.add('off'); b.style.color = ''; b.style.borderColor = ''; b.style.background = ''; }
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
}
function sw(id, on) { var e = el(id); if (!e) return; var hero = e.className.indexOf('hero') >= 0, ob = e.className.indexOf('olsb') >= 0, gb = e.className.indexOf('gatb') >= 0; e.className = (on ? 'sw on' : 'sw') + (hero ? ' hero' : '') + (ob ? ' olsb' : '') + (gb ? ' gatb' : ''); e.setAttribute('aria-checked', on ? 'true' : 'false'); }
/* 表格行高：LINK Δ 矩阵 / OCM Gain-tilt 表（CSS 变量 --ltrh / --otrh，默认最小值紧凑展示） */
function tblH() {
  var b = document.body.style;
  b.setProperty('--ltrh', clamp(+S.trhL || TRH_L.def, TRH_L.min, TRH_L.max) + 'px');
  b.setProperty('--otrh', clamp(+S.trhO || TRH_O.def, TRH_O.min, TRH_O.max) + 'px');
}
function sync() {
  var i, l;
  l = qs('#gsrc .pill');
  for (i = 0; i < l.length; i++) { pp(l[i], S.src.indexOf(l[i].dataset.id) >= 0, fc(l[i].dataset.id)); }
  l = qs('#gne .pill');
  for (i = 0; i < l.length; i++) { pp(l[i], S.ne.indexOf(l[i].dataset.n) >= 0, S.theme === 'light' ? hsl(262, 72, 46) : hsl(258, 92, 76)); }
  var gtH = el('gty'), OTS = ordTypes();
  if (gtH) for (i = 0; i < OTS.length; i++) { var gb2 = gtH.querySelector('.pill[data-t="' + OTS[i] + '"]'); if (gb2) gtH.appendChild(gb2); }
  l = qs('#gty .pill');
  for (i = 0; i < l.length; i++)pp(l[i], S.types.indexOf(l[i].dataset.t) >= 0, tc(l[i].dataset.t));
  l = qs('#gkey .pill');
  for (i = 0; i < l.length; i++)pp(l[i], S.keys.indexOf(+l[i].dataset.y) >= 0, fc('tg'));
  l = qs('#gio button');
  for (i = 0; i < l.length; i++) { if (l[i].dataset.io === S.iomode) l[i].classList.add('on'); else l[i].classList.remove('on'); }
  var sg = [['#gmode button', 'm', 'mode'], ['#theme button', 't', 'theme'], ['#lang button', 'l', 'lang']];
  for (var g = 0; g < sg.length; g++) {
    var es = qs(sg[g][0]);
    for (i = 0; i < es.length; i++) { if (es[i].dataset[sg[g][1]] === S[sg[g][2]]) es[i].classList.add('on'); else es[i].classList.remove('on'); }
  }
  var gcs = el('gchC'); if (gcs) gcs.value = String(S.chC);
  var gcl = el('gchL'); if (gcl) gcl.value = String(S.chL);
  var chm = el('chmeta'); if (chm) chm.textContent = 'C ' + S.chC + ' · L ' + S.chL;
  legend();
  el('sdpr').value = S.dpr; el('sys').value = S.ys;
  el('rdot').value = S.dot; el('vdot').textContent = S.dot + 'px';
  el('rden').value = S.den; el('vden').textContent = S.den;
  el('rlw').value = S.lw; el('vlw').textContent = S.lw.toFixed(1);
  el('rla').value = S.la; el('vla').textContent = S.la + '%';
  el('rh').value = Math.round(S.hs * 100); el('vh').textContent = S.hs.toFixed(1) + '×';
  el('rlrh').value = S.trhL; el('vlrh').textContent = S.trhL + 'px';
  el('rorh').value = S.trhO; el('vorh').textContent = S.trhO + 'px';
  var lrLb = el('flrh'), orLb = el('forh');
  if (lrLb) lrLb.title = t('rowHTip');
  if (orLb) orLb.title = t('rowHTip');
  tblH();
  sw('wlinesL', S.linesL); sw('wlinesO', S.linesO); sw('wall', S.all); sw('wsingle', S.single); sw('wvalsL', S.valsL); sw('wvalsO', S.valsO); sw('wgrid', S.grid); sw('wols', S.ols); sw('wga', S.gaOn); sw('wYad', S.yAd); sw('wper', S.perBand);
  var a = el('fla'), b = el('flw'), anyL = S.linesL || S.linesO;
  if (a) a.classList.toggle('dim', !anyL);
  if (b) b.classList.toggle('dim', !anyL);
  el('kcur').textContent = S.cur > 0 ? '+' + S.cur : S.cur;
  var pb = el('kp'); if (pb) pb.textContent = PLAY ? t('pause') : t('sweep');
  var ns = []; for (i = 0; i < SRC.length; i++) { if (S.src.indexOf(SRC[i].id) >= 0) ns.push(SRC[i].lb); }
  el('hd').textContent = ns.join(' + ') || t('eSrc');
  var oa2 = el('rolsa'), va2 = el('volsa'), fa2 = el('folsa');
  if (oa2) oa2.value = Math.round(S.olsA * 100);
  if (va2) va2.textContent = Math.round(S.olsA * 100) + '%';
  if (fa2) fa2.title = t('olsOpTip');
  var tb = el('tord');
  if (tb) { tb.textContent = '⇄ ' + ordTypes().join(' '); tb.title = t('ordTip'); tb.setAttribute('aria-label', t('ordTip')); }
  colInputs(); paintRs();
}
function stats() {
  var tot = 0, i, j, k, f, ci = chi();
  for (i = 0; i < SRC.length; i++) {
    var d = DB[SRC[i].id];
    var dr0 = (d && d.rows && d.rows[ci]) || [], oc0 = (d && d.ocm && d.ocm[ci]) || null;
    for (j = 0; j < dr0.length; j++)for (k = 0; k < 9; k++)if (dr0[j] && dr0[j][k] != null) tot++;
    if (oc0) for (j = 0; j < MID.length; j++) { var o = oc0[MID[j]]; if (!o) continue; for (f in o) if (o.hasOwnProperty(f)) for (k = 0; k < 9; k++)if (o[f] && o[f][k] != null) tot++; }
  }
  el('cc').textContent = t('samples') + ' ' + tot.toLocaleString();
  var dr = 0, tt = 0, ba = 0, mo = 0, bd = 0;
  for (i = 0; i < DEFS.length; i++) { var c = CH[DEFS[i].id]; if (c && c.mounted) { mo++; if (c.geom) { dr += c.geom.dots; tt += c.geom.total; ba += c.geom.bars; } if (c.err) bd++; } }
  var tl = (S.theme === 'light' ? t('light') : t('dark')).replace(/^[◐◍]\s*/, '');
  var AK = activeLayer();
  RS_LINE = 'CH ' + chShort(curCh().f) + ' ' + curCh().b + ' · ' + t('engine') + ' · ' + tl + ' · ' + i18n.lang.toUpperCase() + ' · ' + t(S.iomode === 'all' ? 'ioAll' : S.iomode === 'in' ? 'ioIn' : 'ioOut') + ' · ' + ordTypes().filter(function (x) { return S.types.indexOf(x) >= 0; }).map(function (x) { return TYLB[x]; }).join('/') + (AK ? ' ▲' + AK : '') + (S.ols ? ' · OLS' : '') + ' · DPR ' + dpr() + '× · H ' + S.hs.toFixed(1) + '× · ' + t('renderW') + ' ' + mo + '/' + DEFS.length + ' · ' + t('dotsW') + ' ' + dr + '/' + tt + (bd ? ' · ' + t('errW') + ' ' + bd : ' · ' + t('noErr'));
  el('rs').textContent = RS_LINE;
  paintRs();
}
var SEC = ['s-link', 's-keys', 's-osnr', 's-ocm', 's-ock', 's-data'];
function dh() { return el('deck').offsetHeight || 160; }
function setAct(id) { var l = qs('#nav a'), i; for (i = 0; i < l.length; i++) { if (l[i].getAttribute('href') === '#' + id) l[i].classList.add('on'); else l[i].classList.remove('on'); } }
function maxS() { var d = document.documentElement; return Math.max(0, d.scrollHeight - (window.innerHeight || d.clientHeight)); }
function jump(id, an) {
  var e = el(id); if (!e) return;
  var y = clamp(e.getBoundingClientRect().top + sy() - dh() - 16, 0, maxS());
  LOCK = Date.now() + 1000; setAct(id);
  try { window.scrollTo({ top: y, behavior: 'smooth' }); } catch (x) { window.scrollTo(0, y); }
  clrT(JT); JT = setT(function () { setAct(id); prog(); }, 1020);
  if (an) { var l = document.querySelector('#nav a[href="#' + id + '"]'); toast(tf('tJump', l ? l.textContent : id)); }
}
function prog() { var m = maxS(), y = sy(), pc = m > 0 ? clamp(y / m, 0, 1) * 100 : 0, b = el('pb'); if (b) b.style.width = pc.toFixed(2) + '%'; }
function spy() {
  prog(); deckApply();
  if (Date.now() < LOCK) return;
  var y = sy(), m = maxS();
  if (m > 0 && y >= m - 6) { setAct(SEC[SEC.length - 1]); return; }
  var line = dh() + 70, cur = SEC[0], i;
  for (i = 0; i < SEC.length; i++) { var e = el(SEC[i]); if (e && e.getBoundingClientRect().top <= line) cur = SEC[i]; }
  setAct(cur);
}
function deckH() { var h = dh(), i; for (i = 0; i < SEC.length; i++) { var e = el(SEC[i]); if (e) e.style.scrollMarginTop = (h + 18) + 'px'; } }
function recs(id) {
  var o = [], i, j, f, d = DB[id], ci = chi();
  if (!d) return o;
  var dr0 = (d.rows && d.rows[ci]) || [], oc0 = (d.ocm && d.ocm[ci]) || {};
  for (i = 0; i < ROWS.length; i++)o.push({ key: 'r' + i, ne: ROWS[i].ne, mo: ROWS[i].mo, nm: ROWS[i].nm, mt: ROWS[i].mt, band: ROWS[i].band || ROWS[i].mb || null, slot: ROWS[i].slot, v: dr0[i] ? dr0[i] : [null, null, null, null, null, null, null, null, null] });
  for (i = 0; i < MID.length; i++)for (j = 0; j < FREQ.length; j++) { f = FREQ[j]; o.push({ key: 'o' + MID[i] + f, ne: MID[i], mo: 'OCM', nm: 'OCM-' + (f * 1000), mt: 'OPTICAL-POWER', band: bandOf(f), slot: null, v: (oc0[MID[i]] && oc0[MID[i]][f]) || [null, null, null, null, null, null, null, null, null] }); }
  return o;
}
function table() {
  var id = el('ds').value || 'sm', q = (el('dq').value || '').toLowerCase(), mo = el('dm').value, ne = el('dne').value, all = recs(id), rs = [], i, j;
  for (i = 0; i < all.length; i++) {
    var r = all[i];
    if (mo && r.mo !== mo) continue;
    if (ne && r.ne !== ne) continue;
    if (q && (r.ne + ' ' + r.nm + ' ' + r.mt + ' ' + (r.slot || '')).toLowerCase().indexOf(q) < 0) continue;
    rs.push(r);
  }
  var sh = rs.slice(0, DL), h = '<thead><tr><th>NE</th><th>MO</th><th>name/index</th><th>metric</th><th>band</th><th>slot</th>';
  for (i = 0; i < KEYS.length; i++)h += '<th style="text-align:center">' + (KEYS[i] > 0 ? '+' + KEYS[i] : KEYS[i]) + '</th>';
  h += '</tr></thead><tbody>';
  for (i = 0; i < sh.length; i++) {
    var r2 = sh[i], tc2 = r2.mo === 'OCM' || r2.mo === 'OCH' ? 'o' : r2.band === 'C' ? 'c' : r2.band === 'L' ? 'l' : 'p';
    h += '<tr><td><b>' + r2.ne + '</b></td><td><span class="tag ' + tc2 + '">' + r2.mo + '</span></td><td>' + esc(r2.nm) + '</td><td>' + esc(r2.mt) + '</td><td>' + (r2.band ? '<span class="tag ' + (r2.band === 'C' ? 'c' : 'l') + '">' + r2.band + '</span>' : '—') + '</td><td>' + (r2.slot || '—') + '</td>';
    for (j = 0; j < 9; j++) { var v = r2.v[j]; h += '<td><input class="ev" data-k="' + r2.key + '" data-i="' + j + '" value="' + (v == null ? '' : v) + '" placeholder="—"></td>'; }
    h += '</tr>';
  }
  el('dtbl').innerHTML = h + '</tbody>';
  el('dn').textContent = sh.length + ' / ' + rs.length + ' ' + t('rows');
  el('dmore').style.display = rs.length > DL ? '' : 'none';
  var ins = qs('#dtbl .ev');
  for (i = 0; i < ins.length; i++)ins[i].addEventListener('change', function () {
    var tx = this.value.trim(), v = tx === '' ? null : parseFloat(tx);
    if (tx !== '' && !isFinite(v)) { this.value = ''; v = null; }
    var key = this.dataset.k, ix = +this.dataset.i, d = DB[id], ci = chi();
    if (!d) return;
    if (key.charAt(0) === 'r') { var ri2 = +key.slice(1); if (d.rows && d.rows[ci] && d.rows[ci][ri2]) d.rows[ci][ri2][ix] = v; }
    else { var n2 = key.slice(1, 3), f = +key.slice(3); if (!d.ocm) d.ocm = []; if (!d.ocm[ci]) d.ocm[ci] = {}; if (!d.ocm[ci][n2]) d.ocm[ci][n2] = {}; if (!d.ocm[ci][n2][f]) d.ocm[ci][n2][f] = [null, null, null, null, null, null, null, null, null]; d.ocm[ci][n2][f][ix] = v; }
    BSIG = ''; reAll();
  });
}
function doTsv() {
  var id = el('ds').value || 'sm', d = DB[id]; if (!d) { toast(t('eData')); return; }
  var ci = chi(), dr0 = (d.rows && d.rows[ci]) || [], oc0 = (d.ocm && d.ocm[ci]) || {};
  var ln = ['NE\tMO\tname/index\tleaf/metric\t' + KEYS.join('\t')], i, j, k;
  for (i = 0; i < ROWS.length; i++) { var a = [ROWS[i].ne, ROWS[i].mo, ROWS[i].nm, ROWS[i].mt], r = dr0[i]; for (j = 0; j < 9; j++)a.push(!r || r[j] == null ? '-' : r[j]); ln.push(a.join('\t')); }
  for (i = 0; i < MID.length; i++)for (j = 0; j < FREQ.length; j++) { var x = oc0[MID[i]] && oc0[MID[i]][FREQ[j]]; if (!x) continue; var b = [MID[i], 'OCM', 'OCM-' + (FREQ[j] * 1000), 'OPTICAL-POWER']; for (k = 0; k < 9; k++)b.push(x[k] == null ? '-' : x[k]); ln.push(b.join('\t')); }
  var bl = new Blob([ln.join('\n')], { type: 'text/tab-separated-values;charset=utf-8' }), a2 = document.createElement('a');
  var url = URL.createObjectURL(bl), rec = { u: url, t: 0 };
  a2.href = url; a2.download = 'case1_' + id + '_ch' + curCh().f + '.tsv'; a2.click();
  BLURLS.push(rec);
  rec.t = setT(function () {
    try { URL.revokeObjectURL(rec.u); } catch (e) { }
    var ix = BLURLS.indexOf(rec); if (ix >= 0) BLURLS.splice(ix, 1);
  }, 2000);
  toast(tf('tTsv', id));
}
function fsResched() { clrT(FS_T); FS_T = setT(function () { var c = fsId ? CH[fsId] : null; if (c) sched(c); }, 360); }
function wire() {
  var i;
  function bandChWire(id, band) {
    var e = el(id);
    if (!e) return;
    e.addEventListener('change', function (ev) {
      var c = setBandCh(band, +ev.target.value); S.ch = c.f;
      if (band === 'C') S.chC = c.f; else S.chL = c.f;
      BSIG = ''; HOVTY = null; HOK = null; HOL = null; HOVGA = null;
      sync(); reAll(); safe(table, 'table');
      toast(tf('tCh', band + ' · CH ' + chShort(c.f) + ' THz'));
    });
  }
  bandChWire('gchC', 'C'); bandChWire('gchL', 'L');
  function setA(k, a, m) { S[k] = a.slice(); if (!S[k].length) S[k] = fresh()[k]; HOVTY = null; BSIG = ''; sync(); reAll(); if (m) toast(m); }
  el('na').addEventListener('click', function () { setA('ne', NES, t('tAll')); });
  el('ni').addEventListener('click', function () { setA('ne', inv(S.ne, NES), t('tInv')); });
  function tyAll() { setA('types', TYPES, t('tAll')); }
  el('ta').addEventListener('click', tyAll);
  el('ti').addEventListener('click', function () { setA('types', inv(S.types, TYPES), t('tInv')); });
  el('tord').addEventListener('click', function () { S.ord = S.ord === 'PCL' ? 'PLC' : 'PCL'; HOVGA = null; HOVTY = null; BSIG = ''; sync(); reAll(); toast(tf('tOrd', ordTypes().join(' → '))); });
  el('ka').addEventListener('click', function () { setA('keys', KEYS, t('tAll')); });
  el('ki').addEventListener('click', function () { setA('keys', inv(S.keys, KEYS), t('tInv')); });
  var io = qs('#gio button');
  for (i = 0; i < io.length; i++)(function (b) { b.addEventListener('click', function () { S.iomode = b.dataset.io; BSIG = ''; sync(); reAll(); toast(tf('tIo', t(S.iomode === 'all' ? 'ioAll' : S.iomode === 'in' ? 'ioIn' : 'ioOut'))); }); })(io[i]);
  el('wlinesL').addEventListener('click', function () { S.linesL = !S.linesL; sync(); reAll(); toast('LINK · ' + t(S.linesL ? 'tLinesOn' : 'tLinesOff')); });
  el('wlinesO').addEventListener('click', function () { S.linesO = !S.linesO; sync(); reAll(); toast('OCM · ' + t(S.linesO ? 'tLinesOn' : 'tLinesOff')); });
  el('wvalsL').addEventListener('click', function () { S.valsL = !S.valsL; sync(); reAll(); toast('LINK · ' + t(S.valsL ? 'tValsOn' : 'tValsOff')); });
  el('wvalsO').addEventListener('click', function () { S.valsO = !S.valsO; sync(); reAll(); toast('OCM · ' + t(S.valsO ? 'tValsOn' : 'tValsOff')); });
  el('wols').addEventListener('click', function () { S.ols = !S.ols; sync(); dotsOnly(); toast(S.ols ? t('tOlsOn') : t('tOlsOff')); });
  el('wga').addEventListener('click', function () { S.gaOn = !S.gaOn; sync(); reOcm(); toast(S.gaOn ? t('tGaOn') : t('tGaOff')); });
  el('rolsa').addEventListener('input', function (e) { S.olsA = clamp(+e.target.value / 100, 0, 1); el('volsa').textContent = Math.round(S.olsA * 100) + '%'; dotsOnly(); });
  el('wYad').addEventListener('click', function () { S.yAd = !S.yAd; if (S.yAd) { S.yAll = false; S.yOv = {}; } BSIG = ''; sync(); dotsOnly(); toast(S.yAd ? t('tYadOn') : t('tYadOff')); });
  el('wper').addEventListener('click', function () { S.perBand = !S.perBand; BSIG = ''; sync(); dotsOnly(); toast(S.perBand ? t('tPerOn') : t('tPerOff')); });
  el('rdet').addEventListener('input', function (e) { S.detail = clamp(+e.target.value, 0, 100); el('vdet').textContent = S.detail; BSIG = ''; dotsOnly(); });
  el('bYall').addEventListener('click', function () { S.yAd = true; S.yAll = true; S.yOv = {}; BSIG = ''; sync(); dotsOnly(); toast(t('tYall')); });
  el('bYfold').addEventListener('click', function () { S.yAd = true; S.yAll = false; S.yOv = {}; BSIG = ''; sync(); dotsOnly(); toast(t('tYfold')); });
  el('bYfine').addEventListener('click', function () { S.yAd = true; S.perBand = true; S.detail = 90; S.ys = '0.001'; S.yAll = false; S.yOv = {}; BSIG = ''; sync(); reAll(); toast(t('tYfine')); });
  el('bclr').addEventListener('click', function () { S.bandStep = {}; BSIG = ''; save(); markBands(); dotsOnly(); toast(t('tBandClr')); });
  el('bcol').addEventListener('click', function () { var c = el('crow'); c.style.display = c.style.display === 'none' ? 'flex' : 'none'; deckH(); });
  el('by2').addEventListener('click', function () { S.hs = 2; S.detail = 85; BSIG = ''; sync(); reAll(); toast(t('tY2')); });
  var dk = el('deck');
  dk.addEventListener('mouseenter', function () { hov = true; deckApply(); });
  dk.addEventListener('mouseleave', function () { hov = false; deckApply(); });
  el('dt2').addEventListener('click', function (e) { e.stopPropagation(); pin = !pin; deckApply(); });
  dk.addEventListener('click', function (e) { if (e.target.closest('a') || e.target.closest('#dt2')) return; if (dk.classList.contains('min') && !dk.classList.contains('infs')) { pin = true; deckApply(); } });
  var fstop = el('fstop');
  if (fstop) {
    fstop.addEventListener('mouseenter', function () { if (!fsOn) return; pin = true; deckApply(); fsResched(); });
    fstop.addEventListener('mouseleave', function () { if (!fsOn) return; pin = false; deckApply(); fsResched(); });
  }
  el('fsx').addEventListener('click', closeFS);
  el('fso').addEventListener('click', function (e) { if (e.target.id === 'fso' || e.target.id === 'fsb') closeFS(); });
  gOn(document, 'keydown', function (e) { if (e.key === 'Escape' && fsId) closeFS(); });
  var nl = qs('#nav a');
  for (i = 0; i < nl.length; i++)(function (a) { a.addEventListener('click', function (e) { e.preventDefault(); var id = a.getAttribute('href').slice(1); jump(id, true); try { history.replaceState(null, '', '#' + id); } catch (x) { } }); })(nl[i]);
  var es = qs('#gmode button');
  for (i = 0; i < es.length; i++)(function (b) { b.addEventListener('click', function () { S.mode = b.dataset.m; sync(); reAll(); }); })(es[i]);
  var th = qs('#theme button');
  for (i = 0; i < th.length; i++)(function (b) { b.addEventListener('click', function () { S.theme = b.dataset.t; document.body.setAttribute('data-theme', S.theme); BSIG = ''; legend(); sync(); reAll(); markBands(); }); })(th[i]);
  var lg = qs('#lang button');
  for (i = 0; i < lg.length; i++)(function (b) { b.addEventListener('click', function () { if (S.lang === b.dataset.l) return; S.lang = b.dataset.l; i18n.lang = S.lang; BSIG = ''; legend(); sync(); reAll(); safe(table, 'table'); markBands(); toast(t('tLang')); }); })(lg[i]);
  el('sdpr').addEventListener('change', function (e) { S.dpr = e.target.value; dotsOnly(); });
  el('sys').addEventListener('change', function (e) { S.ys = e.target.value; BSIG = ''; dotsOnly(); });
  el('rh').addEventListener('input', function (e) { S.hs = clamp(+e.target.value / 100, .8, 10); el('vh').textContent = S.hs.toFixed(1) + '×'; BSIG = ''; dotsOnly(); });
  el('rlrh').addEventListener('input', function (e) { S.trhL = clamp(+e.target.value || TRH_L.def, TRH_L.min, TRH_L.max); el('vlrh').textContent = S.trhL + 'px'; tblH(); save(); });
  el('rorh').addEventListener('input', function (e) { S.trhO = clamp(+e.target.value || TRH_O.def, TRH_O.min, TRH_O.max); el('vorh').textContent = S.trhO + 'px'; tblH(); save(); });
  el('rdot').addEventListener('input', function (e) { S.dot = +e.target.value; el('vdot').textContent = S.dot + 'px'; dotsOnly(); });
  el('rden').addEventListener('input', function (e) { S.den = +e.target.value; el('vden').textContent = S.den; dotsOnly(); });
  el('rlw').addEventListener('input', function (e) { S.lw = clamp(+e.target.value, 1, 3); el('vlw').textContent = S.lw.toFixed(1); dotsOnly(); });
  el('rla').addEventListener('input', function (e) { S.la = +e.target.value; el('vla').textContent = S.la + '%'; dotsOnly(); });
  el('wall').addEventListener('click', function () { S.all = !S.all; sync(); dotsOnly(); toast(S.all ? t('tAllOn') : t('tAllOff')); });
  el('wsingle').addEventListener('click', function () { S.single = !S.single; sync(); dotsOnly(); });
  el('wgrid').addEventListener('click', function () { S.grid = !S.grid; sync(); dotsOnly(); });
  el('bre').addEventListener('click', function () { BSIG = ''; for (var j = 0; j < DEFS.length; j++) { var c = CH[DEFS[j].id]; if (!c.mounted) c.mount(); else c.rebuild(); } safeStats(); toast(t('redraw')); });
  el('brs').addEventListener('click', function () { var kl = S.lang; if (fsId) closeFS(); setState(fresh()); S.lang = kl; i18n.lang = kl; S.ch = setCh(S.ch).f; pin = false; HOVTY = null; HOK = null; HOL = null; HOVGA = null; BSIG = ''; document.body.setAttribute('data-theme', S.theme); el('crow').style.display = 'none'; legend(); sync(); reAll(); safe(table, 'table'); deckApply(); deckH(); toast(t('tReset')); });
  function step(d) { var ix = KEYS.indexOf(S.cur); ix = (ix + d + KEYS.length) % KEYS.length; setKey(KEYS[ix]); }
  el('kprev').addEventListener('click', function () { step(-1); });
  el('knext').addEventListener('click', function () { step(1); });
  el('kp').addEventListener('click', function () { var b = this; if (PLAY) { clearInterval(PLAY); PLAY = 0; b.textContent = t('sweep'); return; } b.textContent = t('pause'); PLAY = setInterval(function () { step(1); }, 1100); });
  var ds = el('ds'), oh = '';
  for (i = 0; i < SRC.length; i++)oh += '<option value="' + SRC[i].id + '"' + (SRC[i].id === 'sm' ? ' selected' : '') + '>' + SRC[i].lb + '</option>';
  ds.innerHTML = oh;
  var ids = ['ds', 'dq', 'dm', 'dne'];
  for (i = 0; i < ids.length; i++)(function (e) { e.addEventListener('change', function () { DL = 60; safe(table, 'table'); }); e.addEventListener('input', function () { DL = 60; safe(table, 'table'); }); })(el(ids[i]));
  el('dmore').addEventListener('click', function () { DL += 120; safe(table, 'table'); });
  el('dtsv').addEventListener('click', function () { doTsv(); });
  el('drst').addEventListener('click', function () { var sn = JSON.stringify(DB); setDB(JSON.parse(ORIG)); safe(table, 'table'); reAll(); toast(t('tRestored'), t('undo'), function () { try { var p = JSON.parse(sn); if (dbOk(p)) setDB(p); } catch (e) { } safe(table, 'table'); reAll(); }); });
}

function destroyChart(c) {
  if (!c) return;
  c.mounted = false;
  if (c.raf) { caf(c.raf); c.raf = 0; }
  if (c.life) {
    for (var i = 0; i < c.life.length; i++) { try { c.life[i](); } catch (e) { } }
    c.life = [];
  }
  if (c.M) {
    for (var j = 0; j < c.M.ser.length; j++) {
      var s = c.M.ser[j];
      if (s) { s.vals = []; s.meta = []; s.brk = null; s.ols = null; s.lab = {}; s.pts = null; }
    }
    c.M.ser = []; c.M.cats = []; c.M.regs = []; c.M.meta = null; c.M.tops = null;
    c.M = null;
  }
  if (c.cv) { c.cv.width = 1; c.cv.height = 1; }
  if (c.cvX) { c.cvX.width = 1; c.cvX.height = 1; }
  if (c.wrap) c.wrap.innerHTML = '';
  c.g = null; c.gx = null; c.geom = null; c.tip = null; c.pv = null; c.cv = null; c.cvX = null; c.zb = null; c.zw = null; c.home = null; c.homeNext = null;
}
export function dispose() {
  var i;
  if (PLAY) { clearInterval(PLAY); PLAY = 0; }
  for (i = 0; i < TOUTS.length; i++) clearTimeout(TOUTS[i]);
  TOUTS = [];
  DT = DOT_T = JT = FS_T = RZ_T = HASH_T = INIT_T = 0;
  if (BANDQ) { caf(BANDQ); BANDQ = 0; }
  if (SR_RAF) { caf(SR_RAF); SR_RAF = 0; }
  for (i = 0; i < BLURLS.length; i++) {
    var b = BLURLS[i];
    if (b.t) clearTimeout(b.t);
    try { URL.revokeObjectURL(b.u); } catch (e) { }
  }
  BLURLS = [];
  for (i = 0; i < GLIFE.length; i++) { try { GLIFE[i](); } catch (e) { } }
  GLIFE = [];
  for (var id in CH) if (CH.hasOwnProperty(id)) destroyChart(CH[id]);
  CH = {};
  clearToast();
  var st = el('srctip'); if (st && st.parentNode) st.parentNode.removeChild(st);
  var fp = el('fspng'); if (fp) fp.onclick = null;
  document.body.classList.remove('fs');
  document.body.style.removeProperty('--ols-t');
  document.body.style.removeProperty('--ols-s');
  document.body.style.removeProperty('--ga-g');
  document.body.style.removeProperty('--ga-a');
  document.body.style.removeProperty('--ltrh');
  document.body.style.removeProperty('--otrh');
  releaseMeas();
  DL = 60; LOCK = 0; pin = false; hov = false; fsOn = false; fsId = null;
  RS_LINE = ''; HOVTY = null; HOK = null; HOL = null; HOVGA = null;
  BANDS = []; BANDS_O = []; BSIG = ''; deckHome = null; deckNext = null;
}
export function start() {
  /* 重挂载前复位运行时状态（dispose 后可再次 start） */
  CH = {}; DL = 60; PLAY = 0; LOCK = 0; pin = false; hov = false; fsOn = false; fsId = null;
  RS_LINE = ''; HOVTY = null; HOK = null; HOL = null; HOVGA = null;
  BANDS = []; BANDS_O = []; BSIG = ''; BANDQ = 0; deckHome = null; deckNext = null;
  GLIFE = []; TOUTS = []; BLURLS = [];
  SR_RAF = 0; DT = 0; DOT_T = 0; JT = 0; FS_T = 0; RZ_T = 0; HASH_T = 0; INIT_T = 0;
  load();
  S.ch = setCh(S.ch).f;
  i18n.lang = S.lang;
  document.body.setAttribute('data-theme', S.theme);
  safe(function () { cards(); pills(); table(); renderBandPanel(); buildDeltaTable(); buildGaTable(); }, 'ui');
  safe(function () { wire(); }, 'wire');
  safe(function () { legend(); sync(); texts(); }, 'lang');
  safe(function () { for (var i = 0; i < DEFS.length; i++)CH[DEFS[i].id] = mkChart(DEFS[i]); }, 'engine');
  safe(function () { for (var i = 0; i < DEFS.length; i++) { var c = CH[DEFS[i].id]; try { c.mount(); } catch (e) { c.err = e.message; } } }, 'mount');
  safe(function () {
    deckH(); prog(); deckApply();
    gOn(window, 'resize', function () { clrT(RZ_T); RZ_T = setT(function () { BSIG = ''; for (var i = 0; i < DEFS.length; i++)sched(CH[DEFS[i].id]); deckH(); spy(); }, 140); });
    gOn(window, 'scroll', function () { if (SR_RAF) return; SR_RAF = raf(function () { SR_RAF = 0; spy(); }); }, { passive: true });
    gOn(window, 'hashchange', function () { var id = (location.hash || '').slice(1); if (SEC.indexOf(id) >= 0) jump(id, false); });
    spy();
    var hid = (location.hash || '').slice(1);
    if (SEC.indexOf(hid) >= 0) { clrT(HASH_T); HASH_T = setT(function () { jump(hid, false); }, 260); }
  }, 'enhance');
  safeStats(); save();
  clrT(INIT_T);
  INIT_T = setT(function () { safeStats(); renderBandPanel(); safe(buildDeltaTable, 'dtable'); safe(buildGaTable, 'otable'); deckH(); prog(); deckApply(); }, 420);

  return { state: () => S, dispose: dispose };
}
