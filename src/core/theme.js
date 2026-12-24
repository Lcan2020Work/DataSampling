/* 主题色板与颜色计算（依赖 S.theme 与用户自定义色） */
import { S } from './state.js';
import { hsl, h2h, clamp, rgba } from './util.js';

export const THUE = { PORT: 199, C: 45, L: 262 };
export const FIX = { tg: { light: '#0026c8', dark: '#4d7dff' }, sm: { light: '#d97706', dark: '#fbbf24' } };
/* 类型 / 波段主色：Port 紫 · C-Band 暖金黄（与 Sim 橙黄相近但可区分）· L-Band Coherent 天蓝（比 Target 蓝更青亮） */
export const TCOL = {
  light: { PORT: '#7a5af8', C: '#c89600', L: '#00a2e8' },
  dark: { PORT: '#b3a0ff', C: '#ffd94a', L: '#5cd6ff' }
};

export function tc(T) {
  if (S.cols[T]) return S.cols[T];
  var m = TCOL[S.theme === 'light' ? 'light' : 'dark'];
  if (m && m[T]) return m[T];
  return S.theme === 'light' ? hsl(THUE[T], 72, 36) : hsl(THUE[T], 85, 68);
}
export const OLSC = { tg: { light: '#2f7bff', dark: '#7cc0ff' }, sm: { light: '#f5b301', dark: '#ffe066' } };
export function olsCol(kind) { var k = (kind === 'sim' || kind === 'sm') ? 'sm' : 'tg'; if (S.cols['ols_' + k]) return S.cols['ols_' + k]; return OLSC[k][S.theme === 'light' ? 'light' : 'dark']; }
export const GAC = { g: { light: '#c026d3', dark: '#f0abfc' }, a: { light: '#0d9488', dark: '#5eead4' } };
export function gaCol(k) { var key = k === 'a' ? 'a' : 'g'; return GAC[key][S.theme === 'light' ? 'light' : 'dark']; }
export function resCol() { return S.theme === 'light' ? '#e11d48' : '#ff6b86'; }

export const PAL = {
  dark: { grid: 'rgba(160,185,235,.16)', axis: 'rgba(190,210,245,.55)', tick: '#ffffff', name: '#e6edfb', halo: '#0b1220', bb: 'rgba(170,195,240,.26)', bt: '#ffffff', mt: '#dfe8fa', exp: '#0b1220', bg: '#0b1220', fold: 'rgba(160,185,235,.10)', foldln: 'rgba(190,210,245,.45)', hi: 'rgba(182,242,74,.20)', err: ['#2ee6a6', '#b6f24a', '#ffb020', '#ff6b86'], band: { S1: 'rgba(61,220,255,.07)', S2: 'rgba(255,159,67,.06)', S3: 'rgba(46,230,166,.07)', S4: 'rgba(255,209,102,.07)', S5: 'rgba(77,125,255,.08)', S6: 'rgba(182,242,74,.08)' } },
  light: { grid: 'rgba(24,40,80,.11)', axis: 'rgba(24,40,80,.42)', tick: '#101c31', name: '#2b3c60', halo: '#ffffff', bb: 'rgba(24,40,80,.18)', bt: '#101c31', mt: '#41527a', exp: '#ffffff', bg: '#ffffff', fold: 'rgba(24,40,80,.055)', foldln: 'rgba(24,40,80,.34)', hi: 'rgba(77,124,15,.16)', err: ['#0a8f5f', '#4d7c0f', '#b45309', '#c62828'], band: { S1: 'rgba(14,116,144,.06)', S2: 'rgba(180,83,9,.055)', S3: 'rgba(10,143,95,.075)', S4: 'rgba(190,24,93,.05)', S5: 'rgba(37,99,235,.06)', S6: 'rgba(77,124,15,.075)' } }
};
export function P() { return PAL[S.theme]; }
function rgbaParts(s) { var m = /rgba\((\d+),\s*(\d+),\s*(\d+),\s*([0-9.]+)\)/.exec(s || ''); return m ? m : null; }
function hex2(v) { var s = (+v).toString(16); return s.length < 2 ? '0' + s : s; }
export function bandCol(ne) {
  var hex = S.cols['band_' + ne]; if (!hex) return PAL[S.theme].band[ne];
  var m = rgbaParts(PAL[S.theme].band[ne]); var n = parseInt(hex.slice(1), 16);
  return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + (m ? m[4] : '0.06') + ')';
}
export function bandHex(ne) {
  var key = 'band_' + ne; if (S.cols[key]) return String(S.cols[key]).toLowerCase();
  var m = rgbaParts(PAL[S.theme].band[ne]);
  return m ? '#' + hex2(m[1]) + hex2(m[2]) + hex2(m[3]) : '#808080';
}
export function colHex(key) {
  if (S.cols[key]) return String(S.cols[key]).toLowerCase();
  if (key === 'PORT' || key === 'C' || key === 'L') return tc(key);
  if (key === 'tg' || key === 'sm') return fc(key);
  if (key.indexOf('band_') === 0) return bandHex(key.slice(5));
  if (key === 'ols_tg') return olsCol('tg');
  if (key === 'ols_sm') return olsCol('sm');
  return '#000000';
}
export function fc(id) { if (S.cols[id]) return S.cols[id]; if (FIX[id]) return S.theme === 'light' ? FIX[id].light : FIX[id].dark; return S.theme === 'light' ? '#33456b' : '#cbd8f0'; }
export function ramp(id, ki) { var a = h2h(fc(id)), q = ki / 8; return hsl(a[0], a[1], clamp(a[2] + (q - .5) * 26, 16, 88)); }
export function eb(a) { return a == null ? -1 : a < .5 ? 0 : a < 1 ? 1 : a < 2 ? 2 : 3; }