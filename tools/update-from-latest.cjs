/*
 * 从 src/data/latest 读取最新一份采样表，更新 src/data/demo.js 的数据，
 * 重新执行 vite build，并在项目根目录生成可直接分享的单文件 HTML：
 *   Target and Sim Compare <YYYYMMDD-HHmmss>.html
 *
 * 运行：npm run update
 *      （或 node tools/update-from-latest.cjs [--no-build]）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const LATEST_DIR = path.join(ROOT, 'src', 'data', 'latest');
const DEMO_JS = path.join(ROOT, 'src', 'data', 'demo.js');
const DIST_HTML = path.join(ROOT, 'dist', 'index.html');

const NES = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
const MID = ['S2', 'S3', 'S4', 'S5'];
const FREQ = [];
for (let i = 0; i < 32; i++) FREQ.push(186150 + i * 150); /* L 波段 */
for (let i = 0; i < 32; i++) FREQ.push(191400 + i * 150); /* C 波段 */

/* ================= 极简 xlsx 读取（zip + inflateRaw + sheet XML） ================= */

function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 xlsx（zip）文件');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = {};
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('zip 中央目录损坏');
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28);
    const elen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    entries[name] = { method: method, csize: csize, lho: lho };
    off += 46 + nlen + elen + clen;
  }
  return {
    names: Object.keys(entries),
    read: function (name) {
      const e = entries[name];
      if (!e) return null;
      const p = e.lho;
      if (buf.readUInt32LE(p) !== 0x04034b50) throw new Error('zip 本地头损坏：' + name);
      const nlen = buf.readUInt16LE(p + 26);
      const elen = buf.readUInt16LE(p + 28);
      const start = p + 30 + nlen + elen;
      const data = buf.subarray(start, start + e.csize);
      if (e.method === 0) return Buffer.from(data);
      if (e.method === 8) return zlib.inflateRawSync(data);
      throw new Error('不支持的 zip 压缩方式：' + e.method);
    }
  };
}

function unescXml(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, function (_, h) { return String.fromCodePoint(parseInt(h, 16)); })
    .replace(/&#(\d+);/g, function (_, d) { return String.fromCodePoint(parseInt(d, 10)); })
    .replace(/&amp;/g, '&');
}

function colIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref);
  let n = 0;
  for (let i = 0; i < m[1].length; i++) n = n * 26 + (m[1].charCodeAt(i) - 64);
  return n - 1;
}

function parseSheetXml(xml, shared) {
  const rows = [];
  const rowRe = /<row[^>]*>([\s\S]*?)<\/row>|<row[^>]*\/>/g;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const body = rm[1] || '';
    const cells = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    while ((cm = cellRe.exec(body))) {
      const attrs = cm[1] || '';
      const inner = cm[2] || '';
      const refM = /\br="([A-Z]+\d+)"/.exec(attrs);
      const tM = /\bt="([^"]+)"/.exec(attrs);
      const type = tM ? tM[1] : 'n';
      const idx = refM ? colIndex(refM[1]) : cells.length;
      let val = null;
      if (type === 'inlineStr') {
        const parts = [];
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRe.exec(inner))) parts.push(unescXml(tm[1]));
        val = parts.join('');
      } else {
        const vM = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
        if (vM) {
          const raw = unescXml(vM[1]);
          if (type === 's') val = shared[parseInt(raw, 10)];
          else if (type === 'b') val = raw === '1';
          else if (type === 'str' || type === 'e') val = raw;
          else { const num = Number(raw); val = isFinite(num) ? num : raw; }
        } else {
          const tM2 = /<t\b[^>]*>([\s\S]*?)<\/t>/.exec(inner);
          if (tM2) val = unescXml(tM2[1]);
        }
      }
      while (cells.length < idx) cells.push(null);
      cells[idx] = val;
    }
    rows.push(cells);
  }
  return rows;
}

function readXlsx(file) {
  const zip = readZip(fs.readFileSync(file));
  const text = function (name) { const b = zip.read(name); return b ? b.toString('utf8') : null; };

  let shared = [];
  if (zip.names.indexOf('xl/sharedStrings.xml') >= 0) {
    const sx = text('xl/sharedStrings.xml') || '';
    const siRe = /<si>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = siRe.exec(sx))) {
      const parts = [];
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tm;
      while ((tm = tRe.exec(m[1]))) parts.push(unescXml(tm[1]));
      shared.push(parts.join(''));
    }
  }

  const wb = text('xl/workbook.xml') || '';
  const rels = text('xl/_rels/workbook.xml.rels') || '';
  const relMap = {};
  const relRe = /<Relationship\b[^>]*>/g;
  let m;
  while ((m = relRe.exec(rels))) {
    const id = /\bId="([^"]+)"/.exec(m[0]);
    const target = /\bTarget="([^"]+)"/.exec(m[0]);
    if (id && target) relMap[id[1]] = target[1].replace(/^\/?xl\//, '').replace(/^\/+/, '');
  }

  const sheets = [];
  const shRe = /<sheet\b[^>]*>/g;
  while ((m = shRe.exec(wb))) {
    const name = /\bname="([^"]+)"/.exec(m[0]);
    const rid = /\br:id="([^"]+)"/.exec(m[0]);
    const target = rid ? relMap[rid[1]] : null;
    if (name && target) {
      sheets.push({
        name: unescXml(name[1]),
        rows: parseSheetXml(text('xl/' + target) || '', shared)
      });
    }
  }
  if (!sheets.length) throw new Error('xlsx 中未找到任何工作表');
  return { sheets: sheets };
}

/* ================= 表格数据解析 ================= */

function cell(v) { return v == null ? '' : String(v).trim(); }

function fmtNum(n) {
  if (!isFinite(n)) return null;
  const r = Number(n.toPrecision(12));
  return Object.is(r, -0) ? '0' : String(r);
}

function normVal(v) {
  if (v == null) return null;
  if (typeof v === 'number') return fmtNum(v);
  const s = String(v).trim();
  if (!s || s === '-' || s === '—' || s === 'N/A') return null;
  const n = Number(s);
  return isFinite(n) ? fmtNum(n) : null;
}

/* OCH 名称原样保留（真实端口名，如 S1 L=OCH-1-2-L1 / C=OCH-1-3-L1）：槽位 / 端口命名随表格变化；
 * 跨波段与多表对齐时所有行均按 NE + MO + name + leaf 全字段精确匹配，见 alignKey */
function resolveName(ne, nm) { return nm; }

function parseOcmFreq(nm) {
  const m = /^OCM-(\d+)$/i.exec(nm);
  if (!m) return null;
  const num = Number(m[1]);
  if (!isFinite(num)) return null;
  return Math.round(num > 1e6 ? num / 1000 : num);
}

/* 文件名中的波段标记（cband / lband）→ 期望波段；与 src/core/util.js 的 chBand 一致：<191 THz 为 L，否则 C */
function bandOfFreq(f) { return (f / 1e6) < 191 ? 'L' : 'C'; }

/* 识别顶部信道频率块：第 1 行出现 6 位以上纯数字频率（如 190800000），且其紧邻下一行同列起为 -3..5 共 9 个 KEY 列 */
function findBlocks(sheet) {
  const out = [];
  const rows = sheet.rows;
  let lastCol = -1;
  const lim = Math.min(6, rows.length - 1);
  for (let r = 0; r < lim; r++) {
    const row = rows[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c++) {
      const v = row[c];
      if (v == null || typeof v === 'object') continue;
      const s = String(v).trim();
      if (!/^\d{6,}$/.test(s)) continue;
      const n = Number(s);
      if (!isFinite(n) || n < 1e6 || n > 1e11) continue;
      if (c + 9 > (rows[r + 1] ? rows[r + 1].length : 0)) continue;
      const next = rows[r + 1];
      let ok = true;
      for (let k = 0; k < 9; k++) if (cell(next[c + k]) !== String(k - 3)) { ok = false; break; }
      if (!ok) continue;
      if (lastCol >= 0 && c < lastCol + 9) continue; /* 与上一块重叠则忽略 */
      out.push({ f: Math.round(n), col: c });
      lastCol = c;
    }
  }
  return out.length ? out : null;
}

