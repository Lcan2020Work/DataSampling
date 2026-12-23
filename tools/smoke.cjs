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
  const ctx = new Proxy({}, {
    get: function (target, prop) {
      if (prop === 'canvas') return { width: 960, height: 600 };
      if (prop === 'measureText') return function () { return { width: 10 }; };
      if (prop === 'fillText') return function (txt) { if (txt != null) ftLog.push(String(txt)); };
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return function () { return gradient; };
      if (prop === 'createPattern') return function () { return {}; };
      if (prop === 'getImageData') return function () { return { data: new Uint8ClampedArray(4) }; };
      if (prop === 'getLineDash') return function () { return []; };
      if (prop === 'isPointInPath') return function () { return false; };
      if (prop in target) return target[prop];
      return function () {};
    },
    set: function (target, prop, v) { target[prop] = v; return true; }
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
  return { dom, window, ftLog };
}

async function main() {
  const { window, ftLog } = setupDOM();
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
    assert.ok(charts.length >= 22, '图表卡片数应 >= 22（新增 OSNR 全信道频率图），实际 ' + charts.length);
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
      const bs = labs.map((l) => { const w = measT(l.t); const x1 = l.al === 'center' ? l.x - w / 2 : l.x; return [x1, x1 + w]; });
      for (let i2 = 1; i2 < bs.length; i2++) assert.ok(bs[i2][0] >= bs[i2 - 1][1] - 0.01, tag + ' 频率标签应互不重叠：' + labs[i2 - 1].t + ' / ' + labs[i2].t);
    };
    const layOutW = (W, a, b) => {
      const L = 40, pw = W - L - 20, sp = (b == null ? oCats : b - a), sw = pw / sp, aa = a || 0;
      const Xf = (ix) => L + (ix + 0.5 - aa) / sp * pw;
      return { L, pw, sw, labs: kernel.ocmAxisLabels(ocmM.regs, ocmM.meta, Xf, sw, L, L + pw, measT) };
    };
    const innerCounts = {};
    for (const W of [1882, 1400, 1050]) {
      const o = layOutW(W);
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
    assert.ok(innerCounts[1882] >= innerCounts[1400] && innerCounts[1400] >= innerCounts[1050], '分辨率越高中间频率展示数量不应减少（' + innerCounts[1882] + '/' + innerCounts[1400] + '/' + innerCounts[1050] + '）');
    assert.ok(innerCounts[1882] >= 1, '全宽视图应展示中间频率');
    const zoomV = layOutW(1882, 40, 110);
    checkNoOverlap(zoomV.labs, '局部缩放');
    assert.ok(zoomV.labs.length >= 1, '局部缩放视图应仍有频率标签');
    ok('OCM 横坐标频率：C/L-Band 起止频率贴边固定展示 · 中间按分辨率自适应（' + innerCounts[1882] + '/' + innerCounts[1400] + '/' + innerCounts[1050] + ' 个）· 无重叠');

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
    assert.ok(/289/.test(sdTxt) && /×\s*2\s*(信道|channels)/i.test(sdTxt), '数据说明应显示 289 行/信道 × 2 信道：' + sdTxt);
    assert.strictEqual(kernel.CH['ocm'].M.meta[ocm.M.regs[0].start + 3].f, 196050000, '默认 OCM OCH 频率应为 C 信道 196050000');
    assert.strictEqual(kernel.CH['ocm'].M.cats[ocm.M.regs[0].start + 3], '196.05', '默认 OCM OCH 横坐标应显示 196.05');
    const near = (v, w, tag) => assert.ok(v != null && Math.abs(v - w) < 0.02, tag + ' 应约为 ' + w + '，实际 ' + v);
    const linkM0 = kernel.CH['link'].M;
    assert.strictEqual(linkM0.ch, 196050000, 'LINK M.ch 应跟随当前活动信道（默认 196050000）');
    assert.strictEqual(linkM0.t2.length, 14, 'LINK 应有 14 个位置（S1 OCH … S6 OCH）');
    assert.strictEqual(linkM0.tr, 3, '双波段横坐标最多 3 行标签（OCH / 电层 / 放大器）');
    const ochChT2 = ['OCH 186.15 L', 'OCH 196.05 C'];
    assert.deepStrictEqual(linkM0.t2[0], ochChT2, 'LINK 首列应同时展示 C / L 双波段 OCH 标签（默认顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[13], ochChT2, 'LINK 末列应同时展示 C / L 双波段 OCH 标签（默认顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[1], ['PORT-1-1-1SIG (L)', 'PORT-1-1-2SIG (C)'], 'S1 输入横坐标应同时展示 L / C 电层端口（顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[2], ['PORT-1-1-1A (L)', 'PORT-1-1-2A (C)'], 'S1 输出横坐标应同时展示 L / C 电层端口（顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[3], ['PORT-1-50-M33D33 (L)', 'PORT-1-50-M1D1 (C)'], 'S2 输入横坐标应同时展示 L / C 电层端口（顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[12], ['PORT-1-50-M33D33 (L)', 'PORT-1-50-M1D1 (C)'], 'S5 输出横坐标应同时展示 L / C 电层端口（顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[4], ['AMPLIFIER-1-1-BAL', 'AMPLIFIER-1-1-BAC'], '放大器位置横坐标应保留 L / C 放大器标签（顺序 L→C）');
    assert.deepStrictEqual(linkM0.t2[5], ['PORT-1-1-LINE', 'AMPLIFIER-1-1-BAL', 'AMPLIFIER-1-1-BAC'], '光层 Port 位置横坐标应含光端口 + L / C 放大器（顺序 L→C）');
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
    nearArr(linkM0.ser[4].vals.slice(5, 11), [24.54, 5.24, 24.54, 5.24, 24.54, 5.23], 'Sim Port·C');
    nearArr(linkM0.ser[5].vals.slice(5, 11), [24.53, 5.23, 24.53, 5.23, 24.53, 5.23], 'Sim Port·L');
    nearArr(linkM0.ser[2].vals, [5, 4.63, -0.4, -2.56, 1.1, 21.1, 3.14, 21.11, 3.49, 21.16, 3.37, 21.24, -1.5, -4.49], 'Target L-Band');
    nearArr(linkM0.ser[6].vals, [5.01, 4.71, -0.29, -2.1, 1.05, 21.05, 3.39, 21.05, 3.37, 21.05, 3.4, 21.05, -0.97, -4.26], 'Sim L-Band');
    nearArr(linkM0.ser[3].vals, [5, 4.47, -0.74, -2.8, 2.02, 22.03, 0.62, 22.09, 0.89, 22.14, 1.19, 22.18, 2.2, 0.31], 'Target C-Band');
    nearArr(linkM0.ser[7].vals, [5, 4.71, -0.29, -2.3, 1.96, 21.96, 0.63, 21.96, 0.64, 21.95, 0.58, 21.94, 1.6, -1.62], 'Sim C-Band');
    assert.notStrictEqual(linkM0.ser[2].c, linkM0.ser[3].c, 'L-Band 与 C-Band 曲线颜色应可区分');
    assert.notStrictEqual(linkM0.ser[0].c, linkM0.ser[1].c, 'Port·C 与 Port·L 曲线颜色应可区分');
    /* Δ 矩阵：标题双信道 · 表头双端口 · OCH 双 solo · 电层 C/L 分行 · 光层 Port 双值 P 槽位 */
    const dcap0 = doc.querySelector('#dtable .dcap').textContent;
    assert.ok(dcap0.indexOf('C CH 196.05 / L CH 186.15') >= 0, 'Δ 矩阵标题应同时显示 C CH 196.05 / L CH 186.15：' + dcap0);
    const dTh = qa('#dtable thead th').slice(1);
    assert.strictEqual(dTh.length, 14, 'Δ 矩阵表头应有 14 个位置列');
    const thH2 = (i) => [...dTh[i].querySelectorAll('.h2')].map((x) => x.textContent);
    assert.deepStrictEqual(thH2(0), ['OCH 186.15 L', 'OCH 196.05 C'], 'OCH 表头应同时展示 C / L 双波段 OCH（默认顺序 L→C，与单元格行序一致）');
    assert.deepStrictEqual(thH2(13), ['OCH 186.15 L', 'OCH 196.05 C'], '末列 OCH 表头应同时展示 C / L 双波段 OCH（默认顺序 L→C）');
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
    assert.deepStrictEqual(clTxt(k5Td[4]), ['', 'L −0.05', 'C −0.06'], 'S2 输入放大段应分别展示 L −0.05 / C −0.06');
    assert.deepStrictEqual(clTxt(k5Td[5]), ['P L −0.09/C +0.02', 'L −0.05', 'C −0.07'], 'S2 输出应同时展示光层 Port 双值 P L −0.09/C +0.02（L 先 C 后）与 L/C 放大器行');
    const pp0 = k5Td[5].querySelector('.cl.pp');
    assert.ok(pp0 && pp0.querySelector('b').textContent === 'P', 'Port 槽位应含 <b>P</b> 字母列');
    assert.deepStrictEqual([...pp0.querySelectorAll('.ppb b')].map((b) => b.textContent), ['L', 'C'], 'Port 双值子项应分别带 L / C 波段字母（默认顺序 L→C）');
    assert.strictEqual(pp0.title, 'L: −0.09 · C: +0.02', 'Port 双值 title 应说明 L / C（顺序随展示顺序）：' + (pp0 && pp0.title));
    assert.deepStrictEqual(clTxt(k5Td[6]), ['P L +0.17/C +0.22', 'L +0.25', 'C +0.01'], 'S3 输入应同时展示 Port 双值（带 L/C 字母）与 L/C 放大器行');
    assert.deepStrictEqual(clTxt(k5Td[7]), ['P L −0.06/C 0.00', 'L −0.06', 'C −0.13'], 'S3 输出应同时展示 Port 双值（带 L/C 字母）与 L/C 放大器行');
    assert.deepStrictEqual(clTxt(k5Td[8]), ['P L −0.15/C −0.07', 'L −0.12', 'C −0.25'], 'S4 输入应同时展示 Port 双值（带 L/C 字母）与 L/C 放大器行');
    assert.deepStrictEqual(clTxt(k5Td[9]), ['P L −0.01/C −0.02', 'L −0.11', 'C −0.19'], 'S4 输出应同时展示 Port 双值（带 L/C 字母）与 L/C 放大器行');
    assert.deepStrictEqual(clTxt(k5Td[10]), ['P L −0.13/C −0.09', 'L +0.03', 'C −0.61'], 'S5 输入应同时展示 Port 双值（带 L/C 字母）与 L/C 放大器行');
    assert.deepStrictEqual(clTxt(k5Td[11]), ['', 'L −0.19', 'C −0.24'], 'S5 输出放大段应分别展示 L −0.19 / C −0.24');
    assert.deepStrictEqual(clTxt(k5Td[12]), ['', 'L +0.53', 'C −0.60'], 'S5 输出电层应分别展示 L +0.53 / C −0.60');
    assert.deepStrictEqual(clTxt(k5Td[13]), ['', 'L +0.23', 'C −1.93'], 'S6.OCH 应同时展示 L +0.23 / C −1.93（均带波段字母）');
    const link0Vals = JSON.parse(JSON.stringify(linkM0.ser.map((s) => s.vals)));
    const link0T2 = JSON.parse(JSON.stringify(linkM0.t2));
    const dlt0 = doc.getElementById('dtable').innerHTML;
    const dtSnap = () => qa('#dtbl .ev').map((i) => i.value);
    const dtV0 = dtSnap();
    assert.ok(dtV0.some((v) => v !== ''), '明细表应有数据值');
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
    assert.strictEqual(kernel.CH['ocm'].M.meta[ocm.M.regs[0].start + 3].f, 186150000, 'L 模式 OCM OCH 频率应为 186150000');
    assert.strictEqual(kernel.CH['ocm'].M.cats[ocm.M.regs[0].start + 3], '186.15', 'L 模式 OCM OCH 横坐标应显示 186.15');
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
    ok('双波段常驻 LINK + Δ 矩阵：横坐标双标签（OCH + L 1SIG/1A/M33D33 · C 2SIG/2A/M1D1，默认 L→C）· 8 条曲线（Port·C/L + L/C-Band）· Δ 矩阵 OCH 带 L/C 字母 / 电层 L/C 分行 / Port 双值 P 带 L/C 字母 · 下拉仅联动 OCM/明细/GA');

    /* 13e. OSNR 四线（Target C / Sim C / Target L / Sim L）：折线首尾标记 · 不随 KEY 功率变化 · 仅随 C / L Band 下拉 */
    const osnrCh = kernel.CH['osnr'];
    assert.ok(osnrCh && osnrCh.M && osnrCh.M.ser, 'OSNR 图应已构建');
    const osnrM = osnrCh.M;
    assert.strictEqual(osnrM.kind, 'osnr', 'OSNR 图 kind 应为 osnr');
    assert.deepStrictEqual(osnrM.cats, ['-3', '-2', '-1', '0', '1', '2', '3', '4', '5'], 'OSNR 横轴应为 KEY −3→+5');
    assert.strictEqual(osnrM.ser.length, 4, '默认两源开启时 OSNR 应为 4 条折线，实际 ' + osnrM.ser.length);
    assert.deepStrictEqual(osnrM.ser.map((s) => s.nm), ['Target C', 'Sim C', 'Target L', 'Sim L'], 'OSNR 四线名称应为 Target C / Sim C / Target L / Sim L');
    assert.ok(osnrM.ser.every((s) => s.ep === s.nm), 'OSNR 四线应启用折线首尾标记（ep=系列名）');
    assert.ok(osnrM.ser.every((s) => s.ty === null), 'OSNR 四线不应受 PORT/C/L 图例过滤（ty=null）');
    assert.deepStrictEqual(osnrM.ser.map((s) => s.dash), [null, [8, 4], null, [8, 4]], 'OSNR 四线 Target 实线 / Sim 虚线');
    const rd3 = (a) => a.map((v) => (v == null ? null : Math.round(v * 1000) / 1000));
    const osnrExp = [
      [23.6, 24.5, 25.5, 26.4, 27.2, 28, 28.8, 29.5, 30.1],
      [23.44, 24.26, 25.05, 25.79, 26.46, 27.02, 27.42, 27.63, 27.56],
      [25.7, 26.4, 27.1, 27.8, 28.4, 29, 29.4, 29.8, 30.1],
      [25.52, 26.33, 27.12, 27.87, 28.54, 29.14, 29.63, 29.96, 30.1]
    ];
    osnrM.ser.forEach((s, i2) => assert.deepStrictEqual(rd3(s.vals), osnrExp[i2], s.nm + ' OSNR 数值异常：' + JSON.stringify(rd3(s.vals))));
    assert.strictEqual(osnrM.ser[0].c, theme.fc('tg'), 'Target C 应使用 Target 源色');
    assert.strictEqual(osnrM.ser[1].c, theme.fc('sm'), 'Sim C 应使用 Sim 源色');
    assert.strictEqual(osnrM.ser[2].c, theme.tc('L'), 'Target L 应使用 L-Band 主色');
    assert.notStrictEqual(osnrM.ser[3].c, osnrM.ser[2].c, 'Sim L 应使用与 Target L 不同的深浅色区分');
    assert.strictEqual(osnrCh.err, null, 'OSNR 重绘不应出错');
    assert.strictEqual(qa('#lgr-osnr .lgd').length, 0, 'OSNR 图例行不应包含 PORT/C/L 或源 chips');
    assert.strictEqual(qa('#lgr-osnr .srci').length, 2, 'OSNR 图例行应保留 Target / Sim 源标识');
    /* 绘制验证：强制重绘后 4 条线的首尾标记文本均已写入画布 */
    ftLog.length = 0;
    doc.getElementById('bre').click();
    await sleep(350);
    const osnrTxt = ftLog.join('\n');
    ['Target C', 'Sim C', 'Target L', 'Sim L'].forEach((nm2) => assert.ok(osnrTxt.indexOf(nm2) >= 0, 'OSNR 绘制应在折线首尾标记 ' + nm2));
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
    ok('OSNR 四线 Target C / Sim C / Target L / Sim L：首尾标记 · 数值正确 · 不随 −3→+5 KEY 变化');

    /* 13f. 新增 OSNR 全信道频率图（osnrf）：X=全部信道频率升序（L→C） · 跟随 KEY(−3→+5) · 不随 C / L Band 下拉 */
    const osfCh = kernel.CH['osnrf'];
    assert.ok(osfCh && osfCh.M, '应存在 OSNR 下方的新图 #ch-osnrf');
    assert.strictEqual(osfCh.M.kind, 'osnrAll', '全信道频率图 kind 应为 osnrAll');
    assert.strictEqual(doc.getElementById('card-osnr').nextElementSibling.id, 'card-osnrf', '全信道频率图应紧跟在 OSNR 图下方');
    assert.deepStrictEqual(qa('#grid-osnr .card').map((c) => c.id), ['card-osnr', 'card-osnrf'], '#grid-osnr 应仅含 osnr 与 osnrf 两张卡片');
    assert.deepStrictEqual(osfCh.M.cats, ['186.15', '196.05'], '全信道图横轴应为全部信道频率升序 186.15 / 196.05');
    assert.deepStrictEqual(osfCh.M.t2.map((a) => a[0]), ['L-Band', 'C-Band'], '全信道图第二行应为波段标记 L-Band / C-Band');
    assert.strictEqual(osfCh.M.ser.length, 2, '默认选中 KEY +5 时全信道图应有 2 条线（T/S）');
    assert.deepStrictEqual(osfCh.M.ser.map((s) => s.nm), ['T·k5·OSNR', 'S·k5·OSNR'], '全信道图序列名应为 T·k5·OSNR / S·k5·OSNR');
    assert.deepStrictEqual(rd3(osfCh.M.ser[0].vals), [30.1, 30.1], 'Target 全信道 OSNR 应为 [30.1, 30.1]');
    assert.deepStrictEqual(rd3(osfCh.M.ser[1].vals), [30.1, 27.56], 'Sim 全信道 OSNR 应为 [30.1, 27.56]');
    assert.strictEqual(osfCh.err, null, '全信道图重绘不应出错');
    assert.strictEqual(qa('#lgr-osnrf .lgd').length, 0, '全信道图图例行不应包含 PORT/C/L chips');
    /* 跟随 KEY：All KEYs 后 2 源 × 9 KEY = 18 条线 */
    doc.getElementById('ka').click();
    await sleep(200);
    assert.strictEqual(S().keys.length, 9, 'All KEYs 后 S.keys 应包含 9 个 KEY');
    assert.strictEqual(kernel.CH['osnrf'].M.ser.length, 18, 'All KEYs 后全信道图应有 18 条线（2 源 × 9 KEY）');
    assert.strictEqual(kernel.CH['osnrf'].M.ser[0].nm, 'T·k-3·OSNR', '全信道图应按 KEY 升序从 −3 开始');
    assert.strictEqual(kernel.CH['osnrf'].err, null, 'All KEYs 后全信道图重绘不应出错');
    q('#gkey .pill[data-y="5"]').click();
    await sleep(200);
    assert.strictEqual(kernel.CH['osnrf'].M.ser.length, 2, '切回单 KEY +5 后全信道图应恢复 2 条线');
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
    ok('OSNR 全信道频率图：X=186.15/196.05（L→C） · 默认 T/S 2 线 · KEY All→18 线 · 不随 C / L 下拉切换');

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
    assert.ok(qa('#app .chart').length >= 22, '重挂载后图表应重建');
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