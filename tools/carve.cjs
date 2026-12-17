/*
 * 一次性迁移脚本：把单文件 HTML 切分为 ESM 工程。
 *  - 静态资源（CSS / 页面骨架）按行区间原样搬运
 *  - 数据、i18n、状态、量表、内核按区间搬运并加模块包装
 * 运行：node tools/carve.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = process.cwd();
const SRC = path.join(ROOT, 'Target and Sim Compare OLS.html');
const L = fs.readFileSync(SRC, 'utf8').split(/\r?\n/);

const line = (n) => L[n - 1];
const range = (a, b) => L.slice(a - 1, b);
const dedent = (rows) => rows.map((s) => s.replace(/^ {4}/, ''));

function write(rel, content) {
  const p = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content.replace(/\r?\n/g, '\n'), 'utf8');
  console.log('wrote', rel, content.split('\n').length, 'lines');
}

/* ---------- 1. 页面骨架 / 样式 ---------- */
write('src/ui/shell.html', range(1818, 2065).join('\n'));

write('src/styles/base.css', dedent(range(23, 394)).join('\n'));
write('src/styles/controls.css', dedent(range(395, 1010)).join('\n'));
write('src/styles/charts.css', dedent(range(1011, 1494)).join('\n'));
write('src/styles/table.css', dedent(range(1495, 1698)).join('\n'));
write('src/styles/misc.css', dedent(range(1699, 1813)).join('\n'));

write(
  'src/styles/index.css',
  [
    '/* 样式分层：令牌/基础 → 操作栏 → 图表 → 数据表 → 杂项与响应式 */',
    "@import './base.css';",
    "@import './controls.css';",
    "@import './charts.css';",
    "@import './table.css';",
    "@import './misc.css';",
    ''
  ].join('\n')
);

/* ---------- 2. i18n ---------- */
const tx = range(2068, 2129).map((s) => s.replace(/^\s{4}/, ''));
tx[0] = tx[0].replace('var TX = {', 'export const TX = {');
write(
  'src/i18n/messages.js',
  ['/* 双语词典：key → [en, zh] */'].concat(tx).join('\n') + '\n'
);

write(
  'src/i18n/index.js',
  `import { TX } from './messages.js';

/* 语言属于运行时可变状态；通过 setLang 修改，t/tf 读取同一份 live 绑定 */
export const i18n = { lang: 'en' };

export function t(k) {
  const a = TX[k];
  return a ? a[i18n.lang === 'zh' ? 1 : 0] : k;
}

export function tf(k) {
  let s = t(k), i;
  for (i = 1; i < arguments.length; i++) s = s.split('{' + (i - 1) + '}').join(String(arguments[i]));
  return s;
}

export function setLang(lang) {
  i18n.lang = lang === 'zh' ? 'zh' : 'en';
  return i18n.lang;
}
`
);

/* ---------- 3. 常量 / 纯工具 ---------- */
write(
  'src/core/constants.js',
  `/* 领域常量：网元、KEY、类型、数据源、频率栅格 */
export const SA2 = "system-ui,-apple-system,'Segoe UI','Noto Sans SC','PingFang SC','Microsoft YaHei',sans-serif";
export const MO2 = "ui-monospace,'SF Mono',Menlo,Consolas,monospace";
export const TAU = Math.PI * 2;
export const KEYS = [-3, -2, -1, 0, 1, 2, 3, 4, 5];
export const NES = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
export const MID = ['S2', 'S3', 'S4', 'S5'];
export const TYPES = ['PORT', 'C', 'L'];
export const TYLB = { PORT: 'Port', C: 'C-Band', L: 'L-Band' };

export const SRC = [
  { id: 'tg', lb: 'Target', sh: 'T', kind: 'target' },
  { id: 'sm', lb: 'Sim', sh: 'S', kind: 'sim' }
];

export function sb(id) {
  for (let i = 0; i < SRC.length; i++) if (SRC[i].id === id) return SRC[i];
  return null;
}

export function kd(kind) {
  return kind === 'target' ? null : [8, 4];
}

export const FREQ = [];
(function () {
  let i;
  for (i = 0; i < 32; i++) FREQ.push(186150 + i * 150);
  for (i = 0; i < 32; i++) FREQ.push(191400 + i * 150);
})();

export function bandOf(f) {
  return f < 191000 ? 'L' : 'C';
}
`
);

const utilRows = [];
utilRows.push(`/* 纯工具与 DOM 小工具（无业务状态） */
export function el(i) { return document.getElementById(i); }
export function qs(s) { return document.querySelectorAll(s); }
export function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
export function fmt(v) { return v == null ? '—' : (v < 0 ? '−' : '') + Math.abs(v).toFixed(2); }
export function sgn(v) { return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2); }
export function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
export function rgba(h, a) { const n = parseInt(h.slice(1), 16); return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')'; }
export function chShort(f) { return (f / 1e6).toFixed(2); }
export function chBand(f) { return (f / 1e6) < 191 ? 'L' : 'C'; }
`);
utilRows.push(range(2150, 2174).map((s) => s.replace(/^\s{4}/, '')).join('\n')
  .replace('function hsl(', 'export function hsl(')
  .replace('function h2h(', 'export function h2h(')
  .replace('function pv(', 'export function pv(')); // hsl / h2h / pv