function parseTable(sheet, blocksOverride) {
  const blocks = blocksOverride && blocksOverride.length ? blocksOverride : findBlocks(sheet);
  if (!blocks || !blocks.length) throw new Error('无法识别工作表 ' + sheet.name + ' 顶部的 Channel 频率块（第 1 行频率 + 下一行 -3..5）');
  const nCh = blocks.length;
  const nonOcm = [];
  const ocm = [];
  for (let ci = 0; ci < nCh; ci++) ocm.push(new Map());
  let dataRows = 0, ocmRows = 0;
  for (let r = 0; r < sheet.rows.length; r++) {
    const row = sheet.rows[r];
    if (!row) continue;
    const ne = cell(row[0]), mo = cell(row[1]), nm = cell(row[2]), mt = cell(row[3]);
    if (NES.indexOf(ne) < 0) continue;
    if (mo === 'MO / object') continue;
    const chVals = [];
    for (let ci = 0; ci < nCh; ci++) {
      const vals = [];
      for (let i = 0; i < 9; i++) vals.push(normVal(row[blocks[ci].col + i]));
      chVals.push(vals);
    }
    dataRows++;
    if (mo === 'OCM') {
      ocmRows++;
      const f = parseOcmFreq(nm);
      if (f == null || FREQ.indexOf(f) < 0) {
        console.log('  [跳过] ' + sheet.name + ' 无法识别的 OCM 行：' + ne + ' ' + nm);
        continue;
      }
      for (let ci = 0; ci < nCh; ci++) {
        if (!ocm[ci].has(ne)) ocm[ci].set(ne, new Map());
        ocm[ci].get(ne).set(f, chVals[ci]);
      }
    } else {
      nonOcm.push({ ne: ne, mo: mo, nm: resolveName(ne, nm), mt: mt, values: chVals });
    }
  }
  return { blocks: blocks, channels: blocks.map(function (b) { return b.f; }), nonOcm: nonOcm, ocm: ocm, dataRows: dataRows, ocmRows: ocmRows };
}

/* 行对齐键：所有行按 NE + MO + name + leaf 精确匹配；
 * OCH 名称随真实端口命名（C / L 两波段可能不同，如 S1 L=OCH-1-2-L1 / C=OCH-1-3-L1），不忽略名称：
 * 名称不同则视为各自波段的独立行（combineBandData 分别拆分并标 mb=C/L） */
function alignKey(ne, mo, nm, mt) {
  return [ne, mo, nm, mt].join('\u0001');
}
function rowKey(r) { return alignKey(r.ne, r.mo, r.nm, r.mt); }

/*
 * 合并 target / sim 非 OCM 行：
 *  - 以 target 行序为主
 *  - sim 独有行（如最新表中仅存于 sim 的 MPO1 占位行）按其相对位置成段插入
 */
function mergeRows(tList, sList) {
  const sMap = new Map();
  for (let i = 0; i < sList.length; i++) {
    const k = rowKey(sList[i]);
    if (sMap.has(k)) throw new Error('sim 表存在重复行：' + k.replace(/\u0001/g, ' / '));
    sMap.set(k, sList[i]);
  }
  const tKeys = new Set();
  for (let i = 0; i < tList.length; i++) {
    const k = rowKey(tList[i]);
    if (tKeys.has(k)) throw new Error('target 表存在重复行：' + k.replace(/\u0001/g, ' / '));
    tKeys.add(k);
  }
  const out = [];
  for (let g = 0; g < NES.length; g++) {
    const ne = NES[g];
    const tg = tList.filter(function (r) { return r.ne === ne; });
    const sm = sList.filter(function (r) { return r.ne === ne; });
    const res = tg.map(function (r) { return { ne: r.ne, mo: r.mo, nm: r.nm, mt: r.mt, values: r.values, sRow: sMap.get(rowKey(r)) || null }; });
    const tKeySet = new Set(tg.map(rowKey));
    let run = [];
    let lastCommon = null;
    const flush = function (afterKey, beforeKey) {
      if (!run.length) return;
      let at;
      if (afterKey != null) at = res.findIndex(function (r) { return rowKey(r) === afterKey; }) + 1;
      else if (beforeKey != null) at = res.findIndex(function (r) { return rowKey(r) === beforeKey; });
      else at = res.length;
      const items = run.map(function (sr) {
        return { ne: sr.ne, mo: sr.mo, nm: sr.nm, mt: sr.mt, values: null, sRow: sr };
      });
      res.splice.apply(res, [at, 0].concat(items));
      run = [];
    };
    for (let i = 0; i < sm.length; i++) {
      const sr = sm[i], k = rowKey(sr);
      if (tKeySet.has(k)) {
        flush(lastCommon, k);
        lastCommon = k;
      } else {
        run.push(sr);
      }
    }
    flush(lastCommon, null);
    for (let i = 0; i < res.length; i++) out.push(res[i]);
  }
  return out;
}

function slotBandFor(ne, mo, nm, mt) {
  if (mt === 'OSNR') return { slot: 'OSNR', band: '' };
  if (/MPO1/i.test(nm)) return { slot: null, band: '' };
  if (mo === 'OCH') return { slot: ne + '.OCH', band: '' };
  if (mo === 'PORT') {
    if (ne === 'S1') return { slot: mt === 'INPUT-POWER' ? 'S1.SIG.IN' : 'S1.A.OUT', band: '' };
    return { slot: ne + '.PORT.' + (mt === 'INPUT-POWER' ? 'IN' : 'OUT'), band: '' };
  }
  if (mo === 'AMPLIFIER') {
    const band = /(?:^|[-_])[A-Z]*C(?:_|$)/.test(nm) ? 'C' : 'L';
    return { slot: ne + '.' + band + '.' + (mt === 'INPUT-POWER' ? 'IN' : 'OUT'), band: band };
  }
  return { slot: null, band: '' };
}

/* ================= 生成 demo.js 数据块 ================= */

function valsArr(values) {
  return values ? values : [null, null, null, null, null, null, null, null, null];
}

function joinVals(values) {
  return valsArr(values).map(function (v) { return v == null ? '-' : v; }).join(',');
}

