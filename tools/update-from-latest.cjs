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

/* OCH 模板名中的 {slot} 与既有演示数据保持一致：S1→2，S6→1 */
function resolveName(ne, nm) {
  if (nm.indexOf('{slot}') < 0) return nm;
  return nm.replace(/\{slot\}/g, ne === 'S1' ? '2' : '1');
}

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

function rowKey(r) { return [r.ne, r.mo, r.nm, r.mt].join('\u0001'); }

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

function rowKeyOf(r) { return [r.ne, r.mo, r.nm, r.mt].join('\u0001'); }

/*
 * 汇总 C / L 两个波段的数据并打波段标记：
 *  - 信道：按波段顺序（C → L）扁平拼接，CHLIST 各项自带 b，BANDS 记录各波段信道
 *  - ROWS：公共行（两波段同行名）合并为一行（mb=''）；波段独有行（如 S1/S2/S5 端口）分别保留并标 mb='C'/'L'
 */
function combineBandData(bandDatas, stamp) {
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
    o8: o8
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
  /* 双波段模型接口：波段切换 / 端口联动 / 按波段取行 / 按信道索引取数 */
  const portExp = {
    C: { 'S1.IN.E': 'PORT-1-1-2SIG', 'S1.OUT.E': 'PORT-1-1-2A', 'S2.IN.P': 'PORT-1-50-M1D1', 'S5.OUT.P': 'PORT-1-50-M1D1' },
    L: { 'S1.IN.E': 'PORT-1-1-1SIG', 'S1.OUT.E': 'PORT-1-1-1A', 'S2.IN.P': 'PORT-1-50-M33D33', 'S5.OUT.P': 'PORT-1-50-M33D33' }
  };
  for (let bi = 0; bi < data.bandData.length; bi++) {
    const bd = data.bandData[bi];
    for (let lc = 0; lc < bd.nCh; lc++) {
      const f = bd.channels[lc], ci = mod.chiOf(f);
      if (ci < 0) throw new Error('校验失败：chiOf 无法识别信道 ' + f);
      const ret = mod.setBandCh(bd.band, f);
      if (!ret || ret.f !== f || ret.b !== bd.band) throw new Error('校验失败：setBandCh(' + bd.band + ', ' + f + ') 返回值错误');
      if (mod.curBand() !== bd.band || mod.curCh().f !== f || mod.chi() !== ci) throw new Error('校验失败：切换 ' + bd.band + ' / ' + f + ' 后状态错误');
      const expLabel = 'OCH ' + (f / 1e6).toFixed(2) + ' ' + bd.band;
      if (mod.chLabel() !== expLabel) throw new Error('校验失败：chLabel 应为 ' + expLabel + '，实际 ' + mod.chLabel());
      const pe = portExp[bd.band], ob = bd.band === 'C' ? 'L' : 'C', poe = portExp[ob];
      for (const pid in pe) {
        if (!Object.prototype.hasOwnProperty.call(pe, pid)) continue;
        if (mod.portOf(pid, bd.band) !== pe[pid]) throw new Error('校验失败：portOf(' + pid + ', ' + bd.band + ') 应为 ' + pe[pid] + '，实际 ' + mod.portOf(pid, bd.band));
        if (mod.portOf(pid, ob) !== poe[pid]) throw new Error('校验失败：portOf(' + pid + ', ' + ob + ') 应为 ' + poe[pid] + '，实际 ' + mod.portOf(pid, ob));
      }
      if (mod.chLabel(mod.CHLIST[ci]) !== expLabel) throw new Error('校验失败：CHLIST 信道标签应为 ' + expLabel);
      const s1rid = mod.ridx('S1.SIG.IN', bd.band);
      if (s1rid < 0 || mod.ROWS[s1rid].mb !== bd.band) throw new Error('校验失败：' + bd.band + ' Band ridx(S1.SIG.IN) 未命中波段独有行');
      const bdS1 = bd.rows.filter(function (r) { return r.slot === 'S1.SIG.IN'; })[0];
      if (!bdS1) throw new Error('校验失败：' + bd.band + ' Band 缺少 S1.SIG.IN 行');
      /* 公共 OCH 行取自合并后的 data.rows（tVals 按全局信道索引 ci），svAt 按波段取行读 DB.rows[ci] */
      const bdOch = data.rows.filter(function (r) { return r.slot === 'S1.OCH'; })[0];
      if (!bdOch) throw new Error('校验失败：缺少 S1.OCH 行');
      for (let k = 0; k < 9; k++) {
        if (!checkVal(mod.sv('tg', 'S1.SIG.IN', k), numOrNull(bdS1.tVals[lc][k]))) throw new Error('校验失败：sv ' + bd.band + ' S1.SIG.IN target[' + k + '] 与原始表不一致');
        if (!checkVal(mod.sv('sm', 'S1.SIG.IN', k), numOrNull(bdS1.sVals[lc][k]))) throw new Error('校验失败：sv ' + bd.band + ' S1.SIG.IN sim[' + k + '] 与原始表不一致');
        if (!checkVal(mod.svAt('tg', ci, 'S1.SIG.IN', k), numOrNull(bdS1.tVals[lc][k]))) throw new Error('校验失败：svAt ' + bd.band + ' S1.SIG.IN target[' + k + '] 与原始表不一致');
        if (!checkVal(mod.svAt('sm', ci, 'S1.SIG.IN', k), numOrNull(bdS1.sVals[lc][k]))) throw new Error('校验失败：svAt ' + bd.band + ' S1.SIG.IN sim[' + k + '] 与原始表不一致');
        if (!checkVal(mod.svAt('tg', ci, 'S1.OCH', k), numOrNull(bdOch.tVals[ci][k]))) throw new Error('校验失败：svAt ' + bd.band + ' S1.OCH target[' + k + '] 与原始表不一致');
        if (!checkVal(mod.svAt('sm', ci, 'S1.OCH', k), numOrNull(bdOch.sVals[ci][k]))) throw new Error('校验失败：svAt ' + bd.band + ' S1.OCH sim[' + k + '] 与原始表不一致');
      }
      const orid = mod.ridx('OSNR');
      const bdOsnr = bd.rows.filter(function (r) { return r.mt === 'OSNR'; })[0];
      if (orid < 0 || !bdOsnr) throw new Error('校验失败：缺少 OSNR 行');
      for (let k = 0; k < 9; k++) {
        if (!checkVal(mod.rv('tg', orid, k), numOrNull(bdOsnr.tVals[lc][k]))) throw new Error('校验失败：rv ' + bd.band + ' OSNR target[' + k + '] 与原始表不一致');
        if (!checkVal(mod.rv('sm', orid, k), numOrNull(bdOsnr.sVals[lc][k]))) throw new Error('校验失败：rv ' + bd.band + ' OSNR sim[' + k + '] 与原始表不一致');
      }
      /* OCM map 的频点键为 kHz 级数字（如 186150） */
      const sm2 = bd.tOcm[lc].get('S2'), ocmExp = sm2 && sm2.get(186150) ? numOrNull(sm2.get(186150)[3]) : null;
      if (!checkVal(mod.ov('tg', 'S2', 186150, 3), ocmExp)) throw new Error('校验失败：ov ' + bd.band + ' S2@186150[3] 与原始表不一致');
      for (let k = 0; k < 9; k++) {
        if (!checkVal(mod.rvAt('tg', ci, orid, k), numOrNull(data.rows[orid].tVals[ci][k]))) throw new Error('校验失败：rvAt ' + bd.band + ' OSNR target[' + k + ']');
      }
      if (!checkVal(mod.ovAt('tg', ci, 'S2', 186150, 3), ocmExp)) throw new Error('校验失败：ovAt ' + bd.band + ' S2@186150[3]');
    }
    const chs = mod.chansOf(bd.band).map(function (c) { return c.f; }).join(',');
    if (chs !== bd.channels.join(',')) throw new Error('校验失败：chansOf(' + bd.band + ') 应为 ' + bd.channels.join(','));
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

/* 按文件名中的 cband / lband 标记区分双波段表格；同波段多份取最新加入的一份 */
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
  const picks = {}, ignored = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i], nm = f.name;
    let band = null;
    if (/cband/i.test(nm)) band = 'C';
    else if (/lband/i.test(nm)) band = 'L';
    if (!band) { ignored.push(nm + '（文件名缺少 cband / lband 标记）'); continue; }
    if (picks[band]) { ignored.push(nm + '（同波段已有更新的 ' + picks[band].name + '）'); continue; }
    picks[band] = f;
  }
  if (ignored.length) {
    console.log('  忽略：');
    for (let i = 0; i < ignored.length; i++) console.log('       ' + ignored[i]);
  }
  if (!picks.C && !picks.L) throw new Error('src/data/latest 中未找到文件名含 cband / lband 标记的表格');
  if (!picks.C) console.log('  [提示] 未找到 C Band 表格（文件名需含 cband），仅生成 L Band 数据');
  if (!picks.L) console.log('  [提示] 未找到 L Band 表格（文件名需含 lband），仅生成 C Band 数据');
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

  const data = combineBandData(bandDatas, stamp);
  const nShared = data.rows.filter(function (r) { return !r.mb; }).length;
  const nC = data.rows.filter(function (r) { return r.mb === 'C'; }).length;
  const nL = data.rows.filter(function (r) { return r.mb === 'L'; }).length;
  console.log('  汇总：' + data.nCh + ' 个信道（' + data.bands.map(function (b) { return b.band + ' ' + b.nCh; }).join(' + ') + '）· ROWS ' + data.rows.length +
    ' 行（公共 ' + nShared + ' + C 独有 ' + nC + ' + L 独有 ' + nL + '）× ' + data.nCh + ' 信道逐行数据');

  const oldText = fs.readFileSync(DEMO_JS, 'utf8');
  const newText = renderDemoFile(oldText, data);
  fs.writeFileSync(DEMO_JS, newText.replace(/\r\n/g, '\n'), 'utf8');

  try {
    await verifyDemo(data);
  } catch (e) {
    fs.writeFileSync(DEMO_JS, oldText, 'utf8');
    throw e;
  }
  console.log('✔ 已更新 src/data/demo.js（ROWS / CHS / CHLIST / BANDS / OT / O8 / DBV=' + data.dbv + '）');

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