utilRows.push(`export function ab(n) {
  n = String(n);
  if (n.indexOf('OCH-') === 0) return 'OCH';
  if (n.indexOf('PORT-') === 0) return n.slice(5);
  if (n.indexOf('AMPLIFIER-') === 0) return n.slice(10);
  return n;
}

export const raf = window.requestAnimationFrame
  ? function (f) { return requestAnimationFrame(f); }
  : function (f) { return setTimeout(f, 16); };

let TT = 0;
export function toast(m, ul, uf) {
  const e = el('toast');
  e.innerHTML = '<span>' + esc(m) + '</span>';
  if (ul) {
    const b = document.createElement('button');
    b.textContent = ul;
    b.onclick = function () { e.className = 'toast'; uf(); };
    e.appendChild(b);
  }
  e.className = 'toast show';
  clearTimeout(TT);
  TT = setTimeout(function () { e.className = 'toast'; }, ul ? 6000 : 2300);
}
`);
write('src/core/util.js', utilRows.join('\n'));

/* ---------- 4. 主题色板 ---------- */
const themeRows = [];
themeRows.push(`/* 主题色板与颜色计算（依赖 S.theme 与用户自定义色） */
import { S } from './state.js';
import { hsl, h2h, clamp, rgba } from './util.js';

export const THUE = { PORT: 199, C: 152, L: 262 };
export const FIX = { tg: { light: '#0026c8', dark: '#4d7dff' }, sm: { light: '#d97706', dark: '#fbbf24' } };

export function tc(T) { return S.theme === 'light' ? hsl(THUE[T], 72, 36) : hsl(THUE[T], 85, 68); }
export function olsCol() { return S.theme === 'light' ? '#0032ff' : '#4da6ff'; }
export function resCol() { return S.theme === 'light' ? '#e11d48' : '#ff6b86'; }
`);
themeRows.push(range(2346, 2353).map((s) => s.replace(/^\s{4}/, '')).join('\n')
  .replace('var PAL = {', 'export const PAL = {')
  .replace('function P()', 'export function P()')
  .replace('function fc(', 'export function fc(')
  .replace('function ramp(', 'export function ramp(')
  .replace('function eb(', 'export function eb('));
write('src/core/theme.js', themeRows.join('\n'));

/* ---------- 5. 数据层 ---------- */
const dataRows = range(2195, 2287).map((s) => s.replace(/^ {4}/, ''));
dataRows.unshift(`/* 内置演示数据：285 行逐行扫描 + OCM 64 通道频谱 + 位置拓扑
 * 对外只暴露数据与查询函数；DB 允许整体替换（编辑 / 还原），故提供 setDB。
 */
import { MID, SRC, FREQ } from '../core/constants.js';
import { pv, chShort } from '../core/util.js';

/* OCM 稀疏频谱描述串解析："186150:-2,-1,…|186750-187500:6*9" */
function pocm(str) {
  const m = {}, sg = String(str).split('|');
  let i, s, c, h, b, d, a, e, v, f;
  for (i = 0; i < sg.length; i++) {
    s = sg[i]; c = s.indexOf(':'); if (c < 0) continue;
    h = s.substring(0, c); b = s.substring(c + 1); d = h.indexOf('-');
    if (d > 0) { a = parseInt(h.substring(0, d), 10); e = parseInt(h.substring(d + 1), 10); } else { a = parseInt(h, 10); e = a; }
    if (!isFinite(a) || !isFinite(e)) continue;
    v = pv(b);
    for (f = a; f <= e; f += 150) if (FREQ.indexOf(f) >= 0) m[f] = v.slice();
  }
  return m;
}
`);
const dataText = dataRows
  .join('\n')
  .replace(/var S8 =/, 'const S8 =')
  .replace('var ROWS = [], ri = 0;', 'export const ROWS = [];\nlet ri = 0;')
  .replace('var OT = {', 'const OT = {')
  .replace('var O8 = {', 'const O8 = {')
  .replace('var DB = {};', 'export let DB = {};\nexport function setDB(v) { DB = v; }')
  .replace('function buildDB()', 'export function buildDB()')
  .replace('var ORIG = JSON.stringify(DB);', 'export const ORIG = JSON.stringify(DB);')
  .replace('function dbOk(', 'export function dbOk(')
  .replace('function ridx(', 'export function ridx(')
  .replace('function rv(', 'export function rv(')
  .replace('function sv(', 'export function sv(')
  .replace('function sr(', 'export function sr(')
  .replace('function ov(', 'export function ov(')
  .replace('var CHLIST =', 'export const CHLIST =')
  .replace('var POS = [', 'export const POS = [')
  .replace('function psk(', 'export function psk(');
write('src/data/demo.js', dataText + '\n');

/* ---------- 6. 运行状态 ---------- */
const defRows = range(2288, 2295).map((s) => s.replace(/^ {4}/, ''));
const defText = defRows.join('\n')
  .replace('var DEF = {', 'export const DEF = {')
  .replace('function fresh()', 'export function fresh()')
  .replace('function normStep(', 'export function normStep(');