function jsSingle(s) {
  return "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

function vecStr(values) {
  const parts = valsArr(values).map(function (v) { return v == null ? '-' : v; });
  let allNull = true, same = true;
  for (let i = 0; i < 9; i++) {
    if (parts[i] !== '-') allNull = false;
    if (parts[i] !== parts[0]) same = false;
  }
  if (allNull) return '-,-,-,-,-,-,-,-,-';
  if (same) return parts[0] + '*9';
  return parts.join(',');
}

function compressOcm(map) {
  const items = FREQ.map(function (f) {
    return { f: f, s: vecStr(map && map.get(f)) };
  });
  const segs = [];
  let i = 0;
  while (i < items.length) {
    let j = i;
    while (j + 1 < items.length && items[j + 1].s === items[i].s && items[j + 1].f - items[j].f === 150) j++;
    if (j > i) segs.push(items[i].f + '-' + items[j].f + ':' + items[i].s);
    else segs.push(items[i].f + ':' + items[i].s);
    i = j + 1;
  }
  return segs.join('|');
}

function jsArr(nums) { return '[' + nums.join(', ') + ']'; }

function renderDataBlock(data) {
  const L = [];
  L.push('const CHS = ' + jsArr(data.channels) + ';');
  L.push('export const CHLIST = CHS.map(function (f) { return { f: f, b: chBand(f) }; });');
  L.push('export const BANDS = [' + data.bands.map(function (b) {
    return '{ b: ' + jsSingle(b.band) + ', chs: ' + jsArr(b.channels) + ' }';
  }).join(', ') + '];');
  L.push('export const ROWS = [];');
  L.push("function pvch(s) { var o = String(s).split('|'), i, r = []; for (i = 0; i < o.length; i++) r.push(pv(o[i])); return r; }");
  L.push("function ar(ne, mo, nm, mt, slot, band, mb, ts, ss) { ROWS.push({ ne: ne, mo: mo, nm: nm, mt: mt, slot: slot || null, band: band || null, mb: mb || null, t: pvch(ts), s: pvch(ss) }); }");
  for (let i = 0; i < data.rows.length; i++) {
    const r = data.rows[i];
    const ts = r.tVals.map(joinVals).join('|');
    const ss = r.sVals.map(joinVals).join('|');
    L.push('ar(' + [jsSingle(r.ne), jsSingle(r.mo), jsSingle(r.nm), jsSingle(r.mt),
      r.slot ? jsSingle(r.slot) : 'null', jsSingle(r.band || ''), jsSingle(r.mb || ''), jsSingle(ts), jsSingle(ss)].join(', ') + ');');
  }
  L.push('');
  L.push('const OT = [');
  for (let ci = 0; ci < data.ot.length; ci++) {
    L.push('  {');
    const okeys = Object.keys(data.ot[ci]);
    for (let k = 0; k < okeys.length; k++) {
      L.push('    ' + okeys[k] + ': "' + data.ot[ci][okeys[k]] + '"' + (k < okeys.length - 1 ? ',' : ''));
    }
    L.push('  }' + (ci < data.ot.length - 1 ? ',' : ''));
  }
  L.push('];');
  L.push('const O8 = [');
  for (let ci = 0; ci < data.o8.length; ci++) {
    L.push('  {');
    const ckeys = Object.keys(data.o8[ci]);
    for (let k = 0; k < ckeys.length; k++) {
      L.push('    ' + ckeys[k] + ': "' + data.o8[ci][ckeys[k]] + '"' + (k < ckeys.length - 1 ? ',' : ''));
    }
    L.push('  }' + (ci < data.o8.length - 1 ? ',' : ''));
  }
  L.push('];');
  var osnrD = data.osnr;
  L.push('const OSCH = ' + jsArr(osnrD ? osnrD.channels : []) + ';');
  L.push('const OST = [');
  if (osnrD) {
    for (let ci = 0; ci < osnrD.ot.length; ci++) {
      L.push('  {');
      const okeys = Object.keys(osnrD.ot[ci]);
      for (let k = 0; k < okeys.length; k++) {
        L.push('    ' + okeys[k] + ': "' + osnrD.ot[ci][okeys[k]] + '"' + (k < okeys.length - 1 ? ',' : ''));
      }
      L.push('  }' + (ci < osnrD.ot.length - 1 ? ',' : ''));
    }
  }
  L.push('];');
  L.push('const OSS = [');
  if (osnrD) {
    for (let ci = 0; ci < osnrD.os8.length; ci++) {
      L.push('  {');
      const ckeys = Object.keys(osnrD.os8[ci]);
      for (let k = 0; k < ckeys.length; k++) {
        L.push('    ' + ckeys[k] + ': "' + osnrD.os8[ci][ckeys[k]] + '"' + (k < ckeys.length - 1 ? ',' : ''));
      }
      L.push('  }' + (ci < osnrD.os8.length - 1 ? ',' : ''));
    }
  }
  L.push('];');
  /* OSNR 各波段 / 网元真实端口元信息（MO / 端口名 / metric），来自 OSNR 源表行 */
  var omD = osnrD && osnrD.meta ? osnrD.meta : {};
  L.push('const OSNM = (function () {');
  L.push('  var o = {};');
  for (const bd of ['C', 'L']) {
    L.push('  o.' + bd + ' = {};');
    for (let ni = 0; ni < NES.length; ni++) {
      const ne = NES[ni], m = omD[bd] && omD[bd][ne];
      if (m) L.push('  o.' + bd + '[' + jsSingle(ne) + '] = { mo: ' + jsSingle(m.mo || '') + ', nm: ' + jsSingle(m.nm || '') + ', mt: ' + jsSingle(m.mt || '') + ' };');
    }
  }
  L.push('  return o;');
  L.push('})();');
  L.push('const DBV = ' + jsSingle(data.dbv) + ';');
  return L.join('\n');
}

function emptyChVals(nCh) {
  const out = [];
  for (let ci = 0; ci < nCh; ci++) out.push([null, null, null, null, null, null, null, null, null]);
  return out;
}

function buildBandData(band, sourceRel, x) {
  const t = parseTable(x.targetSheet);
  for (let ci = 0; ci < t.channels.length; ci++) {
    const f = t.channels[ci];
    if (bandOfFreq(f) !== band) throw new Error(band + ' Band 表格中的信道频率 ' + f + ' (' + (f / 1e6).toFixed(2) + ' THz) 与文件名波段标记不一致');
  }
  let sBlocks = findBlocks(x.simSheet);
  if (!sBlocks) sBlocks = t.blocks; /* sim 表头无数字频率（如 lband sim 仅为文本）时沿用 target 列位 */
  else if (sBlocks.map(function (b) { return b.f; }).join(',') !== t.channels.join(',')) {
    throw new Error(band + ' Band target 与 sim 表头频率不一致：' + t.channels.join(',') + ' vs ' + sBlocks.map(function (b) { return b.f; }).join(','));
  }
  const s = parseTable(x.simSheet, sBlocks);
  if (!t.nonOcm.length) throw new Error(band + ' Band target 表没有可用数据行');
  if (!s.nonOcm.length) throw new Error(band + ' Band sim 表没有可用数据行');
  const nCh = t.channels.length;

  for (let ci = 0; ci < nCh; ci++) {
    for (let i = 0; i < MID.length; i++) {
      const ne = MID[i];
      const tm = t.ocm[ci].get(ne), sm = s.ocm[ci].get(ne);
      const tmMiss = tm ? FREQ.filter(function (f) { return !tm.has(f); }) : FREQ.slice();
      const smMiss = sm ? FREQ.filter(function (f) { return !sm.has(f); }) : FREQ.slice();
      if (tmMiss.length) console.log('  [提示] ' + band + ' Band CH ' + t.channels[ci] + ' target ' + ne + ' 缺少 ' + tmMiss.length + ' 个 OCM 频点（缺失按空值处理）：' + tmMiss.slice(0, 6).join(',') + (tmMiss.length > 6 ? '…' : ''));
      if (smMiss.length) console.log('  [提示] ' + band + ' Band CH ' + t.channels[ci] + ' sim ' + ne + ' 缺少 ' + smMiss.length + ' 个 OCM 频点（缺失按空值处理）：' + smMiss.slice(0, 6).join(',') + (smMiss.length > 6 ? '…' : ''));
    }
  }

  const merged = mergeRows(t.nonOcm, s.nonOcm);
  const rows = merged.map(function (m) {
    const meta = slotBandFor(m.ne, m.mo, m.nm, m.mt);
    return {
      ne: m.ne, mo: m.mo, nm: m.nm, mt: m.mt,
      slot: meta.slot, band: meta.band,
      tVals: m.values ? m.values : emptyChVals(nCh),
      sVals: m.sRow ? m.sRow.values : emptyChVals(nCh)
    };
  });
  const ot = [], o8 = [];
  for (let ci = 0; ci < nCh; ci++) {
    const to = {}, so = {};
    for (let i = 0; i < MID.length; i++) {
      const ne = MID[i];
      to[ne] = compressOcm(t.ocm[ci].get(ne));
      so[ne] = compressOcm(s.ocm[ci].get(ne));
    }
    ot.push(to); o8.push(so);
  }
  return {
    band: band,
    sourceRel: sourceRel,
    channels: t.channels,
    nCh: nCh,
    targetTotal: t.dataRows, targetNonOcm: t.nonOcm.length, targetOcm: t.ocmRows,
    simTotal: s.dataRows, simNonOcm: s.nonOcm.length, simOcm: s.ocmRows,
    tOcm: t.ocm, sOcm: s.ocm,
    rows: rows, ot: ot, o8: o8
  };
}

/* OSNR 全量 Channel λ × 网元（S1–S6）表格解析：表头同 C/L 表（频率 + -3..5），首列网元 S1–S6；缺失值 null，供图表断线
 * 同时采集非 OCM 行的真实端口元信息（MO / 端口名 / metric，每网元取首行，冲突时提示并保留首行） */
function parseOsnrSheet(sheet, blocksOverride) {
  const blocks = blocksOverride && blocksOverride.length ? blocksOverride : findBlocks(sheet);
  if (!blocks || !blocks.length) throw new Error('无法识别 OSNR 工作表 ' + sheet.name + ' 顶部的 Channel 频率块（第 1 行频率 + 下一行 -3..5）');
  const nCh = blocks.length;
  const byNe = new Map(), metaByNe = new Map();
  let dataRows = 0;
  for (let r = 0; r < sheet.rows.length; r++) {
    const row = sheet.rows[r];
    if (!row) continue;
    const ne = cell(row[0]), mo = cell(row[1]), nm = cell(row[2]), mt = cell(row[3]);
    if (NES.indexOf(ne) < 0) continue;
    if (mo === 'MO / object') continue;
    dataRows++;
    if (mo !== 'OCM') {
      const meta = { mo: mo, nm: resolveName(ne, nm), mt: mt };
      const prev = metaByNe.get(ne);
      if (!prev) metaByNe.set(ne, meta);
      else if (prev.mo !== meta.mo || prev.nm !== meta.nm || prev.mt !== meta.mt) {
        console.log('  [提示] OSNR ' + sheet.name + ' ' + ne + ' 多行元信息不一致（保留 ' + prev.mo + ' ' + prev.nm + ' ' + prev.mt + '，忽略 ' + meta.mo + ' ' + meta.nm + ' ' + meta.mt + '）');
      }
    }
    let chVals = byNe.get(ne);
    if (!chVals) {
      chVals = [];
      for (let ci = 0; ci < nCh; ci++) chVals.push([null, null, null, null, null, null, null, null, null]);
      byNe.set(ne, chVals);
    }
    for (let ci = 0; ci < nCh; ci++) {
      for (let k = 0; k < 9; k++) {
        const v = normVal(row[blocks[ci].col + k]);
        if (v == null) continue;
        if (chVals[ci][k] == null) chVals[ci][k] = v;
        else if (chVals[ci][k] !== v) console.log('  [提示] OSNR ' + sheet.name + ' ' + ne + ' CH ' + blocks[ci].f + ' KEY ' + (k - 3) + ' 多行取值冲突（保留 ' + chVals[ci][k] + '，忽略 ' + v + '）');
      }
    }
  }
  if (!dataRows) throw new Error('OSNR 工作表 ' + sheet.name + ' 没有可用数据行（首列应为 S1–S6）');
  return { blocks: blocks, channels: blocks.map(function (b) { return b.f; }), byNe: byNe, metaByNe: metaByNe, dataRows: dataRows };
}

function buildOsnrData(sourceRel, x) {
  const t = parseOsnrSheet(x.targetSheet);
  const sBlocks = findBlocks(x.simSheet);
  if (sBlocks && sBlocks.map(function (b) { return b.f; }).join(',') !== t.channels.join(',')) {
    throw new Error('OSNR target 与 sim 表头频率不一致：' + t.channels.join(',') + ' vs ' + sBlocks.map(function (b) { return b.f; }).join(','));
  }
  const s = parseOsnrSheet(x.simSheet, sBlocks || t.blocks);
  const nCh = t.channels.length;
  const order = t.channels.map(function (f, ci) { return { f: f, ci: ci }; }).sort(function (a, b) { return a.f - b.f; });
  const channels = order.map(function (o) { return o.f; });
  const ot = [], os8 = [], tVals = [], sVals = [];
  let tValid = 0, sValid = 0, tNonS6 = 0;
  for (let q = 0; q < nCh; q++) {
    const srcCi = order[q].ci;
    const tRow = {}, sRow = {}, tv = [], sv = [];
    for (let ni = 0; ni < NES.length; ni++) {
      const ne = NES[ni];
      const tRaw = t.byNe.has(ne) ? t.byNe.get(ne)[srcCi] : null;
      const sRaw = s.byNe.has(ne) ? s.byNe.get(ne)[srcCi] : null;
      const tn = tRaw ? tRaw.map(numOrNull) : [null, null, null, null, null, null, null, null, null];
      const sn = sRaw ? sRaw.map(numOrNull) : [null, null, null, null, null, null, null, null, null];
      tRow[ne] = vecStr(tRaw); sRow[ne] = vecStr(sRaw);
      tv.push(tn); sv.push(sn);
      for (let k = 0; k < 9; k++) {
        if (tn[k] != null) { tValid++; if (ne !== 'S6') tNonS6++; }
        if (sn[k] != null) sValid++;
      }
    }
    ot.push(tRow); os8.push(sRow); tVals.push(tv); sVals.push(sv);
  }
  const meta = {};
  for (let ni = 0; ni < NES.length; ni++) {
    const ne = NES[ni], tm = t.metaByNe.get(ne), sm = s.metaByNe.get(ne), pick = tm || sm;
    if (tm && sm && (tm.mo !== sm.mo || tm.nm !== sm.nm || tm.mt !== sm.mt)) {
      console.log('  [提示] OSNR ' + ne + ' target / sim 元信息不一致（采用 target：' + tm.mo + ' ' + tm.nm + ' ' + tm.mt + '，忽略 sim：' + sm.mo + ' ' + sm.nm + ' ' + sm.mt + '）');
    }
    if (pick && pick.nm) meta[ne] = { mo: pick.mo || '', nm: pick.nm || '', mt: pick.mt || '' };
  }
  return {
    sourceRel: sourceRel, channels: channels, nCh: nCh, ot: ot, os8: os8,
    tVals: tVals, sVals: sVals, meta: meta,
    targetTotal: t.dataRows, simTotal: s.dataRows, tValid: tValid, sValid: sValid, tNonS6: tNonS6
  };
}

/* 读取并解析一份 OSNR 表格（仅返回数据与来源信息，不打印日志，供多来源选择后再报告） */
function readOsnrFile(file) {
  const wb = readXlsx(file.path);
  const targetSheet = pickSheet(wb.sheets, 'target');
  const simSheet = pickSheet(wb.sheets, 'sim');
  if (!targetSheet || !simSheet) throw new Error('OSNR 表格 ' + file.name + ' 中未找到 target / sim 数据表');
  const sourceRel = path.relative(ROOT, file.path).replace(/\\/g, '/');
  const data = buildOsnrData(sourceRel, { targetSheet: targetSheet, simSheet: simSheet });
  data.fileName = file.name;
  data.mtime = file.mtime;
  data.sheetInfo = wb.sheets.map(function (s) { return s.name + '(' + s.rows.length + ')'; }).join(' | ');
  return data;
}

/* 合并 C / L 波段的 OSNR 数据（可按波段过滤单个来源）：信道按频率升序重排，供 OSNR λ 图使用；
 * 同时按波段收集各网元真实端口元信息 meta:{C:{S1..S6}, L:{S1..S6}} */
function mergeOsnrParts(parts) {
  const usedRels = [], items = [], metaByBand = {};
  let targetTotal = 0, simTotal = 0, tValid = 0, sValid = 0, tNonS6 = 0;
  for (let pi = 0; pi < parts.length; pi++) {
    const p = parts[pi], d = p.data;
    if (usedRels.indexOf(d.sourceRel) < 0) {
      usedRels.push(d.sourceRel);
      targetTotal += d.targetTotal;
      simTotal += d.simTotal;
    }
    if (p.band && d.meta) metaByBand[p.band] = d.meta;
    for (let ci = 0; ci < d.channels.length; ci++) {
      if (p.band && bandOfFreq(d.channels[ci]) !== p.band) continue;
      items.push({ f: d.channels[ci], ci: ci, d: d });
    }
  }
  items.sort(function (a, b) { return a.f - b.f; });
  for (let i = 1; i < items.length; i++) {
    if (items[i].f === items[i - 1].f) throw new Error('OSNR 信道频率重复：' + items[i].f);
  }
  const channels = [], ot = [], os8 = [], tVals = [], sVals = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i], d = it.d, ci = it.ci;
    channels.push(it.f);
    ot.push(d.ot[ci]); os8.push(d.os8[ci]);
    tVals.push(d.tVals[ci]); sVals.push(d.sVals[ci]);
    for (let ni = 0; ni < NES.length; ni++) {
      for (let k = 0; k < 9; k++) {
        if (d.tVals[ci][ni][k] != null) { tValid++; if (ni !== NES.length - 1) tNonS6++; }
        if (d.sVals[ci][ni][k] != null) sValid++;
      }
    }
  }
  return {
    sourceRel: usedRels.join(' + '), channels: channels, nCh: channels.length, ot: ot, os8: os8,
    tVals: tVals, sVals: sVals, meta: metaByBand,
    targetTotal: targetTotal, simTotal: simTotal, tValid: tValid, sValid: sValid, tNonS6: tNonS6
  };
}

