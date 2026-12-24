/* 冒烟测试：jsdom + Vite SSR 加载源码，验证挂载、图表渲染、交互与持久化。
 * 运行：npm run smoke   （需先 npm install）
 * 说明：
 *  - 用 Vite 的 ssrLoadModule 处理 ?raw 导入与 ESM 链路，不依赖浏览器。
 *  - Canvas 2D 以 Proxy 桩替代（jsdom 无原生 canvas），仅验证调用路径不抛错。
 *  - 任何 window.__dg（应用兜底错误横幅）调用都视为失败。
 */
'use strict';
const path = require('path');
const assert = require('assert');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setupDOM() {
  const dom = new JSDOM(
    '<!doctype html><html><body data-theme="light" data-lang="en"><div id="app"></div></body></html>',
    { url: 'http://localhost/', pretendToBeVisual: true }
  );
  const { window } = dom;

  /* --- Canvas 2D 桩 --- */
  const gradient = { addColorStop: function () {} };
  const ftLog = []; /* 记录 fillText 文本，用于校验 OSNR 首尾标记等绘制内容 */
  const strokeLog = []; /* 记录 strokeStyle 赋值，用于校验 LINK / OSNR Multi 多线配色绘制 */
  const gradLog = []; /* 记录 createLinearGradient 渐变与色标，用于校验 OSNR 跨信道连线 L→C 渐变 */
  const ctx = new Proxy({}, {
    get: function (target, prop) {
      if (prop === 'canvas') return { width: 960, height: 600 };
      if (prop === 'measureText') return function () { return { width: 10 }; };
      if (prop === 'fillText') return function (txt) { if (txt != null) ftLog.push(String(txt)); };
      if (prop === 'createLinearGradient') return function (x0, y0, x1, y1) {
        const gr = { x0: x0, y0: y0, x1: x1, y1: y1, stops: [], addColorStop: function (off, col) { gr.stops.push([off, String(col)]); } };
        gr.toString = function () { return 'grad(' + gr.stops.map(function (p) { return p[1]; }).join('>') + ')'; };
        gradLog.push(gr); return gr;
      };
      if (prop === 'createRadialGradient') return function () { return gradient; };
      if (prop === 'createPattern') return function () { return {}; };
      if (prop === 'getImageData') return function () { return { data: new Uint8ClampedArray(4) }; };
      if (prop === 'getLineDash') return function () { return []; };
      if (prop === 'isPointInPath') return function () { return false; };
      if (prop in target) return target[prop];
      return function () {};
    },
    set: function (target, prop, v) { if (prop === 'strokeStyle') strokeLog.push(String(v)); target[prop] = v; return true; }
  });
  window.HTMLCanvasElement.prototype.getContext = function () { return ctx; };
  window.HTMLCanvasElement.prototype.toDataURL = function () { return 'data:image/png;base64,'; };
  if (!window.URL.createObjectURL) {
    window.URL.createObjectURL = function () { return 'blob:mock'; };
    window.URL.revokeObjectURL = function () {};
  }
  if (!window.devicePixelRatio) Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });

  /* --- 全局注入（模块内使用裸全局 window/document/...） --- */
  const g = globalThis;
  const names = ['window', 'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage',
    'HTMLElement', 'HTMLCanvasElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLAnchorElement',
    'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'FocusEvent',
    'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'screen', 'Blob', 'URL', 'DOMParser'];
  for (const k of names) {
    if (window[k] === undefined) continue;
    try { g[k] = window[k]; } catch (e) {
      Object.defineProperty(g, k, { value: window[k], configurable: true, writable: true });
    }
  }
  try { g.navigator = window.navigator; } catch (e) {
    Object.defineProperty(g, 'navigator', { value: window.navigator, configurable: true });
  }
  return { dom, window, ftLog, strokeLog, gradLog };
}