const loadRows = range(2298, 2337).map((s) => s.replace(/^ {4}/, ''));
const stateText =
  `/* 全局设置状态：默认值、持久化（localStorage）、DPR 与度量画布 */
import { NES, KEYS, TYPES, sb } from './constants.js';
import { clamp } from './util.js';
import { DB, setDB, ORIG, buildDB, dbOk } from '../data/demo.js';

` +
  defText +
  `

/* S 采用 live 绑定导出：内核只读，写入统一走 setState（重置/载入时替换整对象） */
export let S = fresh();
export function setState(next) { S = next; }

export const measCtx = document.createElement('canvas').getContext('2d');

` +
  loadRows.join('\n')
    .replace('function fa(', 'export function fa(')
    .replace('function load()', 'export function load()')
    .replace('function save()', 'export function save()') +
  `

export function dpr() {
  if (S.dpr !== 'auto') return clamp(Math.round((window.devicePixelRatio || 1) * 1.25), 2, 4);
  return clamp(Math.round(+S.dpr) || 2, 1, 4);
}
`;
const stateFinal = stateText
  .replace(/\bDB = p;/g, 'setDB(p);')
  .replace(/DB = JSON\.parse\(ORIG\)/g, 'setDB(JSON.parse(ORIG))')
  .replace(/DB = buildDB\(\)/g, 'setDB(buildDB())');
write('src/core/state.js', stateFinal);

/* ---------- 7. 自适应量表 ---------- */
const scaleRows = range(2566, 2696).map((s) => s.replace(/^ {4}/, ''));
write(
  'src/charts/scale.js',
  `/* 自适应 Y 轴：空隙折叠、分段精度、刻度生成（纯计算，可独立复用） */
import { S, measCtx } from '../core/state.js';
import { MO2 } from '../core/constants.js';
import { clamp, fmt } from '../core/util.js';

` +
    scaleRows
      .join('\n')
      .replace('function niceStep(', 'export function niceStep(')
      .replace('function niceUp(', 'export function niceUp(')
      .replace('function axisMetrics(', 'export function axisMetrics(')
      .replace('function plotUsedPh(', 'export function plotUsedPh(')
      .replace('function makeScale(', 'export function makeScale(') +
    '\n'
);

/* ---------- 8. 内核 ---------- */
let kernelBody = (range(2354, 2565).concat(range(2697, 3893)))
  .map((s) => s.replace(/^ {4}/, ''))
  .join('\n')
  .replace(/(?<![\w$.])LANG(?![\w$])/g, 'i18n.lang')
  .replace(/(?<![\w$.])S = fresh\(\)/g, 'setState(fresh())')
  .replace(/DB = JSON\.parse\(ORIG\)/g, 'setDB(JSON.parse(ORIG))')
  .replace(/DB = JSON\.parse\(sn\)/g, 'setDB(JSON.parse(sn))')
  .replace(/\bDB = p;/g, 'setDB(p);');

const startRows = range(3894, 3914)
  .map((s) => s.replace(/^ {4}/, ''))
  .join('\n')
  .replace(/(?<![\w$.])LANG(?![\w$])/g, 'i18n.lang');

const kernelHeader = `/* 应用内核：图表模型构建 → Canvas 渲染 → 交互与 UI 联动
 *
 * 目标：保持与单文件版本逐字等价的行为，同时把数据 / i18n / 状态 / 量表拆到独立模块。
 * 后续迁移 React / Angular 时，只需通过 boot.js 的 mount() 挂载，内核不感知宿主框架。
 */
import { SA2, MO2, TAU, KEYS, NES, MID, TYPES, TYLB, SRC, sb, kd, FREQ, bandOf } from '../core/constants.js';
import { el, qs, clamp, fmt, sgn, esc, rgba, hsl, h2h, pv, ab, chShort, chBand, raf, toast } from '../core/util.js';
import { t, tf, i18n } from '../i18n/index.js';
import { S, setState, fresh, load, save, dpr, fa, normStep } from '../core/state.js';
import { P, fc, ramp, eb, tc, olsCol, resCol, FIX, PAL } from '../core/theme.js';
import { ROWS, DB, setDB, ORIG, buildDB, dbOk, ridx, rv, sv, sr, ov, CHLIST, POS, psk } from '../data/demo.js';
import { niceStep, niceUp, axisMetrics, plotUsedPh, makeScale } from '../charts/scale.js';

/* 跨模块共享的可变运行时标记 */
export let CH = {}, DL = 60, PLAY = 0, LOCK = 0, pin = false, hov = false, fsOn = false, fsId = null;
export let RS_LINE = '', HOVTY = null, HOK = null, HOL = null;
export let BANDS = [], BANDS_O = [], BSIG = '', BANDQ = 0, deckHome = null, deckNext = null;

`;

write('src/app/kernel.js', kernelHeader + kernelBody + '\n\nexport function start() {\n' + startRows.replace(/^/gm, '  ').trimEnd() + '\n\n  return { state: () => S };\n}\n');