function rowKeyOf(r) { return alignKey(r.ne, r.mo, r.nm, r.mt); }

/*
 * 汇总 C / L 两个波段的数据并打波段标记：
 *  - 信道：按波段顺序（C → L）扁平拼接，CHLIST 各项自带 b，BANDS 记录各波段信道
 *  - ROWS：公共行（两波段全字段一致，含真实名称）合并为一行（mb=''）；波段独有行（如 S1/S2/S5 端口、真实名称不同的 OCH 行）分别保留并标 mb='C'/'L'
 */
function combineBandData(bandDatas, stamp, osnr) {
  if (bandDatas.length > 2) throw new Error('当前脚本仅支持 C / L 两个波段文件');
  const channels = [], offsets = [], bands = [];
  for (let bi = 0; bi < bandDatas.length; bi++) {
    const bd = bandDatas[bi];
    offsets.push(channels.length);
    for (let ci = 0; ci < bd.nCh; ci++) {
      const f = bd.channels[ci];
      if (channels.indexOf(f) >= 0) throw new Error('信道频率重复：' + f);
      channels.push(f);
    }
    bands.push({ band: bd.band, channels: bd.channels.slice(), nCh: bd.nCh });
  }
  const totalCh = channels.length;
  const keyLists = bandDatas.map(function (bd) {
    return bd.rows.map(function (r) { return { k: rowKeyOf(r), r: r }; });
  });
  const base = keyLists[0], baseSet = new Set(base.map(function (x) { return x.k; }));
  const rowMaps = bandDatas.map(function (bd) {
    const m = {};
    for (let i = 0; i < bd.rows.length; i++) {
      const k = rowKeyOf(bd.rows[i]);
      if (m[k]) throw new Error(bd.band + ' Band 行重复：' + k.replace(/\u0001/g, ' / '));
      m[k] = bd.rows[i];
    }
    return m;
  });
  const out = [];
  function blankFull() {
    const a = [];
    for (let ci = 0; ci < totalCh; ci++) a.push([null, null, null, null, null, null, null, null, null]);
    return a;
  }
  function emit(mb, metaRow, srcRows) {
    const tVals = blankFull(), sVals = blankFull();
    for (let q = 0; q < srcRows.length; q++) {
      const bi = srcRows[q].bi, r = srcRows[q].r, off = offsets[bi], n = bandDatas[bi].nCh;
      for (let ci = 0; ci < n; ci++) { tVals[off + ci] = r.tVals[ci].slice(); sVals[off + ci] = r.sVals[ci].slice(); }
    }
    out.push({
      ne: metaRow.ne, mo: metaRow.mo, nm: metaRow.nm, mt: metaRow.mt,
      slot: metaRow.slot, band: metaRow.band, mb: mb || '',
      tVals: tVals, sVals: sVals
    });
  }
  if (bandDatas.length === 1) {
    for (let i = 0; i < base.length; i++) emit('', base[i].r, [{ bi: 0, r: base[i].r }]);
  } else {
    const other = bandDatas[1], otherList = keyLists[1], otherMap = rowMaps[1];
    const commonBase = base.filter(function (x) { return !!otherMap[x.k]; }).map(function (x) { return x.k; });
    const commonOther = otherList.filter(function (x) { return baseSet.has(x.k); }).map(function (x) { return x.k; });
    if (commonBase.join('\u0002') !== commonOther.join('\u0002')) throw new Error('两个波段的公共行顺序不一致，无法对齐合并');
    let j = 0;
    for (let i = 0; i < base.length; i++) {
      const item = base[i], k = item.k;
      if (otherMap[k]) {
        while (j < otherList.length && otherList[j].k !== k) {
          const oj = otherList[j];
          if (!baseSet.has(oj.k)) emit(other.band, oj.r, [{ bi: 1, r: oj.r }]);
          j++;
        }
        if (j >= otherList.length) throw new Error('公共行定位失败：' + k.replace(/\u0001/g, ' / '));
        emit('', item.r, [{ bi: 0, r: item.r }, { bi: 1, r: otherMap[k] }]);
        j++;
      } else {
        emit(bandDatas[0].band, item.r, [{ bi: 0, r: item.r }]);
      }
    }
    while (j < otherList.length) {
      const oj = otherList[j];
      if (!baseSet.has(oj.k)) emit(other.band, oj.r, [{ bi: 1, r: oj.r }]);
      j++;
    }
  }
  /* 自检：每个波段原始行都必须完整映射进合并结果（按波段信道列位核对） */
  for (let bi = 0; bi < bandDatas.length; bi++) {
    const bd = bandDatas[bi], off = offsets[bi];
    for (let i = 0; i < bd.rows.length; i++) {
      const br = bd.rows[i], k = rowKeyOf(br);
      let found = null;
      for (let q = 0; q < out.length; q++) {
        const o = out[q];
        if (o.mb && o.mb !== bd.band) continue;
        if (rowKeyOf(o) === k) { found = o; break; }
      }
      if (!found) throw new Error('合并行缺少 ' + bd.band + ' Band 数据：' + k.replace(/\u0001/g, ' / '));
      for (let ci = 0; ci < bd.nCh; ci++) {
        for (let kk = 0; kk < 9; kk++) {
          if (!checkVal(found.tVals[off + ci][kk], br.tVals[ci][kk])) throw new Error('合并行 ' + bd.band + ' Band target 数值不一致：' + br.ne + ' ' + br.nm + ' ' + br.mt + ' [' + kk + ']');
          if (!checkVal(found.sVals[off + ci][kk], br.sVals[ci][kk])) throw new Error('合并行 ' + bd.band + ' Band sim 数值不一致：' + br.ne + ' ' + br.nm + ' ' + br.mt + ' [' + kk + ']');
        }
      }
    }
  }
  const ot = [], o8 = [];
  for (let bi = 0; bi < bandDatas.length; bi++) {
    for (let ci = 0; ci < bandDatas[bi].nCh; ci++) { ot.push(bandDatas[bi].ot[ci]); o8.push(bandDatas[bi].o8[ci]); }
  }
  return {
    sourceRel: bandDatas.map(function (b) { return b.sourceRel; }).join(' + '),
    stamp: stamp,
    dbv: stamp,
    bands: bands,
    bandData: bandDatas,
    channels: channels,
    nCh: totalCh,
    rows: out,
    ot: ot,
    o8: o8,
    osnr: osnr || null
  };
}