async function main() {
  const { window, ftLog, strokeLog, gradLog } = setupDOM();
  const errors = [];
  window.__dg = function (m) { errors.push(String(m)); };
  window.addEventListener('error', function (e) { errors.push('window.onerror: ' + (e && e.message)); });

  /* 统计应用注册到 window / document 的全局监听器（dispose 后应全部移除） */
  const TRACK_WIN = ['mousemove', 'mouseup', 'pointermove', 'pointerup', 'resize', 'scroll', 'hashchange'];
  const TRACK_DOC = ['keydown'];
  const netWin = {}, netDoc = {};
  const wAdd = window.addEventListener.bind(window), wRem = window.removeEventListener.bind(window);
  window.addEventListener = function (t, fn, opt) { if (TRACK_WIN.indexOf(t) >= 0) netWin[t] = (netWin[t] || 0) + 1; return wAdd(t, fn, opt); };
  window.removeEventListener = function (t, fn, opt) { if (TRACK_WIN.indexOf(t) >= 0) netWin[t] = (netWin[t] || 0) - 1; return wRem(t, fn, opt); };
  const dAdd = window.document.addEventListener.bind(window.document), dRem = window.document.removeEventListener.bind(window.document);
  window.document.addEventListener = function (t, fn, opt) { if (TRACK_DOC.indexOf(t) >= 0) netDoc[t] = (netDoc[t] || 0) + 1; return dAdd(t, fn, opt); };
  window.document.removeEventListener = function (t, fn, opt) { if (TRACK_DOC.indexOf(t) >= 0) netDoc[t] = (netDoc[t] || 0) - 1; return dRem(t, fn, opt); };

  const { createServer } = await import('vite');
  const server = await createServer({
    root: ROOT,
    configFile: false,
    logLevel: 'error',
    appType: 'custom',
    server: { middlewareMode: true }
  });

  const pass = [];
  function ok(name) { pass.push(name); console.log('  ok  ' + name); }

  try {
    const kernel = await server.ssrLoadModule('/src/app/kernel.js');
    const theme = await server.ssrLoadModule('/src/core/theme.js');
    const boot = await server.ssrLoadModule('/src/app/boot.js');
    const api = boot.mount('#app');
    window.__app = api;
    assert.ok(api && typeof api.getState === 'function', 'mount() 应返回 { getState }');
    ok('mount(#app) 返回 API');

    await sleep(900); /* 等待 rAF 绘制 + 420ms 延迟初始化 */

    const doc = window.document;
    const q = (s) => doc.querySelector(s);
    const qa = (s) => Array.prototype.slice.call(doc.querySelectorAll(s));
    const S = () => api.getState();

    /* 1. 骨架与图表 */
    assert.strictEqual(qa('#app .wrap').length, 1, '应注入唯一 .wrap 骨架');
    const charts = qa('#app .chart');
    assert.ok(charts.length >= 23, '图表卡片数应 >= 23（新增 OSNR 全量 Channel λ × 网元图），实际 ' + charts.length);
    const canvases = qa('#app canvas');
    assert.ok(canvases.length >= charts.length, '每张图应有 canvas，实际 ' + canvases.length);
    ok('骨架注入 · 图表 ' + charts.length + ' 张 · canvas ' + canvases.length + ' 个');

    /* 2. 图表渲染无错误（各图状态栏已写入 series 文案） */
    const linkBd = doc.getElementById('bd-link');
    assert.ok(linkBd && /series/i.test(linkBd.textContent), 'LINK 图状态栏应显示 series 数量');
    const yinfo = doc.getElementById('yinfo');
    assert.ok(yinfo && yinfo.textContent && yinfo.textContent !== '—', 'Y 轴信息应有内容');
    ok('LINK 状态栏与 Y 轴信息已更新');

    /* 3. 明细表 */
    const dtRows = qa('#dtbl tr');
    assert.ok(dtRows.length > 5, '明细表应有数据行，实际 ' + dtRows.length);
    ok('明细表渲染 ' + dtRows.length + ' 行');

    /* 4. 分区精度面板（BANDS 已由渲染回填） */
    const chips = qa('#bchips .bchip');
    assert.ok(chips.length >= 1, 'LINK 分区精度面板应有折叠项');
    ok('分区精度面板 ' + chips.length + ' 项');

    /* 5. 折叠按钮：折叠 → 展开 */
    const fold = q('#bchips .fold');
    assert.ok(fold, '应存在折叠按钮');
    const fk = fold.dataset.k;
    const before = !!S().yOv[fk];
    fold.click();
    await sleep(120);
    assert.strictEqual(!!S().yOv[fk], !before, '点击折叠后 yOv 应翻转');
    const fold2 = q('#bchips .fold');
    assert.ok(fold2, '折叠后按钮应重新渲染仍可点击');
    fold2.click();
    await sleep(120);
    assert.strictEqual(!!S().yOv[fk], before, '再次点击应恢复展开');
    ok('折叠/展开按钮可反复切换（' + fk + '）');

    /* 6. 分区精度下拉 */
    const bst = q('#bchips .bst');
    if (bst) {
      bst.value = '1';
      bst.dispatchEvent(new window.Event('change', { bubbles: true }));
      await sleep(150);
      assert.ok(S().bandStep['' + bst.dataset.k] && S().bandStep[bst.dataset.k].s === 1, 'bandStep 应记录精度 1');
      ok('分区精度下拉写入 bandStep');
    }

    /* 7. 主题切换 */
    const dark = q('#theme button[data-t="dark"]');
    dark.click();
    await sleep(100);
    assert.strictEqual(doc.body.getAttribute('data-theme'), 'dark', 'body data-theme 应为 dark');
    ok('主题切换到 dark');

    /* 8. 语言切换 */
    const zh = q('#lang button[data-l="zh"]');
    zh.click();
    await sleep(100);
    assert.strictEqual(S().lang, 'zh', 'lang 应为 zh');
    const h1 = doc.getElementById('mt');
    assert.ok(h1 && h1.textContent.length > 0, '标题应有文案');
    ok('语言切换到中文');

    /* 9. LINK / OCM 分族开关 */
    const pairs = [
      ['wlinesL', 'linesL'], ['wlinesO', 'linesO'], ['wols', 'ols'], ['wga', 'gaOn'],
      ['wvalsL', 'valsL'], ['wvalsO', 'valsO']
    ];
    for (const [id, key] of pairs) {
      const btn = doc.getElementById(id);
      assert.ok(btn, '缺少开关 ' + id);
      const v0 = S()[key];
      btn.click();
      await sleep(80);
      assert.strictEqual(S()[key], !v0, id + ' 应翻转 S.' + key);
    }
    const olsr = doc.getElementById('rolsa');
    assert.ok(olsr, '缺少 OLS 透明度滑块');
    assert.strictEqual(olsr.min, '0');
    assert.strictEqual(olsr.max, '100');
    assert.strictEqual(Math.round(S().olsA * 100), 35, '默认 OLS 透明度应为 35%');
    assert.strictEqual(doc.getElementById('volsa').textContent, '35%');
    olsr.value = '80'; olsr.dispatchEvent(new window.Event('input', { bubbles: true }));
    await sleep(80);
    assert.strictEqual(Math.round(S().olsA * 100), 80, '滑块应写入 S.olsA');
    assert.strictEqual(doc.getElementById('volsa').textContent, '80%');
    olsr.value = '0'; olsr.dispatchEvent(new window.Event('input', { bubbles: true }));
    await sleep(80);
    assert.strictEqual(S().olsA, 0, '滑块 0 应允许完全透明');
    ok('LINK/OCM 分族开关 6 个全部生效 · OLS 透明度滑块 0–100 生效');

    /* 9b. 表格行高滑块：LINK Δ 矩阵 / OCM Gain-tilt 表，默认最小行高，拖动实时写入 CSS 变量 */
    const rlrh = doc.getElementById('rlrh'), rorh = doc.getElementById('rorh');
    assert.ok(rlrh && rorh, '缺少表格行高滑块 #rlrh / #rorh');
    assert.strictEqual(rlrh.value, '30', 'LINK 表格行高默认应为最小值 30px');
    assert.strictEqual(rorh.value, '14', 'OCM 表格行高默认应为最小值 14px');
    assert.strictEqual(doc.getElementById('vlrh').textContent, '30px');
    assert.strictEqual(doc.getElementById('vorh').textContent, '14px');
    assert.strictEqual(doc.body.style.getPropertyValue('--ltrh'), '30px', '应写入 CSS 变量 --ltrh');
    assert.strictEqual(doc.body.style.getPropertyValue('--otrh'), '14px', '应写入 CSS 变量 --otrh');
    rlrh.value = '50'; rlrh.dispatchEvent(new window.Event('input', { bubbles: true }));
    rorh.value = '30'; rorh.dispatchEvent(new window.Event('input', { bubbles: true }));
    await sleep(80);
    assert.strictEqual(S().trhL, 50, 'LINK 行高滑块应写入 S.trhL');
    assert.strictEqual(S().trhO, 30, 'OCM 行高滑块应写入 S.trhO');
    assert.strictEqual(doc.getElementById('vlrh').textContent, '50px');
    assert.strictEqual(doc.getElementById('vorh').textContent, '30px');
    assert.strictEqual(doc.body.style.getPropertyValue('--ltrh'), '50px');
    assert.strictEqual(doc.body.style.getPropertyValue('--otrh'), '30px');
    ok('表格行高滑块默认最小值 30px / 14px · 拖动写入 S.trhL / S.trhO 与 CSS 变量');

    /* 9c. 表头与 P/L/C 对齐结构：每格固定 3 个行槽位；P/L/C 与 OCH 行都带 <b> 字母列，无数据 “—” 用 .solo 对齐到数值列 */
    const dRows = qa('#dtable tbody tr');
    assert.ok(dRows.length >= 1, 'LINK Δ 矩阵应有数据行');
    const clCounts = new Set();
    dRows.forEach((tr) => [...tr.querySelectorAll('td:not(.rh)')].forEach((td) => clCounts.add(td.querySelectorAll('.cl').length)));
    assert.deepStrictEqual([...clCounts], [3], '每格应固定 3 个行槽位以保证 P/L/C 对齐');
    const soloCl = qa('#dtable tbody .cl.solo');
    assert.ok(soloCl.every((s) => !s.querySelector('b') && s.textContent.trim() === '—'), '.cl.solo 仅用于无数据的 “—”，不应包含 P/L/C 字母或数值');
    /* 双波段 Δ 矩阵：OCH 首末列同时展示 C / L 两波段 Δ（各带波段字母，默认 L 在前 C 在后），数值核对 */
    const td0 = dRows[0].querySelector('td:not(.rh)');
    const och0 = [...td0.querySelectorAll('.cl:not(.ph)')];
    assert.strictEqual(och0.length, 2, 'OCH 首列应同时展示 C / L 双波段 Δ 两行，实际 ' + och0.length);
    assert.deepStrictEqual(och0.map((s) => (s.querySelector('b') ? s.querySelector('b').textContent : '')), ['L', 'C'], 'OCH 首列两行应分别带 L / C 波段字母（默认顺序 L→C）');
    assert.ok(och0.every((s) => /^[LC]\s+([+−]\d+\.\d\d|\d+\.\d\d)$/.test(s.textContent.trim())), 'OCH C/L 双行应为 波段字母 + 两位小数 Δ');
    const dLast = dRows[dRows.length - 1].querySelector('td:not(.rh)');
    const ochLast = [...dLast.querySelectorAll('.cl:not(.ph)')].map((s) => s.textContent.trim());
    assert.deepStrictEqual(ochLast, ['L +0.01', 'C 0.00'], 'k=+5 S1.OCH 应同时给出 L +0.01 / C 0.00（均带波段字母，slots 顺序 PORT→L→C）');
    assert.ok(qa('#dtable thead th').length >= 2, 'LINK Δ 矩阵应存在表头 th（受 --ltrh 控制行高）');
    assert.strictEqual(qa('#otable thead tr').length, 2, 'OCM GA 表头应为 2 行（受 --otrh 控制行高）');
    ok('表头结构就绪 · LINK 每格 3 槽位 P/L/C/OCH 均带字母对齐 · “—” 用 .solo 对齐数值列');

    /* 10. KEY 步进与全量开关 */
    const cur0 = S().cur;
    doc.getElementById('knext').click();
    await sleep(120);
    assert.notStrictEqual(S().cur, cur0, 'knext 应切换当前 KEY');
    const all0 = S().all;
    doc.getElementById('wall').click();
    await sleep(80);
    assert.strictEqual(S().all, !all0, 'wall 应翻转 S.all');
    ok('KEY 步进 / 全量绘制开关生效');

    /* 11. 重绘与重置 */
    doc.getElementById('bre').click();
    await sleep(250);
    doc.getElementById('brs').click();
    await sleep(300);
    assert.strictEqual(S().lang, 'zh', '重置应保留当前语言');
    assert.strictEqual(S().trhL, 30, '重置后 LINK 表格行高应恢复最小默认值 30px');
    assert.strictEqual(S().trhO, 14, '重置后 OCM 表格行高应恢复最小默认值 14px');
    assert.strictEqual(doc.body.style.getPropertyValue('--ltrh'), '30px', '重置后 --ltrh 应恢复 30px');
    assert.strictEqual(doc.body.style.getPropertyValue('--otrh'), '14px', '重置后 --otrh 应恢复 14px');
    assert.strictEqual(S().ch, 196050000, '重置后活动信道应恢复默认 C Band 信道 196050000');
    assert.strictEqual(S().chC, 196050000, '重置后 S.chC 应恢复默认 196050000');
    assert.strictEqual(S().chL, 186150000, '重置后 S.chL 应恢复默认 186150000');
    assert.strictEqual(doc.getElementById('gchC').value, '196050000', '重置后 C Band 下拉应选中 196050000');
    assert.strictEqual(doc.getElementById('gchL').value, '186150000', '重置后 L Band 下拉应选中 186150000');
    assert.ok(qa('#app canvas').length >= charts.length, '重置后图表仍应存在');
    ok('重绘 / 重置后应用保持可用');

    /* 12. 持久化 */
    const saved = window.localStorage.getItem('c1v97');
    assert.ok(saved && saved.length > 10, 'localStorage c1v97 应写入设置');
    const savedDb = window.localStorage.getItem('c1v95d');
    assert.ok(savedDb && savedDb.length > 100, 'localStorage c1v95d 应写入数据');
    ok('设置与数据已持久化（c1v97 / c1v95d）');

    /* 13. OCM 板块顺序：默认 PORT → L → C（OCM 无 PORT 块，L 在前 C 在后），可切换 PORT → C → L */
    const ocm = kernel.CH && kernel.CH['ocm'];
    assert.ok(ocm && ocm.M && ocm.M.regs && ocm.M.regs.length, 'OCM 图应已构建 regs');
    assert.strictEqual(S().ord, 'PLC', '默认展示顺序应为 PLC');
    const seq = ocm.M.regs.map((r) => r.ne + ':' + r.band);
    assert.deepStrictEqual(seq, ['S1:OCH', 'S2:L', 'S2:C', 'S3:L', 'S3:C', 'S4:L', 'S4:C', 'S5:L', 'S5:C', 'S6:OCH'],
      'OCM 内部分块应为 L 在前 C 在后，实际：' + seq.join(','));
    const lReg = ocm.M.regs[1], cReg = ocm.M.regs[2];
    assert.ok(ocm.M.meta[lReg.start].f < 191000 && ocm.M.meta[cReg.start].f >= 191000, 'OCM L 段频率应排在 C 段之前');
    assert.deepStrictEqual(qa('#gty .pill').map((b) => b.dataset.t), ['PORT', 'L', 'C'], '类型 pill 顺序应为 PORT L C');
    const tord = doc.getElementById('tord');
    assert.ok(tord && tord.textContent.indexOf('PORT L C') >= 0, '#tord 应显示当前顺序 PORT L C');
    ok('OCM 板块顺序 L → C（' + seq.join(' ') + '） · 顶部顺序按钮 PORT L C');

    /* 13b. Gain-tilt / Actual-tilt：表格、图例、叠加层、编辑/重置、顺序切换 */
    const otable = doc.getElementById('otable');
    assert.ok(otable, 'OCM 总图下方应存在 #otable 表格');
    const gavs = qa('#otable .gav');
    assert.strictEqual(gavs.length, 32, 'GA 表格应有 32 个输入（Gain/Actual × T/S 4 行 × 8 列），实际 ' + gavs.length);
    const gavMap = {};
    gavs.forEach((i) => { gavMap[i.dataset.k] = i.value; });
    assert.strictEqual(gavMap['g|S2|L'], '-0.01', 'Gain S2·L 默认 -0.01（Gain 固定 2 位小数）');
    assert.strictEqual(gavMap['g|S2|C'], '0.01', 'Gain S2·C 默认 0.01');
    assert.strictEqual(gavMap['g|S3|L'], '-2.20', 'Gain S3·L 默认 -2.20');
    assert.strictEqual(gavMap['g|S3|C'], '-4.00', 'Gain S3·C 默认 -4.00');
    assert.strictEqual(gavMap['g|S4|L'], '-0.99', 'Gain S4·L 默认 -0.99');
    assert.strictEqual(gavMap['g|S4|C'], '-4.00', 'Gain S4·C 默认 -4.00');
    assert.strictEqual(gavMap['g|S5|L'], '-2.51', 'Gain S5·L 默认 -2.51');
    assert.strictEqual(gavMap['g|S5|C'], '-4.00', 'Gain S5·C 默认 -4.00');
    assert.ok(/^-?\d+\.\d{2}$/.test(gavMap['g|S2|L']) && /^\d+\.\d{3}$/.test(gavMap['at|S2|L']) && /^-?\d+\.\d{3}$/.test(gavMap['as|S2|L']), 'Gain 固定 2 位小数、Actual-tilt 固定 3 位小数：' + gavMap['g|S2|L'] + ' / ' + gavMap['at|S2|L'] + ' / ' + gavMap['as|S2|L']);
    const gaSer = () => (kernel.CH['ocm'].M.ser || []).filter((s) => s.kind === 'ga');
    assert.strictEqual(gaSer().length, 4, 'OCM 应叠加 Gain/Actual × T/S 共四条 GA 序列');
    assert.deepStrictEqual(gaSer().map((s) => s.nm), ['Gain-tilt-T', 'Gain-tilt-S', 'Actual-tilt-T', 'Actual-tilt-S'], '四条 GA 序列名称应区分 T/S');
    /* 表格行结构：Gain-tilt 行组（T/S 共用 data-k=g）/ Actual-tilt 行组（T=at，S=as 独立） */
    assert.strictEqual(qa('#otable td.ggrp').length, 2, '表格应含 Gain-tilt / Actual-tilt 两个行组');
    assert.deepStrictEqual(qa('#otable td.ggrp').map((td) => td.textContent), ['Gain-tilt', 'Actual-tilt'], '行组名应为 Gain-tilt / Actual-tilt');
    const gInps = qa('#otable .gav[data-k="g|S2|L"]');
    assert.strictEqual(gInps.length, 2, 'Gain-tilt T/S 两行应共用同一个数据键（同一份数据）');
    assert.deepStrictEqual(gInps.map((i) => i.dataset.p), ['t', 's'], 'Gain-tilt 两行应分别为 T / S');
    assert.strictEqual(gInps[0].value, gInps[1].value, 'Gain-tilt T/S 应显示同一份数据');
    for (const k of ['at|S2|L', 'at|S2|C', 'at|S3|L', 'at|S3|C', 'at|S4|L', 'at|S4|C', 'at|S5|L', 'at|S5|C', 'as|S2|L', 'as|S2|C', 'as|S3|L', 'as|S3|C', 'as|S4|L', 'as|S4|C', 'as|S5|L', 'as|S5|C']) {
      assert.ok(gavMap[k] !== '' && isFinite(parseFloat(gavMap[k])), k + ' 应由 OLS 拟合计算得出，实际 ' + JSON.stringify(gavMap[k]));
    }
    /* Gain T/S 序列数据完全一致（同一份）；Actual T/S 分别来自 Target / Sim 的 OLS 拟合 */
    const gaT = gaSer().filter((s) => s.ga === 'g')[0], gaS = gaSer().filter((s) => s.ga === 'g')[1];
    assert.deepStrictEqual(gaT.vals, gaS.vals, 'Gain-tilt-T / Gain-tilt-S 折线数据应完全相同');
    assert.strictEqual(gaT.pts.length, 8, 'Gain 折线应覆盖 S2–S5 × L/C 共 8 个点');
    assert.strictEqual(gaT.dash, null, 'T 系列应为实线');
    assert.ok(Array.isArray(gaS.dash), 'S 系列应以虚线区分');
    const gaAT = gaSer().filter((s) => s.ga === 'a')[0], gaAS = gaSer().filter((s) => s.ga === 'a')[1];
    assert.ok(gaAT && gaAT.pts.length === 8 && gaAS && gaAS.pts.length === 8, 'Actual-tilt-T / S 折线应各覆盖 8 个点');
    assert.deepStrictEqual(qa('#lgr-ocm .lgd[data-h]').map((b) => b.dataset.h), ['C', 'L'], 'OCM 总图图例不应含 PORT 按钮');
    assert.deepStrictEqual(qa('#lgr-oc5 .lgd[data-h]').map((b) => b.dataset.h), ['C', 'L'], 'OCM 单 KEY 图图例不应含 PORT 按钮');
    assert.deepStrictEqual(qa('#lgr-link .lgd[data-h]').map((b) => b.dataset.h), ['PORT', 'C', 'L'], 'LINK 图例仍应含 Port / C / L');
    const gac = qa('#lgr-ocm .lgd.gac');
    assert.strictEqual(gac.length, 2, 'OCM 图例应包含 Gain-tilt / Actual-tilt 两个图例');
    /* 编辑 Gain：T/S 共用同一份数据，编辑任一应同步两行与两条 Gain 折线 */
    let inp = q('#otable .gav[data-k="g|S2|L"]');
    inp.value = '-1.23';
    inp.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(120);
    assert.strictEqual(S().gaEd.g['S2|L'], -1.23, '编辑 Gain 应写入 S.gaEd.g');
    const gInps2 = qa('#otable .gav[data-k="g|S2|L"]');
    assert.ok(gInps2.length === 2 && gInps2.every((x) => x.classList.contains('mod') && x.value === '-1.23'), 'Gain-tilt T/S 两行应同步显示新值并标记 mod');
    const gs = gaSer().filter((s) => s.ga === 'g')[0];
    assert.ok(gs && gs.vals.some((v) => v === -1.23), 'Gain 序列应包含编辑后的值 -1.23');
    assert.ok(gaSer().filter((s) => s.ga === 'g')[1].vals.some((v) => v === -1.23), 'Gain-tilt-S 序列应同步包含编辑后的值 -1.23');
    /* 编辑 Actual-tilt-T / S 独立：分别写 at / as，互不影响 */
    const atInp = q('#otable .gav[data-k="at|S2|L"]');
    const atBefore = atInp.value;
    const asBefore = q('#otable .gav[data-k="as|S2|L"]').value;
    assert.ok(atBefore !== '' && isFinite(parseFloat(atBefore)), 'Actual-tilt-T 默认值应为有限数值');
    assert.ok(asBefore !== '' && isFinite(parseFloat(asBefore)), 'Actual-tilt-S 默认值应为有限数值');
    atInp.value = '-2.468';
    atInp.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(120);
    assert.strictEqual(S().gaEd.at['S2|L'], -2.468, '编辑 Actual-tilt-T 应写入 S.gaEd.at');
    assert.ok(!S().gaEd.as || S().gaEd.as['S2|L'] === undefined, '编辑 Actual-tilt-T 不应影响 S.gaEd.as');
    const atInp2 = q('#otable .gav[data-k="at|S2|L"]');
    assert.ok(atInp2 && atInp2.value === '-2.468' && atInp2.classList.contains('mod'), 'Actual-tilt-T 应保留新值并标记 mod');
    const asInp2 = q('#otable .gav[data-k="as|S2|L"]');
    assert.ok(asInp2 && asInp2.value === asBefore && !asInp2.classList.contains('mod'), 'Actual-tilt-S 应保持默认值且不带 mod');
    assert.ok(gaSer().filter((s) => s.ga === 'a')[0].vals.some((v) => v === -2.468), 'Actual-tilt-T 序列应包含编辑值 -2.468');
    assert.ok(gaSer().filter((s) => s.ga === 'a')[1].vals.some((v) => Math.abs(Math.round(v * 1000) / 1000 - parseFloat(asBefore)) < 1e-9), 'Actual-tilt-S 序列应保持 Sim 的 OLS 拟合值');
    /* 重置 */
    doc.getElementById('ogrst').click();
    await sleep(120);
    assert.deepStrictEqual(S().gaEd, { g: {}, at: {}, as: {} }, '重置应清空 S.gaEd');
    inp = q('#otable .gav[data-k="g|S2|L"]');
    assert.ok(inp && inp.value === '-0.01' && !inp.classList.contains('mod'), '重置后 Gain 应恢复初始值 -0.01');
    assert.ok(qa('#otable .gav[data-k="g|S2|L"]').every((x) => x.value === '-0.01' && !x.classList.contains('mod')), '重置后 Gain T/S 两行都应恢复初始值');
    inp = q('#otable .gav[data-k="at|S2|L"]');
    assert.ok(inp && inp.value === atBefore && !inp.classList.contains('mod'), '重置后 Actual-tilt-T 应恢复 OLS 拟合默认值');
    inp = q('#otable .gav[data-k="as|S2|L"]');
    assert.ok(inp && inp.value === asBefore && !inp.classList.contains('mod'), '重置后 Actual-tilt-S 应保持 OLS 拟合默认值');
    /* 图例 hover / click 高亮 */
    const gBtn = q('#lgr-ocm .lgd.gac[data-g="g"]');
    gBtn.dispatchEvent(new window.MouseEvent('mouseenter'));
    assert.ok(gBtn.classList.contains('hot'), 'hover .gac 应加 hot 高亮');
    gBtn.dispatchEvent(new window.MouseEvent('mouseleave'));
    assert.ok(!gBtn.classList.contains('hot'), 'mouseleave 应移除 hot');
    gBtn.click();
    await sleep(80);
    assert.strictEqual(S().hlG, 'g', '点击 .gac 应锁定 S.hlG=g');
    gBtn.click();
    await sleep(80);
    assert.strictEqual(S().hlG, null, '再次点击应取消 S.hlG');
    /* 叠加开关 #wga：默认关闭（GA 序列仍常驻，gaVis 门控不绘制/不参与 Y 轴与命中，图例 hover/点击仍可临时显示） */
    const wga = doc.getElementById('wga');
    const ocmBd = () => doc.getElementById('bd-ocm').textContent;
    assert.strictEqual(S().gaOn, false, 'Gain / Actual 叠加开关默认应为关闭（S.gaOn=false）');
    assert.ok(!wga.classList.contains('on') && wga.getAttribute('aria-checked') === 'false', '#wga 默认应为关闭样式');
    assert.strictEqual(gaSer().length, 4, '默认关闭时 GA 四条序列应仍常驻（可见性由 gaVis 控制）');
    assert.strictEqual(kernel.CH['ocm'].err, null, '默认关闭时 OCM 图重绘不应出错');
    assert.ok(/series|序列/i.test(ocmBd()), '默认关闭时 OCM 状态栏仍应显示序列数');
    const bdOff = ocmBd();
    gBtn.dispatchEvent(new window.MouseEvent('mouseenter'));
    assert.ok(gBtn.classList.contains('hot'), '#wga 关闭时 hover .gac 仍应高亮（临时显示对应 GA 折线）');
    gBtn.dispatchEvent(new window.MouseEvent('mouseleave'));
    assert.ok(!gBtn.classList.contains('hot'), '#wga 关闭时 mouseleave 应移除 hot 并恢复默认隐藏');
    gBtn.click();
    await sleep(80);
    assert.strictEqual(S().hlG, 'g', '#wga 关闭时点击 .gac 仍应锁定 S.hlG=g');
    assert.notStrictEqual(ocmBd(), bdOff, '#wga 关闭时锁定 GA 图例应临时显示该序列（状态栏计数变化）');
    assert.strictEqual(kernel.CH['ocm'].err, null, '#wga 关闭且锁定 GA 图例时 OCM 重绘不应出错');
    gBtn.click();
    await sleep(80);
    assert.strictEqual(S().hlG, null, '#wga 关闭时再次点击应取消 S.hlG');
    assert.strictEqual(ocmBd(), bdOff, '取消锁定后应回到 #wga 关闭的默认展示（状态栏计数恢复）');
    wga.click();
    await sleep(120);
    assert.strictEqual(S().gaOn, true, '#wga 应开启 S.gaOn');
    assert.ok(wga.classList.contains('on') && wga.getAttribute('aria-checked') === 'true', '#wga 开启后应切换为开启样式');
    assert.strictEqual(gaSer().length, 4, '开启后 GA 序列应保持 4 条');
    assert.notStrictEqual(ocmBd(), bdOff, '开启 #wga 后状态栏应计入 4 条 GA 序列');
    wga.click();
    await sleep(120);
    assert.strictEqual(S().gaOn, false, '#wga 应关闭 S.gaOn');
    assert.strictEqual(ocmBd(), bdOff, '关闭 #wga 后状态栏计数应恢复');
    /* 顺序调换按钮 #tord */
    tord.click();
    await sleep(160);
    assert.strictEqual(S().ord, 'PCL', '#tord 应切换 S.ord=PCL');
    assert.deepStrictEqual(kernel.CH['ocm'].M.regs.map((r) => r.ne + ':' + r.band), ['S1:OCH', 'S2:C', 'S2:L', 'S3:C', 'S3:L', 'S4:C', 'S4:L', 'S5:C', 'S5:L', 'S6:OCH'], '切换后 OCM 应 C 在前 L 在后');
    assert.deepStrictEqual(qa('#gty .pill').map((b) => b.dataset.t), ['PORT', 'C', 'L'], '切换后类型 pill 应为 PORT C L');
    assert.deepStrictEqual(qa('#otable th.gab').map((b) => b.dataset.b), ['C', 'L', 'C', 'L', 'C', 'L', 'C', 'L'], '切换后表格列序应 C → L');
    assert.ok(tord.textContent.indexOf('PORT C L') >= 0, '#tord 应显示 PORT C L');
    tord.click();
    await sleep(160);
    assert.strictEqual(S().ord, 'PLC', '再次点击应切回 PLC');
    assert.ok(tord.textContent.indexOf('PORT L C') >= 0, '#tord 应显示 PORT L C');
    ok('Gain/Actual 表格 32 项（T/S 行组）· OLS 分源计算 · 编辑/重置 · 四条 GA 折线 · 图例高亮 · 叠加开关 · 顺序切换');

    /* 13c. OCM 横坐标频率标签：每个 C/L-Band 起止频率贴边固定展示，中间频率按分辨率自适应且互不重叠 */
    const ocmM = kernel.CH['ocm'].M, oCats = ocmM.cats.length;
    const fTxt = (m) => (m.och ? m.f / 1e6 : m.f / 1000).toFixed(2);
    const measT = (t) => t.length * 5.4;
    const checkNoOverlap = (labs, tag) => {
      [0, 1].forEach((rw) => {
        const ls = labs.filter((l) => (l.row || 0) === rw).sort((a, b) => a.x - b.x);
        const bs = ls.map((l) => { const w = measT(l.t); const x1 = l.al === 'center' ? l.x - w / 2 : l.x; return [x1, x1 + w]; });
        for (let i2 = 1; i2 < bs.length; i2++) assert.ok(bs[i2][0] >= bs[i2 - 1][1] - 0.01, tag + ' 第 ' + rw + ' 行频率标签应互不重叠：' + ls[i2 - 1].t + ' / ' + ls[i2].t);
      });
    };
    const layOutW = (W, a, b) => {
      const L = 40, pw = W - L - 20, sp = (b == null ? oCats : b - a), sw = pw / sp, aa = a || 0;
      const Xf = (ix) => L + (ix + 0.5 - aa) / sp * pw;
      return { L, pw, sw, labs: kernel.ocmAxisLabels(ocmM.regs, ocmM.meta, Xf, sw, L, L + pw, measT) };
    };
    const innerCounts = {}, wOuts = {};
    for (const W of [1882, 1400, 1050]) {
      const o = layOutW(W);
      wOuts[W] = o;
      checkNoOverlap(o.labs, 'W=' + W);
      let inner = 0;
      ocmM.regs.forEach((r) => {
        if (r.band === 'OCH') return;
        const x1 = o.L + r.start * o.sw, x2 = o.L + (r.end + 1) * o.sw;
        const rs = o.labs.filter((l) => { const w = measT(l.t); const c = l.al === 'center' ? l.x : l.x + w / 2; return c >= x1 - 0.5 && c <= x2 + 0.5; }).sort((p, q) => p.x - q.x);
        const st = fTxt(ocmM.meta[r.start]), en = fTxt(ocmM.meta[r.end]);
        assert.ok(rs.length >= 2, 'W=' + W + ' ' + r.ne + '·' + r.band + ' 应至少展示起止两个频率');
        assert.strictEqual(rs[0].t, st, 'W=' + W + ' ' + r.ne + '·' + r.band + ' 起始频率应固定展示在最左');
        assert.ok(Math.abs(rs[0].x - (x1 + 2)) < 0.01, 'W=' + W + ' ' + r.ne + '·' + r.band + ' 起始频率应贴住段落左边界固定位置');
        assert.strictEqual(rs[rs.length - 1].t, en, 'W=' + W + ' ' + r.ne + '·' + r.band + ' 终点频率应固定展示在最右');
        assert.ok(Math.abs(rs[rs.length - 1].x + measT(en) - (x2 - 2)) < 0.01, 'W=' + W + ' ' + r.ne + '·' + r.band + ' 终点频率应贴住段落右边界固定位置');
        const inset = rs.slice(1, -1);
        inner += inset.length;
        for (let q = 1; q < inset.length; q++) assert.ok(parseFloat(inset[q].t) > parseFloat(inset[q - 1].t), 'W=' + W + ' 中间频率应按升序排列');
      });
      innerCounts[W] = inner;
    }
    for (const W of [1882, 1400, 1050]) {
      const o = wOuts[W];
      ocmM.regs.forEach((r) => {
        if (r.band !== 'OCH') return;
        const x1 = o.L + r.start * o.sw, x2 = o.L + (r.end + 1) * o.sw;
        const rs = o.labs.filter((l) => { const w = measT(l.t); const c = l.al === 'center' ? l.x : l.x + w / 2; return c >= x1 - 0.5 && c <= x2 + 0.5; }).sort((p, q) => p.x - q.x);
        assert.deepStrictEqual(rs.map((l) => l.t), ['186.15', '196.05'], 'W=' + W + ' ' + r.ne + ' OCH 应同时展示 L / C 双波段频率（默认 L→C）');
      });
    }
    assert.ok(innerCounts[1882] >= innerCounts[1400] && innerCounts[1400] >= innerCounts[1050], '分辨率越高中间频率展示数量不应减少（' + innerCounts[1882] + '/' + innerCounts[1400] + '/' + innerCounts[1050] + '）');
    assert.ok(innerCounts[1882] >= 1, '全宽视图应展示中间频率');
    const zoomV = layOutW(1882, 40, 110);
    checkNoOverlap(zoomV.labs, '局部缩放');
    assert.ok(zoomV.labs.length >= 1, '局部缩放视图应仍有频率标签');
    ok('OCM 横坐标频率：C/L-Band 起止频率贴边固定展示 · 中间按分辨率自适应（' + innerCounts[1882] + '/' + innerCounts[1400] + '/' + innerCounts[1050] + ' 个）· S1/S6 OCH L/C 双波段频率逐点展示·同行冲突错行·无重叠');

    /* 13d. 顶部 C / L Band 双 Channel 下拉：波段汇总、默认值、切换后端口/标签/数据全页联动并可切回 */
    const gchC = doc.getElementById('gchC'), gchL = doc.getElementById('gchL');
    assert.ok(gchC && gchL, '顶部操作栏应存在 C Band 下拉 #gchC 与 L Band 下拉 #gchL');
    const cOpts = qa('#gchC option'), lOpts = qa('#gchL option');
    assert.strictEqual(cOpts.length, 1, '#gchC 应汇总 1 个 C Band 频率，实际 ' + cOpts.length);
    assert.deepStrictEqual(cOpts.map((o) => o.value), ['196050000'], '#gchC 选项应为 C Band 信道 196050000');
    assert.strictEqual(cOpts[0].textContent, 'CH 196.05 THz · C', 'C 下拉应展示 196.05 THz C');
    assert.strictEqual(lOpts.length, 1, '#gchL 应汇总 1 个 L Band 频率，实际 ' + lOpts.length);
    assert.deepStrictEqual(lOpts.map((o) => o.value), ['186150000'], '#gchL 选项应为 L Band 信道 186150000');
    assert.strictEqual(lOpts[0].textContent, 'CH 186.15 THz · L', 'L 下拉应展示 186.15 THz L');
    assert.strictEqual(gchC.value, '196050000', '默认应选中 C Band 信道 196050000');
    assert.strictEqual(gchL.value, '186150000', '默认应选中 L Band 信道 186150000');
    assert.strictEqual(S().chC, 196050000, 'S.chC 默认应为 196050000');
    assert.strictEqual(S().chL, 186150000, 'S.chL 默认应为 186150000');
    assert.strictEqual(S().ch, 196050000, 'S.ch 默认应为当前活动信道 196050000');
    const ebch = doc.getElementById('ebch'), footEl = doc.getElementById('foot'), chmeta = doc.getElementById('chmeta');
    const dualTxt = 'C 196050000 · L 186150000';
    assert.ok(ebch && ebch.textContent === dualTxt, '#ebch 应显示 C/L 双信道 ' + dualTxt);
    assert.ok(footEl.textContent.indexOf(dualTxt) >= 0, '页脚应显示 C/L 双信道');
    assert.ok(doc.title.indexOf(dualTxt) >= 0, 'document.title 应包含 C/L 双信道');
    assert.ok(chmeta && chmeta.textContent === dualTxt, '#chmeta 应显示 C/L 双信道');
    const sdTxt = doc.getElementById('sDataD').textContent;
    assert.ok(/292/.test(sdTxt) && /×\s*2\s*(信道|channels)/i.test(sdTxt) && /60/.test(sdTxt), '数据说明应显示 292 行/信道 × 2 信道 + 60 行 OSNR 全量 λ：' + sdTxt);
    /* OCM S1/S6 OCH 与 LINK 一致常驻 C / L 双波段：meta 同时含 L / C 两点，各读本波段信道与本波段源表 */
    const s1OchReg = ocm.M.regs[0], s6OchReg = ocm.M.regs[ocm.M.regs.length - 1];
    const ochSlots = (r, m2) => { m2 = m2 || ocm.M; const a2 = []; for (let ix = r.start; ix <= r.end; ix++) { const mm2 = m2.meta[ix]; if (mm2 && mm2.och) a2.push(ix); } return a2; };
    const ochLabs = (r, m2) => { m2 = m2 || ocm.M; return ochSlots(r, m2).map((ix) => [m2.meta[ix].band, m2.meta[ix].f, m2.cats[ix]]); };
    assert.deepStrictEqual(ochLabs(s1OchReg), [['L', 186150000, '186.15'], ['C', 196050000, '196.05']], 'S1 OCH 应同时展示 L / C 双波段频率与横坐标（默认 L→C）');
    assert.deepStrictEqual(ochLabs(s6OchReg), [['L', 186150000, '186.15'], ['C', 196050000, '196.05']], 'S6 OCH 应同时展示 L / C 双波段频率与横坐标（默认 L→C）');
    const ochSer = (sh, ne, bd) => (ocm.M.ser || []).filter((s) => s.nm === sh + '·k5·' + ne + '·OCH·' + bd)[0];
    const ochValsExp = [
      ['T', 'S1', 'L', 5, 'OUT'], ['S', 'S1', 'L', 5.01, 'OUT'], ['T', 'S1', 'C', 5, 'OUT'], ['S', 'S1', 'C', 5, 'OUT'],
      ['T', 'S6', 'L', -4.49, 'IN'], ['S', 'S6', 'L', -3.17, 'IN'], ['T', 'S6', 'C', 0.31, 'IN'], ['S', 'S6', 'C', -0.67, 'IN']
    ];
    ochValsExp.forEach(([sh, ne, bd, exp, dir]) => {
      const oser = ochSer(sh, ne, bd);
      assert.ok(oser, 'OCM 应存在 S1/S6 OCH 双波段系列 ' + sh + '·k5·' + ne + '·OCH·' + bd);
      assert.strictEqual(oser.ty, bd, oser.nm + ' ty 应为 ' + bd + '（供 C / L 图例高亮）');
      assert.strictEqual(oser.ols, null, oser.nm + ' 不应绘制 OLS 拟合线');
      const rgB = ne === 'S1' ? s1OchReg : s6OchReg;
      const sl = ochSlots(rgB).filter((ix) => ocm.M.meta[ix].band === bd);
      assert.strictEqual(sl.length, 1, ne + ' OCH ' + bd + ' 应仅占一个槽位');
      const nz = oser.vals.map((v, ix) => (v != null ? ix : -1)).filter((ix) => ix >= 0);
      assert.deepStrictEqual(nz, [sl[0]], oser.nm + ' 应仅在该波段槽位上有值');
      assert.ok(Math.abs(oser.vals[sl[0]] - exp) < 0.02, oser.nm + ' 值应约为 ' + exp + '，实际 ' + oser.vals[sl[0]]);
      const ochNm = ne === 'S1' ? (bd === 'L' ? 'OCH-1-2-L1' : 'OCH-1-3-L1') : (bd === 'L' ? 'OCH-1-1-L1' : 'OCH-1-3-L1');
      assert.strictEqual(oser.meta[sl[0]].nm, ochNm, oser.nm + ' 元信息名称应为该波段源表真实 OCH 名 ' + ochNm);
      assert.strictEqual(oser.meta[sl[0]].mt, dir === 'OUT' ? 'OUTPUT-POWER' : 'INPUT-POWER', oser.nm + ' 元信息 metric 应为真实 ' + (dir === 'OUT' ? 'OUTPUT-POWER' : 'INPUT-POWER'));
    });
    assert.strictEqual(ocm.M.ser.filter((s) => s.nm.indexOf('·OCH·') >= 0).length, 8, 'OCM 应有 2 源 × 4（S1/S6 × L/C）共 8 条 OCH 系列');
    const near = (v, w, tag) => assert.ok(v != null && Math.abs(v - w) < 0.02, tag + ' 应约为 ' + w + '，实际 ' + v);
    const linkM0 = kernel.CH['link'].M;
    assert.strictEqual(linkM0.ch, 196050000, 'LINK M.ch 应跟随当前活动信道（默认 196050000）');
    assert.strictEqual(linkM0.t2.length, 14, 'LINK 应有 14 个位置（S1 OCH … S6 OCH）');
    assert.strictEqual(linkM0.tr, 3, '双波段横坐标最多 3 行标签（OCH / 电层 / 放大器）');
    assert.deepStrictEqual(linkM0.t2[0], ['OCH-1-2-L1 (L-186.15)', 'OCH-1-3-L1 (C-196.05)'], 'LINK 首列 S1 OCH 应展示 L / C 各自真实 OCH 名 + 对应信道频率（L=OCH-1-2-L1 (L-186.15) → C=OCH-1-3-L1 (C-196.05)）');
    assert.deepStrictEqual(linkM0.t2[13], ['OCH-1-1-L1 (L-186.15)', 'OCH-1-3-L1 (C-196.05)'], 'LINK 末列 S6 OCH 应展示 L / C 各自真实 OCH 名 + 对应信道频率（L=OCH-1-1-L1 (L-186.15) → C=OCH-1-3-L1 (C-196.05)）');
    assert.deepStrictEqual(linkM0.t2[1], ['PORT-1-1-1SIG (L)', 'PORT-1-1-2SIG (C)'], 'S1 输入横坐标应同时展示 L / C 电层端口（顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[2], ['PORT-1-1-1A (L)', 'PORT-1-1-2A (C)'], 'S1 输出横坐标应同时展示 L / C 电层端口（顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[3], ['PORT-1-50-M33D33 (L)', 'PORT-1-50-M1D1 (C)'], 'S2 输入横坐标应同时展示 L / C 电层端口（顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[12], ['PORT-1-50-M33D33 (L)', 'PORT-1-50-M1D1 (C)'], 'S5 输出横坐标应同时展示 L / C 电层端口（顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[4], ['AMPLIFIER-1-1-BAL', 'AMPLIFIER-1-1-BAC'], '放大器位置横坐标应保留 L / C 放大器标签（顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[5], ['PORT-1-1-LINE', 'AMPLIFIER-1-1-BAL', 'AMPLIFIER-1-1-BAC'], '光层 Port 位置横坐标应含光端口 + L / C 放大器（顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[6], ['PORT-1-1-LINE_WEST', 'AMPLIFIER-1-1-ILAL_WEST', 'AMPLIFIER-1-1-ILAC_WEST'], 'S3 输入横坐标应展示真实 _WEST 光端口与 L / C 放大器（顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[7], ['PORT-1-1-LINE_EAST', 'AMPLIFIER-1-1-ILAL_WEST', 'AMPLIFIER-1-1-ILAC_WEST'], 'S3 输出横坐标应展示真实 _EAST 光端口与 L / C 放大器（顺序 L→C）');
    const linkSerNames = ['T·k5·Port·C', 'T·k5·Port·L', 'T·k5·L-Band', 'T·k5·C-Band', 'S·k5·Port·C', 'S·k5·Port·L', 'S·k5·L-Band', 'S·k5·C-Band'];
    assert.deepStrictEqual(linkM0.ser.map((s) => s.nm), linkSerNames, 'LINK 应同时含 Target/Sim × Port·C/Port·L/L-Band/C-Band 共 8 条序列');
    assert.ok(linkM0.ser.every((s) => s.brk === undefined && s.gap === true), '双波段序列应无 brk 断线标记且 gap=true（Port 系列跨空值连线，C/L 全程连通）');
    assert.deepStrictEqual(linkM0.ser.map((s) => s.ty), ['PORT', 'PORT', 'L', 'C', 'PORT', 'PORT', 'L', 'C'], '8 条序列的 ty 应依次为 PORT/PORT/L/C');
    assert.ok(linkM0.ser.every((s) => s.vals.length === 14), '所有序列应覆盖 14 个横坐标位置');
    /* Port 双波段：仅 S2.OUT–S5.IN 6 个位置有值，其余为空（Port 系列索引 0/1/4/5） */
    [0, 1, 4, 5].forEach((ix) => {
      const pv = linkM0.ser[ix].vals;
      assert.deepStrictEqual(pv.slice(0, 5), [null, null, null, null, null], linkM0.ser[ix].nm + ' 前 5 位应为空');
      assert.ok(pv.slice(5, 11).every((v) => v != null), linkM0.ser[ix].nm + ' S2.OUT–S5.IN 6 位均应有值');
      assert.deepStrictEqual(pv.slice(11), [null, null, null], linkM0.ser[ix].nm + ' 后 3 位应为空');
    });
    /* C-Band / L-Band 全链 14 点均有值 */
    [2, 3, 6, 7].forEach((ix) => assert.ok(linkM0.ser[ix].vals.every((v) => v != null), linkM0.ser[ix].nm + ' 应覆盖 14 个非空点'));
    const nearArr = (got, exp, tag) => got.forEach((v, i) => near(v, exp[i], tag + '[' + i + ']'));
    nearArr(linkM0.ser[0].vals.slice(5, 11), [24.52, 5.02, 24.54, 5.31, 24.56, 5.32], 'Target Port·C');
    nearArr(linkM0.ser[1].vals.slice(5, 11), [24.62, 5.06, 24.59, 5.38, 24.54, 5.36], 'Target Port·L');
    nearArr(linkM0.ser[4].vals.slice(5, 11), [24.53, 5.23, 24.53, 5.23, 24.53, 5.23], 'Sim Port·C');
    nearArr(linkM0.ser[5].vals.slice(5, 11), [24.47, 5.17, 24.47, 5.17, 24.48, 5.18], 'Sim Port·L');
    nearArr(linkM0.ser[2].vals, [5, 4.63, -0.4, -2.56, 1.1, 21.1, 3.14, 21.11, 3.49, 21.16, 3.37, 21.24, -1.5, -4.49], 'Target L-Band');
    nearArr(linkM0.ser[6].vals, [5.01, 4.71, -0.29, -2.1, 1.05, 21.05, 3.33, 20.99, 3.28, 20.95, 3.29, 20.95, -0.97, -3.17], 'Sim L-Band');
    nearArr(linkM0.ser[3].vals, [5, 4.47, -0.74, -2.8, 2.02, 22.03, 0.62, 22.09, 0.89, 22.14, 1.19, 22.18, 2.2, 0.31], 'Target C-Band');
    nearArr(linkM0.ser[7].vals, [5, 4.71, -0.29, -2.3, 1.95, 21.95, 0.62, 21.95, 0.64, 21.95, 0.59, 21.95, 1.6, -0.67], 'Sim C-Band');
    assert.strictEqual(linkM0.ser[2].c, theme.ramp('tg', 8), 'LINK 默认曲线应用 Target 源色（按 KEY 明度，默认层级源色最高）');
    assert.strictEqual(linkM0.ser[3].c, linkM0.ser[2].c, '默认 L-Band / C-Band 同用源色；仅悬浮/点击图例时才置顶切为暖金黄 / 亮天青蓝主色');
    assert.strictEqual(linkM0.ser[0].c, linkM0.ser[1].c, '默认 Port·C / Port·L 同用源色（悬浮/点击图例时按子波段区分）');
    assert.notStrictEqual(theme.tc('L'), theme.tc('C'), 'L-Band 与 C-Band 图例主色应可区分');
    assert.notStrictEqual(theme.tc('PORT'), theme.tc('L'), 'Port 与 L-Band 图例主色应可区分');
    /* Δ 矩阵：标题双信道 · 表头双端口 · OCH 双 solo · 电层 C/L 分行 · 光层 Port 双值 P 槽位 */
    const dcap0 = doc.querySelector('#dtable .dcap').textContent;
    assert.ok(dcap0.indexOf('C CH 196.05 / L CH 186.15') >= 0, 'Δ 矩阵标题应同时显示 C CH 196.05 / L CH 186.15：' + dcap0);
    const dTh = qa('#dtable thead th').slice(1);
    assert.strictEqual(dTh.length, 14, 'Δ 矩阵表头应有 14 个位置列');
    const thH2 = (i) => [...dTh[i].querySelectorAll('.h2')].map((x) => x.textContent);
    assert.deepStrictEqual(thH2(0), ['OCH-1-2-L1 (L-186.15)', 'OCH-1-3-L1 (C-196.05)'], 'S1 OCH 表头应展示 L / C 真实 OCH 名 + 对应信道频率（L=OCH-1-2-L1 (L-186.15) → C=OCH-1-3-L1 (C-196.05)，顺序 L→C，与单元格行序一致）');
    assert.deepStrictEqual(thH2(13), ['OCH-1-1-L1 (L-186.15)', 'OCH-1-3-L1 (C-196.05)'], 'S6 OCH 表头应展示 L / C 真实 OCH 名 + 对应信道频率（L=OCH-1-1-L1 (L-186.15) → C=OCH-1-3-L1 (C-196.05)，顺序 L→C）');
    assert.deepStrictEqual(thH2(1), ['1-1-1SIG (L)', '1-1-2SIG (C)'], 'S1 输入表头应同时展示 L / C 电层端口（顺序 L→C）');
    assert.deepStrictEqual(thH2(3), ['1-50-M33D33 (L)', '1-50-M1D1 (C)'], 'S2 输入表头应同时展示 L / C 电层端口（顺序 L→C）');
    assert.deepStrictEqual(thH2(12), ['1-50-M33D33 (L)', '1-50-M1D1 (C)'], 'S5 输出表头应同时展示 L / C 电层端口（顺序 L→C）');
    const dTr = qa('#dtable tbody tr');
    assert.strictEqual(dTr.length, 9, 'Δ 矩阵应有 9 行 KEY（−3→+5）');
    const k5Td = [...dTr[8].querySelectorAll('td:not(.rh)')];
    assert.strictEqual(k5Td.length, 14, 'k=+5 行应有 14 个位置单元格');
    const clTxt = (td) => [...td.querySelectorAll('.cl')].map((x) => (x.classList.contains('ph') ? '' : x.textContent.trim()));
    assert.deepStrictEqual(clTxt(k5Td[0]), ['', 'L +0.01', 'C 0.00'], 'S1.OCH 应同时展示 L +0.01 / C 0.00（均带波段字母，slots: PORT→L→C）');
    assert.deepStrictEqual(clTxt(k5Td[1]), ['', 'L +0.08', 'C +0.24'], 'S1 输入电层应分别展示 L +0.08 / C +0.24');
    assert.deepStrictEqual(clTxt(k5Td[2]), ['', 'L +0.11', 'C +0.45'], 'S1 输出电层应分别展示 L +0.11 / C +0.45');
    assert.deepStrictEqual(clTxt(k5Td[3]), ['', 'L +0.46', 'C +0.50'], 'S2 输入电层应分别展示 L +0.46 / C +0.50');
    assert.deepStrictEqual(clTxt(k5Td[4]), ['', 'L −0.05', 'C −0.07'], 'S2 输入放大段应分别展示 L −0.05 / C −0.07');
    assert.deepStrictEqual(clTxt(k5Td[5]), ['P L −0.15/C +0.01', 'L −0.05', 'C −0.08'], 'S2 输出应同时展示光层 Port 双值 P L −0.15/C +0.01（L 先 C 后）与 L/C 放大器行');
    const pp0 = k5Td[5].querySelector('.cl.pp');
    assert.ok(pp0 && pp0.querySelector('b').textContent === 'P', 'Port 槽位应含 <b>P</b> 字母列');
    assert.deepStrictEqual([...pp0.querySelectorAll('.ppb b')].map((b) => b.textContent), ['L', 'C'], 'Port 双值子项应分别带 L / C 波段字母（默认顺序 L→C）');
    assert.strictEqual(pp0.title, 'L: −0.15 · C: +0.01', 'Port 双值 title 应说明 L / C（顺序随展示顺序）：' + (pp0 && pp0.title));
    assert.deepStrictEqual(clTxt(k5Td[6]), ['P L +0.11/C +0.21', 'L +0.19', 'C 0.00'], 'S3 输入应同时展示 Port 双值（带 L/C 字母）与 L/C 放大器行');
    assert.deepStrictEqual(clTxt(k5Td[7]), ['P L −0.12/C −0.01', 'L −0.12', 'C −0.14'], 'S3 输出应同时展示 Port 双值（带 L/C 字母）与 L/C 放大器行');
    assert.deepStrictEqual(clTxt(k5Td[8]), ['P L −0.21/C −0.08', 'L −0.21', 'C −0.25'], 'S4 输入应同时展示 Port 双值（带 L/C 字母）与 L/C 放大器行');
    assert.deepStrictEqual(clTxt(k5Td[9]), ['P L −0.06/C −0.03', 'L −0.21', 'C −0.19'], 'S4 输出应同时展示 Port 双值（带 L/C 字母）与 L/C 放大器行');
    assert.deepStrictEqual(clTxt(k5Td[10]), ['P L −0.18/C −0.09', 'L −0.08', 'C −0.60'], 'S5 输入应同时展示 Port 双值（带 L/C 字母）与 L/C 放大器行');
    assert.deepStrictEqual(clTxt(k5Td[11]), ['', 'L −0.29', 'C −0.23'], 'S5 输出放大段应分别展示 L −0.29 / C −0.23');
    assert.deepStrictEqual(clTxt(k5Td[12]), ['', 'L +0.53', 'C −0.60'], 'S5 输出电层应分别展示 L +0.53 / C −0.60');
    assert.deepStrictEqual(clTxt(k5Td[13]), ['', 'L +1.32', 'C −0.98'], 'S6.OCH 应同时展示 L +1.32 / C −0.98（均带波段字母）');
    const link0Vals = JSON.parse(JSON.stringify(linkM0.ser.map((s) => s.vals)));
    const link0T2 = JSON.parse(JSON.stringify(linkM0.t2));
    const dlt0 = doc.getElementById('dtable').innerHTML;
    const dtSnap = () => qa('#dtbl .ev').map((i) => i.value);
    const dtV0 = dtSnap();
    assert.ok(dtV0.some((v) => v !== ''), '明细表应有数据值');
    const ocmSnapSer = (filt) => JSON.parse(JSON.stringify((kernel.CH['ocm'].M.ser || []).filter(filt).map((s) => [s.nm, s.vals])));
    const ocmOchSnap = () => ocmSnapSer((s) => s.nm.indexOf('·OCH·') >= 0);
    const ocmSpcSnap = () => ocmSnapSer((s) => s.kind !== 'ga' && s.nm.indexOf('·OCH·') < 0);
    const ocmOch0 = ocmOchSnap(), ocmSpc0 = ocmSpcSnap();
    assert.ok(ocmSpc0.length > 0, 'OCM 频谱段应有系列');
    /* 切换 L Band 下拉（当前 L 仅 1 个频率，仍派发 change 触发切到 L Band 信道） */
    gchL.value = '186150000';
    gchL.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(300);
    assert.strictEqual(S().ch, 186150000, '切换 L 下拉后活动信道 S.ch 应为 186150000');
    assert.strictEqual(S().chL, 186150000, 'S.chL 应为 186150000');
    assert.strictEqual(S().chC, 196050000, '切换 L 下拉不应改变 S.chC');
    assert.strictEqual(gchL.value, '186150000', '#gchL 应保持选中 186150000');
    assert.ok(ebch.textContent === dualTxt, 'L 模式下 #ebch 仍显示 C/L 双信道');
    assert.strictEqual(chmeta.textContent, dualTxt, 'L 模式下 #chmeta 仍显示 C/L 双信道');
    const linkM1 = kernel.CH['link'].M;
    assert.strictEqual(linkM1.ch, 186150000, 'L 模式 LINK M.ch 应为 186150000');
    /* LINK 图与 Δ 矩阵常驻 C / L 双波段：切换下拉不改变曲线数据、双轴标签与 Δ 数值 */
    assert.deepStrictEqual(linkM1.t2, link0T2, '切换 L 下拉后 LINK 双波段横坐标应保持不变');
    assert.deepStrictEqual(linkM1.ser.map((s) => s.nm), linkSerNames, '切换 L 下拉后 LINK 仍为 8 条双波段序列');
    assert.deepStrictEqual(linkM1.ser.map((s) => s.vals), link0Vals, '切换 L 下拉后 LINK 8 条曲线数据应保持不变');
    assert.strictEqual(doc.getElementById('dtable').innerHTML, dlt0, '切换 L 下拉后 Δ 矩阵（双波段）应保持不变');
    assert.ok(doc.querySelector('#dtable .dcap').textContent.indexOf('C CH 196.05 / L CH 186.15') >= 0, 'L 模式 Δ 矩阵标题仍同时显示双信道');
    /* OCM S1/S6 OCH 与 LINK 一样常驻 C / L 双波段（不随活动信道切换）；OCM 频谱段与当前信道一致随下拉切换 */
    const ocmM1 = kernel.CH['ocm'].M;
    assert.deepStrictEqual(ochLabs(ocmM1.regs[0], ocmM1), [['L', 186150000, '186.15'], ['C', 196050000, '196.05']], 'L 模式 S1 OCH 仍应同时展示 L / C 双波段');
    assert.deepStrictEqual(ochLabs(ocmM1.regs[ocmM1.regs.length - 1], ocmM1), [['L', 186150000, '186.15'], ['C', 196050000, '196.05']], 'L 模式 S6 OCH 仍应同时展示 L / C 双波段');
    assert.deepStrictEqual(ocmOchSnap(), ocmOch0, '切换 L 下拉后 OCM S1/S6 OCH 双波段系列数据应保持不变（各读本波段源表）');
    assert.notDeepStrictEqual(ocmSpcSnap(), ocmSpc0, '切换 L 下拉后 OCM 频谱段数据应随当前信道切换');
    assert.strictEqual(kernel.CH['link'].err, null, '切换 L 模式后 LINK 重绘不应出错');
    assert.strictEqual(kernel.CH['ocm'].err, null, '切换 L 模式后 OCM 重绘不应出错');
    assert.strictEqual(qa('#otable .gav').length, 32, '切换 L 模式后 GA 表格应保持 32 项');
    const atAfter = q('#otable .gav[data-k="at|S2|L"]').value;
    assert.ok(atAfter !== '' && isFinite(parseFloat(atAfter)), '切换 L 模式后 Actual-tilt 应按新信道重新拟合');
    const dtV1 = dtSnap();
    assert.notDeepStrictEqual(dtV1, dtV0, '切换 L 模式后明细表数据值应随信道变化');
    /* 切回 C Band 下拉：页面恢复初始 C 模式 */
    gchC.value = '196050000';
    gchC.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(300);
    assert.strictEqual(S().ch, 196050000, '切回后活动信道 S.ch 应恢复 196050000');
    assert.ok(ebch.textContent === dualTxt, '切回后 #ebch 应保持 C/L 双信道');
    const linkM2 = kernel.CH['link'].M;
    assert.strictEqual(linkM2.ch, 196050000, '切回后 LINK M.ch 应恢复 196050000');
    assert.deepStrictEqual(linkM2.t2, link0T2, '切回后 LINK 双波段横坐标应与初始一致');
    assert.deepStrictEqual(linkM2.ser.map((s) => s.vals), link0Vals, '切回后 LINK 曲线数据应与初始一致');
    assert.strictEqual(doc.getElementById('dtable').innerHTML, dlt0, '切回后 Δ 矩阵应与初始一致');
    assert.ok(doc.querySelector('#dtable .dcap').textContent.indexOf('C CH 196.05 / L CH 186.15') >= 0, '切回后 Δ 矩阵标题应保持双信道');
    assert.deepStrictEqual(dtSnap(), dtV0, '切回后明细表数据应与初始一致');
    assert.deepStrictEqual(ocmOchSnap(), ocmOch0, '切回 C 下拉后 OCM S1/S6 OCH 双波段系列数据仍应保持不变');
    assert.deepStrictEqual(ocmSpcSnap(), ocmSpc0, '切回 C 下拉后 OCM 频谱段数据应与初始一致');
    ok('双波段 OCM OCH（S1/S6 × C/L 常驻，S1 L=OCH-1-2-L1 / C=OCH-1-3-L1 · S6 L=OCH-1-1-L1 / C=OCH-1-3-L1，频谱/明细/GA 随信道切换）+ LINK + Δ 矩阵：横坐标双标签（真实 OCH 名 + 光层 Port / 放大器真实名如 S3 _WEST/_EAST + L 1SIG/1A/M33D33 · C 2SIG/2A/M1D1，默认 L→C）· 8 条曲线（Port·C/L + L/C-Band）· Δ 矩阵 OCH 带 L/C 字母 / 电层 L/C 分行 / Port 双值 P 带 L/C 字母 · 下拉仅联动 OCM 频谱/明细/GA');

    /* 13e. OSNR 四线（Target / Sim C-Band 196.05 / L-Band 186.15）：折线首尾统一标记 · 不随 KEY 功率变化 · 仅随 C / L Band 下拉 */
    const osnrCh = kernel.CH['osnr'];
    assert.ok(osnrCh && osnrCh.M && osnrCh.M.ser, 'OSNR 图应已构建');
    const osnrM = osnrCh.M;
    assert.strictEqual(osnrM.kind, 'osnr', 'OSNR 图 kind 应为 osnr');
    assert.deepStrictEqual(osnrM.cats, ['-3', '-2', '-1', '0', '1', '2', '3', '4', '5'], 'OSNR 横轴应为 KEY −3→+5');
    assert.strictEqual(osnrM.ser.length, 4, '默认两源开启时 OSNR 应为 4 条折线，实际 ' + osnrM.ser.length);
    assert.deepStrictEqual(osnrM.ser.map((s) => s.nm), ['Target C-Band 196.05', 'Sim C-Band 196.05', 'Target L-Band 186.15', 'Sim L-Band 186.15'], 'OSNR 四线名称应为统一格式 Target|Sim C-Band|L-Band <频率>（Target C-Band 196.05 / Sim C-Band 196.05 / Target L-Band 186.15 / Sim L-Band 186.15）');
    assert.ok(osnrM.ser.every((s) => s.ep === s.nm), 'OSNR 四线应启用折线首尾标记（ep=系列名）');
    assert.deepStrictEqual(osnrM.ser.map((s) => s.ty), ['C', 'C', 'L', 'L'], 'OSNR 四线应带波段类型 ty=C/C/L/L（供 C-Band / L-Band 图例高亮）');
    assert.ok(osnrM.ser.every((s) => s.lk === 1 && s.ki === 4), 'OSNR 四线应启用图例主色高亮（lk=1, ki=4）');
    assert.deepStrictEqual(osnrM.ser.map((s) => s.dash), [null, [8, 4], null, [8, 4]], 'OSNR 四线 Target 实线 / Sim 虚线');
    const rd3 = (a) => a.map((v) => (v == null ? null : Math.round(v * 1000) / 1000));
    const osnrExp = [
      [23.6, 24.5, 25.5, 26.4, 27.2, 28, 28.8, 29.5, 30.1],
      [23.3, 24.2, 25.08, 25.92, 26.71, 27.45, 28.11, 28.67, 29.06],
      [25.7, 26.4, 27.1, 27.8, 28.4, 29, 29.4, 29.8, 30.1],
      [25.6, 26.47, 27.31, 28.12, 28.88, 29.59, 30.21, 30.75, 31.15]
    ];
    osnrM.ser.forEach((s, i2) => assert.deepStrictEqual(rd3(s.vals), osnrExp[i2], s.nm + ' OSNR 数值异常：' + JSON.stringify(rd3(s.vals))));
    assert.strictEqual(osnrM.ser[0].c, theme.fc('tg'), 'Target C 默认应使用 Target 源色');
    assert.strictEqual(osnrM.ser[1].c, theme.fc('sm'), 'Sim C 默认应使用 Sim 源色');
    assert.strictEqual(osnrM.ser[2].c, theme.fc('tg'), 'Target L 默认也应使用 Target 源色（不再用 L-Band 主色，仅悬浮/点击图例时切换）');
    assert.strictEqual(osnrM.ser[3].c, theme.fc('sm'), 'Sim L 默认也应使用 Sim 源色');
    assert.ok(osnrM.ser[2].z > osnrM.ser[3].z && osnrM.ser[3].z > osnrM.ser[0].z && osnrM.ser[0].z > osnrM.ser[1].z, '默认层级：按顶部波段顺序 L 在 C 上，同波段 Target 在 Sim 上');
    assert.strictEqual(theme.TCOL.light.C, '#c89600', 'C-Band 图例主色（light）应为暖金黄色');
    assert.strictEqual(theme.TCOL.dark.C, '#ffd94a', 'C-Band 图例主色（dark）应为暖金黄色');
    assert.notStrictEqual(theme.tc('C'), theme.fc('sm'), 'C-Band 图例主色应与 Sim 源色相近但可区分');
    assert.notStrictEqual(theme.tc('C'), theme.fc('tg'), 'C-Band 图例主色应与默认 Target 源色区分（悬浮/点击时切色）');
    assert.notStrictEqual(theme.tc('L'), theme.fc('tg'), 'L-Band 图例主色应与默认 Target 源色区分（悬浮/点击时切色）');
    assert.notStrictEqual(theme.tc('L'), theme.tc('C'), 'L-Band 与 C-Band 图例主色应可区分');
    assert.strictEqual(osnrCh.err, null, 'OSNR 重绘不应出错');
    assert.deepStrictEqual(qa('#lgr-osnr .lgd[data-h]').map((b) => b.dataset.h), ['C', 'L'], 'OSNR 图例行应额外提供 C-Band / L-Band 图例 chips（无 Port）');
    assert.strictEqual(qa('#lgr-osnr .srci').length, 2, 'OSNR 图例行应保留 Target / Sim 源标识');
    /* C-Band / L-Band 图例交互：hover 加 hot 并可临时高亮，click 锁定 S.hlT 并置顶，再次点击取消 */
    const oChip = q('#lgr-osnr .lgd[data-h="C"]');
    oChip.dispatchEvent(new window.MouseEvent('mouseenter'));
    await sleep(80);
    assert.ok(oChip.classList.contains('hot'), 'hover C-Band 图例应加 hot 高亮');
    assert.strictEqual(osnrCh.err, null, 'hover C-Band 图例重绘不应出错');
    oChip.dispatchEvent(new window.MouseEvent('mouseleave'));
    await sleep(80);
    assert.ok(!oChip.classList.contains('hot'), 'mouseleave 应移除 hot');
    oChip.click();
    await sleep(120);
    assert.strictEqual(S().hlT, 'C', '点击 C-Band 图例应锁定 S.hlT=C');
    assert.ok(oChip.classList.contains('on'), '锁定后 C-Band 图例应带 on 样式');
    assert.strictEqual(osnrCh.err, null, '锁定 C-Band 图例高亮后 OSNR 重绘不应出错');
    oChip.click();
    await sleep(120);
    assert.strictEqual(S().hlT, null, '再次点击应取消 S.hlT');
    assert.ok(!oChip.classList.contains('on'), '取消后 C-Band 图例应移除 on 样式');
    /* 绘制验证：强制重绘后 4 条线的首尾标记文本均已写入画布 */
    ftLog.length = 0;
    doc.getElementById('bre').click();
    await sleep(350);
    const osnrTxt = ftLog.join('\n');
    ['Target C-Band 196.05', 'Sim C-Band 196.05', 'Target L-Band 186.15', 'Sim L-Band 186.15'].forEach((nm2) => assert.ok(osnrTxt.indexOf(nm2) >= 0, 'OSNR 绘制应在折线首尾标记统一特殊标记名 ' + nm2));
    const osnrSnap = () => JSON.parse(JSON.stringify(kernel.CH['osnr'].M.ser.map((s) => s.vals)));
    const osnrV0 = osnrSnap();
    /* KEY 切换不改变 OSNR 四线（不跟随 −3→+5 固定功率变化） */
    doc.getElementById('knext').click();
    await sleep(160);
    assert.strictEqual(S().keys.join(','), '2', 'knext 后 S.keys 应为 [2]');
    assert.deepStrictEqual(osnrSnap(), osnrV0, 'KEY 切换不应改变 OSNR 四线数值');
    assert.strictEqual(kernel.CH['osnr'].M.ser.length, 4, 'KEY 切换后 OSNR 仍应保持四条线');
    q('#gkey .pill[data-y="5"]').click();
    await sleep(160);
    assert.deepStrictEqual(osnrSnap(), osnrV0, '切回 KEY +5 后 OSNR 四线数值应保持一致');
    ok('OSNR 四线 Target C-Band 196.05 / Sim C-Band 196.05 / Target L-Band 186.15 / Sim L-Band 186.15：统一首尾标记 · 数值正确 · 不随 −3→+5 KEY 变化');

    /* 13f. 新增 OSNR 全信道频率图（osnrf）：X=OSNR C / L 两表全部 10 个信道频率升序（L→C） · Y=S6 OSNR（DB.osnr，与 11c 同源） · 跟随 KEY(−3→+5)（OSNR 表仅 KEY +5 有值） · 不随 C / L Band 下拉 */
    const osfCh = kernel.CH['osnrf'];
    assert.ok(osfCh && osfCh.M, '应存在 OSNR 下方的新图 #ch-osnrf');
    assert.strictEqual(osfCh.M.kind, 'osnrAll', '全信道频率图 kind 应为 osnrAll');
    assert.strictEqual(doc.getElementById('card-osnr').nextElementSibling.id, 'card-osnrf', '全信道频率图应紧跟在 OSNR 图下方');
    assert.strictEqual(doc.getElementById('card-osnrf').nextElementSibling.id, 'card-osnrm', '全量 Channel λ × 网元图应紧跟在全信道频率图下方');
    assert.deepStrictEqual(qa('#grid-osnr .card').map((c) => c.id), ['card-osnr', 'card-osnrf', 'card-osnrm'], '#grid-osnr 应仅含 osnr / osnrf / osnrm 三张卡片');
    const osfChs = ['186.15', '187.35', '188.40', '189.60', '190.80', '191.40', '192.60', '193.65', '194.85', '196.05'];
    assert.deepStrictEqual(osfCh.M.cats, osfChs, '全信道图横轴应为 OSNR C / L 两表全部 10 个信道频率升序（L 5 + C 5）');
    assert.deepStrictEqual(osfCh.M.t2.map((a) => a[0]), ['L-Band', 'L-Band', 'L-Band', 'L-Band', 'L-Band', 'C-Band', 'C-Band', 'C-Band', 'C-Band', 'C-Band'], '全信道图第二行波段标记应为前 5 个 L-Band / 后 5 个 C-Band');
    assert.strictEqual(osfCh.M.ser.length, 4, '默认选中 KEY +5 时全信道图应有 4 条序列（T/S × L/C 波段线，无跨波段连线）');
    assert.deepStrictEqual(osfCh.M.ser.map((s) => s.nm), ['T·k5·L-Band', 'T·k5·C-Band', 'S·k5·L-Band', 'S·k5·C-Band'], '全信道图序列名应为 T/S × L-Band / C-Band（不再生成跨波段连线）');
    assert.deepStrictEqual(osfCh.M.ser.map((s) => s.ty), ['L', 'C', 'L', 'C'], '全信道图波段序列应带 ty=L/C（供 C-Band / L-Band 图例高亮）');
    assert.ok(osfCh.M.ser.every((s) => s.lk === 1), '全信道图序列应启用图例主色高亮（lk=1）');
    assert.ok(osfCh.M.ser.every((s) => !s.bline && s.ty && s.sym === 1 && Array.isArray(s.meta) && s.meta.length === 10), '全信道图 4 条序列应均为带数据点的波段线（无 bline 跨波段连线）');
    assert.strictEqual(osfCh.M.ser[0].c, theme.ramp('tg', 8), 'Target 默认应使用 Target 源色（按 KEY 明度）');
    assert.strictEqual(osfCh.M.ser[1].c, osfCh.M.ser[0].c, 'Target L/C 默认同用源色，仅悬浮/点击图例时切为 C/L 图例主色');
    assert.strictEqual(osfCh.M.ser[2].c, theme.ramp('sm', 8), 'Sim 默认应使用 Sim 源色（按 KEY 明度）');
    assert.strictEqual(osfCh.M.ser[3].c, osfCh.M.ser[2].c, 'Sim L/C 默认同用源色，仅悬浮/点击图例时切为 C/L 图例主色');
    assert.ok(osfCh.M.ser[0].z > osfCh.M.ser[2].z && osfCh.M.ser[2].z > osfCh.M.ser[1].z && osfCh.M.ser[1].z > osfCh.M.ser[3].z, '默认层级：波段 L 在 C 上、Target 在 Sim 上');
    assert.deepStrictEqual(rd3(osfCh.M.ser[0].vals), [30.2, 30.6, 30.7, 30.6, 30.6, null, null, null, null, null], 'Target L-Band 全信道 OSNR（S6）应为 L 5 信道 [30.2, 30.6, 30.7, 30.6, 30.6]，C 波段位置为空');
    assert.deepStrictEqual(rd3(osfCh.M.ser[1].vals), [null, null, null, null, null, null, 31.1, 30.6, 30.1, 30.1], 'Target C-Band 全信道 OSNR（S6）应为 C 5 信道 [null(191.40 缺失), 31.1, 30.6, 30.1, 30.1]');
    assert.deepStrictEqual(rd3(osfCh.M.ser[2].vals), [31.15, 31.117, 30.906, 30.715, 30.761, null, null, null, null, null], 'Sim L-Band 全信道 OSNR（S6）应为 L 5 信道 [31.15, 31.117, 30.906, 30.715, 30.761]');
    assert.deepStrictEqual(rd3(osfCh.M.ser[3].vals), [null, null, null, null, null, 29.12, 29.382, 28.987, 28.556, 29.06], 'Sim C-Band 全信道 OSNR（S6）应为 C 5 信道 [29.12, 29.382, 28.987, 28.556, 29.06]');
    assert.ok(osfCh.M.ser[0].meta.slice(0, 5).every((m) => m && m.mo === 'OCH' && m.nm === 'OCH-1-1-L1' && m.mt === 'OSNR') && osfCh.M.ser[0].meta.slice(5).every((m) => m === null), 'Target L-Band 序列提示 meta 应为 L 5 信道 OCH-1-1-L1 · OSNR，非 L 位置为空');
    assert.ok(osfCh.M.ser[1].meta.slice(0, 5).every((m) => m === null) && osfCh.M.ser[1].meta.slice(5).every((m) => m && m.mo === 'OCH' && m.nm === 'OCH-1-3-L1' && m.mt === 'OSNR'), 'Target C-Band 序列提示 meta 应为 C 5 信道 OCH-1-3-L1 · OSNR，非 C 位置为空');
    assert.deepStrictEqual(osfCh.M.ser[2].meta, osfCh.M.ser[0].meta, 'Sim L-Band 序列提示 meta 应与 Target L-Band 一致（同为 L 5 信道 OCH-1-1-L1 · OSNR）');
    assert.deepStrictEqual(osfCh.M.ser[3].meta, osfCh.M.ser[1].meta, 'Sim C-Band 序列提示 meta 应与 Target C-Band 一致（同为 C 5 信道 OCH-1-3-L1 · OSNR）');
    assert.strictEqual(osfCh.err, null, '全信道图重绘不应出错');
    assert.deepStrictEqual(qa('#lgr-osnrf .lgd[data-h]').map((b) => b.dataset.h), ['C', 'L'], '全信道图图例行应额外提供 C-Band / L-Band 图例 chips（无 Port）');
    assert.strictEqual(qa('#lgr-osnrf .srci').length, 2, '全信道图图例行应保留 Target / Sim 图例 chips');
    /* 折线显示开关：全信道图图例新增折线 chip（.lgd.lnc），默认关闭（仅圆点 S.linesA=false） */
    assert.strictEqual(S().linesA, false, '全信道图折线开关默认应关闭（S.linesA=false，仅显示圆点）');
    const osfLnc = q('#lgr-osnrf .lgd.lnc');
    assert.ok(osfLnc && osfLnc.dataset.la === '1', '全信道图图例行应新增折线显示开关 chip（data-la=1）');
    assert.ok(!osfLnc.classList.contains('on') && osfLnc.getAttribute('aria-pressed') === 'false', '默认折线开关不应带 on 样式且 aria-pressed=false');
    assert.strictEqual(qa('#lgr-osnr .lgd.lnc').length, 0, '仅全信道图提供折线显示开关（四线 OSNR 图无此 chip）');
    /* 跟随 KEY：OSNR 源表仅 KEY +5 有值 → All KEYs 后仍只建 KEY +5 的 4 条序列（其余 KEY 无值不建空线） */
    doc.getElementById('ka').click();
    await sleep(200);
    assert.strictEqual(S().keys.length, 9, 'All KEYs 后 S.keys 应包含 9 个 KEY');
    assert.strictEqual(kernel.CH['osnrf'].M.ser.length, 4, 'All KEYs 后全信道图仍应只有 4 条序列（OSNR 表仅 KEY +5 有值，空 KEY 不建空线）');
    assert.ok(kernel.CH['osnrf'].M.ser.every((s) => s.nm.indexOf('·k5·') >= 0), 'All KEYs 后全信道图全部序列应来自 KEY +5');
    assert.strictEqual(kernel.CH['osnrf'].M.ser[0].nm, 'T·k5·L-Band', '全信道图首条序列应为 T·k5·L-Band（默认波段序 L → C）');
    assert.strictEqual(kernel.CH['osnrf'].err, null, 'All KEYs 后全信道图重绘不应出错');
    q('#gkey .pill[data-y="5"]').click();
    await sleep(200);
    assert.strictEqual(kernel.CH['osnrf'].M.ser.length, 4, '切回单 KEY +5 后全信道图应恢复 4 条序列');
    /* 不跟随 C / L Band 下拉：切换下拉后全信道图横轴与数值保持不变 */
    const osfV0 = JSON.parse(JSON.stringify([kernel.CH['osnrf'].M.cats, kernel.CH['osnrf'].M.ser.map((s) => s.vals)]));
    const osnrV1 = osnrSnap();
    gchL.value = '186150000';
    gchL.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(300);
    assert.strictEqual(S().ch, 186150000, '下拉不变性测试：S.ch 应切到 186150000');
    assert.deepStrictEqual([kernel.CH['osnrf'].M.cats, kernel.CH['osnrf'].M.ser.map((s) => s.vals)], osfV0, '切换 C / L Band 下拉不应改变全信道图横轴与数值');
    assert.deepStrictEqual(osnrSnap(), osnrV1, 'C / L 下拉切换后 OSNR 四线（C 读 chC、L 读 chL）数值应保持不变');
    gchC.value = '196050000';
    gchC.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(300);
    assert.strictEqual(S().ch, 196050000, '切回 C 下拉后 S.ch 应恢复 196050000');
    assert.deepStrictEqual([kernel.CH['osnrf'].M.cats, kernel.CH['osnrf'].M.ser.map((s) => s.vals)], osfV0, '切回 C 下拉后全信道图应保持不变');
    ok('OSNR 全信道频率图：X=OSNR 表 10 信道频率（186.15→196.05，L 5 + C 5）· Y=S6 OSNR（与 11c 同源）· 默认 T/S × L/C 4 条波段线（已删除跨波段连线）· 191.40 Target 断线 · KEY All 仍 4 线 · C-Band/L-Band 图例 · 图例折线开关（默认仅圆点 S.linesA=false）· 不随 C / L 下拉切换');

    /* 13f2. 新增 OSNR 全量 Channel λ × 网元图（osnrm）：X=S1→S6 网元 · Y=OSNR dB · 跟随 KEY(−3→+5) · 每个 Channel λ 一条折线（缺失断开）· Target 仅 S6 有值（实线菱形）与 Sim 区分 · 不随 C / L Band 下拉 */
    const osmCh = kernel.CH['osnrm'];
    assert.ok(osmCh && osmCh.M, '应存在 OSNR 下方第三张图 #ch-osnrm');
    assert.strictEqual(osmCh.M.kind, 'osnrLam', '全量 Channel λ × 网元图 kind 应为 osnrLam');
    assert.deepStrictEqual(osmCh.M.cats, ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'], '全量 Channel λ 图横轴应为网元 S1–S6');
    assert.strictEqual(osmCh.M.two, true, '全量 Channel λ 图应使用双行横轴（第二行为各网元真实端口名）');
    assert.strictEqual(osmCh.M.tr, 2, '全量 Channel λ 图双行横轴行数应为 2（S1/S5/S6 两行端口名）');
    assert.deepStrictEqual(osmCh.M.t2, [
      ['OCH-1-2-L1 (L)', 'OCH-1-3-L1 (C)'],
      ['PORT-1-1-LINE (L/C)'],
      ['PORT-1-1-LINE_EAST (L/C)'],
      ['PORT-1-1-LINE_EAST (L/C)'],
      ['PORT-1-50-M33D33 (L)', 'PORT-1-50-M1D1 (C)'],
      ['OCH-1-1-L1 (L)', 'OCH-1-3-L1 (C)']
    ], '全量 Channel λ 图横坐标第二行应为各网元 C / L OSNR 源表真实端口名（同名合并 (L/C) · 不同名分列 L→C）');
    assert.strictEqual(osmCh.M.yn, 'dB', '全量 Channel λ 图纵轴单位应为 dB');
    assert.deepStrictEqual(osmCh.M.regs.map((r) => [r.ne, r.start, r.end, r.label]), [['S1', 0, 0, 'S1'], ['S2', 1, 1, 'S2'], ['S3', 2, 2, 'S3'], ['S4', 3, 3, 'S4'], ['S5', 4, 4, 'S5'], ['S6', 5, 5, 'S6']], '全量 Channel λ 图应为 S1–S6 六个网元列（单点 regs）');
    const osmM0 = osmCh.M;
    const osmChs0 = ['186.15', '187.35', '188.40', '189.60', '190.80', '191.40', '192.60', '193.65', '194.85', '196.05'];
    assert.strictEqual(osmM0.ser.length, 20, '默认 KEY +5 时全量 Channel λ 图应有 20 条折线（Target 10 + Sim 10）');
    assert.deepStrictEqual(osmM0.ser.map((s) => s.nm), osmChs0.map((c) => 'T·k5·' + c).concat(osmChs0.map((c) => 'S·k5·' + c)), '全量 Channel λ 图序列名应为 T/S × k5 × 10 信道（频率升序 186.15→196.05）');
    const osmMetaExp = {
      L: [['OCH-1-2-L1 (L)', 'OSNR'], ['PORT-1-1-LINE (L)', 'OSNR'], ['PORT-1-1-LINE_EAST (L)', 'OSNR'], ['PORT-1-1-LINE_EAST (L)', 'OSNR'], ['PORT-1-50-M33D33 (L)', 'OSNR'], ['OCH-1-1-L1 (L)', 'OSNR']],
      C: [['OCH-1-3-L1 (C)', 'OSNR'], ['PORT-1-1-LINE (C)', 'OSNR'], ['PORT-1-1-LINE_EAST (C)', 'OSNR'], ['PORT-1-1-LINE_EAST (C)', 'OSNR'], ['PORT-1-50-M1D1 (C)', 'OSNR'], ['OCH-1-3-L1 (C)', 'OSNR']]
    };
    assert.ok(osmM0.ser.every((s, i3) => {
      const em = osmMetaExp[i3 % 10 < 5 ? 'L' : 'C'];
      return s.lk === 1 && s.ki === 8 && s.ty === (i3 % 10 < 5 ? 'L' : 'C') && s.sym === 1 && !s.gap && Array.isArray(s.meta) && s.meta.length === 6 &&
        s.meta.every((m, mi) => m && m.nm === em[mi][0] && m.mt === em[mi][1]);
    }), '全量 Channel λ 图序列应启用图例高亮（lk=1）、KEY +5（ki=8）、前 5 个 L 信道 ty=L / 后 5 个 C 信道 ty=C、画点（sym=1）、不设 gap（缺失断线）并以 6 网元真实端口名 + OSNR 作为提示子行 meta');
    const osmT = osmM0.ser.slice(0, 10), osmS = osmM0.ser.slice(10);
    assert.ok(osmT.every((s) => s.kind === 'target' && s.dash === null && s.mul === 1.7 && s.mk === 'dia'), 'Target 系列应为实线 + 实心菱形（mul=1.7, mk=dia）');
    assert.ok(osmS.every((s) => s.kind === 'sim' && Array.isArray(s.dash) && s.dash[0] === 8 && s.dash[1] === 4 && s.mul === 1 && s.mk === undefined), 'Sim 系列应为虚线 + 空心圆（mul=1, 无 mk）');
    assert.ok(osmT.every((s) => s.vals.length === 6 && s.vals.slice(0, 5).every((v) => v === null)), 'Target 按固定规则仅在 S6 取值（S1–S5 恒为空）');
    assert.deepStrictEqual(osmT.map((s) => s.vals[5]), [30.2, 30.6, 30.7, 30.6, 30.6, null, 31.1, 30.6, 30.1, 30.1], 'OSNR target 表 S6 处应按信道升序取值为 [30.2, 30.6, 30.7, 30.6, 30.6, null, 31.1, 30.6, 30.1, 30.1]（191.40 缺失）');
    const osmSExp = [
      [36, 34.018, 32.754, 31.848, 31.15, 31.15],
      [36, 34.63, 33.054, 31.914, 31.117, 31.117],
      [36, 34.67, 32.948, 31.716, 30.906, 30.906],
      [36, 34.67, 32.867, 31.606, 30.715, 30.715],
      [36, 34.63, 32.879, 31.64, 30.761, 30.761],
      [36, 34.75, 31.994, 30.21, 29.12, 29.12],
      [36, 34.8, 32.094, 30.443, 29.382, 29.382],
      [36, 34.79, 31.936, 30.148, 28.987, 28.987],
      [36, 34.81, 31.744, 29.83, 28.556, 28.556],
      [36, 34.92, 32.066, 30.361, 29.06, 29.06]
    ];
    osmS.forEach((s, i2) => assert.deepStrictEqual(rd3(s.vals), osmSExp[i2], 'Sim 各信道 S1–S6 数值应与 OSNR λ 表一致：' + s.nm + ' → ' + JSON.stringify(rd3(s.vals))));
    const osmColOk = (arr, tag) => {
      assert.ok(arr.every((c) => /^#[0-9a-f]{6}$/.test(c)), tag + ' 颜色应为 #rrggbb：' + arr.join(','));
      assert.strictEqual(new Set(arr).size, arr.length, tag + ' 各 Channel λ 颜色应两两不同：' + arr.join(','));
    };
    osmColOk(osmT.map((s) => s.c), 'Target');
    osmColOk(osmS.map((s) => s.c), 'Sim');
    const osmTSet = new Set(osmT.map((s) => s.c));
    assert.ok(osmS.every((s) => !osmTSet.has(s.c)), 'Target 与 Sim 的 10 信道色阶不应重叠（区别显示）');
    assert.ok(osmT.every((s, i3) => s.z > osmS[i3].z), 'Target 层级应高于 Sim（同信道 z 更大）');
    assert.ok(osmT[0].z > osmT[5].z && osmS[0].z > osmS[5].z, '默认展示顺序 L → C：L 信道层级应高于 C 信道（z 更大）');
    assert.strictEqual(osmCh.err, null, '全量 Channel λ 图重绘不应出错');
    assert.deepStrictEqual(qa('#lgr-osnrm .lgd[data-h]').map((b) => b.dataset.h), ['C', 'L'], '全量 Channel λ 图图例行应提供 C-Band / L-Band 图例 chips（无 Port）');
    assert.strictEqual(qa('#lgr-osnrm .srci').length, 2, '全量 Channel λ 图图例行应保留 Target / Sim 图例 chips');
    assert.strictEqual(qa('#lgr-osnrm .multc').length, 0, '全量 Channel λ 图不应出现 Multi 按钮');
    /* 跟随 KEY：All KEYs 后 Target 9 KEY × 10 信道 = 90 条 + Sim 仅 KEY +5 有值 10 条 = 100 条 */
    doc.getElementById('ka').click();
    await sleep(200);
    assert.strictEqual(S().keys.length, 9, 'All KEYs 后 S.keys 应包含 9 个 KEY');
    assert.strictEqual(kernel.CH['osnrm'].M.ser.length, 100, 'All KEYs 后全量 Channel λ 图应有 100 条折线（Target 9 KEY × 10 信道 + Sim 仅 KEY +5 的 10 信道）');
    assert.strictEqual(kernel.CH['osnrm'].M.ser[0].nm, 'T·k-3·186.15', 'All KEYs 后应按 KEY 升序从 −3 开始（信道频率升序）');
    assert.strictEqual(kernel.CH['osnrm'].err, null, 'All KEYs 后全量 Channel λ 图重绘不应出错');
    q('#gkey .pill[data-y="5"]').click();
    await sleep(200);
    assert.strictEqual(kernel.CH['osnrm'].M.ser.length, 20, '切回单 KEY +5 后全量 Channel λ 图应恢复 20 条折线');
    /* 不跟随 C / L Band 下拉：切换下拉后横轴与数值保持不变 */
    const osmV0 = JSON.parse(JSON.stringify([kernel.CH['osnrm'].M.cats, kernel.CH['osnrm'].M.ser.map((s) => s.vals)]));
    gchL.value = '186150000';
    gchL.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(300);
    assert.strictEqual(S().ch, 186150000, '下拉不变性测试：S.ch 应切到 186150000');
    assert.deepStrictEqual([kernel.CH['osnrm'].M.cats, kernel.CH['osnrm'].M.ser.map((s) => s.vals)], osmV0, '切换 L Band 下拉不应改变全量 Channel λ 图横轴与数值');
    gchC.value = '196050000';
    gchC.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(300);
    assert.strictEqual(S().ch, 196050000, '切回 C 下拉后 S.ch 应恢复 196050000');
    assert.deepStrictEqual([kernel.CH['osnrm'].M.cats, kernel.CH['osnrm'].M.ser.map((s) => s.vals)], osmV0, '切回 C 下拉后全量 Channel λ 图应保持不变');
    assert.strictEqual(kernel.CH['osnrm'].err, null, 'C / L 下拉切换后全量 Channel λ 图重绘不应出错');
    ok('OSNR 全量 Channel λ × 网元图：X=S1→S6 单点列 · 默认 20 线（Target 10 + Sim 10，L 5 + C 5）· Sim 虚线空心 [36,34.018,…,31.15] · Target 实线菱形仅 S6（191.40 缺失）· 各信道同源色阶两两不同 · KEY All→100 线 · C-Band/L-Band 图例 · 不随 C / L 下拉');

    /* 13f2b. 全量 Channel λ × 网元图：同网元 5 信道默认纵向错开 + 图例切换纵向/横向排列 + 自适应 Y / 空段折叠 + 顶部 11c 分区精度组（折叠展开与独立步长） */
    const osmCh2 = kernel.CH['osnrm'], osmG2 = osmCh2.geom, osmS2 = osmCh2.M.ser;
    assert.ok(osmG2 && osmG2.adaptive, '全量 Channel λ 图应启用自适应 Y（geom.adaptive=true）');
    assert.ok(osmG2.bands.length > 1 && osmG2.closed > 0, '10 信道 OSNR 数据应折叠出多个空段：bands=' + osmG2.bands.length + ' closed=' + osmG2.closed);
    assert.strictEqual(S().lamOrient, 'v', 'OSNR λ 网元内部默认应为纵向排列（S.lamOrient=v）');
    assert.deepStrictEqual(osmS2.map((s) => s.cq), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9], '每个系列应带信道序号 cq（0–9）');
    assert.deepStrictEqual(osmS2.slice(0, 10).map((s) => parseFloat(s.nm.split('·').pop())), [186.15, 187.35, 188.4, 189.6, 190.8, 191.4, 192.6, 193.65, 194.85, 196.05], '系列应按信道频率从小到大排列（L 5 + C 5）');
    const osmYoT = osmS2.slice(0, 10).map((s) => s.yo), osmYoS = osmS2.slice(10).map((s) => s.yo);
    assert.deepStrictEqual(osmYoT, [45, 35, 25, 15, 5, -5, -15, -25, -35, -45], '默认纵向排列 10 信道应按频率升序自下而上（小值 +yo 在下、大值 -yo 在上）±45px 按 10px 步长均匀错开');
    assert.deepStrictEqual(osmYoS, osmYoT, 'Target 与 Sim 同信道应使用相同纵向偏移（同一信道点对齐）');
    assert.ok(osmS2.every((s) => !s.xo), '默认纵向排列不应设置横向偏移 xo');
    const osmIx1 = osmCh2.M.cats.indexOf('S1');
    assert.ok(osmIx1 >= 0, '应存在 S1 网元列');
    const osmSimS1 = osmS2.filter((s) => s.kind === 'sim');
    const osmXs = osmSimS1.map((s) => osmG2.X(osmIx1, s));
    osmXs.forEach((xv) => assert.strictEqual(xv, osmG2.X(osmIx1), '纵向排列各信道应位于网元列中心（X 一致）'));
    const osmYs = osmSimS1.map((s) => osmG2.Y(s.vals[osmIx1], s));
    const osmY0 = osmG2.Y(osmSimS1[0].vals[osmIx1]);
    osmSimS1.forEach((s) => assert.strictEqual(osmG2.Y(s.vals[osmIx1]), osmY0, '样例 S1 各信道 OSNR 值相同（均为 36），不带系列参数的中心坐标应重合'));
    assert.strictEqual(osmY0, osmG2.Y(osmSimS1[0].vals[osmIx1], { yo: 0 }), '无第二参数 Y(v) 应为未偏移的网元中心行（yo=0），兼容既有调用');
    /* 顶部 / 底部留白：绘图区 [pyT, pyT+ph] 内顶部与底部为 OSNR λ 单独预留空白（SY 映射压缩 sc.Y），数据点不再钳制到边缘 */
    const osmPlotTop = osmG2.pyT, osmPlotBot = osmG2.pyT + osmG2.ph;
    assert.ok(osmYs.every((yv) => yv >= osmPlotTop + 24 && yv <= osmPlotBot - 24), '纵向错开数据点应位于绘图区上下边界内并保留 ≥24px 安全留白：' + osmYs.map((v) => v.toFixed(1)).join(','));
    osmSimS1.forEach((s, i2) => {
      const want = osmY0 + s.yo;
      assert.ok(Math.abs(osmYs[i2] - want) < 1e-6, '纵向排列各信道 Y 应为网元中心行 + yo（留白映射后不再钳制到边缘）：' + s.nm + ' 实际 ' + osmYs[i2].toFixed(2) + ' 期望 ' + want.toFixed(2));
    });
    let osmMinPy = Infinity, osmMaxPy = -Infinity;
    osmS2.forEach((s) => {
      for (let i3 = 0; i3 < s.vals.length; i3++) {
        const vv = s.vals[i3]; if (vv == null) continue;
        const yv = osmG2.Y(vv, s);
        if (yv < osmMinPy) osmMinPy = yv;
        if (yv > osmMaxPy) osmMaxPy = yv;
      }
    });
    assert.ok(osmMinPy >= osmPlotTop + 16 && osmMaxPy <= osmPlotBot - 16, '全部数据点（含 Target S6）应完整落在绘图区内并保留顶部 / 底部安全边距（≥16px）：' + osmMinPy.toFixed(1) + '..' + osmMaxPy.toFixed(1) + '（绘图区 ' + osmPlotTop + '..' + osmPlotBot.toFixed(1) + '）');
    const osmBandTop = Math.min.apply(null, osmG2.bands.map((b) => Math.min(b.y0, b.y1)));
    const osmBandBot = Math.max.apply(null, osmG2.bands.map((b) => Math.max(b.y0, b.y1)));
    assert.ok(osmBandTop - osmPlotTop >= 40, '顶部应预留空白（最高折叠段 / 刻度不贴顶且低于区域标题带），实际 ' + (osmBandTop - osmPlotTop).toFixed(1) + 'px');
    assert.ok(osmPlotBot - osmBandBot >= 20, '底部应预留空白（最低折叠段不贴底），实际 ' + (osmPlotBot - osmBandBot).toFixed(1) + 'px');
    for (let i2 = 1; i2 < osmYs.length; i2++) assert.ok(osmYs[i2 - 1] - osmYs[i2] >= 8, '同网元相邻信道数据点纵向间距应 ≥ 8px（10px 步长），实际 ' + (osmYs[i2 - 1] - osmYs[i2]).toFixed(2));
    for (let i2 = 1; i2 < osmYs.length; i2++) assert.ok(osmYs[i2] < osmYs[i2 - 1], '纵向排列应自下而上由小到大（频率升序 → 屏幕 y 递减），实际 ' + osmYs.map((v) => v.toFixed(1)).join(' > '));
    assert.ok(osmYs[0] > osmYs[5] && osmYs[9] < osmYs[4], '纵向错开点应分布在网元行中心上下两侧（最小信道在下、最大信道在上）');
    /* 纵向动态间距：自适应 Y 下 5.0 / 4.71 / −0.29 三档的像素间距应明显拉开 */
    const osmIy2 = osmCh2.M.cats.indexOf('S2'), osmIy3 = osmCh2.M.cats.indexOf('S3');
    const dY12 = Math.abs(osmG2.Y(osmSimS1[0].vals[osmIx1]) - osmG2.Y(osmSimS1[0].vals[osmIy2]));
    const dY23 = Math.abs(osmG2.Y(osmSimS1[0].vals[osmIy2]) - osmG2.Y(osmSimS1[0].vals[osmIy3]));
    assert.ok(dY12 > 20 && dY23 > 20, '自适应 Y 应拉开 S1/S2/S3 像素间距：S1↔S2 ' + dY12.toFixed(1) + 'px · S2↔S3 ' + dY23.toFixed(1) + 'px');
    /* 顶部 11c 分区精度组：由 osnrm 几何回填，折叠 / 展开作用于 11c 图 */
    const osmChips = qa('#bchipsN .bchip');
    assert.strictEqual(osmChips.length, osmG2.bands.length, '顶部 11c 组芯片数应等于 11c 图分段数，实际 ' + osmChips.length);
    const osmFold = q('#bchipsN .fold');
    assert.ok(osmFold, '顶部 11c 组应存在折叠 / 展开按钮');
    const osmFk = osmFold.dataset.k;
    const osmB0 = osmG2.bands.filter((b) => b.key === osmFk)[0];
    assert.ok(osmB0, '折叠按钮 data-k 应对应 11c 图某一段：' + osmFk);
    const osmOv0 = !!S().yOv[osmFk];
    osmFold.click();
    await sleep(160);
    assert.strictEqual(!!S().yOv[osmFk], !osmOv0, '点击 11c 折叠按钮应翻转 S.yOv');
    const osmB1 = kernel.CH['osnrm'].geom.bands.filter((b) => b.key === osmFk)[0];
    assert.ok(osmB1 && osmB1.open === !osmB0.open, '11c 图对应段 open 状态应随折叠翻转');
    const osmFold2 = q('#bchipsN .fold[data-k="' + osmFk + '"]');
    assert.ok(osmFold2, '折叠后 11c 组应重新渲染同段按钮');
    osmFold2.click();
    await sleep(160);
    assert.strictEqual(!!S().yOv[osmFk], osmOv0, '再次点击 11c 组按钮应恢复原折叠状态');
    if (!osmOv0) delete S().yOv[osmFk];
    /* 11c 步长：写入 LAM: 前缀、复位 auto 删除，且不影响无前缀的 LINK 分区步长 */
    const osmBst = q('#bchipsN .bchip:not(.closed) .bst');
    assert.ok(osmBst, '顶部 11c 组应存在展开段的步长下拉');
    const osmBk = osmBst.dataset.k;
    osmBst.value = '0.5';
    osmBst.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(180);
    assert.ok(S().bandStep['LAM:' + osmBk] && S().bandStep['LAM:' + osmBk].s === 0.5, '11c 步长应写入带 LAM: 前缀的 bandStep');
    assert.ok(!S().bandStep[osmBk], '11c 步长不应写入无前缀键（避免影响 LINK）');
    assert.strictEqual(kernel.CH['osnrm'].err, null, '设置 11c 步长后图表重绘不应出错');
    assert.strictEqual(kernel.CH['link'].err, null, '设置 11c 步长后 LINK 图重绘不应出错');
    const osmBst2 = q('#bchipsN .bst[data-k="' + osmBk + '"]');
    assert.ok(osmBst2, '设置步长后 11c 组应重新渲染同段步长下拉');
    osmBst2.value = 'auto';
    osmBst2.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(160);
    assert.ok(!S().bandStep['LAM:' + osmBk], '复位 auto 应删除 LAM: 前缀步长');
    const scaleM = await server.ssrLoadModule('/src/charts/scale.js');
    const isoVals = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    S().bandStep['LAM:smoke'] = { s: 0.02, a: 4, b: 6 };
    const scIso = scaleM.makeScale(isoVals, 0, 10, 300, true, true, '');
    const segIso = scIso.segs.filter((q) => q.open && q.a <= 5 && q.b >= 5)[0];
    assert.ok(segIso, '前缀隔离测试应找到包含 5 dB 的自适应段');
    assert.notStrictEqual(scIso.stepFor(segIso), 0.02, 'LINK（无前缀）分区步长不应匹配 LAM: 前缀键');
    const scLamIso = scaleM.makeScale(isoVals, 0, 10, 300, true, true, 'LAM:');
    const segLamIso = scLamIso.segs.filter((q) => q.open && q.a <= 5 && q.b >= 5)[0];
    assert.strictEqual(scLamIso.stepFor(segLamIso), 0.02, 'LAM: 前缀应匹配自身分区步长键');
    delete S().bandStep['LAM:smoke'];
    /* 图例排列切换：11c 图例行提供 纵向 / 横向 两个排列按钮，默认纵向；点击横向切为横向错开并可切回纵向 */
    const osmLmc = qa('#lgr-osnrm .lgd.lamc');
    assert.strictEqual(osmLmc.length, 2, '11c 图例行应提供纵向 / 横向两个排列切换按钮，实际 ' + osmLmc.length);
    assert.deepStrictEqual(osmLmc.map((b) => b.dataset.lo), ['v', 'h'], '排列按钮 data-lo 顺序应为 v / h');
    assert.ok(osmLmc[0].classList.contains('on') && !osmLmc[1].classList.contains('on'), '默认应选中纵向排列按钮');
    osmLmc[1].click();
    await sleep(320);
    assert.strictEqual(S().lamOrient, 'h', '点击横向排列按钮应切换 S.lamOrient=h');
    const osmLmcH = q('#lgr-osnrm .lgd.lamc[data-lo="h"]'), osmLmcV = q('#lgr-osnrm .lgd.lamc[data-lo="v"]');
    assert.ok(osmLmcH && osmLmcH.classList.contains('on') && osmLmcV && !osmLmcV.classList.contains('on'), '横向排列按钮应高亮且纵向取消高亮');
    assert.strictEqual(kernel.CH['osnrm'].err, null, '切换横向排列后 11c 图重绘不应出错');
    const osmG3 = kernel.CH['osnrm'].geom, osmS3 = kernel.CH['osnrm'].M.ser;
    const osmXoT2 = osmS3.slice(0, 10).map((s) => s.xo);
    assert.deepStrictEqual(osmXoT2, [-0.36, -0.28, -0.2, -0.12, -0.04, 0.04, 0.12, 0.2, 0.28, 0.36], '横向排列 10 信道应按 ±0.36 类宽（0.08 步长，类宽上限 0.72）均匀横向错开');
    assert.ok(osmS3.every((s) => !s.yo), '横向排列不应设置纵向偏移 yo');
    const osmXH = osmS3.slice(10).map((s) => osmG3.X(osmIx1, s));
    for (let i2 = 1; i2 < osmXH.length; i2++) assert.ok(osmXH[i2] - osmXH[i2 - 1] > 1, '横向排列同网元相邻信道数据点横向间距应 > 1px，实际 ' + (osmXH[i2] - osmXH[i2 - 1]).toFixed(2));
    assert.ok(osmXH[0] < osmXH[5] && osmXH[5] < osmXH[9], '横向排列应自左向右由小到大（频率升序 → x 递增）');
    assert.strictEqual(osmG3.X(osmIx1), osmG3.X(osmIx1, { xo: 0 }), '无第二参数 X(ix) 应保持列中心（xo=0），兼容既有调用');
    assert.ok(Math.abs((osmXH[4] + osmXH[5]) / 2 - osmG3.X(osmIx1)) < 1e-6, '横向排列应对称分布于网元列中心两侧（偶数信道中心位于中间两信道之间）');
    assert.strictEqual(osmG3.Y(osmS3[10].vals[osmIx1], osmS3[10]), osmG3.Y(osmS3[10].vals[osmIx1]), '横向排列 Y(v) 应与带系列第二参数一致（无纵向偏移）');
    q('#lgr-osnrm .lgd.lamc[data-lo="v"]').click();
    await sleep(320);
    assert.strictEqual(S().lamOrient, 'v', '再点击纵向排列按钮应切回默认纵向');
    assert.ok(q('#lgr-osnrm .lgd.lamc[data-lo="v"]').classList.contains('on'), '切回后纵向排列按钮应重新高亮');
    assert.strictEqual(kernel.CH['osnrm'].err, null, '13f2b 收尾 11c 图重绘不应出错');
    /* 标题改名：顶部 OSNR λ 分区精度组标签 / 卡片徽章 / 卡片标题均为 OSNR λ 相关名 */
    const osmTag2 = q('#bchipsN').parentNode.querySelector('.tag2');
    assert.ok(osmTag2 && osmTag2.textContent === 'OSNR λ', '顶部 OSNR λ 分区精度组标签应为 OSNR λ，实际 ' + (osmTag2 ? osmTag2.textContent : 'null'));
    assert.strictEqual(q('#card-osnrm .cn').textContent, 'OSNR λ', 'OSNR λ 卡片徽章应为 OSNR λ');
    assert.ok(q('#ctb-osnrm').textContent.indexOf('OSNR λ') === 0, 'OSNR λ 卡片标题应以 OSNR λ 开头：' + q('#ctb-osnrm').textContent);
    ok('OSNR λ 标题（顶部组标签 / 卡片徽章 / 卡片标题）：默认纵向自下而上由小到大（10 信道 ±45px）+ 图例切换横向自左向右由小到大（±0.36 类宽）· 自适应 Y 折叠出空段并拉开 S1/S2/S3 间距 · 顶部 OSNR λ 组分段折叠/展开与 LAM: 前缀步长（独立于 LINK）');

    /* 13f2c. OSNR λ 图端点频率标记：每条线起始 / 终点位置以同款特殊 chip 标注信道频率（186.15·S / 196.05·T），取代 C-Band / L-Band 端标签
     * 纵向：起点列在 S1 点列左侧、终点 Sim 内列 + Target 外列贴 S6 点列右侧，列内按点 y 升序以 10px 步长堆叠（不重叠）
     * 横向：起点 / 终点各自合并为 1 列放端点簇外侧，列内按信道频率升序（同频 Target 先 Sim 后）；All KEYs 100 线重叠时去重仍 29 枚 */
    const osmTc = kernel.CH['osnrm'];
    const osmFreqList = ['186.15', '187.35', '188.40', '189.60', '190.80', '191.40', '192.60', '193.65', '194.85', '196.05'];
    const osmGtv = osmTc.geom, osmTgv = osmGtv.tags;
    assert.ok(Array.isArray(osmTgv), 'OSNR λ 图 geom.tags 应输出端点频率标签数组');
    assert.strictEqual(osmTgv.length, 29, '纵向默认：起点 Sim 10 + 终点 Sim 10 + 终点 Target 9（191.40 缺失）= 29 个端点频率标签，实际 ' + osmTgv.length);
    assert.ok(osmTgv.every((t) => /^\d{3}\.\d{2}·[ST]$/.test(t.txt)), '端点标记文本应为 频率·S / 频率·T：' + osmTgv.map((t) => t.txt).join(','));
    assert.ok(osmTgv.every((t) => (t.idx === 0 ? t.side === -1 && t.kind === 'sim' : (t.idx === 5 && t.side === 1))), '纵向端点标签应仅出现在 S1 起点左侧与 S6 终点右侧（Target 仅 S6 有值，单点线只在终点标 1 枚）');
    const osmTvStart = osmTgv.filter((t) => t.idx === 0 && t.side === -1);
    assert.strictEqual(osmTvStart.length, 10, '起点 S1 应有 10 个 Sim 频率标签（起点列）');
    assert.ok(osmTvStart.every((t) => Math.abs(t.x - osmTvStart[0].x) < 1e-6), '纵向起点 10 个频率标签应同一 x 成列对齐');
    assert.deepStrictEqual(osmTvStart.slice().sort((a, b) => a.y - b.y).map((t) => t.txt), osmFreqList.slice().reverse().map((f) => f + '·S'), '纵向起点列应按点 y 升序排列（高频在上，与图自下而上由小到大一致）');
    const osmTvEndS = osmTgv.filter((t) => t.idx === 5 && t.side === 1 && t.kind === 'sim');
    const osmTvEndT = osmTgv.filter((t) => t.idx === 5 && t.side === 1 && t.kind === 'target');
    assert.strictEqual(osmTvEndS.length, 10, '终点 S6 应有 10 个 Sim 频率标签');
    assert.strictEqual(osmTvEndT.length, 9, '终点 S6 应有 9 个 Target 频率标签（191.40 缺失）');
    assert.deepStrictEqual(osmTvEndT.map((t) => t.txt).sort(), osmFreqList.filter((f) => f !== '191.40').map((f) => f + '·T').sort(), '终点 Target 频率标签应为 186.15·T…196.05·T（不含 191.40·T）');
    const osmTvEndOrd = osmTc.M.ser.slice(10).map((s, i3) => ({ py: osmGtv.Y(s.vals[5], s), t: osmFreqList[i3] + '·S' })).sort((a, b) => a.py - b.py).map((o) => o.t);
    assert.deepStrictEqual(osmTvEndS.slice().sort((a, b) => a.y - b.y).map((t) => t.txt), osmTvEndOrd, '纵向终点 Sim 列应按各点 y 升序排列（与点位置逐一对应）');
    assert.ok(osmTvEndS.every((t) => Math.abs(t.x - osmTvEndS[0].x) < 1e-6) && osmTvEndT.every((t) => Math.abs(t.x - osmTvEndT[0].x) < 1e-6), '纵向终点 Sim / Target 应各自成列对齐');
    [['起点列', osmTvStart], ['终点 Sim 列', osmTvEndS], ['终点 Target 列', osmTvEndT]].forEach((pr) => {
      const ys = pr[1].map((t) => t.y).sort((a, b) => a - b);
      for (let i3 = 1; i3 < ys.length; i3++) assert.ok(ys[i3] - ys[i3 - 1] >= 9.99, pr[0] + ' 相邻标签纵向间距应 ≥10px（不重叠），实际 ' + (ys[i3] - ys[i3 - 1]).toFixed(2));
      assert.ok(pr[1].every((t) => t.y >= osmGtv.pyT + 20 - 1e-6 && t.y + 9 <= osmGtv.pyT + osmGtv.ph - 2 + 1e-6), pr[0] + ' 标签应位于绘图区上下边界内且避开顶部区域标题带（顶部留白 ≥20px）');
    });
    const osmS1px = osmGtv.X(0, osmTc.M.ser[10]), osmS6px = osmGtv.X(5, osmTc.M.ser[10]);
    assert.ok(osmTvStart.every((t) => t.x + t.w <= osmS1px - 4), '纵向起点频率列应位于 S1 点列左侧（不压点）');
    assert.ok(osmTvEndS.every((t) => t.x >= osmS6px + 4), '纵向终点 Sim 频率列应位于 S6 点列右侧（不压点）');
    assert.ok(osmTvEndT.every((t) => t.x >= osmTvEndS[0].x + osmTvEndS[0].w + 2), '纵向终点 Target 频率列应在 Sim 列外侧（右侧）且不重叠');
    /* 画布实绘文本：端点 chip 文本进入 fillText，且该图不再绘制 C-Band / L-Band 端标签 */
    ftLog.length = 0;
    osmTc.render();
    const osmTf = ftLog.slice();
    ftLog.length = 0;
    ['186.15·S', '196.05·S', '187.35·S', '194.85·S', '186.15·T', '196.05·T', '192.60·T'].forEach((tx2) => assert.ok(osmTf.indexOf(tx2) >= 0, 'OSNR λ 画布应绘制端点频率标记 ' + tx2));
    assert.strictEqual(osmTf.filter((tx2) => tx2 === '186.15·S').length, 2, '186.15·S 应在起点与终点各绘制 1 次（共 2 次）');
    assert.ok(osmTf.indexOf('191.40·T') < 0, '191.40 Target 缺失不应绘制 191.40·T');
    assert.ok(osmTf.every((tx2) => tx2.indexOf('C-Band') < 0 && tx2.indexOf('L-Band') < 0), 'OSNR λ 图绘制文本不应再出现 C-Band / L-Band 端点标记');
    /* All KEYs（100 条线重叠）：同位置同文本端点标签去重，仍为 29 枚 */
    doc.getElementById('ka').click();
    await sleep(200);
    assert.strictEqual(kernel.CH['osnrm'].M.ser.length, 100, 'All KEYs 后全量 Channel λ 图应为 100 条折线');
    assert.strictEqual(kernel.CH['osnrm'].err, null, 'All KEYs 后 OSNR λ 图重绘不应出错');
    assert.strictEqual(kernel.CH['osnrm'].geom.tags.length, 29, 'All KEYs 下同位置同文本端点标签应去重（仍为 29 枚），实际 ' + kernel.CH['osnrm'].geom.tags.length);
    q('#gkey .pill[data-y="5"]').click();
    await sleep(200);
    assert.strictEqual(kernel.CH['osnrm'].M.ser.length, 20, '切回单 KEY +5 后 OSNR λ 图应恢复 20 条折线');
    /* 横向排列：起点 / 终点各自合并为 1 列置于端点簇外侧，列内按信道频率升序（同频 Target 先 Sim 后） */
    q('#lgr-osnrm .lgd.lamc[data-lo="h"]').click();
    await sleep(320);
    assert.strictEqual(S().lamOrient, 'h', '端点频率标记测试应切换到横向排列');
    const osmTh = kernel.CH['osnrm'].geom, osmTgh = osmTh.tags;
    assert.strictEqual(osmTgh.length, 29, '横向排列仍应为 29 个端点频率标签，实际 ' + osmTgh.length);
    const osmThStart = osmTgh.filter((t) => t.idx === 0 && t.side === -1);
    const osmThEnd = osmTgh.filter((t) => t.idx === 5 && t.side === 1);
    assert.strictEqual(osmThStart.length, 10, '横向起点 S1 应有 10 个频率标签（合并 1 列）');
    assert.strictEqual(osmThEnd.length, 19, '横向终点 S6 应有 19 个频率标签（Sim 10 + Target 9 合并 1 列）');
    assert.ok(osmThStart.every((t) => Math.abs(t.x - osmThStart[0].x) < 1e-6) && osmThEnd.every((t) => Math.abs(t.x - osmThEnd[0].x) < 1e-6), '横向起点 / 终点各自应同一 x 成列对齐');
    assert.deepStrictEqual(osmThStart.slice().sort((a, b) => a.y - b.y).map((t) => t.txt), osmFreqList.map((f) => f + '·S'), '横向起点列应自上而下按信道频率升序（与横向自左向右由小到大一致）');
    const osmHExp = [];
    osmFreqList.forEach((f) => { if (f !== '191.40') osmHExp.push(f + '·T'); osmHExp.push(f + '·S'); });
    assert.deepStrictEqual(osmThEnd.slice().sort((a, b) => a.y - b.y).map((t) => t.txt), osmHExp, '横向终点列应按信道频率升序排列（同频 Target 先 Sim 后，191.40 仅 Sim）');
    [['横向起点列', osmThStart], ['横向终点列', osmThEnd]].forEach((pr) => {
      const ys = pr[1].map((t) => t.y).sort((a, b) => a - b);
      for (let i3 = 1; i3 < ys.length; i3++) assert.ok(ys[i3] - ys[i3 - 1] >= 9.99, pr[0] + ' 相邻标签纵向间距应 ≥10px，实际 ' + (ys[i3] - ys[i3 - 1]).toFixed(2));
      assert.ok(pr[1].every((t) => t.y >= osmTh.pyT + 20 - 1e-6 && t.y + 9 <= osmTh.pyT + osmTh.ph - 2 + 1e-6), pr[0] + ' 标签应位于绘图区上下边界内且避开顶部区域标题带（顶部留白 ≥20px）');
    });
    const osmHSer = kernel.CH['osnrm'].M.ser;
    const osmHS1px = Math.max.apply(null, osmHSer.slice(10).map((s) => osmTh.X(0, s)));
    const osmHS6px = Math.min.apply(null, osmHSer.filter((s) => s.vals[5] != null).map((s) => osmTh.X(5, s)));
    assert.ok(osmThStart.every((t) => t.x >= osmHS1px + 4), '横向起点频率列应位于 S1 起点簇右侧（不压点）');
    assert.ok(osmThEnd.every((t) => t.x + t.w <= osmHS6px - 4), '横向终点频率列应位于 S6 终点簇左侧（不压点）');
    q('#lgr-osnrm .lgd.lamc[data-lo="v"]').click();
    await sleep(320);
    assert.strictEqual(S().lamOrient, 'v', '端点频率标记测试结束应切回默认纵向');
    /* 图例图标：osnrLam 的 Target 源图例改为蓝色实心菱形（与图内固定 S6 的 Target 单点菱形一致，无线段）；Sim 与其它图保持原线型图标 */
    const osmTgSvg = q('#lgr-osnrm .srci[data-k="target"] svg'), osmSmSvg = q('#lgr-osnrm .srci[data-k="sim"] svg');
    assert.ok(osmTgSvg && osmTgSvg.querySelector('path') && !osmTgSvg.querySelector('line') && !osmTgSvg.querySelector('circle'), 'OSNR λ 图 Target 源图例应为纯菱形图标（path，无线段 / 圆点）');
    assert.strictEqual(osmTgSvg.getAttribute('width'), '14', 'OSNR λ 图 Target 菱形图例宽度应为 14');
    assert.ok(osmSmSvg && osmSmSvg.querySelector('line') && osmSmSvg.querySelector('line').getAttribute('stroke-dasharray') && osmSmSvg.querySelector('circle'), 'OSNR λ 图 Sim 源图例应保持虚线 + 空心圆图标');
    [['#lgr-link', 'LINK'], ['#lgr-osnr', 'OSNR 四线'], ['#lgr-osnrf', '全信道图']].forEach((pr) => {
      const sv = q(pr[0] + ' .srci[data-k="target"] svg');
      assert.ok(sv && sv.querySelector('line') && sv.querySelector('circle') && !sv.querySelector('path'), pr[1] + ' Target 源图例应保持线 + 实心圆图标');
    });
    const curTh = doc.body.getAttribute('data-theme'), othTh = curTh === 'dark' ? 'light' : 'dark';
    q('#theme button[data-t="' + othTh + '"]').click();
    await sleep(140);
    assert.ok(q('#lgr-osnrm .srci[data-k="target"] svg path') && !q('#lgr-osnrm .srci[data-k="target"] svg line'), '主题切换触发 legend() 重渲染后 OSNR λ 图 Target 菱形图例应保持');
    q('#theme button[data-t="' + curTh + '"]').click();
    await sleep(140);
    assert.strictEqual(doc.body.getAttribute('data-theme'), curTh, '图例重渲染测试后应切回原主题');
    assert.ok(q('#lgr-osnrm .srci[data-k="target"] svg path') && !q('#lgr-osnrm .srci[data-k="target"] svg line'), '切回原主题后 OSNR λ 图 Target 菱形图例应保持');
    assert.strictEqual(kernel.CH['osnrm'].err, null, '13f2c 收尾 OSNR λ 图重绘不应出错');
    ok('OSNR λ 端点频率标记：每条线起始 / 终点以 186.15·S / 196.05·T 等 chip 标注信道频率（该图不再绘制 C-Band / L-Band 端标签）· 纵向起点左侧 1 列 + 终点 Sim 内列 / Target 外列 · 列内按点 y 升序 10px 步长不重叠 · 横向端点簇外侧 1 列按频率升序 · All KEYs 去重 · Target 图例改实心菱形（固定 S6 单点样式，其余图保持线+圆）');

    /* 13g. LINK 图例新增 Multi 多线配色按钮：每条线在所属色系内取差异化色阶（L 蓝 / C 金 / Port 紫），Target / Sim 仅大类分类不参与逐线细分 */
    const linkCh = kernel.CH['link'];
    assert.ok(linkCh && linkCh.M, 'LINK 图应已构建');
    assert.strictEqual(S().multi, false, 'Multi 多线配色默认应关闭（S.multi=false）');
    const mcBtn0 = q('#lgr-link .lgd.multc');
    assert.ok(mcBtn0, 'LINK 总览图例行应新增 Multi 图例按钮');
    assert.strictEqual(mcBtn0.dataset.m, 'linkAll', 'LINK 总览 Multi 按钮 data-m 应为 linkAll');
    assert.ok(mcBtn0.textContent.indexOf('Multi') >= 0, 'Multi 按钮文案应含 Multi');
    assert.ok(!mcBtn0.classList.contains('on'), '默认 Multi 按钮不应带 on 样式');
    assert.deepStrictEqual(qa('#lgr-link .lgd[data-h]').map((b) => b.dataset.h), ['PORT', 'C', 'L'], 'LINK 图例应保留 Port / C-Band / L-Band 按钮');
    const mkBtn0 = q('#lgr-kk5 .lgd.multc');
    assert.ok(mkBtn0, 'LINK 分 KEY 图（#lgr-kk5）图例行也应新增 Multi 按钮');
    assert.strictEqual(mkBtn0.dataset.m, 'linkKey', '分 KEY 图 Multi 按钮 data-m 应为 linkKey');
    ['#lgr-ocm', '#lgr-oc5'].forEach((sel) => {
      assert.strictEqual(qa(sel + ' .multc').length, 0, sel + ' 不应出现 Multi 按钮（仅 LINK / OSNR 图有）');
    });
    const utilM = await server.ssrLoadModule('/src/core/util.js');
    assert.strictEqual(typeof kernel.multiCol, 'function', 'kernel 应导出 multiCol 供 Multi 多线配色');
    const ser8 = linkCh.M.ser.slice(0, 8);
    assert.strictEqual(linkCh.M.ser.length, 8, '默认单 KEY LINK 应为 8 条线');
    assert.deepStrictEqual(ser8.map((s) => s.ty), ['PORT', 'PORT', 'L', 'C', 'PORT', 'PORT', 'L', 'C'], '8 条线类型顺序应保持 PORT/PORT/L/C');
    const mc8 = ser8.map((s) => kernel.multiCol(s.kind, s.ty, s.ki, s.sub));
    assert.ok(mc8.every((c) => /^#[0-9a-f]{6}$/.test(c)), 'multiCol 应返回 #rrggbb 颜色：' + mc8.join(','));
    assert.strictEqual(new Set(mc8).size, 8, '默认 8 条 LINK 线 Multi 颜色应两两不同：' + mc8.join(','));
    const hueChk = (hex, ty, tag) => {
      const ha = utilM.h2h(hex);
      if (ty === 'L') assert.ok(ha[0] >= 180 && ha[0] <= 235, tag + ' L-Band 应为 Coherent 蓝色系（hue 180–235°），实际 ' + ha[0].toFixed(1) + '（' + hex + '）');
      else if (ty === 'C') assert.ok(ha[0] >= 30 && ha[0] <= 70, tag + ' C-Band 应为金黄色系（hue 30–70°），实际 ' + ha[0].toFixed(1) + '（' + hex + '）');
      else assert.ok(ha[0] >= 235 && ha[0] <= 295, tag + ' Port 应为原紫色系（hue 235–295°），实际 ' + ha[0].toFixed(1) + '（' + hex + '）');
    };
    ser8.forEach((s, i) => hueChk(mc8[i], s.ty, s.nm));
    const hueSpread = (idxList) => {
      const hs = idxList.map((i) => utilM.h2h(mc8[i])[0]);
      return Math.max.apply(null, hs) - Math.min.apply(null, hs);
    };
    assert.ok(hueSpread([2, 6]) > 2, 'L-Band 两条线应在蓝色系内拉开色相差');
    assert.ok(hueSpread([3, 7]) > 2, 'C-Band 两条线应在金黄色系内拉开色相差');
    assert.ok(hueSpread([0, 1, 4, 5]) > 2, 'Port 四条线应在紫色系内拉开色相差');
    /* Target / Sim 只是大类：同类型下 Target 与 Sim 颜色仍各自不同（不按源分组同色） */
    assert.notStrictEqual(mc8[2], mc8[6], 'Target / Sim L-Band 在 Multi 下也应相互区分');
    assert.notStrictEqual(mc8[3], mc8[7], 'Target / Sim C-Band 在 Multi 下也应相互区分');
    assert.notStrictEqual(mc8[0], mc8[4], 'Target / Sim Port·C 在 Multi 下也应相互区分');
    assert.notStrictEqual(mc8[1], mc8[5], 'Target / Sim Port·L 在 Multi 下也应相互区分');
    /* All KEYs：2 源 × 9 KEY × 4 类型（L / C / Port·C / Port·L）= 72 条线的 Multi 色应两两不同 */
    const mcAll = new Set();
    ['target', 'sim'].forEach((kind) => {
      for (let ki = 0; ki <= 8; ki++) {
        mcAll.add(kernel.multiCol(kind, 'L', ki));
        mcAll.add(kernel.multiCol(kind, 'C', ki));
        mcAll.add(kernel.multiCol(kind, 'PORT', ki, 'C'));
        mcAll.add(kernel.multiCol(kind, 'PORT', ki, 'L'));
      }
    });
    assert.strictEqual(mcAll.size, 72, 'All KEYs × 2 源 × 4 类型共 72 条线的 Multi 颜色应两两不同，实际 ' + mcAll.size);
    /* 默认（Multi 关闭）重绘：LINK 仍用 Target / Sim 源色，不出现任一 Multi 色 */
    strokeLog.length = 0;
    doc.getElementById('bre').click();
    await sleep(360);
    const st0 = strokeLog.join(',');
    assert.ok(st0.indexOf(theme.ramp('tg', 8)) >= 0 && st0.indexOf(theme.ramp('sm', 8)) >= 0, '默认 LINK 重绘应使用 Target / Sim 源色');
    mc8.forEach((c, i) => assert.ok(st0.indexOf(c) < 0, 'Multi 关闭时不应绘制多线色 ' + c + '（' + ser8[i].nm + '）'));
    assert.strictEqual(linkCh.err, null, '默认 LINK 重绘不应出错');
    /* hover 预览：加 hot 并临时按 Multi 绘制（不改写 S.multi），离开后恢复 */
    const mcBtn = q('#lgr-link .lgd.multc');
    mcBtn.dispatchEvent(new window.MouseEvent('mouseenter'));
    await sleep(140);
    assert.ok(mcBtn.classList.contains('hot'), 'hover Multi 图例应加 hot 高亮');
    assert.strictEqual(S().multi, false, 'hover Multi 仅临时预览，不应改写 S.multi');
    strokeLog.length = 0;
    doc.getElementById('bre').click();
    await sleep(360);
    const stH = strokeLog.join(',');
    mc8.forEach((c, i) => assert.ok(stH.indexOf(c) >= 0, 'hover Multi 预览时 LINK 应绘制多线色 ' + c + '（' + ser8[i].nm + '）'));
    assert.strictEqual(linkCh.err, null, 'hover Multi 预览重绘不应出错');
    mcBtn.dispatchEvent(new window.MouseEvent('mouseleave'));
    await sleep(140);
    assert.ok(!mcBtn.classList.contains('hot'), 'mouseleave 应移除 Multi 的 hot 高亮');
    /* 点击锁定：S.multi=true、按钮带 on、LINK 8 线全部切为 Multi 色；再次点击恢复 */
    mcBtn.click();
    await sleep(360);
    assert.strictEqual(S().multi, true, '点击 Multi 应锁定 S.multi=true');
    assert.ok(q('#lgr-link .lgd.multc').classList.contains('on'), '锁定后 LINK 总览 Multi 按钮应带 on 样式');
    assert.ok(q('#lgr-kk5 .lgd.multc').classList.contains('on'), '锁定后分 KEY 图 Multi 按钮也应同步 on');
    strokeLog.length = 0;
    doc.getElementById('bre').click();
    await sleep(360);
    const st1 = strokeLog.join(',');
    mc8.forEach((c, i) => assert.ok(st1.indexOf(c) >= 0, 'Multi 开启后 LINK 应绘制多线色 ' + c + '（' + ser8[i].nm + '）'));
    assert.strictEqual(linkCh.err, null, 'Multi 开启重绘不应出错');
    assert.deepStrictEqual(qa('#lgr-link .lgd[data-h]').map((b) => b.dataset.h), ['PORT', 'C', 'L'], 'Multi 开启后 LINK 图例仍应保留 Port / C-Band / L-Band 按钮');
    q('#lgr-link .lgd.multc').click();
    await sleep(360);
    assert.strictEqual(S().multi, false, '再次点击 Multi 应取消（S.multi=false）');
    assert.ok(!q('#lgr-link .lgd.multc').classList.contains('on'), '取消后 LINK 总览 Multi 按钮应移除 on');
    assert.ok(!q('#lgr-kk5 .lgd.multc').classList.contains('on'), '取消后分 KEY 图 Multi 按钮也应移除 on');
    strokeLog.length = 0;
    doc.getElementById('bre').click();
    await sleep(360);
    const st2 = strokeLog.join(',');
    mc8.forEach((c, i) => assert.ok(st2.indexOf(c) < 0, '取消 Multi 后不应再绘制多线色 ' + c + '（' + ser8[i].nm + '）'));
    assert.ok(st2.indexOf(theme.ramp('tg', 8)) >= 0 && st2.indexOf(theme.ramp('sm', 8)) >= 0, '取消 Multi 后 LINK 应恢复 Target / Sim 源色');
    assert.strictEqual(linkCh.err, null, '取消 Multi 后重绘不应出错');
    ok('LINK 图例 Multi 多线配色：L-Band 蓝色系 / C-Band 金黄色系 / Port 紫色系 · 8 线 / 72 组合色两两不同 · Target/Sim 仅大类 · hover 预览与点击锁定/取消');

    /* 13h. OSNR 两图（四线 / 全信道频率）同样支持 Multi 多线配色：C 金 / L 蓝色系（全信道图已删除跨波段连线与渐变） */
    const osnrCh2 = kernel.CH['osnr'], osfCh2 = kernel.CH['osnrf'];
    assert.strictEqual(S().multi, false, '进入 13h 前 Multi 应为关闭状态');
    const osBtn = q('#lgr-osnr .lgd.multc');
    const osfBtn = q('#lgr-osnrf .lgd.multc');
    assert.ok(osBtn, 'OSNR 四线图例行应新增 Multi 图例按钮');
    assert.ok(osfBtn, 'OSNR 全信道图例行应新增 Multi 图例按钮');
    assert.strictEqual(osBtn.dataset.m, 'osnr', 'OSNR 四线图 Multi 按钮 data-m 应为 osnr');
    assert.strictEqual(osfBtn.dataset.m, 'osnrAll', 'OSNR 全信道图 Multi 按钮 data-m 应为 osnrAll');
    assert.ok(osBtn.textContent.indexOf('Multi') >= 0 && osfBtn.textContent.indexOf('Multi') >= 0, 'OSNR 两图 Multi 按钮文案应含 Multi');
    assert.ok(!osBtn.classList.contains('on') && !osfBtn.classList.contains('on'), '默认 OSNR 两图 Multi 按钮不应带 on 样式');
    /* 四线：Target C / Sim C / Target L / Sim L —— 4 色两两不同，C 金 / L 蓝 */
    const osSer4 = osnrCh2.M.ser;
    assert.strictEqual(osSer4.length, 4, 'OSNR 四线图应有 4 条线');
    const osMc4 = osSer4.map((s) => kernel.multiCol(s.kind, s.ty, s.ki, s.sub));
    assert.ok(osMc4.every((c) => /^#[0-9a-f]{6}$/.test(c)), 'OSNR 四线 multiCol 应返回 #rrggbb：' + osMc4.join(','));
    assert.strictEqual(new Set(osMc4).size, 4, 'OSNR 四线 Multi 颜色应两两不同：' + osMc4.join(','));
    const osHue = (hex, ty, tag) => {
      const ha = utilM.h2h(hex);
      if (ty === 'L') assert.ok(ha[0] >= 180 && ha[0] <= 235, tag + ' 应落在 Coherent 蓝色系（180–235°），实际 ' + ha[0].toFixed(1));
      else assert.ok(ha[0] >= 30 && ha[0] <= 70, tag + ' 应落在金黄色系（30–70°），实际 ' + ha[0].toFixed(1));
    };
    osSer4.forEach((s, i) => osHue(osMc4[i], s.ty, s.nm));
    assert.notStrictEqual(osMc4[0], osMc4[1], 'Target C / Sim C 在 Multi 下也应相互区分');
    assert.notStrictEqual(osMc4[2], osMc4[3], 'Target L / Sim L 在 Multi 下也应相互区分');
    assert.notStrictEqual(osMc4[0], osMc4[2], 'C 与 L 色系应可区分');
    /* 全信道图（默认单 KEY +5）：4 条波段线（T/S × L/C，无跨波段连线）—— 按 L 蓝 / C 金色系 */
    const osfSer6 = osfCh2.M.ser;
    assert.strictEqual(osfSer6.length, 4, 'OSNR 全信道图默认应有 4 条线（无跨波段连线）');
    const osfBands = osfSer6.filter((s) => !!s.ty);
    assert.strictEqual(osfBands.length, 4, '全信道图应有 4 条波段线（T/S × L/C）');
    assert.ok(osfSer6.every((s) => !s.bline && s.ty), '全信道图不应再存在 bline 跨波段连线');
    const osfMc4 = osfBands.map((s) => kernel.multiCol(s.kind, s.ty, s.ki, s.sub));
    assert.ok(osfMc4.every((c) => /^#[0-9a-f]{6}$/.test(c)), '全信道图 multiCol 应返回 #rrggbb：' + osfMc4.join(','));
    assert.strictEqual(new Set(osfMc4).size, 4, 'OSNR 全信道 4 条波段线 Multi 颜色应两两不同：' + osfMc4.join(','));
    osfBands.forEach((s, i) => osHue(osfMc4[i], s.ty, s.nm));
    /* All KEYs：2 源 × 9 KEY × 2 波段 = 36 个波段 Multi 色两两不同 */
    const osfAll = new Set();
    ['target', 'sim'].forEach((kind) => {
      for (let ki = 0; ki <= 8; ki++) {
        osfAll.add(kernel.multiCol(kind, 'L', ki));
        osfAll.add(kernel.multiCol(kind, 'C', ki));
      }
    });
    assert.strictEqual(osfAll.size, 36, 'OSNR 全信道 All KEYs × 2 源 × 2 波段共 36 个 Multi 波段色应两两不同，实际 ' + osfAll.size);
    /* 全信道图折线显示开关：图例 .lgd.lnc 默认关闭（仅圆点）；点击后开启并描出波段折线，再次点击恢复 */
    assert.strictEqual(S().linesA, false, '默认全信道图折线开关应关闭（S.linesA=false，仅显示圆点）');
    const osfLncBtn = q('#lgr-osnrf .lgd.lnc');
    assert.ok(osfLncBtn && osfLncBtn.dataset.la === '1', '全信道图图例行应存在折线显示开关 chip（data-la=1）');
    assert.ok(!osfLncBtn.classList.contains('on') && osfLncBtn.getAttribute('aria-pressed') === 'false', '默认折线开关不应带 on 样式且 aria-pressed=false');
    const osfOnlyLs = () => { strokeLog.length = 0; gradLog.length = 0; osfCh2.render(); assert.strictEqual(osfCh2.err, null, '全信道图单独重绘不应出错'); return strokeLog.join(','); };
    const cntCol2 = (str, c) => str.split(c).length - 1;
    let osfLs = osfOnlyLs();
    assert.strictEqual(cntCol2(osfLs, theme.ramp('tg', 8)), 0, '默认仅圆点：Target 实心点不描边且折线不绘制（Target 源色描边 0 次），实际 ' + cntCol2(osfLs, theme.ramp('tg', 8)));
    assert.strictEqual(cntCol2(osfLs, theme.ramp('sm', 8)), 10, '默认仅圆点：Sim 仅 2 波段 × 5 个空心点描边（Sim 源色描边 10 次），实际 ' + cntCol2(osfLs, theme.ramp('sm', 8)));
    osfLncBtn.click();
    await sleep(300);
    assert.strictEqual(S().linesA, true, '点击折线开关应开启 S.linesA=true');
    assert.ok(q('#lgr-osnrf .lgd.lnc').classList.contains('on'), '开启后折线开关应带 on 样式');
    assert.strictEqual(q('#lgr-osnrf .lgd.lnc').getAttribute('aria-pressed'), 'true', '开启后折线开关 aria-pressed 应为 true');
    osfLs = osfOnlyLs();
    assert.strictEqual(cntCol2(osfLs, theme.ramp('tg', 8)), 2, '开启折线后 Target 2 条波段折线各描边 1 次（Target 源色 2 次），实际 ' + cntCol2(osfLs, theme.ramp('tg', 8)));
    assert.strictEqual(cntCol2(osfLs, theme.ramp('sm', 8)), 12, '开启折线后 Sim 2 条波段折线 + 10 个空心点描边（Sim 源色 12 次），实际 ' + cntCol2(osfLs, theme.ramp('sm', 8)));
    osfLncBtn.click();
    await sleep(300);
    assert.strictEqual(S().linesA, false, '再次点击折线开关应关闭 S.linesA=false（恢复默认仅圆点）');
    assert.ok(!q('#lgr-osnrf .lgd.lnc').classList.contains('on'), '关闭后折线开关应移除 on 样式');
    assert.strictEqual(q('#lgr-osnrf .lgd.lnc').getAttribute('aria-pressed'), 'false', '关闭后折线开关 aria-pressed 应为 false');
    /* 默认重绘：OSNR 两图仍用源色，不出现任一 Multi 色，也不创建任何线性渐变 */
    strokeLog.length = 0; gradLog.length = 0;
    doc.getElementById('bre').click();
    await sleep(360);
    const stO0 = strokeLog.join(',');
    assert.ok(stO0.indexOf(theme.fc('tg')) >= 0 && stO0.indexOf(theme.fc('sm')) >= 0, '默认 OSNR 重绘应使用 Target / Sim 源色');
    osMc4.forEach((c, i) => assert.ok(stO0.indexOf(c) < 0, 'OSNR Multi 关闭时不应绘制多线色 ' + c + '（' + osSer4[i].nm + '）'));
    osfMc4.forEach((c, i) => assert.ok(stO0.indexOf(c) < 0, '全信道 Multi 关闭时不应绘制多线色 ' + c + '（' + osfBands[i].nm + '）'));
    assert.strictEqual(gradLog.length, 0, '跨波段连线与渐变已删除，重绘不应创建任何线性渐变');
    assert.strictEqual(osnrCh2.err, null, '默认 OSNR 重绘不应出错');
    assert.strictEqual(osfCh2.err, null, '默认 OSNR 全信道重绘不应出错');
    /* hover 预览：仅对应图生效（#lgr-osnr 的 Multi 只预览四线图，不影响全信道图） */
    osBtn.dispatchEvent(new window.MouseEvent('mouseenter'));
    await sleep(140);
    assert.ok(osBtn.classList.contains('hot'), 'hover OSNR Multi 应加 hot 高亮');
    assert.strictEqual(S().multi, false, 'hover OSNR Multi 不应改写 S.multi');
    strokeLog.length = 0; gradLog.length = 0;
    doc.getElementById('bre').click();
    await sleep(360);
    const stOH = strokeLog.join(',');
    osMc4.forEach((c, i) => assert.ok(stOH.indexOf(c) >= 0, 'hover OSNR Multi 预览时四线图应绘制多线色 ' + c + '（' + osSer4[i].nm + '）'));
    osfMc4.forEach((c, i) => assert.ok(stOH.indexOf(c) < 0, 'hover OSNR Multi 预览不应影响全信道图绘制 ' + c + '（' + osfBands[i].nm + '）'));
    assert.strictEqual(gradLog.length, 0, 'hover OSNR Multi 预览不应为全信道图创建渐变');
    assert.strictEqual(osnrCh2.err, null, 'hover OSNR Multi 预览重绘不应出错');
    osBtn.dispatchEvent(new window.MouseEvent('mouseleave'));
    await sleep(140);
    assert.ok(!osBtn.classList.contains('hot'), 'mouseleave 应移除 OSNR Multi 的 hot 高亮');
    /* 点击锁定：S.multi=true、两图按钮同步 on、两图全部切为 Multi 色（同时开启全信道图折线校验描边）；再次点击恢复 */
    osBtn.click();
    await sleep(360);
    assert.strictEqual(S().multi, true, '点击 OSNR Multi 应锁定 S.multi=true');
    assert.ok(q('#lgr-osnr .lgd.multc').classList.contains('on'), '锁定后 OSNR 四线图 Multi 按钮应带 on 样式');
    assert.ok(q('#lgr-osnrf .lgd.multc').classList.contains('on'), '锁定后 OSNR 全信道图 Multi 按钮应同步 on');
    assert.ok(q('#lgr-link .lgd.multc').classList.contains('on'), '锁定后 LINK 图 Multi 按钮也应同步 on（全局状态）');
    q('#lgr-osnrf .lgd.lnc').click();
    await sleep(300);
    assert.strictEqual(S().linesA, true, 'Multi 校验时点击折线开关应开启 S.linesA=true');
    assert.ok(q('#lgr-osnrf .lgd.lnc').classList.contains('on'), 'Multi 校验开启折线后折线开关应带 on 样式');
    strokeLog.length = 0; gradLog.length = 0;
    doc.getElementById('bre').click();
    await sleep(360);
    const stO1 = strokeLog.join(',');
    osMc4.forEach((c, i) => assert.ok(stO1.indexOf(c) >= 0, 'OSNR Multi 开启后四线图应绘制多线色 ' + c + '（' + osSer4[i].nm + '）'));
    osfMc4.forEach((c, i) => assert.ok(stO1.indexOf(c) >= 0, 'OSNR Multi 开启后全信道图应绘制多线色 ' + c + '（' + osfBands[i].nm + '）'));
    assert.strictEqual(gradLog.length, 0, '跨波段连线与渐变已删除，Multi 开启也不应创建任何线性渐变');
    assert.strictEqual(osnrCh2.err, null, 'OSNR Multi 开启重绘不应出错');
    assert.strictEqual(osfCh2.err, null, 'OSNR 全信道 Multi 开启重绘不应出错');
    assert.deepStrictEqual(qa('#lgr-osnr .lgd[data-h]').map((b) => b.dataset.h), ['C', 'L'], 'Multi 开启后 OSNR 图例仍应保留 C-Band / L-Band 按钮');
    q('#lgr-osnr .lgd.multc').click();
    await sleep(360);
    assert.strictEqual(S().multi, false, '再次点击 OSNR Multi 应取消（S.multi=false）');
    assert.ok(!q('#lgr-osnr .lgd.multc').classList.contains('on'), '取消后 OSNR 四线图 Multi 按钮应移除 on');
    assert.ok(!q('#lgr-osnrf .lgd.multc').classList.contains('on'), '取消后 OSNR 全信道图 Multi 按钮应移除 on');
    assert.ok(!q('#lgr-link .lgd.multc').classList.contains('on'), '取消后 LINK 图 Multi 按钮也应同步移除 on');
    strokeLog.length = 0; gradLog.length = 0;
    doc.getElementById('bre').click();
    await sleep(360);
    const stO2 = strokeLog.join(',');
    osMc4.forEach((c, i) => assert.ok(stO2.indexOf(c) < 0, '取消 OSNR Multi 后不应再绘制多线色 ' + c + '（' + osSer4[i].nm + '）'));
    osfMc4.forEach((c, i) => assert.ok(stO2.indexOf(c) < 0, '取消 OSNR Multi 后全信道图不应再绘制多线色 ' + c + '（' + osfBands[i].nm + '）'));
    assert.strictEqual(gradLog.length, 0, '取消 OSNR Multi 后不应创建任何线性渐变（跨波段连线与渐变已删除）');
    assert.ok(stO2.indexOf(theme.fc('tg')) >= 0 && stO2.indexOf(theme.fc('sm')) >= 0, '取消 OSNR Multi 后应恢复 Target / Sim 源色');
    assert.strictEqual(osnrCh2.err, null, '取消 OSNR Multi 后四线图重绘不应出错');
    assert.strictEqual(osfCh2.err, null, '取消 OSNR Multi 后全信道图重绘不应出错');
    q('#lgr-osnrf .lgd.lnc').click();
    await sleep(300);
    assert.strictEqual(S().linesA, false, '收尾应点击折线开关恢复 S.linesA=false（默认仅圆点）');
    assert.ok(!q('#lgr-osnrf .lgd.lnc').classList.contains('on'), '收尾折线开关应移除 on 样式');
    ok('OSNR 两图 Multi 多线配色：C 金 / L 蓝色系（已删除跨波段连线与渐变）· 四线 4 色 / 全信道 4 波段色 / All 36 色 · hover 按图预览 · 与 LINK 同步锁定/取消 · 全信道图折线开关开启校验后恢复默认仅圆点');

    /* 13i. OSNR 全信道图图例作用范围：C-Band 只高亮 C 5 信道数据点（191.40–196.05）· L-Band 只高亮 L 5 信道数据点（186.15–190.80）· 跨波段连线已删除（无渐变）*/
    const osfCh3 = kernel.CH['osnrf'];
    assert.strictEqual(S().multi, false, '进入 13i 前 Multi 应为关闭状态');
    assert.strictEqual(S().hlT, null, '进入 13i 前不应有锁定的波段图例');
    assert.ok(S().types.indexOf('C') >= 0 && S().types.indexOf('L') >= 0, 'C / L 波段应处于启用状态（波段图例悬停才生效）');
    assert.strictEqual(osfCh3.M.ser.length, 4, '单 KEY +5 全信道图应保持 4 条序列（T/S × L/C 波段线，无跨波段连线）');
    /* 复算图例主色 lnCol（与 kernel.js 公式一致，含 Port·C / Port·L 微调），用于在 strokeLog 中精确计数 */
    const lnc = (kind, band, ki, sub) => {
      const u = S().theme === 'light';
      let a;
      if (band === 'PORT') {
        a = utilM.h2h(theme.tc('PORT'));
        if (sub === 'C') a = [((a[0] + 18) % 360), a[1], utilM.clamp(a[2] + 3, 0, 95)];
        else if (sub === 'L') a = [((a[0] - 24 + 360) % 360), a[1], utilM.clamp(a[2] - 5, 0, 95)];
      } else a = utilM.h2h(theme.tc(band));
      if (kind === 'sim') a = [a[0], utilM.clamp(a[1] - (u ? 16 : 8), 0, 100), utilM.clamp(a[2] + (u ? 18 : 12), 0, 92)];
      return utilM.hsl(a[0], a[1], utilM.clamp(a[2] + (ki / 8 - 0.5) * 18, 16, 94));
    };
    const cntCol = (str, c) => str.split(c).length - 1;
    const osfOnly = () => {
      strokeLog.length = 0; gradLog.length = 0;
      osfCh3.render();
      assert.strictEqual(osfCh3.err, null, '全信道图单独重绘不应出错');
      return { st: strokeLog.join(','), gr: gradLog.length };
    };
    const tgC = lnc('target', 'C', 8), smC = lnc('sim', 'C', 8), tgL = lnc('target', 'L', 8), smL = lnc('sim', 'L', 8);
    assert.strictEqual(new Set([tgC, smC, tgL, smL]).size, 4, 'C / L 波段图例主色 Target / Sim 应两两不同：' + [tgC, smC, tgL, smL].join(','));
    const osfCr = q('#lgr-osnrf .lgd[data-h="C"]'), osfLr = q('#lgr-osnrf .lgd[data-h="L"]');
    assert.ok(osfCr && osfLr, '全信道图图例行应存在 C-Band / L-Band 图例按钮');
    /* 本组校验需要将 Target / Sim 的波段折线描边计入计数：先点击图例折线开关开启（默认仅圆点），收尾再关闭恢复 */
    assert.strictEqual(S().linesA, false, '进入 13i 时折线开关应为默认关闭状态');
    const osfLnc3 = q('#lgr-osnrf .lgd.lnc');
    assert.ok(osfLnc3 && !osfLnc3.classList.contains('on'), '全信道图图例行应存在折线开关 chip（默认不带 on）');
    osfLnc3.click();
    await sleep(300);
    assert.strictEqual(S().linesA, true, '点击折线开关应开启 S.linesA=true');
    assert.ok(q('#lgr-osnrf .lgd.lnc').classList.contains('on'), '开启后折线开关应带 on 样式');
    /* hover C-Band：仅 C 数据点切为 C 图例主色（Target 实心点线 1 次 / Sim 折线 1 次 + 5 个空心点描边 = 6 次），不出现 L 图例蓝，跨信道连线保持源色且不创建渐变 */
    osfCr.dispatchEvent(new window.MouseEvent('mouseenter'));
    await sleep(120);
    let osfR = osfOnly();
    assert.strictEqual(cntCol(osfR.st, tgC), 1, 'hover C-Band 时 Target C 线应且仅应切为 C 图例主色 1 次，实际 ' + cntCol(osfR.st, tgC));
    assert.strictEqual(cntCol(osfR.st, smC), 6, 'hover C-Band 时 Sim C 线（线 + 5 个空心点描边）应切为 C 图例主色 6 次，实际 ' + cntCol(osfR.st, smC));
    assert.ok(osfR.st.indexOf(tgL) < 0 && osfR.st.indexOf(smL) < 0, 'hover C-Band 不应把 L-Band 数据点 / 跨信道连线切为 L 图例色');
    assert.ok(osfR.st.indexOf(theme.ramp('tg', 8)) >= 0 && osfR.st.indexOf(theme.ramp('sm', 8)) >= 0, 'hover C-Band 时非高亮系列（L 波段）应保持 Target / Sim 源色');
    assert.strictEqual(osfR.gr, 0, '跨波段连线与渐变已删除，不应创建任何线性渐变（实际 ' + osfR.gr + '）');
    osfCr.dispatchEvent(new window.MouseEvent('mouseleave'));
    await sleep(120);
    /* hover L-Band：镜像断言（仅 L 数据点切为 L 图例主色），跨信道连线不随 L-Band 整条变蓝 */
    osfLr.dispatchEvent(new window.MouseEvent('mouseenter'));
    await sleep(120);
    osfR = osfOnly();
    assert.strictEqual(cntCol(osfR.st, tgL), 1, 'hover L-Band 时 Target L 线应且仅应切为 L 图例主色 1 次，实际 ' + cntCol(osfR.st, tgL));
    assert.strictEqual(cntCol(osfR.st, smL), 6, 'hover L-Band 时 Sim L 线（线 + 5 个空心点描边）应切为 L 图例主色 6 次，实际 ' + cntCol(osfR.st, smL));
    assert.ok(osfR.st.indexOf(tgC) < 0 && osfR.st.indexOf(smC) < 0, 'hover L-Band 不应把 C-Band 数据点 / 跨信道连线切为 C 图例色');
    assert.ok(osfR.st.indexOf(theme.ramp('tg', 8)) >= 0 && osfR.st.indexOf(theme.ramp('sm', 8)) >= 0, 'hover L-Band 时非高亮系列（C 波段）应保持 Target / Sim 源色');
    assert.strictEqual(osfR.gr, 0, '跨波段连线与渐变已删除，不应创建任何线性渐变（实际 ' + osfR.gr + '）');
    osfLr.dispatchEvent(new window.MouseEvent('mouseleave'));
    await sleep(120);
    /* 点击锁定 C：作用范围与 hover 一致；再次点击取消 */
    osfCr.click();
    await sleep(120);
    assert.strictEqual(S().hlT, 'C', '点击 C-Band 图例应锁定 S.hlT=C');
    osfR = osfOnly();
    assert.strictEqual(cntCol(osfR.st, tgC), 1, '锁定 C-Band 时 Target C 线切为 C 图例主色 1 次');
    assert.strictEqual(cntCol(osfR.st, smC), 6, '锁定 C-Band 时 Sim C 线切为 C 图例主色 6 次');
    assert.ok(osfR.st.indexOf(tgL) < 0 && osfR.st.indexOf(smL) < 0, '锁定 C-Band 不应波及 L-Band 数据点 / 跨信道连线');
    osfCr.click();
    await sleep(120);
    assert.strictEqual(S().hlT, null, '再次点击应取消 S.hlT');
    /* Multi 开启 + 锁定 C：C 数据点仍切为 C 图例主色，L 数据点用 Multi L 蓝色阶；无跨波段连线所以不创建任何渐变 */
    q('#lgr-osnrf .lgd.multc').click();
    await sleep(320);
    assert.strictEqual(S().multi, true, '点击全信道图 Multi 应锁定 S.multi=true');
    osfCr.click();
    await sleep(120);
    assert.strictEqual(S().hlT, 'C', 'Multi 开启后点击 C-Band 图例仍应锁定 S.hlT=C');
    osfR = osfOnly();
    assert.strictEqual(osfR.gr, 0, '跨波段连线与渐变已删除，Multi 开启并锁定 C 时也不应创建任何线性渐变（实际 ' + osfR.gr + '）');
    assert.strictEqual(cntCol(osfR.st, tgC), 1, 'Multi + 锁定 C 时 Target C 线仍应切为 C 图例主色 1 次');
    assert.strictEqual(cntCol(osfR.st, smC), 6, 'Multi + 锁定 C 时 Sim C 线仍应切为 C 图例主色 6 次');
    assert.ok(osfR.st.indexOf(kernel.multiCol('target', 'L', 8)) >= 0 && osfR.st.indexOf(kernel.multiCol('sim', 'L', 8)) >= 0, 'Multi + 锁定 C 时非高亮 L 数据点应保持 Multi L 蓝色阶');
    /* 清理恢复：取消 C 锁定与 Multi，关闭折线开关恢复默认仅圆点 */
    osfCr.click();
    await sleep(120);
    q('#lgr-osnrf .lgd.multc').click();
    await sleep(320);
    assert.strictEqual(S().hlT, null, '收尾应恢复 S.hlT=null');
    assert.strictEqual(S().multi, false, '收尾应恢复 S.multi=false');
    q('#lgr-osnrf .lgd.lnc').click();
    await sleep(300);
    assert.strictEqual(S().linesA, false, '收尾应再点击折线开关恢复 S.linesA=false（默认仅圆点）');
    assert.ok(!q('#lgr-osnrf .lgd.lnc').classList.contains('on'), '收尾折线开关应移除 on 样式');
    assert.strictEqual(kernel.CH['osnrf'].err, null, '收尾全信道图重绘不应出错');
    ok('OSNR 全信道图图例作用范围：C-Band 仅高亮 C 5 信道数据点（191.40–196.05）/ L-Band 仅高亮 L 5 信道数据点（186.15–190.80）· 无跨波段连线 / 不创建渐变 · 折线开关开启校验后恢复默认仅圆点');

    /* 13f2d. OSNR λ 图图例交互：默认 20 线同时展示 C + L，以 Target 蓝实心菱形实线 / Sim 暖橙虚线空心圆区分且颜色层级最高；
     * C-Band / L-Band 图例悬浮与点击锁定高亮对应波段（切波段图例主色、置顶、其它变淡），Source Target / Sim 图例同理且保持源色；
     * 与 LINK / OCM 内部图例一致：顶部类型开关关闭对应波段时仍可高亮（OSNR λ 不受 S.types 限制） */
    const lamCh4 = kernel.CH['osnrm'];
    assert.strictEqual(lamCh4.err, null, '进入 13f2d 时 OSNR λ 图重绘应无错误');
    assert.strictEqual(lamCh4.M.ser.length, 20, '13f2d 默认应展示 C + L 全部 20 条序列（Target 10 + Sim 10）');
    assert.strictEqual(S().hlT, null, '进入 13f2d 前 S.hlT 应为 null');
    assert.strictEqual(S().hlK, null, '进入 13f2d 前 S.hlK 应为 null');
    assert.strictEqual(S().multi, false, '进入 13f2d 前 S.multi 应为 false');
    assert.strictEqual(S().lamOrient, 'v', '进入 13f2d 前排列方向应为纵向 v');
    const lamSer4 = lamCh4.M.ser;
    const lamT4 = lamSer4.slice(0, 10), lamS4 = lamSer4.slice(10);
    const lamC4 = lamSer4.filter((s) => s.ty === 'C'), lamL4 = lamSer4.filter((s) => s.ty === 'L');
    assert.strictEqual(lamC4.length, 10, 'C-Band 信道系列应有 10 条（Target 5 + Sim 5）');
    assert.strictEqual(lamL4.length, 10, 'L-Band 信道系列应有 10 条（Target 5 + Sim 5）');
    const lamOnly = () => {
      strokeLog.length = 0;
      lamCh4.render();
      assert.strictEqual(lamCh4.err, null, 'OSNR λ 图单独重绘不应出错');
      return strokeLog.join(',');
    };
    /* 默认：每系列用各自的信道色阶 lamCol（Target 蓝实心菱形实线 / Sim 暖橙虚线空心圆），不出现 C / L 图例主色 */
    let lamSt = lamOnly();
    lamSer4.forEach((s) => assert.strictEqual(cntCol(lamSt, s.c), s.kind === 'sim' ? 7 : 1, '默认渲染 ' + s.nm + ' 应使用信道色阶 ' + s.c + '（Target 1 次折线 / Sim 折线 + 6 个空心点描边各 1 次 = 7 次）'));
    [tgC, smC, tgL, smL].forEach((c) => assert.strictEqual(cntCol(lamSt, c), 0, '默认渲染不应出现波段图例主色 ' + c));
    assert.ok(lamT4.every((s) => s.kind === 'target' && s.mk === 'dia' && s.mul === 1.7 && s.dash === null), 'Target 应保持实心菱形实线（mul=1.7, mk=dia）');
    assert.ok(lamS4.every((s) => s.kind === 'sim' && s.mk === undefined && Array.isArray(s.dash) && s.dash[0] === 8), 'Sim 应保持虚线空心圆（dash=[8,4]）');
    /* hover C-Band：C 10 线切为 C 图例主色（Target 5 次折线 / Sim 5 次折线 + 5 次空心点描边），L 10 线保持各自 lamCol，且 C 高亮线置顶绘制（晚于 L 基础线） */
    const lamChipC = q('#lgr-osnrm .lgd[data-h="C"]'), lamChipL = q('#lgr-osnrm .lgd[data-h="L"]');
    assert.ok(lamChipC && lamChipL, 'OSNR λ 图例行应存在 C-Band / L-Band 按钮');
    lamChipC.dispatchEvent(new window.MouseEvent('mouseenter'));
    await sleep(140);
    assert.strictEqual(S().hlT, null, 'hover C-Band 不应锁定 S.hlT');
    assert.ok(lamChipC.classList.contains('hot'), 'hover C-Band 按钮应带 hot 样式');
    lamSt = lamOnly();
    assert.strictEqual(cntCol(lamSt, tgC), 5, 'hover C-Band 时 5 条 Target C 线应切为 C 图例主色 tgC=' + tgC + '，实际 ' + cntCol(lamSt, tgC));
    assert.strictEqual(cntCol(lamSt, smC), 35, 'hover C-Band 时 5 条 Sim C 线（每条折线 + 6 空心点描边 = 7 次，共 35 次）应切为 C 图例主色 smC=' + smC + '，实际 ' + cntCol(lamSt, smC));
    assert.strictEqual(cntCol(lamSt, tgL) + cntCol(lamSt, smL), 0, 'hover C-Band 不应把 L-Band 线切为 L 图例色');
    lamL4.forEach((s) => assert.strictEqual(cntCol(lamSt, s.c), s.kind === 'sim' ? 7 : 1, 'hover C-Band 时 L-Band 线 ' + s.nm + ' 应保持自身信道色阶 ' + s.c));
    lamC4.forEach((s) => assert.strictEqual(cntCol(lamSt, s.c), 0, 'hover C-Band 时 C-Band 线 ' + s.nm + ' 不应再使用默认信道色阶 ' + s.c));
    const lamLastL = Math.max.apply(null, lamL4.map((s) => lamSt.lastIndexOf(s.c)));
    assert.ok(lamSt.indexOf(tgC) > lamLastL, 'hover C-Band 时高亮 C 系列应置顶绘制（层级最高，晚于未高亮 L 系列）');
    lamChipC.dispatchEvent(new window.MouseEvent('mouseleave'));
    await sleep(140);
    assert.ok(!lamChipC.classList.contains('hot'), 'mouseleave 后 C-Band 按钮应移除 hot');
    lamSt = lamOnly();
    lamSer4.forEach((s) => assert.strictEqual(cntCol(lamSt, s.c), s.kind === 'sim' ? 7 : 1, '移出 C-Band 后 ' + s.nm + ' 应恢复默认信道色阶'));
    /* hover L-Band：镜像（L 10 线切 L 图例主色并置顶，C 10 线保持 lamCol） */
    lamChipL.dispatchEvent(new window.MouseEvent('mouseenter'));
    await sleep(140);
    lamSt = lamOnly();
    assert.strictEqual(cntCol(lamSt, tgL), 5, 'hover L-Band 时 5 条 Target L 线应切为 L 图例主色 tgL=' + tgL + '，实际 ' + cntCol(lamSt, tgL));
    assert.strictEqual(cntCol(lamSt, smL), 35, 'hover L-Band 时 5 条 Sim L 线（每条折线 + 6 空心点描边 = 7 次，共 35 次）应切为 L 图例主色 smL=' + smL + '，实际 ' + cntCol(lamSt, smL));
    assert.strictEqual(cntCol(lamSt, tgC) + cntCol(lamSt, smC), 0, 'hover L-Band 不应把 C-Band 线切为 C 图例色');
    lamC4.forEach((s) => assert.strictEqual(cntCol(lamSt, s.c), s.kind === 'sim' ? 7 : 1, 'hover L-Band 时 C-Band 线 ' + s.nm + ' 应保持自身信道色阶'));
    lamL4.forEach((s) => assert.strictEqual(cntCol(lamSt, s.c), 0, 'hover L-Band 时 L-Band 线 ' + s.nm + ' 不应再使用默认信道色阶'));
    const lamLastC = Math.max.apply(null, lamC4.map((s) => lamSt.lastIndexOf(s.c)));
    assert.ok(lamSt.indexOf(tgL) > lamLastC, 'hover L-Band 时高亮 L 系列应置顶绘制（层级最高）');
    lamChipL.dispatchEvent(new window.MouseEvent('mouseleave'));
    await sleep(140);
    /* 点击锁定 C-Band：S.hlT='C'、按钮带 on，效果与 hover 一致；再次点击取消恢复 */
    lamChipC.click();
    await sleep(160);
    assert.strictEqual(S().hlT, 'C', '点击 C-Band 图例应锁定 S.hlT=C');
    const lamChipCOn = q('#lgr-osnrm .lgd[data-h="C"]');
    assert.ok(lamChipCOn && lamChipCOn.classList.contains('on'), '锁定后 C-Band 按钮应带 on 样式');
    lamSt = lamOnly();
    assert.strictEqual(cntCol(lamSt, tgC), 5, '锁定 C-Band 时 5 条 Target C 线应为 C 图例主色');
    assert.strictEqual(cntCol(lamSt, smC), 35, '锁定 C-Band 时 5 条 Sim C 线应为 C 图例主色（35 次描边）');
    assert.strictEqual(cntCol(lamSt, tgL) + cntCol(lamSt, smL), 0, '锁定 C-Band 时不应出现 L 图例色');
    lamL4.forEach((s) => assert.strictEqual(cntCol(lamSt, s.c), s.kind === 'sim' ? 7 : 1, '锁定 C-Band 时 L 线 ' + s.nm + ' 保持信道色阶'));
    lamChipCOn.click();
    await sleep(160);
    assert.strictEqual(S().hlT, null, '再次点击 C-Band 应取消锁定 S.hlT=null');
    assert.ok(!q('#lgr-osnrm .lgd[data-h="C"]').classList.contains('on'), '取消锁定后 C-Band 按钮应移除 on');
    lamSt = lamOnly();
    lamSer4.forEach((s) => assert.strictEqual(cntCol(lamSt, s.c), s.kind === 'sim' ? 7 : 1, '取消 C-Band 锁定后 ' + s.nm + ' 应恢复默认信道色阶'));
    /* 点击锁定 L-Band 再取消（镜像） */
    lamChipL.click();
    await sleep(160);
    assert.strictEqual(S().hlT, 'L', '点击 L-Band 图例应锁定 S.hlT=L');
    lamSt = lamOnly();
    assert.strictEqual(cntCol(lamSt, tgL), 5, '锁定 L-Band 时 5 条 Target L 线应为 L 图例主色');
    assert.strictEqual(cntCol(lamSt, smL), 35, '锁定 L-Band 时 5 条 Sim L 线应为 L 图例主色（35 次描边）');
    q('#lgr-osnrm .lgd[data-h="L"]').click();
    await sleep(160);
    assert.strictEqual(S().hlT, null, '再次点击 L-Band 应取消锁定');
    /* Source 图例（Target / Sim）：悬浮高亮对应源且保持源色 / 信道色阶（不切波段主色）；点击锁定 S.hlK 并置顶；再次点击取消 */
    const lamSrcT = q('#lgr-osnrm .srci[data-k="target"]'), lamSrcS = q('#lgr-osnrm .srci[data-k="sim"]');
    assert.ok(lamSrcT && lamSrcS, 'OSNR λ 图例行应存在 Target / Sim 源图例');
    lamSrcT.dispatchEvent(new window.MouseEvent('mouseenter'));
    await sleep(140);
    assert.ok(lamSrcT.classList.contains('hot'), 'hover Target 源图例应带 hot 样式');
    lamSt = lamOnly();
    assert.strictEqual(cntCol(lamSt, tgC) + cntCol(lamSt, tgL), 0, 'hover Target 源图例不应切为波段图例主色');
    lamT4.forEach((s) => assert.ok(cntCol(lamSt, s.c) >= 1, 'hover Target 源图例时 Target 线 ' + s.nm + ' 应保持自身颜色 ' + s.c));
    const lamLastS4 = Math.max.apply(null, lamS4.map((s) => lamSt.lastIndexOf(s.c)));
    assert.ok(lamSt.indexOf(lamT4[0].c) > lamLastS4, 'hover Target 源图例时 Target 系列应置顶绘制（层级最高，晚于 Sim 系列）');
    lamSrcT.dispatchEvent(new window.MouseEvent('mouseleave'));
    await sleep(140);
    lamSrcT.click();
    await sleep(160);
    assert.strictEqual(S().hlK, 'target', '点击 Target 源图例应锁定 S.hlK=target');
    assert.ok(q('#lgr-osnrm .srci[data-k="target"]').classList.contains('on'), '锁定后 Target 源图例应带 on 样式');
    lamSt = lamOnly();
    lamT4.forEach((s) => assert.ok(cntCol(lamSt, s.c) >= 1, '锁定 Target 源图例时 Target 线应保持自身颜色'));
    const lamLastS5 = Math.max.apply(null, lamS4.map((s) => lamSt.lastIndexOf(s.c)));
    assert.ok(lamSt.indexOf(lamT4[0].c) > lamLastS5, '锁定 Target 时 Target 系列应置顶绘制');
    q('#lgr-osnrm .srci[data-k="target"]').click();
    await sleep(160);
    assert.strictEqual(S().hlK, null, '再次点击 Target 源图例应取消锁定');
    lamSrcS.click();
    await sleep(160);
    assert.strictEqual(S().hlK, 'sim', '点击 Sim 源图例应锁定 S.hlK=sim');
    lamSt = lamOnly();
    const lamLastT4 = Math.max.apply(null, lamT4.map((s) => lamSt.lastIndexOf(s.c)));
    assert.ok(lamSt.indexOf(lamS4[0].c) > lamLastT4, '锁定 Sim 时 Sim 系列应置顶绘制');
    q('#lgr-osnrm .srci[data-k="sim"]').click();
    await sleep(160);
    assert.strictEqual(S().hlK, null, '再次点击 Sim 源图例应取消锁定');
    /* 不受顶部类型开关限制：关闭顶部 C 波段后 OSNR λ 图仍展示全部 20 线，且 C-Band 图例悬浮仍能高亮 C 信道 */
    const lamTyC = q('#gty .pill[data-t="C"]');
    assert.ok(lamTyC, '顶部类型开关应存在 C-Band 按钮');
    const lamTy0 = S().types.slice();
    lamTyC.click();
    await sleep(220);
    assert.ok(S().types.indexOf('C') < 0, '点击顶部 C 波段应关闭 S.types 中的 C');
    assert.strictEqual(kernel.CH['osnrm'].M.ser.length, 20, '顶部关闭 C 波段后 OSNR λ 图仍应展示 C + L 全部 20 条序列（不随类型开关过滤）');
    q('#lgr-osnrm .lgd[data-h="C"]').dispatchEvent(new window.MouseEvent('mouseenter'));
    await sleep(140);
    lamSt = lamOnly();
    assert.strictEqual(cntCol(lamSt, tgC), 5, '顶部 C 波段关闭时 hover C-Band 图例仍应高亮 5 条 Target C 线（不受 S.types 限制）');
    assert.strictEqual(cntCol(lamSt, smC), 35, '顶部 C 波段关闭时 hover C-Band 图例仍应高亮 5 条 Sim C 线（35 次描边，不受 S.types 限制）');
    q('#lgr-osnrm .lgd[data-h="C"]').dispatchEvent(new window.MouseEvent('mouseleave'));
    await sleep(140);
    q('#gty .pill[data-t="C"]').click();
    await sleep(220);
    assert.deepStrictEqual(S().types.slice(), lamTy0, '测试结束应恢复顶部类型开关（C 波段启用）');
    assert.strictEqual(kernel.CH['osnrm'].err, null, '13f2d 收尾 OSNR λ 图重绘不应出错');
    ok('OSNR λ 图例交互：默认 20 线（C + L）· Target 蓝实心菱形实线 / Sim 暖橙虚线空心圆（信道色阶两两不同，层级最高）· C/L-Band hover 与点击锁定高亮对应波段（切图例主色并置顶，其它变淡）· Source Target/Sim hover / 锁定置顶保持源色 · 关闭顶部 C 波段仍全展示且图例可高亮');

    /* 13j. 悬浮提示当前数据点高亮：悬停画布数据点 / 图例指定（hover / 点击锁定）确定的命中序列，在提示中以特殊背景标出对应行，其余行不标；超 12 行截断时命中行置顶保留 */
    const mvEv = window.PointerEvent ? 'pointermove' : 'mousemove';
    const lvEv = window.PointerEvent ? 'pointerleave' : 'mouseleave';
    const poke = (ch, px, py) => {
      const ev = new window.MouseEvent(mvEv, { bubbles: true, clientX: px, clientY: py });
      Object.defineProperty(ev, 'offsetX', { value: px });
      Object.defineProperty(ev, 'offsetY', { value: py });
      ch.cv.dispatchEvent(ev);
    };
    const leaveCv = (ch) => { ch.cv.dispatchEvent(new window.MouseEvent(lvEv)); };
    assert.strictEqual(S().hlT, null, '进入 13j 前不应锁定波段图例');
    assert.strictEqual(S().hlK, null, '进入 13j 前不应锁定源图例');
    assert.strictEqual(S().multi, false, '进入 13j 前 Multi 应关闭');
    /* 展示层统一特殊标记名（与 kernel dispNm 规则一致）：Target|Sim C-Band|L-Band|Port <频率> · k<N> */
    const dispJ = (s, M, ix) => {
      if (!s || (s.kind !== 'target' && s.kind !== 'sim')) return s ? s.nm : '';
      const m2 = /^[TS]·k(-?\d+)·(.+)$/.exec(s.nm);
      if (!m2) return s.nm;
      const pfx = s.kind === 'target' ? 'Target' : 'Sim', rest = m2[2];
      let bd = null, fr = null;
      if (rest === 'C-Band' || rest === 'Port·C') bd = 'C';
      else if (rest === 'L-Band' || rest === 'Port·L') bd = 'L';
      else if (/^S[1-6]·OCH·[CL]$/.test(rest) || /^S[1-6]·[CL]$/.test(rest)) bd = rest.slice(-1);
      else if (/^\d+(\.\d+)?$/.test(rest)) fr = rest;
      if (!bd && fr == null) return s.nm;
      if (fr == null) {
        if (M && M.cats && /^\d+(\.\d+)?$/.test(M.cats[ix])) fr = M.cats[ix];
        if (fr == null && bd) fr = bd === 'L' ? '186.15' : '196.05';
      }
      if (fr == null) return s.nm;
      if (!bd) bd = parseFloat(fr) < 191 ? 'L' : 'C';
      return pfx + ' ' + (bd === 'L' ? 'L-Band' : 'C-Band') + ' ' + fr + ' · k' + m2[1];
    };
    /* 13j-1. LINK 总览：悬停重叠区的 Target L-Band 数据点 → 提示中对应行高亮（背景随该点圆点色） */
    const lChJ = kernel.CH['link'], lMJ = lChJ.M, lGJ = lChJ.geom;
    assert.ok(lGJ && lMJ && lMJ.ser.length === 8, 'LINK 总览应已渲染 8 条序列');
    let jIx = -1, jS = null;
    for (let i2 = 0; i2 < lMJ.cats.length && jIx < 0; i2++) {
      let cnt = 0;
      for (const s of lMJ.ser) if (!s.ga && !s.bline && s.vals[i2] != null) cnt++;
      const tl = lMJ.ser.filter((s) => s.kind === 'target' && s.ty === 'L' && s.vals[i2] != null)[0];
      if (tl && cnt >= 2) { jIx = i2; jS = tl; }
    }
    assert.ok(jIx >= 0 && jS, '应找到多序列同列且含 Target L-Band 点的横坐标');
    const jX = lGJ.X(jIx), jY = lGJ.Y(jS.vals[jIx]);
    poke(lChJ, jX, jY);
    await sleep(80);
    assert.strictEqual(lChJ.tip.style.display, 'block', '悬浮数据点应显示悬浮提示');
    assert.strictEqual(lChJ.hser, lMJ.ser.indexOf(jS), '悬浮 Target L-Band 点应命中该序列');
    assert.ok(lChJ.tip.querySelectorAll('.tiprow').length >= 2, '提示应展示同列多条序列供区分');
    let actsJ = lChJ.tip.querySelectorAll('.tiprow.act');
    assert.strictEqual(actsJ.length, 1, '提示中应有且仅有 1 行特殊背景高亮当前数据点');
    assert.ok(actsJ[0].textContent.indexOf(dispJ(jS, lMJ, jIx)) >= 0 && actsJ[0].textContent.indexOf(utilM.fmt(jS.vals[jIx])) >= 0, '高亮行应匹配当前悬浮数据点 ' + dispJ(jS, lMJ, jIx));
    const wantBg = 'background:' + utilM.rgba(theme.fc('tg'), 0.16);
    assert.ok((actsJ[0].getAttribute('style') || '').indexOf(wantBg) >= 0, '高亮行应带特殊背景 ' + wantBg);
    assert.ok([...lChJ.tip.querySelectorAll('.tiprow:not(.act)')].every((el2) => !/background:/.test(el2.getAttribute('style') || '')), '非当前数据点行不应带高亮背景');
    /* 13j-2. 图例 hover（指定 C-Band）：同位置命中优先归属当前高亮层 C-Band 数据点，提示高亮行同步切换 */
    const lCrJ = q('#lgr-link .lgd[data-h="C"]');
    lCrJ.dispatchEvent(new window.MouseEvent('mouseenter'));
    await sleep(120);
    strokeLog.length = 0;
    poke(lChJ, jX, jY);
    await sleep(60);
    const stLCJ = strokeLog.join(',');
    assert.ok(stLCJ.indexOf(tgC) >= 0 && stLCJ.indexOf(smC) >= 0, 'hover C-Band 图例时 C-Band 数据点 / 折线应切为 C 图例主色（Target / Sim 均覆盖）');
    assert.ok(stLCJ.indexOf(tgL) < 0 && stLCJ.indexOf(smL) < 0, 'hover C-Band 图例时 L-Band 不应切为 L 图例色');
    const hCJ = lChJ.hser >= 0 ? lMJ.ser[lChJ.hser] : null;
    assert.ok(hCJ && hCJ.ty === 'C' && lChJ.hser !== lMJ.ser.indexOf(jS), 'hover C-Band 图例后同位置应优先命中 C-Band 数据点（实际 ' + (hCJ && hCJ.nm) + '）');
    actsJ = lChJ.tip.querySelectorAll('.tiprow.act');
    assert.strictEqual(actsJ.length, 1, '图例指定 C-Band 时提示仍应仅有 1 行高亮');
    assert.ok(actsJ[0].textContent.indexOf(dispJ(hCJ, lMJ, jIx)) >= 0 && actsJ[0].textContent.indexOf(utilM.fmt(hCJ.vals[jIx])) >= 0, '图例指定后高亮行应同步为命中 C-Band 序列 ' + dispJ(hCJ, lMJ, jIx));
    lCrJ.dispatchEvent(new window.MouseEvent('mouseleave'));
    await sleep(120);
    /* 13j-3. 点击锁定 C-Band：命中与高亮规则同图例 hover；再次点击取消并移出画布隐藏提示 */
    lCrJ.click();
    await sleep(140);
    assert.strictEqual(S().hlT, 'C', '点击 C-Band 图例应锁定 S.hlT=C');
    poke(lChJ, jX, jY);
    await sleep(60);
    strokeLog.length = 0;
    lChJ.render();
    const stLJ = strokeLog.join(',');
    assert.ok(stLJ.indexOf(tgC) >= 0 && stLJ.indexOf(smC) >= 0, '点击锁定 C-Band 时 C-Band 数据点 / 折线应保持 C 图例主色');
    assert.ok(stLJ.indexOf(tgL) < 0 && stLJ.indexOf(smL) < 0, '点击锁定 C-Band 时 L-Band 不应切为 L 图例色');
    const hCJ2 = lChJ.hser >= 0 ? lMJ.ser[lChJ.hser] : null;
    assert.ok(hCJ2 && hCJ2.ty === 'C' && hCJ2.nm === hCJ.nm, '锁定 C-Band 后命中应与图例 hover 一致');
    actsJ = lChJ.tip.querySelectorAll('.tiprow.act');
    assert.strictEqual(actsJ.length, 1, '锁定 C-Band 时提示仍应仅有 1 行高亮');
    assert.ok(actsJ[0].textContent.indexOf(dispJ(hCJ2, lMJ, jIx)) >= 0, '锁定 C-Band 后高亮行应对应命中的 C-Band 数据点 ' + dispJ(hCJ2, lMJ, jIx));
    lCrJ.click();
    await sleep(140);
    assert.strictEqual(S().hlT, null, '再次点击应取消 S.hlT');
    leaveCv(lChJ);
    await sleep(40);
    assert.strictEqual(lChJ.tip.style.display, 'none', '移出画布后提示应隐藏');
    /* 13j-4. All KEYs 超 12 行截断：命中行原排位在 12 行之后，仍应置顶并高亮展示 */
    doc.getElementById('ka').click();
    await sleep(260);
    const lAJ = kernel.CH['link'], aMJ = lAJ.M, aGJ = lAJ.geom;
    assert.strictEqual(aMJ.ser.length, 72, 'All KEYs 后 LINK 应有 72 条序列');
    const tC5J = aMJ.ser.filter((s) => s.nm === 'T·k5·C-Band')[0];
    assert.ok(tC5J, 'All KEYs 后应包含 T·k5·C-Band');
    let aIxJ = -1;
    for (let i2 = 0; i2 < aMJ.cats.length && aIxJ < 0; i2++) {
      if (tC5J.vals[i2] == null) continue;
      const y0 = aGJ.Y(tC5J.vals[i2]);
      if (y0 < aGJ.pyT + 1 || y0 > aGJ.pyT + aGJ.ph - 1) continue;
      let cntL = 0, nearL = false;
      for (const s of aMJ.ser) {
        if (s.ty !== 'L' || s.vals[i2] == null) continue;
        cntL++;
        if (Math.abs(aGJ.Y(s.vals[i2]) - y0) <= 2.5) nearL = true;
      }
      if (cntL >= 12 && !nearL) aIxJ = i2;
    }
    assert.ok(aIxJ >= 0, '应找到 L 行数 ≥12 且与 C 目标点纵向分离的横坐标');
    let allRowsJ = 0;
    for (const s of aMJ.ser) if (!s.ga && !s.bline && s.vals[aIxJ] != null) allRowsJ++;
    assert.ok(allRowsJ > 12, 'All KEYs 该列提示数据行应超过 12 行，实际 ' + allRowsJ);
    poke(lAJ, aGJ.X(aIxJ), aGJ.Y(tC5J.vals[aIxJ]));
    await sleep(80);
    const aSelJ = lAJ.hser >= 0 ? aMJ.ser[lAJ.hser] : null;
    assert.ok(aSelJ && aSelJ.ty === 'C' && aSelJ.kind === 'target', 'All KEYs 重叠区悬浮应命中最近的 Target C 数据点（实际 ' + (aSelJ && aSelJ.nm) + '）');
    const aRowsJ = lAJ.tip.querySelectorAll('.tiprow');
    assert.strictEqual(aRowsJ.length, 12, '提示最多展示 12 行数据点');
    assert.strictEqual(lAJ.tip.querySelectorAll('.tiprow.act').length, 1, '截断时当前数据点仍应高亮且仅 1 行');
    assert.ok(aRowsJ[0].classList.contains('act'), '当前数据点行应置顶展示在提示首行');
    assert.ok(aRowsJ[0].textContent.indexOf(dispJ(aSelJ, aMJ, aIxJ)) >= 0 && aRowsJ[0].textContent.indexOf(utilM.fmt(aSelJ.vals[aIxJ])) >= 0, '置顶高亮行应匹配当前命中序列 ' + dispJ(aSelJ, aMJ, aIxJ));
    assert.ok(/…\s*\d+/.test(lAJ.tip.textContent), '提示应保留其余行省略计数');
    leaveCv(lAJ);
    await sleep(40);
    q('#gkey .pill[data-y="5"]').click();
    await sleep(260);
    assert.strictEqual(S().keys.join(','), '5', '应恢复单 KEY +5');
    /* 13j-5. OCM 图：悬停数据点高亮对应行（含元信息子行） */
    const ocCJ = kernel.CH['ocm'], oMJ = ocCJ.M, oGJ = ocCJ.geom;
    assert.ok(oGJ && oMJ && oMJ.ser.length > 0, 'OCM 图应已渲染');
    let oIxJ = -1, oPickJ = null;
    for (let i2 = 0; i2 < oMJ.cats.length && oIxJ < 0; i2++) {
      if (!(oMJ.meta && oMJ.meta[i2] && oMJ.meta[i2].band)) continue;
      for (const s of oMJ.ser) {
        if (s.ga || s.vals[i2] == null) continue;
        const yy = oGJ.Y(s.vals[i2]);
        if (!(yy > oGJ.pyT + 2 && yy < oGJ.pyT + oGJ.ph - 2)) continue;
        oIxJ = i2; oPickJ = s; break;
      }
    }
    assert.ok(oIxJ >= 0 && oPickJ, '应找到 OCM 可悬浮数据点');
    strokeLog.length = 0;
    poke(ocCJ, oGJ.X(oIxJ), oGJ.Y(oPickJ.vals[oIxJ]));
    await sleep(80);
    assert.strictEqual(ocCJ.tip.style.display, 'block', 'OCM 悬浮数据点应显示提示');
    assert.ok(ocCJ.hser >= 0, 'OCM 悬浮应命中数据点');
    const oSelJ = oMJ.ser[ocCJ.hser];
    const stOCJ = strokeLog.join(',');
    assert.ok(stOCJ.indexOf(oSelJ.c) >= 0, 'OCM 画布 hover 命中折线应保持当前状态默认色 ' + oSelJ.c);
    if (oSelJ.ty === 'C' || oSelJ.ty === 'L') assert.ok(stOCJ.indexOf(theme.tc(oSelJ.ty)) < 0, 'OCM 画布 hover 不应把命中折线 / 数据点切为 ' + oSelJ.ty + '-Band 图例主色');
    const oActJ = ocCJ.tip.querySelectorAll('.tiprow.act');
    assert.strictEqual(oActJ.length, 1, 'OCM 提示应仅有 1 行高亮当前数据点');
    assert.ok(oActJ[0].textContent.indexOf(dispJ(oSelJ, oMJ, oIxJ)) >= 0 && oActJ[0].textContent.indexOf(utilM.fmt(oSelJ.vals[oIxJ])) >= 0, 'OCM 高亮行应对应当前命中序列 ' + dispJ(oSelJ, oMJ, oIxJ));
    assert.ok((oActJ[0].getAttribute('style') || '').indexOf('background:rgba(') >= 0, 'OCM 高亮行应带特殊背景');
    leaveCv(ocCJ);
    await sleep(40);
    /* 13j-6. OSNR 四线图与全信道图：悬浮数据点高亮对应行（展示统一特殊标记名） */
    const o4CJ = kernel.CH['osnr'], o4MJ = o4CJ.M, o4GJ = o4CJ.geom;
    let o4IxJ = -1, o4PickJ = null, o4IsoJ = false;
    for (let i2 = 0; i2 < o4MJ.cats.length && o4IxJ < 0; i2++) {
      for (const s of o4MJ.ser) {
        const v = s.vals[i2]; if (v == null) continue;
        const yy = o4GJ.Y(v);
        if (!(yy > o4GJ.pyT + 2 && yy < o4GJ.pyT + o4GJ.ph - 2)) continue;
        let iso = true;
        for (const s2 of o4MJ.ser) {
          if (s2 === s || s2.vals[i2] == null) continue;
          if (Math.abs(o4GJ.Y(s2.vals[i2]) - yy) <= 6) { iso = false; break; }
        }
        if (iso) { o4PickJ = s; o4IxJ = i2; o4IsoJ = true; break; }
      }
    }
    if (o4IxJ < 0) {
      for (let i2 = 0; i2 < o4MJ.cats.length && o4IxJ < 0; i2++) {
        for (const s of o4MJ.ser) {
          const v = s.vals[i2]; if (v == null) continue;
          const yy = o4GJ.Y(v);
          if (yy > o4GJ.pyT + 2 && yy < o4GJ.pyT + o4GJ.ph - 2) { o4PickJ = s; o4IxJ = i2; break; }
        }
      }
    }
    assert.ok(o4PickJ && o4IxJ >= 0, 'OSNR 四线图应存在可悬浮数据点');
    strokeLog.length = 0;
    poke(o4CJ, o4GJ.X(o4IxJ), o4GJ.Y(o4PickJ.vals[o4IxJ]));
    await sleep(80);
    assert.ok(o4CJ.hser >= 0, 'OSNR 四线图悬浮应命中数据点');
    if (o4IsoJ) assert.strictEqual(o4CJ.hser, o4MJ.ser.indexOf(o4PickJ), 'OSNR 四线图悬浮应命中该孤立数据点 ' + o4PickJ.nm);
    const o4SelJ = o4MJ.ser[o4CJ.hser];
    const o4StJ = strokeLog.join(',');
    assert.ok(o4StJ.indexOf(o4SelJ.c) >= 0, 'OSNR 四线图画布 hover 命中线应保持源色 ' + o4SelJ.c);
    assert.ok(o4StJ.indexOf(lnc(o4SelJ.kind, o4SelJ.ty, 4)) < 0, 'OSNR 四线图画布 hover 不应把命中线切为 ' + o4SelJ.ty + '-Band 图例主色');
    const o4ActJ = o4CJ.tip.querySelectorAll('.tiprow.act');
    assert.strictEqual(o4ActJ.length, 1, 'OSNR 四线图提示应仅有 1 行高亮当前数据点');
    assert.ok(o4ActJ[0].textContent.indexOf(o4SelJ.nm) >= 0 && o4ActJ[0].textContent.indexOf(utilM.fmt(o4SelJ.vals[o4IxJ])) >= 0, 'OSNR 四线图高亮行应对应当前命中序列 ' + o4SelJ.nm);
    leaveCv(o4CJ);
    await sleep(40);
    const fCJ = kernel.CH['osnrf'], fMJ = fCJ.M, fGJ = fCJ.geom;
    const fScJ = fMJ.ser.filter((s) => s.nm === 'S·k5·C-Band')[0];
    assert.ok(fScJ, '全信道图应存在 S·k5·C-Band 序列');
    const fIxJ = fMJ.cats.indexOf('196.05');
    assert.ok(fIxJ >= 0 && fScJ.vals[fIxJ] != null, '全信道图 C 信道 196.05 处应有 S·k5·C-Band 数据点');
    strokeLog.length = 0;
    poke(fCJ, fGJ.X(fIxJ), fGJ.Y(fScJ.vals[fIxJ]));
    await sleep(80);
    assert.strictEqual(fCJ.hser, fMJ.ser.indexOf(fScJ), '全信道图悬浮 196.05 的 Sim C 点应命中 S·k5·C-Band');
    const fStJ = strokeLog.join(',');
    assert.ok(fStJ.indexOf(fScJ.c) >= 0, '全信道图画布 hover 命中线应保持源色 ' + fScJ.c);
    assert.ok(fStJ.indexOf(lnc(fScJ.kind, 'C', 8)) < 0, '全信道图画布 hover 不应把 S·k5·C-Band 切为 C-Band 图例主色');
    const fActJ = fCJ.tip.querySelectorAll('.tiprow.act');
    assert.strictEqual(fActJ.length, 1, '全信道图提示应仅有 1 行高亮当前数据点');
    assert.ok(fActJ[0].textContent.indexOf(dispJ(fScJ, fMJ, fIxJ)) >= 0 && fActJ[0].textContent.indexOf(utilM.fmt(fScJ.vals[fIxJ])) >= 0, '全信道图高亮行应对应当前 C-Band 数据点 ' + dispJ(fScJ, fMJ, fIxJ));
    assert.ok(fCJ.tip.textContent.indexOf('S·k5·') < 0 && fCJ.tip.textContent.indexOf('T·k5·') < 0, '全信道图提示行应展示统一特殊标记名（不应再出现 S·k5· / T·k5· 内部名）');
    leaveCv(fCJ);
    await sleep(40);
    /* 13j-6b. OSNR 全量 Channel λ 图：悬浮 Sim 数据点命中并高亮对应行；提示标题为 网元 · OSNR */
    const mCJ = kernel.CH['osnrm'], mMJ = mCJ.M, mGJ = mCJ.geom;
    assert.ok(mGJ && mMJ && mMJ.ser.length === 20, 'OSNR 全量 Channel λ 图应已渲染 20 条序列');
    let mIxJ = -1, mPickJ = null;
    for (let i2 = 0; i2 < mMJ.cats.length && mIxJ < 0; i2++) {
      for (const s of mMJ.ser) {
        if (s.kind !== 'sim' || s.vals[i2] == null) continue;
        const yy = mGJ.Y(s.vals[i2], s);
        if (yy > mGJ.pyT + 2 && yy < mGJ.pyT + mGJ.ph - 2) { mIxJ = i2; mPickJ = s; break; }
      }
    }
    assert.ok(mIxJ >= 0 && mPickJ, 'OSNR 全量 Channel λ 图应存在可悬浮的 Sim 数据点');
    strokeLog.length = 0;
    poke(mCJ, mGJ.X(mIxJ, mPickJ), mGJ.Y(mPickJ.vals[mIxJ], mPickJ));
    await sleep(80);
    assert.strictEqual(mCJ.tip.style.display, 'block', 'OSNR 全量 Channel λ 图悬浮数据点应显示提示');
    assert.ok(mCJ.hser >= 0, 'OSNR 全量 Channel λ 图悬浮应命中数据点');
    const mSelJ = mMJ.ser[mCJ.hser];
    assert.strictEqual(mSelJ.kind, 'sim', '全量 Channel λ 图样例仅 Sim 有值，悬浮应命中 Sim 序列（实际 ' + mSelJ.nm + '）');
    assert.ok(mCJ.tip.textContent.indexOf(mMJ.cats[mIxJ] + ' · OSNR') >= 0, '全量 Channel λ 图提示标题应为 ' + mMJ.cats[mIxJ] + ' · OSNR');
    const mStJ = strokeLog.join(',');
    assert.ok(mStJ.indexOf(mSelJ.c) >= 0, '全量 Channel λ 图画布 hover 命中线应保持当前信道色阶 ' + mSelJ.c);
    const mActJ = mCJ.tip.querySelectorAll('.tiprow.act');
    assert.strictEqual(mActJ.length, 1, '全量 Channel λ 图提示应仅有 1 行高亮当前数据点');
    assert.ok(mActJ[0].textContent.indexOf(dispJ(mSelJ, mMJ, mIxJ)) >= 0 && mActJ[0].textContent.indexOf(utilM.fmt(mSelJ.vals[mIxJ])) >= 0, '全量 Channel λ 图高亮行应对应当前命中序列 ' + dispJ(mSelJ, mMJ, mIxJ));
    /* 错位信道点精确命中：在每个信道的实际错开坐标（默认纵向：列中心 + yo 偏移）悬停，应命中对应信道的 Sim 序列并同步高亮行 */
    const mSimPts = mMJ.ser.filter((s) => s.kind === 'sim' && s.vals[mIxJ] != null);
    assert.ok(mSimPts.length >= 2, '该网元列应有多个 Sim 信道点用于验证错位命中');
    for (const s of mSimPts) {
      poke(mCJ, mGJ.X(mIxJ, s), mGJ.Y(s.vals[mIxJ], s));
      await sleep(30);
      assert.strictEqual(mCJ.hser, mMJ.ser.indexOf(s), '错位后应在 ' + s.nm + ' 的点坐标精确命中该信道（实际 ' + (mCJ.hser >= 0 ? mMJ.ser[mCJ.hser].nm : 'none') + '）');
    }
    const mActP = mCJ.tip.querySelectorAll('.tiprow.act');
    assert.strictEqual(mActP.length, 1, '错位点悬停后提示仍应仅有 1 行高亮');
    assert.ok(mActP[0].textContent.indexOf(dispJ(mSimPts[mSimPts.length - 1], mMJ, mIxJ)) >= 0, '高亮行应切换到最后一个错位信道 ' + dispJ(mSimPts[mSimPts.length - 1], mMJ, mIxJ));
    /* OSNR λ 图提示行序跟随点的空间排列：纵向（默认 · 自下而上由小到大）→ 列表自上而下由大到小，悬停顶部点高亮首行、底部点高亮末行；横向（自左向右由小到大）→ 列表由上到下由小到大 */
    const mLamCh = (ch2) => [...ch2.tip.querySelectorAll('.tiprow')].map((el2) => { const mm2 = / (\d{3}\.\d{2})/.exec(el2.textContent); return mm2 ? parseFloat(mm2[1]) : NaN; });
    assert.deepStrictEqual(mLamCh(mCJ), [196.05, 194.85, 193.65, 192.6, 191.4, 190.8, 189.6, 188.4, 187.35, 186.15], 'OSNR λ 纵向排列提示行应自上而下由大到小（与图上自下而上由小到大的信道顺序一致）');
    const mLamTopR = mCJ.tip.querySelectorAll('.tiprow');
    assert.ok(mLamTopR[0].classList.contains('act') && mLamTopR[0].textContent.indexOf('196.05') >= 0, '纵向悬停最上方信道点（196.05）应高亮提示首行');
    poke(mCJ, mGJ.X(mIxJ, mSimPts[0]), mGJ.Y(mSimPts[0].vals[mIxJ], mSimPts[0]));
    await sleep(30);
    const mLamBotR = mCJ.tip.querySelectorAll('.tiprow');
    assert.ok(mLamBotR[mLamBotR.length - 1].classList.contains('act') && mLamBotR[mLamBotR.length - 1].textContent.indexOf('186.15') >= 0, '纵向悬停最下方信道点（186.15）应高亮提示末行');
    leaveCv(mCJ);
    await sleep(40);
    assert.strictEqual(mCJ.tip.style.display, 'none', '全量 Channel λ 图移出画布后提示应隐藏');
    q('#lgr-osnrm .lgd.lamc[data-lo="h"]').click();
    await sleep(320);
    assert.strictEqual(S().lamOrient, 'h', '提示行序测试应切换到横向排列');
    const mChH = kernel.CH['osnrm'], mGH = mChH.geom, mMH = mChH.M;
    const mIxH = mMH.cats.indexOf(mMJ.cats[mIxJ]);
    assert.ok(mIxH >= 0, '横向排列后应保留同一网元列');
    const mSimH = mMH.ser.filter((s) => s.kind === 'sim' && s.vals[mIxH] != null);
    assert.strictEqual(mSimH.length, mSimPts.length, '横向排列应保留同一批 Sim 信道系列');
    poke(mChH, mGH.X(mIxH, mSimH[mSimH.length - 1]), mGH.Y(mSimH[mSimH.length - 1].vals[mIxH], mSimH[mSimH.length - 1]));
    await sleep(40);
    assert.strictEqual(mChH.hser, mMH.ser.indexOf(mSimH[mSimH.length - 1]), '横向排列应命中最大信道（最右侧）点 ' + mSimH[mSimH.length - 1].nm);
    assert.deepStrictEqual(mLamCh(mChH), [186.15, 187.35, 188.4, 189.6, 190.8, 191.4, 192.6, 193.65, 194.85, 196.05], 'OSNR λ 横向排列提示行应自上而下由小到大（与图上自左向右由小到大的信道顺序一致）');
    const mLamHR = mChH.tip.querySelectorAll('.tiprow');
    assert.ok(mLamHR[mLamHR.length - 1].classList.contains('act') && mLamHR[mLamHR.length - 1].textContent.indexOf('196.05') >= 0, '横向悬停最右侧信道点（196.05）应高亮提示末行');
    poke(mChH, mGH.X(mIxH, mSimH[0]), mGH.Y(mSimH[0].vals[mIxH], mSimH[0]));
    await sleep(40);
    const mLamHL = mChH.tip.querySelectorAll('.tiprow');
    assert.ok(mLamHL[0].classList.contains('act') && mLamHL[0].textContent.indexOf('186.15') >= 0, '横向悬停最左侧信道点（186.15）应高亮提示首行');
    leaveCv(mChH);
    await sleep(40);
    assert.strictEqual(mChH.tip.style.display, 'none', '横向排列测试后移出画布提示应隐藏');
    q('#lgr-osnrm .lgd.lamc[data-lo="v"]').click();
    await sleep(320);
    assert.strictEqual(S().lamOrient, 'v', '提示行序测试结束应切回默认纵向');
    assert.strictEqual(lChJ.err, null, '13j 收尾 LINK 图重绘不应出错');
    assert.strictEqual(ocCJ.err, null, '13j 收尾 OCM 图重绘不应出错');
    assert.strictEqual(o4CJ.err, null, '13j 收尾 OSNR 四线图重绘不应出错');
    assert.strictEqual(fCJ.err, null, '13j 收尾 OSNR 全信道图重绘不应出错');
    assert.strictEqual(mCJ.err, null, '13j 收尾 OSNR 全量 Channel λ 图重绘不应出错');
    ok('悬浮提示当前数据点高亮：悬停 / 图例指定 / 点击锁定确定的命中点对应行加特殊背景 · 其余行不标 · 超 12 行截断时命中行置顶保留 · 提示行名统一为 Target|Sim C-Band|L-Band <频率> · k<N> · 覆盖 LINK / OCM / OSNR 四线 / 全信道图 / 全量 Channel λ 图');

    /* 13k. 画布 hover 数据点 / 折线不改系列颜色：保持当前状态默认色（默认 Target / Sim 源色，Multi 开启时保持 Multi 专属色阶）；仅图例 hover / 点击锁定时才按图例分类色（C / L / Port）着色 */
    assert.strictEqual(S().hlT, null, '进入 13k 前不应锁定波段图例');
    assert.strictEqual(S().multi, false, '进入 13k 前 Multi 应关闭');
    const lChK = kernel.CH['link'], lMK = lChK.M, lGK = lChK.geom;
    /* 13j-4 切换 All KEYs 并恢复后 M 可能已重建，按名称与横坐标重新定位当前序列对象 */
    const kCatJ = lMJ.cats[jIx], kSerJ = lMK.ser.filter((s) => s.nm === jS.nm)[0];
    const kIxJ = lMK.cats.indexOf(kCatJ), kXJ = lGK.X(kIxJ), kYJ = lGK.Y(kSerJ.vals[kIxJ]);
    assert.ok(kSerJ && kIxJ >= 0, '应定位到当前 LINK 序列与横坐标');
    /* 13k-1. 默认态（无图例指定）悬浮 Target 数据点：不给命中序列套 C / L 图例色，保持源色 */
    strokeLog.length = 0;
    poke(lChK, kXJ, kYJ);
    await sleep(80);
    assert.strictEqual(lChK.hser, lMK.ser.indexOf(kSerJ), '悬浮 Target L-Band 数据点仍应命中该序列');
    const kSt1 = strokeLog.join(',');
    assert.ok(kSt1.indexOf(tgC) < 0 && kSt1.indexOf(tgL) < 0 && kSt1.indexOf(smC) < 0 && kSt1.indexOf(smL) < 0, '悬浮 Target 数据点不应把折线 / 数据点切成 C-Band / L-Band 图例色');
    assert.ok(kSt1.indexOf(kSerJ.c) >= 0, '悬浮 Target 数据点应保持默认源色 ' + kSerJ.c);
    /* 13k-2. 默认态悬浮 Sim 数据点：保持 Sim 源色（虚线 / 空心点），提示高亮行背景也为 Sim 源色 */
    let kSimIx = -1, kSimS = null;
    for (let i2 = 0; i2 < lMK.cats.length && kSimIx < 0; i2++) {
      for (const s of lMK.ser) {
        if (s.kind !== 'sim' || s.bline || s.vals[i2] == null) continue;
        const yy = lGK.Y(s.vals[i2]);
        if (!(yy > lGK.pyT + 2 && yy < lGK.pyT + lGK.ph - 2)) continue;
        let iso = true;
        for (const s2 of lMK.ser) {
          if (s2 === s || s2.bline || s2.vals[i2] == null) continue;
          if (Math.abs(lGK.Y(s2.vals[i2]) - yy) <= 4) { iso = false; break; }
        }
        if (iso) { kSimIx = i2; kSimS = s; break; }
      }
    }
    assert.ok(kSimS && kSimIx >= 0, '应找到与其它序列纵向分离的 Sim 数据点');
    leaveCv(lChK);
    await sleep(40);
    strokeLog.length = 0;
    poke(lChK, lGK.X(kSimIx), lGK.Y(kSimS.vals[kSimIx]));
    await sleep(80);
    assert.strictEqual(lChK.hser, lMK.ser.indexOf(kSimS), '悬浮 Sim 数据点应命中该序列 ' + kSimS.nm);
    const kSt2 = strokeLog.join(',');
    assert.ok(kSt2.indexOf(tgC) < 0 && kSt2.indexOf(tgL) < 0 && kSt2.indexOf(smC) < 0 && kSt2.indexOf(smL) < 0, '悬浮 Sim 数据点不应把虚线 / 空心点切成 C-Band / L-Band 图例色');
    assert.ok(kSt2.indexOf(kSimS.c) >= 0, '悬浮 Sim 数据点应保持默认源色 ' + kSimS.c);
    const kSimAct = lChK.tip.querySelectorAll('.tiprow.act');
    assert.strictEqual(kSimAct.length, 1, '悬浮 Sim 数据点时提示应仅高亮 1 行');
    assert.ok((kSimAct[0].getAttribute('style') || '').indexOf('background:' + utilM.rgba(theme.fc('sm'), 0.16)) >= 0, 'Sim 高亮行背景应为 Sim 源色，而非波段图例色');
    leaveCv(lChK);
    await sleep(40);
    /* 13k-3. 默认态悬浮折线中段（不贴近任何数据点，命中折线回退）：保持当前状态默认色 */
    const segDK = (px, py, x1, y1, x2, y2) => {
      const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
      let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
    };
    let kLine = null;
    for (let i2 = 1; i2 < lMK.cats.length && !kLine; i2++) {
      for (const s of lMK.ser) {
        if (s.bline || !s.sym || s.vals[i2 - 1] == null || s.vals[i2] == null) continue;
        const xa = lGK.X(i2 - 1), xb = lGK.X(i2), ya = lGK.Y(s.vals[i2 - 1]), yb = lGK.Y(s.vals[i2]);
        if (Math.abs(ya - yb) < 60) continue;
        const mx = (xa + xb) / 2, my = (ya + yb) / 2;
        if (!(mx > lGK.pxL + 2 && mx < lGK.pxL + lGK.pw - 2 && my > lGK.pyT + 2 && my < lGK.pyT + lGK.ph - 2)) continue;
        let nearPt = false, nearLn = false;
        for (const s2 of lMK.ser) {
          if (s2.bline) continue;
          if (s2.vals[i2] != null && Math.abs(lGK.Y(s2.vals[i2]) - my) <= 12) { nearPt = true; break; }
          if (s2 === s) continue;
          for (const jj of [i2 - 1, i2]) {
            if (s2.vals[jj] == null || s2.vals[jj + 1] == null) continue;
            if (segDK(mx, my, lGK.X(jj), lGK.Y(s2.vals[jj]), lGK.X(jj + 1), lGK.Y(s2.vals[jj + 1])) <= 7) { nearLn = true; break; }
          }
          if (nearLn) break;
        }
        if (!nearPt && !nearLn) { kLine = { i: i2, s: s, x: mx, y: my }; break; }
      }
    }
    assert.ok(kLine, '应找到可命中折线中段且不贴近数据点的位置');
    strokeLog.length = 0;
    poke(lChK, kLine.x, kLine.y);
    await sleep(80);
    assert.strictEqual(lChK.hser, lMK.ser.indexOf(kLine.s), '悬浮折线中段应命中该折线 ' + kLine.s.nm);
    const kSt3 = strokeLog.join(',');
    assert.ok(kSt3.indexOf(tgC) < 0 && kSt3.indexOf(tgL) < 0 && kSt3.indexOf(smC) < 0 && kSt3.indexOf(smL) < 0, '悬浮折线时不应把折线 / 数据点切成 C-Band / L-Band 图例色');
    assert.ok(kSt3.indexOf(kLine.s.c) >= 0, '悬浮折线应保持当前状态默认色 ' + kLine.s.c);
    leaveCv(lChK);
    await sleep(40);
    /* 13k-4. Multi 开启时悬浮数据点：保持该线 Multi 专属色阶与提示高亮行一致，不套波段图例色 */
    const kMulBtn = q('#lgr-link .lgd.multc');
    assert.ok(kMulBtn, 'LINK 图例应有 Multi 按钮');
    kMulBtn.click();
    await sleep(320);
    assert.strictEqual(S().multi, true, '点击 Multi 应开启 S.multi=true');
    const lChKM = kernel.CH['link'], lMKM = lChKM.M, lGKM = lChKM.geom;
    const jSM = lMKM.ser.filter((s) => s.nm === kSerJ.nm)[0];
    assert.ok(jSM, 'Multi 开启后仍应存在 ' + kSerJ.nm);
    const kMIx = lMKM.cats.indexOf(kCatJ);
    assert.ok(kMIx >= 0, '应能定位同一横坐标列');
    strokeLog.length = 0;
    poke(lChKM, lGKM.X(kMIx), lGKM.Y(jSM.vals[kMIx]));
    await sleep(80);
    assert.strictEqual(lChKM.hser, lMKM.ser.indexOf(jSM), 'Multi 开启后悬浮同一点仍应命中原序列');
    const kMultCol = kernel.multiCol(jSM.kind, jSM.ty, jSM.ki, jSM.sub);
    const kStM = strokeLog.join(',');
    assert.ok(kStM.indexOf(kMultCol) >= 0, 'Multi 开启时悬浮数据点应保持该线 Multi 专属色阶 ' + kMultCol);
    assert.ok(kStM.indexOf(tgC) < 0 && kStM.indexOf(tgL) < 0 && kStM.indexOf(smC) < 0 && kStM.indexOf(smL) < 0, 'Multi 开启时悬浮数据点不应切成 C-Band / L-Band 图例色');
    const kMAct = lChKM.tip.querySelectorAll('.tiprow.act');
    assert.strictEqual(kMAct.length, 1, 'Multi 悬浮提示应仅高亮 1 行');
    assert.ok((kMAct[0].getAttribute('style') || '').indexOf('background:' + utilM.rgba(kMultCol, 0.16)) >= 0, 'Multi 高亮行背景应使用该线 Multi 色阶');
    leaveCv(lChKM);
    await sleep(40);
    kMulBtn.click();
    await sleep(320);
    assert.strictEqual(S().multi, false, '测试结束应关闭 Multi');
    /* 13k-5. Port 图例 hover：仅 Port 数据点 / 折线按 Port 图例紫着色（C / L 子波段微调），C / L 数据点保持源色 */
    assert.ok(S().types.indexOf('PORT') >= 0, 'Port 类型应处于启用状态');
    const kPortBtn = q('#lgr-link .lgd[data-h="PORT"]');
    assert.ok(kPortBtn, 'LINK 图例应有 Port 按钮');
    kPortBtn.dispatchEvent(new window.MouseEvent('mouseenter'));
    await sleep(120);
    strokeLog.length = 0;
    kernel.CH['link'].render();
    const kStP = strokeLog.join(',');
    assert.ok(kStP.indexOf(lnc('target', 'PORT', 8, 'C')) >= 0 && kStP.indexOf(lnc('target', 'PORT', 8, 'L')) >= 0, 'hover Port 图例应把 Target Port（C / L）切为 Port 图例紫色');
    assert.ok(kStP.indexOf(lnc('sim', 'PORT', 8, 'C')) >= 0 && kStP.indexOf(lnc('sim', 'PORT', 8, 'L')) >= 0, 'hover Port 图例应把 Sim Port（C / L）切为 Port 图例紫色');
    assert.ok(kStP.indexOf(tgC) < 0 && kStP.indexOf(smL) < 0, 'hover Port 图例不应把 C / L 数据点切为波段图例色');
    kPortBtn.dispatchEvent(new window.MouseEvent('mouseleave'));
    await sleep(120);
    assert.strictEqual(lChKM.err, null, '13k 收尾 LINK 图重绘不应出错');
    assert.strictEqual(kernel.CH['ocm'].err, null, '13k 收尾 OCM 图重绘不应出错');
    assert.strictEqual(kernel.CH['osnr'].err, null, '13k 收尾 OSNR 四线图重绘不应出错');
    assert.strictEqual(kernel.CH['osnrf'].err, null, '13k 收尾 OSNR 全信道图重绘不应出错');
    assert.strictEqual(kernel.CH['osnrm'].err, null, '13k 收尾 OSNR 全量 Channel λ 图重绘不应出错');
    ok('悬浮数据点 / 折线保持当前状态颜色：默认 Target 蓝实线实心 / Sim 橙虚线空心 · Multi 保持专属色阶 · 仅图例 hover / 点击锁定时 C / L / Port 才切为图例分类色（覆盖 LINK / OCM / OSNR 四线 / 全信道图 / 全量 Channel λ 图）');

    /* 13l. Data Table（#dtbl）补充 OSNR 全量频率 λ × 网元 S1–S6 表：默认源 Sim · 10 λ × 6 NE = 60 行 · NE 筛选 / 搜索 · 编辑联动 OSNR λ 图 · Restore 还原 */
    const dsel = doc.getElementById('ds'), dqEl = doc.getElementById('dq'), dmSel = doc.getElementById('dm'), dneSel = doc.getElementById('dne');
    assert.strictEqual(dsel.value, 'sm', 'DataTable 默认源应为 Sim（sm）');
    const dtRowsNow = () => qa('#dtbl tbody tr');
    const dtRowInfo = (tr) => { const tds = [...tr.querySelectorAll('td')]; return { ne: tds[0].textContent.trim(), mo: tds[1].textContent.trim(), nm: tds[2].textContent.trim(), mt: tds[3].textContent.trim(), band: tds[4].textContent.trim(), slot: tds[5].textContent.trim(), ev: [...tr.querySelectorAll('.ev')] }; };
    /* 筛选 NE=S6：采样行 + OSNR 全量 λ 10 行（186.15→196.05 升序 · L×5 + C×5 · MO=OCH / metric=OSNR / slot=OSNR） */
    dneSel.value = 'S6';
    dneSel.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(80);
    const s6OsnTrs = dtRowsNow().filter((tr) => { const ev0 = tr.querySelector('.ev'); return !!ev0 && ev0.dataset.k.charAt(0) === 'n'; });
    assert.strictEqual(s6OsnTrs.length, 10, 'NE=S6 应显示 10 行 OSNR 全量 λ，实际 ' + s6OsnTrs.length);
    const s6OsnInfo = s6OsnTrs.map(dtRowInfo);
    assert.deepStrictEqual(s6OsnInfo.map((r) => r.nm), ['OCH-1-1-L1', 'OCH-1-1-L1', 'OCH-1-1-L1', 'OCH-1-1-L1', 'OCH-1-1-L1', 'OCH-1-3-L1', 'OCH-1-3-L1', 'OCH-1-3-L1', 'OCH-1-3-L1', 'OCH-1-3-L1'], 'OSNR 行 name 应为 S6 OSNR 源表真实端口名（前 5 个 L 信道 OCH-1-1-L1 · 后 5 个 C 信道 OCH-1-3-L1，频率升序）');
    assert.deepStrictEqual(s6OsnInfo.map((r) => r.band), ['L', 'L', 'L', 'L', 'L', 'C', 'C', 'C', 'C', 'C'], 'OSNR 行 band 应为 L×5 + C×5');
    const osnSlots = ['186.15', '187.35', '188.40', '189.60', '190.80', '191.40', '192.60', '193.65', '194.85', '196.05'].map((x2) => 'OSNR ' + x2);
    assert.ok(s6OsnInfo.every((r, i2) => r.ne === 'S6' && r.mo === 'OCH' && r.mt === 'OSNR' && r.slot === osnSlots[i2]), 'OSNR 行应为 NE=S6 · MO=OCH · metric=OSNR · slot=OSNR 频率（频率升序）');
    const s6Last = s6OsnInfo[9];
    assert.strictEqual(s6Last.ev[8].value, '29.06', 'Sim S6 OCH-1-3-L1 OSNR 196.05 +5 值应为 29.06，实际 ' + s6Last.ev[8].value);
    assert.deepStrictEqual(s6Last.ev.slice(0, 8).map((i2) => i2.value), ['', '', '', '', '', '', '', ''], 'OSNR 196.05 仅 +5 有值，其余 KEY 应为空');
    /* 全量 λ × 全网元：清空 NE、搜索 osnr → 62 行（60 行 OSNR λ + 2 行 S6 OSNR 采样）；首屏 60 行需展开后核对 60 行 OSNR λ × 6 NE */
    dneSel.value = '';
    dneSel.dispatchEvent(new window.Event('change', { bubbles: true }));
    dqEl.value = 'osnr';
    dqEl.dispatchEvent(new window.Event('input', { bubbles: true }));
    await sleep(80);
    assert.ok(doc.getElementById('dn').textContent.indexOf(' / 62') >= 0, '搜索 osnr 应命中 62 行（60 行 OSNR λ + 2 行 S6 OSNR 采样），实际 ' + doc.getElementById('dn').textContent);
    doc.getElementById('dmore').click();
    await sleep(80);
    const allOsnRows = dtRowsNow();
    const allOsnInfo = allOsnRows.filter((tr) => { const ev0 = tr.querySelector('.ev'); return !!ev0 && ev0.dataset.k.charAt(0) === 'n'; }).map(dtRowInfo);
    assert.strictEqual(allOsnInfo.length, 60, '展开后 OSNR 全量 λ × 网元应显示 60 行（6 NE × 10 λ），实际 ' + allOsnInfo.length);
    assert.deepStrictEqual([...new Set(allOsnInfo.map((r) => r.ne))], ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'], 'OSNR 全量 λ 应覆盖 S1–S6 全部网元');
    assert.strictEqual(allOsnInfo.filter((r) => r.slot === 'OSNR 196.05').length, 6, '每个 λ 应有 6 个网元行');
    /* 编辑 Sim S6 OCH-1-3-L1 OSNR 196.05 +5 → 35.5：写回 DB.osnr 并联动 OSNR λ 图（S·k5·196.05 vals[5]） */
    dneSel.value = 'S6';
    dneSel.dispatchEvent(new window.Event('change', { bubbles: true }));
    dqEl.value = '';
    dqEl.dispatchEvent(new window.Event('input', { bubbles: true }));
    await sleep(80);
    const editEv = q('#dtbl .ev[data-k="n9|S6"][data-i="8"]');
    assert.ok(editEv, '应存在 Sim S6 OCH-1-3-L1 OSNR 196.05 +5 输入框');
    editEv.value = '35.5';
    editEv.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(300);
    const lamSer = (kernel.CH['osnrm'].M.ser || []).filter((s) => s.nm === 'S·k5·196.05')[0];
    assert.ok(lamSer && lamSer.vals[5] === 35.5, '编辑后 OSNR λ 图 Sim S6 196.05 值应联动为 35.5，实际 ' + (lamSer && lamSer.vals[5]));
    assert.strictEqual(kernel.CH['osnrm'].err, null, '编辑 OSNR 行后 OSNR λ 图重绘不应出错');
    /* Restore 还原：表格与图表恢复 29.06 */
    doc.getElementById('drst').click();
    await sleep(300);
    const editAfter = q('#dtbl .ev[data-k="n9|S6"][data-i="8"]');
    assert.ok(editAfter && editAfter.value === '29.06', 'Restore 后 Sim S6 OSNR 196.05 +5 应还原为 29.06，实际 ' + (editAfter && editAfter.value));
    const lamSer2 = (kernel.CH['osnrm'].M.ser || []).filter((s) => s.nm === 'S·k5·196.05')[0];
    assert.ok(lamSer2 && lamSer2.vals[5] === 29.06, 'Restore 后 OSNR λ 图 Sim S6 196.05 值应还原为 29.06，实际 ' + (lamSer2 && lamSer2.vals[5]));
    /* 复位筛选：清空搜索 / NE / 对象（源保持 Sim） */
    dqEl.value = '';
    dqEl.dispatchEvent(new window.Event('input', { bubbles: true }));
    dneSel.value = '';
    dneSel.dispatchEvent(new window.Event('change', { bubbles: true }));
    dmSel.value = '';
    dmSel.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(80);
    assert.ok(doc.getElementById('dn').textContent.indexOf(' / 352') >= 0, '无筛选时明细表总行数应为 352（36 采样 + 60 OSNR λ + 256 OCM），实际 ' + doc.getElementById('dn').textContent);
    ok('Data Table 新增 OSNR 全量频率 λ × 网元 S1–S6 表（Sim/Target 各 60 行 · 频率升序 L→C · 真实端口名 OCH-1-1-L1 / OCH-1-3-L1… · slot=OSNR 频率 · 仅 +5 有值）· NE 筛选 / 搜索 osnr 命中 62 行（60 行 OSNR λ + 2 行 S6 采样）展开后 60 行 · 编辑联动 OSNR λ 图并可 Restore 还原');

    /* 14. 配色面板：4 行颜色控件（数据源 / Port·C·L / S1–S6 背景 / OLS T·S） */
    const bcol = doc.getElementById('bcol');
    const crow = doc.getElementById('crow');
    assert.strictEqual(crow.style.display, 'none', '配色面板默认应收起');
    bcol.click();
    assert.strictEqual(crow.style.display, 'flex', '点击配色按钮后应展开');
    const lines = qa('#crow .crowline');
    assert.strictEqual(lines.length, 4, '配色面板应分 4 行，实际 ' + lines.length);
    const caps = lines.map((l) => l.querySelector('.cap').dataset.k);
    assert.deepStrictEqual(caps, ['src', 'colTy', 'colBg', 'colOls'], '四行标题顺序异常：' + caps.join(','));
    const rows = lines.map((l) => Array.prototype.map.call(l.querySelectorAll('input[type=color]'), (i) => i.dataset.cid));
    assert.deepStrictEqual(rows[0], ['tg', 'sm'], '第 1 行应为 Target / Sim');
    assert.deepStrictEqual(rows[1], ['PORT', 'C', 'L'], '第 2 行应为 Port / C / L');
    assert.deepStrictEqual(rows[2], ['band_S1', 'band_S2', 'band_S3', 'band_S4', 'band_S5', 'band_S6'], '第 3 行应为 S1–S6 背景色');
    assert.deepStrictEqual(rows[3], ['ols_tg', 'ols_sm'], '第 4 行应为 OLS T / S');
    const setCol = (cid, val) => {
      const inp = q('#crow input[data-cid="' + cid + '"]');
      assert.ok(inp, '缺少颜色输入 ' + cid);
      inp.value = val;
      inp.dispatchEvent(new window.Event('input', { bubbles: true }));
    };
    setCol('C', '#123456');
    setCol('band_S2', '#ff0000');
    setCol('ols_tg', '#00ff00');
    await sleep(240);
    assert.strictEqual(S().cols['C'], '#123456', 'Port/C/L 颜色应写入 S.cols');
    assert.strictEqual(S().cols['band_S2'], '#ff0000', 'S2 背景色应写入 S.cols');
    assert.strictEqual(S().cols['ols_tg'], '#00ff00', 'OLS·T 颜色应写入 S.cols');
    assert.strictEqual(theme.tc('C'), '#123456', 'C 颜色应作用于光层绘制');
    assert.ok(theme.bandCol('S2').indexOf('255,0,0') >= 0, 'S2 背景色应作用于绘图背景');
    assert.strictEqual(theme.olsCol('tg'), '#00ff00', 'OLS·T 颜色应作用于拟合线');
    doc.getElementById('crst').click();
    await sleep(240);
    assert.deepStrictEqual(S().cols, {}, '还原配色应清空 S.cols');
    ok('配色面板 4 行 13 色控件 · 自定义色生效并可还原');

    /* 15. dispose 释放资源：监听器 / 定时器 / 画布 / 全局浮层 / 可重挂载 */
    doc.getElementById('fs-link').click();
    await sleep(80);
    assert.ok(doc.body.classList.contains('fs'), '全屏后 body.fs 应生效');
    doc.getElementById('kp').click();
    await sleep(30);
    assert.ok(kernel.PLAY, '播放按钮应启动轮播定时器');
    assert.ok(Object.keys(netWin).some((k) => netWin[k] > 0), '挂载期间应登记 window 监听');
    api.dispose();
    api.dispose(); /* 幂等 */
    assert.strictEqual(doc.getElementById('app').innerHTML, '', 'dispose 后挂载点应清空');
    assert.strictEqual(window.__app, undefined, 'dispose 后 window.__app 应清除');
    assert.strictEqual(doc.getElementById('srctip'), null, 'dispose 后全局 #srctip 应移除');
    assert.ok(!doc.body.classList.contains('fs'), 'dispose 后应移除 body.fs');
    assert.strictEqual(doc.body.style.getPropertyValue('--ols-t'), '', 'dispose 后应移除 OLS 颜色变量');
    assert.strictEqual(doc.body.style.getPropertyValue('--ga-g'), '', 'dispose 后应移除 GA 颜色变量');
    assert.strictEqual(doc.body.style.getPropertyValue('--ltrh'), '', 'dispose 后应移除表格行高变量');
    assert.strictEqual(doc.body.style.getPropertyValue('--otrh'), '', 'dispose 后应移除表格行高变量');
    assert.strictEqual(Object.keys(kernel.CH).length, 0, 'dispose 后图表引用应清空');
    assert.strictEqual(kernel.PLAY, 0, 'dispose 后轮播定时器应停止');
    assert.deepStrictEqual(Object.keys(netWin).filter((k) => netWin[k] !== 0), [], 'dispose 后 window 监听未清干净：' + JSON.stringify(netWin));
    assert.deepStrictEqual(Object.keys(netDoc).filter((k) => netDoc[k] !== 0), [], 'dispose 后 document 监听未清干净：' + JSON.stringify(netDoc));
    const api2 = boot.mount('#app');
    window.__app = api2;
    await sleep(900);
    assert.ok(qa('#app .chart').length >= 23, '重挂载后图表应重建');
    assert.ok(/series|序列/i.test(doc.getElementById('bd-link').textContent), '重挂载后状态栏应恢复');
    assert.strictEqual(qa('#crow .crowline').length, 4, '重挂载后配色面板应重建');
    assert.strictEqual(qa('#otable .gav').length, 32, '重挂载后 GA 表格应重建');
    api2.dispose();
    assert.deepStrictEqual(Object.keys(netWin).filter((k) => netWin[k] !== 0), [], '二次卸载后 window 监听未清干净');
    assert.deepStrictEqual(Object.keys(netDoc).filter((k) => netDoc[k] !== 0), [], '二次卸载后 document 监听未清干净');
    ok('dispose 释放监听/画布/浮层 · 可幂等卸载并可重新挂载');

    /* 16. 无兜底错误 */
    assert.deepStrictEqual(errors, [], '不应触发应用错误横幅：\n' + errors.join('\n'));
    ok('运行期间无任何错误捕获');

    console.log('\nSMOKE PASS · ' + pass.length + ' 项检查全部通过');
  } finally {
    await server.close();
  }
}

main().then(function () {
  process.exit(0);
}).catch(function (e) {
  console.error('\nSMOKE FAIL');
  console.error(e && e.stack || e);
  process.exit(1);
});