function renderDemoFile(oldText, data) {
  let header = '/* 内置演示数据：C/L 双波段汇总 × ' + data.nCh + ' 个信道频率 + OCM 64 通道频谱 + 位置拓扑\n';
  for (let bi = 0; bi < data.bandData.length; bi++) {
    const b = data.bandData[bi];
    const chTxt = b.channels.map(function (f) { return f + ' (' + (f / 1e6).toFixed(2) + ' THz)'; }).join(' / ');
    header += ' *   ' + b.band + ' Band：' + b.sourceRel + '\n' +
      ' *     Channel（' + b.nCh + ' 个）：' + chTxt + '\n' +
      ' *     target: ' + b.targetTotal + ' 行（' + b.targetNonOcm + ' 非 OCM + ' + b.targetOcm + ' OCM）· sim: ' + b.simTotal + ' 行（' + b.simNonOcm + ' 非 OCM + ' + b.simOcm + ' OCM）\n';
  }
  if (data.osnr) {
    const o = data.osnr;
    const oChTxt = o.channels.map(function (f) { return f + ' (' + (f / 1e6).toFixed(2) + ' THz)'; }).join(' / ');
    header += ' *   OSNR 全量 Channel λ × 网元（S1–S6）：' + o.sourceRel + '\n' +
      ' *     Channel（' + o.nCh + ' 个，升序）：' + oChTxt + '\n' +
      ' *     target: ' + o.targetTotal + ' 行（有效值 ' + o.tValid + '；固定规则图表仅展示 S6 的 Target，S1–S5 Target 忽略）· sim: ' + o.simTotal + ' 行（有效值 ' + o.sValid + '）\n';
  }
  header += ' * 波段标记：CHLIST[].b / BANDS / ROWS[].mb（两波段公共行 mb=null，波段独有端口行标 C/L）\n' +
    ' * 由 tools/update-from-latest.cjs 自动生成（' + data.stamp + '）\n' +
    ' * 对外只暴露数据与查询函数；DB 允许整体替换（编辑 / 还原），故提供 setDB。\n' +
    ' */\n';
  let text = oldText;
  const headRe = /^\/\* 内置演示数据：[\s\S]*?\*\/\r?\n/;
  if (headRe.test(text)) text = text.replace(headRe, header);
  const start = text.indexOf('const CHS = [');
  if (start < 0) throw new Error('demo.js 结构异常：未找到 const CHS = [');
  const tail = text.slice(start);
  const dbvM = /^const DBV = '[^'\r\n]*';\s*$/m.exec(tail);
  if (!dbvM) throw new Error('demo.js 结构异常：未找到 const DBV 行');
  const end = start + dbvM.index + dbvM[0].length;
  return text.slice(0, start) + renderDataBlock(data) + text.slice(end);
}

/* ================= 校验：加载生成的 demo.js 并与 xlsx 原始值核对 ================= */

function numOrNull(v) { return v == null ? null : Number(v); }

function checkVal(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return Math.abs(a - b) < 1e-9;
}

async function verifyDemo(data) {
  if (!globalThis.window) globalThis.window = { requestAnimationFrame: null };
  const mod = await import(pathToFileURL(DEMO_JS).href + '?t=' + Date.now());
  if (!mod.DB || mod.DB.v !== data.dbv) throw new Error('校验失败：DBV 未更新');
  if (!mod.dbOk(mod.DB)) throw new Error('校验失败：dbOk(DB) 为 false');
  if (!mod.CHLIST || mod.CHLIST.length !== data.channels.length) throw new Error('校验失败：CHLIST 长度不一致');
  for (let ci = 0; ci < data.channels.length; ci++) {
    const ch = mod.CHLIST[ci];
    if (!ch || ch.f !== data.channels[ci]) throw new Error('校验失败：CHLIST[' + ci + '] 频率不一致');
    if (ch.b !== bandOfFreq(ch.f)) throw new Error('校验失败：CHLIST[' + ci + '] 波段不一致');
  }
  if (!mod.BANDS || mod.BANDS.length !== data.bands.length) throw new Error('校验失败：BANDS 波段数不一致');
  for (let bi = 0; bi < data.bands.length; bi++) {
    const b = data.bands[bi], mb = mod.BANDS[bi];
    if (!mb || mb.b !== b.band || !mb.chs || mb.chs.join(',') !== b.channels.join(',')) throw new Error('校验失败：BANDS[' + bi + '] 与 ' + b.band + ' Band 信道不一致');
  }
  if (!mod.DB.ch || mod.DB.ch.join(',') !== data.channels.join(',')) throw new Error('校验失败：DB.ch 与信道列表不一致');
  if (mod.curCh().f !== data.channels[0] || mod.chi() !== 0) throw new Error('校验失败：默认信道应为第一频率');
  if (mod.curBand() !== data.bands[0].band) throw new Error('校验失败：默认波段应为第一波段');
  if (mod.ROWS.length !== data.rows.length) throw new Error('校验失败：ROWS 行数不一致 ' + mod.ROWS.length + ' ≠ ' + data.rows.length);
  for (let i = 0; i < data.rows.length; i++) {
    const r = data.rows[i], m = mod.ROWS[i];
    if (m.ne !== r.ne || m.mo !== r.mo || m.nm !== r.nm || m.mt !== r.mt) throw new Error('校验失败：第 ' + i + ' 行元信息不一致');
    if (m.slot !== r.slot || (m.band || '') !== (r.band || '')) throw new Error('校验失败：第 ' + i + ' 行 slot/band 不一致');
    if ((m.mb || '') !== (r.mb || '')) throw new Error('校验失败：第 ' + i + ' 行波段标记 mb 不一致');
    if (!m.t || m.t.length !== data.nCh || !m.s || m.s.length !== data.nCh) throw new Error('校验失败：第 ' + i + ' 行信道维度错误');
    for (let ci = 0; ci < data.nCh; ci++) {
      for (let k = 0; k < 9; k++) {
        if (!checkVal(m.t[ci][k], numOrNull(r.tVals[ci][k]))) throw new Error('校验失败：CH ' + data.channels[ci] + ' ' + r.ne + ' ' + r.nm + ' ' + r.mt + ' target[' + k + ']');
        if (!checkVal(m.s[ci][k], numOrNull(r.sVals[ci][k]))) throw new Error('校验失败：CH ' + data.channels[ci] + ' ' + r.ne + ' ' + r.nm + ' ' + r.mt + ' sim[' + k + ']');
      }
    }
  }
  const offsets = [];
  let acc = 0;
  for (let bi = 0; bi < data.bandData.length; bi++) { offsets.push(acc); acc += data.bandData[bi].nCh; }
  function srcOcmMap(si, ci) {
    for (let bi = data.bandData.length - 1; bi >= 0; bi--) {
      const bd = data.bandData[bi];
      if (ci >= offsets[bi] && ci < offsets[bi] + bd.nCh) return (si === 0 ? bd.tOcm : bd.sOcm)[ci - offsets[bi]];
    }
    return null;
  }
  const srcIds = ['tg', 'sm'];
  for (let si = 0; si < srcIds.length; si++) {
    const sid = srcIds[si], sd = mod.DB[sid];
    if (!sd || !Array.isArray(sd.rows) || sd.rows.length !== data.nCh) throw new Error('校验失败：DB.' + sid + '.rows 信道数错误');
    if (!sd.ocm || sd.ocm.length !== data.nCh) throw new Error('校验失败：DB.' + sid + '.ocm 信道数错误');
    for (let ci = 0; ci < data.nCh; ci++) {
      const rr = sd.rows[ci];
      if (!rr || rr.length !== data.rows.length) throw new Error('校验失败：DB.' + sid + '.rows[' + ci + '] 行数错误');
      for (let i = 0; i < data.rows.length; i++) {
        const exp = si === 0 ? data.rows[i].tVals[ci] : data.rows[i].sVals[ci];
        const got = rr[i];
        if (!got || got.length !== 9) throw new Error('校验失败：DB.' + sid + '.rows[' + ci + '][' + i + '] 长度错误');
        for (let k = 0; k < 9; k++) {
          if (!checkVal(got[k], numOrNull(exp[k]))) throw new Error('校验失败：DB.' + sid + '.rows[' + ci + '][' + i + '][' + k + ']');
        }
      }
      const srcMap = srcOcmMap(si, ci);
      for (let i = 0; i < MID.length; i++) {
        const ne = MID[i], got = sd.ocm[ci] && sd.ocm[ci][ne];
        if (!got) throw new Error('校验失败：DB.' + sid + '.ocm[' + ci + '].' + ne + ' 缺失');
        const keys = Object.keys(got);
        if (keys.length !== FREQ.length) throw new Error('校验失败：DB.' + sid + '.ocm[' + ci + '].' + ne + ' 频点数 ' + keys.length);
        const m = srcMap && srcMap.get(ne);
        for (let f = 0; f < FREQ.length; f++) {
          const freq = FREQ[f];
          const arr = got[freq];
          if (!arr || arr.length !== 9) throw new Error('校验失败：DB.' + sid + '.ocm[' + ci + '].' + ne + '[' + freq + ']');
          for (let k = 0; k < 9; k++) {
            const expect = m && m.get(freq) ? numOrNull(m.get(freq)[k]) : null;
            if (!checkVal(arr[k], expect)) throw new Error('校验失败：OCM CH ' + data.channels[ci] + ' ' + sid + ' ' + ne + ' ' + freq + '[' + k + ']');
          }
        }
      }
    }
  }
  /* 双波段模型接口：波段切换 / 端口联动 / 按 slot 取行 / 按信道索引取数
   * 不固定具体槽位、端口与 OCH 名称：所有行按 NE + MO + name + leaf 全字段对齐，
   * 校验按各波段实际数据行动态推导期望值（端口名取自 POS 与对应行数据，OSNR 元信息取自 OSNM，OCM 取实际网元 / 频点） */
  for (let bi = 0; bi < data.bandData.length; bi++) {
    const bd = data.bandData[bi];
    /* 端口联动：POS 中 mask 为 P / E 或 OCH（an）的位置，portOf 应返回当前波段表格对应行中的真实端口名 */
    for (let pi = 0; pi < mod.POS.length; pi++) {
      const p = mod.POS[pi];
      if (!p || !(p.mask === 'P' || p.mask === 'E' || p.an)) continue;
      const pslot = p.an ? p.id : (p.mask === 'E' ? p.slot : p.ne + '.PORT.' + p.dir);
      let prow = null;
      for (let ri = 0; ri < bd.rows.length; ri++) {
        if (bd.rows[ri].slot === pslot) { prow = bd.rows[ri]; break; }
      }
      if (!prow) continue;
      const gotPort = mod.portOf(p.id, bd.band);
      if (gotPort !== prow.nm) throw new Error('校验失败：portOf(' + p.id + ', ' + bd.band + ') 应为 ' + prow.nm + '，实际 ' + gotPort);
    }
    for (let lc = 0; lc < bd.nCh; lc++) {
      const f = bd.channels[lc], ci = mod.chiOf(f);
      if (ci < 0) throw new Error('校验失败：chiOf 无法识别信道 ' + f);
      const ret = mod.setBandCh(bd.band, f);
      if (!ret || ret.f !== f || ret.b !== bd.band) throw new Error('校验失败：setBandCh(' + bd.band + ', ' + f + ') 返回值错误');
      if (mod.curBand() !== bd.band || mod.curCh().f !== f || mod.chi() !== ci) throw new Error('校验失败：切换 ' + bd.band + ' / ' + f + ' 后状态错误');
      const expLabel = 'OCH ' + (f / 1e6).toFixed(2) + ' ' + bd.band;
      if (mod.chLabel() !== expLabel) throw new Error('校验失败：chLabel 应为 ' + expLabel + '，实际 ' + mod.chLabel());
      if (mod.chLabel(mod.CHLIST[ci]) !== expLabel) throw new Error('校验失败：CHLIST 信道标签应为 ' + expLabel);
      /* 逐行按 slot + band 校验（公共行与波段独有行均覆盖）：
       * ridx 命中的行须与原始行一致（含真实名称：OCH 名称 C/L 可能不同，名称不同时已按波段拆分并标 mb）；
       * sv / svAt / rv / rvAt 读取结果均须与当前波段原始表该行数值一致 */
      for (let ri = 0; ri < bd.rows.length; ri++) {
        const br = bd.rows[ri];
        if (!br.slot) continue;
        const rid = mod.ridx(br.slot, bd.band);
        const mRow = rid >= 0 ? mod.ROWS[rid] : null;
        if (!mRow || mRow.slot !== br.slot || mRow.ne !== br.ne || mRow.mo !== br.mo || mRow.mt !== br.mt || mRow.nm !== br.nm ||
            (mRow.mb && mRow.mb !== bd.band)) {
          throw new Error('校验失败：' + bd.band + ' Band ridx(' + br.slot + ') 未命中 ' + br.ne + ' ' + br.nm + ' ' + br.mt);
        }
        for (let k = 0; k < 9; k++) {
          const tv = numOrNull(br.tVals[lc][k]), svv = numOrNull(br.sVals[lc][k]);
          if (!checkVal(mod.sv('tg', br.slot, k), tv)) throw new Error('校验失败：sv ' + bd.band + ' ' + br.slot + ' target[' + k + '] 与原始表不一致');
          if (!checkVal(mod.sv('sm', br.slot, k), svv)) throw new Error('校验失败：sv ' + bd.band + ' ' + br.slot + ' sim[' + k + '] 与原始表不一致');
          if (!checkVal(mod.svAt('tg', ci, br.slot, k), tv)) throw new Error('校验失败：svAt ' + bd.band + ' ' + br.slot + ' target[' + k + '] 与原始表不一致');
          if (!checkVal(mod.svAt('sm', ci, br.slot, k), svv)) throw new Error('校验失败：svAt ' + bd.band + ' ' + br.slot + ' sim[' + k + '] 与原始表不一致');
          if (!checkVal(mod.rv('tg', rid, k), tv)) throw new Error('校验失败：rv ' + bd.band + ' ' + br.slot + ' target[' + k + '] 与原始表不一致');
          if (!checkVal(mod.rv('sm', rid, k), svv)) throw new Error('校验失败：rv ' + bd.band + ' ' + br.slot + ' sim[' + k + '] 与原始表不一致');
          if (!checkVal(mod.rvAt('tg', ci, rid, k), tv)) throw new Error('校验失败：rvAt ' + bd.band + ' ' + br.slot + ' target[' + k + '] 与原始表不一致');
          if (!checkVal(mod.rvAt('sm', ci, rid, k), svv)) throw new Error('校验失败：rvAt ' + bd.band + ' ' + br.slot + ' sim[' + k + '] 与原始表不一致');
        }
      }
      /* OCM：从当前信道实际存在的网元 / 频点中动态取一项校验 ov / ovAt（频点键为 kHz 级数字，如 186150） */
      const tom = bd.tOcm[lc], som = bd.sOcm[lc];
      const firstNe = tom && tom.keys ? tom.keys().next() : { done: true };
      if (!firstNe.done) {
        const ne = firstNe.value, tm = tom.get(ne), sm = som ? som.get(ne) : null;
        const firstF = tm && tm.keys ? tm.keys().next() : { done: true };
        if (!firstF.done) {
          const freq = firstF.value;
          const tvA = tm.get(freq), svA = sm ? sm.get(freq) : null;
          for (let k = 0; k < 9; k++) {
            const tv = numOrNull(tvA ? tvA[k] : null), svv = numOrNull(svA ? svA[k] : null);
            if (!checkVal(mod.ov('tg', ne, freq, k), tv)) throw new Error('校验失败：ov ' + bd.band + ' ' + ne + '@' + freq + ' target[' + k + '] 与原始表不一致');
            if (!checkVal(mod.ov('sm', ne, freq, k), svv)) throw new Error('校验失败：ov ' + bd.band + ' ' + ne + '@' + freq + ' sim[' + k + '] 与原始表不一致');
            if (!checkVal(mod.ovAt('tg', ci, ne, freq, k), tv)) throw new Error('校验失败：ovAt ' + bd.band + ' ' + ne + '@' + freq + ' target[' + k + ']');
            if (!checkVal(mod.ovAt('sm', ci, ne, freq, k), svv)) throw new Error('校验失败：ovAt ' + bd.band + ' ' + ne + '@' + freq + ' sim[' + k + ']');
          }
        }
      }
    }
    const chs = mod.chansOf(bd.band).map(function (c) { return c.f; }).join(',');
    if (chs !== bd.channels.join(',')) throw new Error('校验失败：chansOf(' + bd.band + ') 应为 ' + bd.channels.join(','));
  }
  if (!mod.DB.osnr || !mod.DB.osnr.ch) throw new Error('校验失败：DB.osnr 缺失');
  const oExp = data.osnr;
  const oChs = oExp ? oExp.channels : [];
  if (!mod.OSNRCH || mod.OSNRCH.length !== oChs.length) throw new Error('校验失败：OSNRCH 长度不一致');
  if (mod.DB.osnr.ch.length !== oChs.length) throw new Error('校验失败：DB.osnr.ch 长度不一致');
  for (let ci = 0; ci < oChs.length; ci++) {
    if (mod.OSNRCH[ci] !== oChs[ci]) throw new Error('校验失败：OSNRCH[' + ci + '] 频率不一致');
    if (mod.DB.osnr.ch[ci] !== oChs[ci]) throw new Error('校验失败：DB.osnr.ch[' + ci + '] 频率不一致');
  }
  for (let si = 0; si < srcIds.length; si++) {
    const sid = srcIds[si];
    const arr = mod.DB.osnr[sid];
    if (!arr || arr.length !== oChs.length) throw new Error('校验失败：DB.osnr.' + sid + ' 信道数错误');
    for (let ci = 0; ci < oChs.length; ci++) {
      const chMap = arr[ci];
      if (!chMap) throw new Error('校验失败：DB.osnr.' + sid + '[' + ci + '] 缺失');
      const srcVals = si === 0 ? (oExp ? oExp.tVals : null) : (oExp ? oExp.sVals : null);
      for (let ni = 0; ni < NES.length; ni++) {
        const ne = NES[ni], got = chMap[ne];
        if (!got || got.length !== 9) throw new Error('校验失败：DB.osnr.' + sid + '[' + ci + '].' + ne + ' 长度错误');
        for (let k = 0; k < 9; k++) {
          const expect = srcVals ? numOrNull(srcVals[ci][ni][k]) : null;
          if (!checkVal(got[k], expect)) throw new Error('校验失败：DB.osnr.' + sid + ' CH ' + oChs[ci] + ' ' + ne + '[' + k + ']');
          if (!checkVal(mod.osvAt(sid, ci, ni, k), expect)) throw new Error('校验失败：osvAt ' + sid + ' CH ' + oChs[ci] + ' ' + ne + '[' + k + ']');
          if (!checkVal(mod.osvAt(sid, ci, ne, k), expect)) throw new Error('校验失败：osvAt(ne) ' + sid + ' CH ' + oChs[ci] + ' ' + ne + '[' + k + ']');
        }
      }
    }
  }
  /* OSNM：各波段 / 网元 OSNR 真实端口元信息（MO / 端口名 / metric）须与 OSNR 源表一致 */
  if (data.osnr && data.osnr.meta) {
    for (const bd of Object.keys(data.osnr.meta)) {
      for (let ni = 0; ni < NES.length; ni++) {
        const ne = NES[ni], exp = data.osnr.meta[bd][ne] || null, got = mod.osnrMeta(bd, ne);
        if (!exp && !got) continue;
        if (!exp || !got || got.mo !== exp.mo || got.nm !== exp.nm || got.mt !== exp.mt) {
          throw new Error('校验失败：osnrMeta(' + bd + ', ' + ne + ') 应为 ' + JSON.stringify(exp) + '，实际 ' + JSON.stringify(got));
        }
      }
    }
  }
  mod.setBandCh(data.bands[0].band, data.bands[0].channels[0]);
  return mod;
}

/* ================= 主流程 ================= */

function pad2(n) { return n < 10 ? '0' + n : String(n); }

function stampNow() {
  const d = new Date();
  return String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
    pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}

/* 判断工作簿是否仅含 OSNR 行（如 case2-*-osnr-error-time.xlsx）：
 * 所有数据行（首列 S1–S6）的 leaf / metric 均为 OSNR 且无 OCM 行 → 作为 OSNR λ 数据源，而非 C/L 全量采样表 */
function isOsnrOnlyWorkbook(wb) {
  const sh = pickSheet(wb.sheets, 'target');
  if (!sh) return false;
  let n = 0;
  for (let r = 0; r < sh.rows.length; r++) {
    const row = sh.rows[r];
    if (!row) continue;
    const ne = cell(row[0]), mo = cell(row[1]);
    if (NES.indexOf(ne) < 0 || mo === 'MO / object') continue;
    n++;
    if (mo === 'OCM' || cell(row[3]) !== 'OSNR') return false;
  }
  return n > 0;
}

/* 按文件名中的 cband / lband / osnr 标记 + 表内容区分表格：
 *  - 全量 C / L 波段表（含 OCM / 非 OSNR 行）：同波段多份取最新加入的一份
 *  - 仅 OSNR 行的波段表（如 case2-cband-osnr-error-time.xlsx）：按波段各自取最新，供 OSNR λ 图合并使用
 *  - 无波段标记但文件名含 osnr 的全局 OSNR 表：取最新一份
 */
function pickBandFiles() {
  if (!fs.existsSync(LATEST_DIR)) {
    fs.mkdirSync(LATEST_DIR, { recursive: true });
    throw new Error('缺少目录 src/data/latest，请先把 Excel 表格放入后重试');
  }
  const files = fs.readdirSync(LATEST_DIR)
    .filter(function (f) { return /\.(xlsx|xlsm)$/i.test(f) && f.charAt(0) !== '~' && f.charAt(0) !== '.'; })
    .map(function (f) {
      const p = path.join(LATEST_DIR, f);
      const st = fs.statSync(p);
      return { name: f, path: p, mtime: st.mtimeMs };
    })
    .sort(function (a, b) { return b.mtime - a.mtime; });
  if (!files.length) throw new Error('src/data/latest 下没有 .xlsx 文件，请先放入采样表');
  const picks = { C: null, L: null, osnrBand: { C: null, L: null }, osnrAll: null };
  const ignored = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i], nm = f.name;
    const isC = /cband/i.test(nm), isL = /lband/i.test(nm), isOsnr = /osnr/i.test(nm);
    if (!isC && !isL) {
      if (!isOsnr) { ignored.push(nm + '（文件名缺少 cband / lband / osnr 标记）'); continue; }
      if (picks.osnrAll) { ignored.push(nm + '（已有更新的 ' + picks.osnrAll.name + '）'); continue; }
      picks.osnrAll = f;
      continue;
    }
    const band = isC ? 'C' : 'L';
    let wb;
    try {
      wb = readXlsx(f.path);
    } catch (e) {
      ignored.push(nm + '（无法读取：' + (e && e.message ? e.message : e) + '）');
      continue;
    }
    if (isOsnrOnlyWorkbook(wb)) {
      if (picks.osnrBand[band]) { ignored.push(nm + '（' + band + ' Band 已有更新的 OSNR 表 ' + picks.osnrBand[band].name + '）'); continue; }
      picks.osnrBand[band] = f;
    } else {
      if (picks[band]) { ignored.push(nm + '（同波段已有更新的 ' + picks[band].name + '）'); continue; }
      picks[band] = f;
    }
  }
  if (ignored.length) {
    console.log('  忽略：');
    for (let i = 0; i < ignored.length; i++) console.log('       ' + ignored[i]);
  }
  if (!picks.C && !picks.L) throw new Error('src/data/latest 中未找到可用的 cband / lband 全量采样表');
  if (!picks.C) console.log('  [提示] 未找到 C Band 全量表格（文件名需含 cband），仅生成 L Band 数据');
  if (!picks.L) console.log('  [提示] 未找到 L Band 全量表格（文件名需含 lband），仅生成 C Band 数据');
  if (!picks.osnrBand.C && !picks.osnrBand.L && !picks.osnrAll) console.log('  [提示] 未找到 OSNR 表格（文件名需含 osnr 或 cband/lband 的仅 OSNR 表），OSNR λ 图无数据');
  return picks;
}

function pickSheet(sheets, kind) {
  const re = kind === 'target' ? /^target/i : /^sim/i;
  for (let i = 0; i < sheets.length; i++) if (re.test(sheets[i].name)) return sheets[i];
  return sheets[kind === 'target' ? 0 : 1] || null;
}

function runViteBuild() {
  const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteBin)) throw new Error('未找到 vite（请先 npm install）');
  const r = spawnSync(process.execPath, [viteBin, 'build'], { cwd: ROOT, stdio: 'inherit' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error('vite build 失败（exit ' + r.status + '）');
}

async function main() {
  const args = process.argv.slice(2);
  const noBuild = args.indexOf('--no-build') >= 0;

  console.log('▶ 扫描最新表格目录：src/data/latest');
  const picks = pickBandFiles();
  const stamp = stampNow();
  const bandDatas = [];
  const order = ['C', 'L'];
  for (let oi = 0; oi < order.length; oi++) {
    const band = order[oi], picked = picks[band];
    if (!picked) continue;
    console.log('  [' + band + ' Band] 使用表格：' + picked.name);
    const wb = readXlsx(picked.path);
    console.log('  工作表：' + wb.sheets.map(function (s) { return s.name + '(' + s.rows.length + ')'; }).join(' | '));
    const targetSheet = pickSheet(wb.sheets, 'target');
    const simSheet = pickSheet(wb.sheets, 'sim');
    if (!targetSheet || !simSheet) throw new Error(band + ' Band 表格中未找到 target / sim 数据表');
    const sourceRel = path.relative(ROOT, picked.path).replace(/\\/g, '/');
    const bd = buildBandData(band, sourceRel, { targetSheet: targetSheet, simSheet: simSheet });
    console.log('  ' + band + ' Band 信道频率（' + bd.nCh + '）：' + bd.channels.map(function (f) { return f + ' (' + (f / 1e6).toFixed(2) + ' THz)'; }).join(', '));
    console.log('  ' + band + ' Band 解析结果：target ' + bd.targetTotal + ' 行（' + bd.targetNonOcm + ' 非 OCM + ' + bd.targetOcm + ' OCM），sim ' +
      bd.simTotal + ' 行（' + bd.simNonOcm + ' 非 OCM + ' + bd.simOcm + ' OCM），合并 ' + bd.rows.length + ' 行');
    bandDatas.push(bd);
  }

  let osnrData = null;
  if (picks.osnrBand.C || picks.osnrBand.L || picks.osnrAll) {
    const osnrCache = new Map();
    const osnrOf = function (file) {
      if (!osnrCache.has(file.path)) osnrCache.set(file.path, readOsnrFile(file));
      return osnrCache.get(file.path);
    };
    const parts = [], order = ['C', 'L'];
    for (let bi = 0; bi < order.length; bi++) {
      const band = order[bi], fb = picks.osnrBand[band], fa = picks.osnrAll;
      let part = fb ? { band: band, file: fb, data: osnrOf(fb) } : null;
      if (fa) {
        if (part && fa.mtime < part.file.mtime) {
          console.log('  [提示] OSNR 全局表 ' + fa.name + ' 早于 ' + band + ' Band OSNR 表 ' + fb.name + '，' + band + ' Band 采用较新的 ' + fb.name);
        } else {
          const da = osnrOf(fa);
          if (da.channels.some(function (f) { return bandOfFreq(f) === band; })) part = { band: band, file: fa, data: da };
        }
      }
      if (part) parts.push(part);
    }
    osnrData = mergeOsnrParts(parts);
    const usedInfo = [];
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      let hit = null;
      for (let j = 0; j < usedInfo.length; j++) if (usedInfo[j].data === p.data) hit = usedInfo[j];
      if (!hit) { hit = { data: p.data, bands: [] }; usedInfo.push(hit); }
      if (hit.bands.indexOf(p.band) < 0) hit.bands.push(p.band);
    }
    for (let i = 0; i < usedInfo.length; i++) {
      const u = usedInfo[i];
      console.log('  [OSNR] 使用表格：' + u.data.fileName + '（' + u.bands.join(' + ') + ' Band）');
      console.log('  工作表：' + u.data.sheetInfo);
    }
    console.log('  OSNR 信道频率（' + osnrData.nCh + '，升序）：' + osnrData.channels.map(function (f) { return f + ' (' + (f / 1e6).toFixed(2) + ' THz)'; }).join(', '));
    console.log('  OSNR 解析结果：target ' + osnrData.targetTotal + ' 行（有效值 ' + osnrData.tValid + '）· sim ' + osnrData.simTotal + ' 行（有效值 ' + osnrData.sValid + '）');
    if (osnrData.tNonS6 > 0) console.log('  [提示] OSNR target 表中 S1–S5 存在非空值（' + osnrData.tNonS6 + ' 个），按固定规则图表仅展示 S6 的 Target 值，S1–S5 Target 已忽略');
  }
  const data = combineBandData(bandDatas, stamp, osnrData);
  const nShared = data.rows.filter(function (r) { return !r.mb; }).length;
  const nC = data.rows.filter(function (r) { return r.mb === 'C'; }).length;
  const nL = data.rows.filter(function (r) { return r.mb === 'L'; }).length;
  console.log('  汇总：' + data.nCh + ' 个信道（' + data.bands.map(function (b) { return b.band + ' ' + b.nCh; }).join(' + ') + '）· ROWS ' + data.rows.length +
    ' 行（公共 ' + nShared + ' + C 独有 ' + nC + ' + L 独有 ' + nL + '）× ' + data.nCh + ' 信道逐行数据');
  if (osnrData) console.log('  OSNR：' + osnrData.nCh + ' 个信道 × ' + NES.length + ' 个网元（S1–S6）× 9 KEY');

  const oldText = fs.readFileSync(DEMO_JS, 'utf8');
  const newText = renderDemoFile(oldText, data);
  fs.writeFileSync(DEMO_JS, newText.replace(/\r\n/g, '\n'), 'utf8');

  try {
    await verifyDemo(data);
  } catch (e) {
    fs.writeFileSync(DEMO_JS, oldText, 'utf8');
    throw e;
  }
  console.log('✔ 已更新 src/data/demo.js（ROWS / CHS / CHLIST / BANDS / OT / O8 / OSCH / OST / OSS / OSNM / DBV=' + data.dbv + '）');

  if (noBuild) {
    console.log('已跳过构建（--no-build）');
    return;
  }

  console.log('▶ 执行 vite build');
  runViteBuild();
  if (!fs.existsSync(DIST_HTML)) throw new Error('构建完成但未找到 dist/index.html');
  const outName = 'Target and Sim Compare ' + stamp + '.html';
  const outPath = path.join(ROOT, outName);
  fs.copyFileSync(DIST_HTML, outPath);
  const size = fs.statSync(outPath).size;
  console.log('✔ 已生成分享用单文件 HTML：' + outName + '（' + (size / 1024).toFixed(1) + ' KB）');
  console.log('  路径：' + outPath);
}

main().catch(function (e) {
  console.error('\n✘ 更新失败：' + (e && e.message ? e.message : e));
  if (e && e.stack) console.error(e.stack);
  process.exit(1);
});
