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

/* 旧表结构（单信道、无顶部频率分类）回退块 */
const LEGACY_BLOCKS = [{ f: 186150000, col: 4 }];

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

function parseTable(sheet) {
  const blocks = findBlocks(sheet) || LEGACY_BLOCKS;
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

function renderDataBlock(data) {
  const L = [];
  L.push('const CHS = [' + data.channels.join(', ') + '];');
  L.push('export const CHLIST = CHS.map(function (f) { return { f: f, b: chBand(f) }; });');
  L.push('export const ROWS = [];');
  L.push("function pvch(s) { var o = String(s).split('|'), i, r = []; for (i = 0; i < o.length; i++) r.push(pv(o[i])); return r; }");
  L.push("function ar(ne, mo, nm, mt, slot, band, ts, ss) { ROWS.push({ ne: ne, mo: mo, nm: nm, mt: mt, slot: slot || null, band: band || null, t: pvch(ts), s: pvch(ss) }); }");
  for (let i = 0; i < data.rows.length; i++) {
    const r = data.rows[i];
    const ts = r.tVals.map(joinVals).join('|');
    const ss = r.sVals.map(joinVals).join('|');
    L.push('ar(' + [jsSingle(r.ne), jsSingle(r.mo), jsSingle(r.nm), jsSingle(r.mt),
      r.slot ? jsSingle(r.slot) : 'null', jsSingle(r.band), jsSingle(ts), jsSingle(ss)].join(', ') + ');');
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

function buildDemoData(sourceRel, x, stamp) {
  const t = parseTable(x.targetSheet);
  const s = parseTable(x.simSheet);
  if (!t.nonOcm.length) throw new Error('target 表没有可用数据行');
  if (!s.nonOcm.length) throw new Error('sim 表没有可用数据行');
  if (t.channels.join(',') !== s.channels.join(',')) {
    throw new Error('target 与 sim 表的信道频率不一致：' + t.channels.join(',') + ' vs ' + s.channels.join(','));
  }
  const nCh = t.channels.length;

  for (let ci = 0; ci < nCh; ci++) {
    for (let i = 0; i < MID.length; i++) {
      const ne = MID[i];
      const tm = t.ocm[ci].get(ne), sm = s.ocm[ci].get(ne);
      const tmMiss = tm ? FREQ.filter(function (f) { return !tm.has(f); }) : FREQ.slice();
      const smMiss = sm ? FREQ.filter(function (f) { return !sm.has(f); }) : FREQ.slice();
      if (tmMiss.length) console.log('  [提示] CH ' + t.channels[ci] + ' target ' + ne + ' 缺少 ' + tmMiss.length + ' 个 OCM 频点（缺失按空值处理）：' + tmMiss.slice(0, 6).join(',') + (tmMiss.length > 6 ? '…' : ''));
      if (smMiss.length) console.log('  [提示] CH ' + t.channels[ci] + ' sim ' + ne + ' 缺少 ' + smMiss.length + ' 个 OCM 频点（缺失按空值处理）：' + smMiss.slice(0, 6).join(',') + (smMiss.length > 6 ? '…' : ''));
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
    sourceRel: sourceRel,
    stamp: stamp,
    dbv: stamp,
    channels: t.channels,
    nCh: nCh,
    targetTotal: t.dataRows, targetNonOcm: t.nonOcm.length, targetOcm: t.ocmRows,
    simTotal: s.dataRows, simNonOcm: s.nonOcm.length, simOcm: s.ocmRows,
    tOcm: t.ocm, sOcm: s.ocm,
    rows: rows, ot: ot, o8: o8
  };
}

function renderDemoFile(oldText, data) {
  const chTxt = data.channels.map(function (f) { return f + ' (' + (f / 1e6).toFixed(2) + ' THz)'; }).join(' / ');
  const header = '/* 内置演示数据：' + data.targetTotal + ' 行逐行扫描 × ' + data.nCh + ' 个信道频率 + OCM 64 通道频谱 + 位置拓扑\n' +
    ' * 数据源：' + data.sourceRel + '\n' +
    ' *   信道频率（' + data.nCh + ' 个）：' + chTxt + '\n' +
    ' *   target_case1_samples: ' + data.targetTotal + ' 行（' + data.targetNonOcm + ' 行网元/端口/放大/OCH + ' + data.targetOcm + ' 行 OCM）× ' + data.nCh + ' 信道\n' +
    ' *   sim_case1_samples:    ' + data.simTotal + ' 行（' + data.simNonOcm + ' 行 + ' + data.simOcm + ' 行 OCM）× ' + data.nCh + ' 信道\n' +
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
    if (ch.b !== ((ch.f / 1e6) < 191 ? 'L' : 'C')) throw new Error('校验失败：CHLIST[' + ci + '] 波段不一致');
  }
  if (!mod.DB.ch || mod.DB.ch.join(',') !== data.channels.join(',')) throw new Error('校验失败：DB.ch 与信道列表不一致');
  if (mod.curCh().f !== data.channels[0] || mod.chi() !== 0) throw new Error('校验失败：默认信道应为第一频率');
  if (mod.ROWS.length !== data.rows.length) throw new Error('校验失败：ROWS 行数不一致 ' + mod.ROWS.length + ' ≠ ' + data.rows.length);
  for (let i = 0; i < data.rows.length; i++) {
    const r = data.rows[i], m = mod.ROWS[i];
    if (m.ne !== r.ne || m.mo !== r.mo || m.nm !== r.nm || m.mt !== r.mt) throw new Error('校验失败：第 ' + i + ' 行元信息不一致');
    if (m.slot !== r.slot || (m.band || '') !== (r.band || '')) throw new Error('校验失败：第 ' + i + ' 行 slot/band 不一致');
    if (!m.t || m.t.length !== data.nCh || !m.s || m.s.length !== data.nCh) throw new Error('校验失败：第 ' + i + ' 行信道维度错误');
    for (let ci = 0; ci < data.nCh; ci++) {
      for (let k = 0; k < 9; k++) {
        if (!checkVal(m.t[ci][k], numOrNull(r.tVals[ci][k]))) throw new Error('校验失败：CH ' + data.channels[ci] + ' ' + r.ne + ' ' + r.nm + ' ' + r.mt + ' target[' + k + ']');
        if (!checkVal(m.s[ci][k], numOrNull(r.sVals[ci][k]))) throw new Error('校验失败：CH ' + data.channels[ci] + ' ' + r.ne + ' ' + r.nm + ' ' + r.mt + ' sim[' + k + ']');
      }
    }
  }
  const srcIds = ['tg', 'sm'];
  for (let si = 0; si < srcIds.length; si++) {
    const sid = srcIds[si], srcMaps = si === 0 ? data.tOcm : data.sOcm, sd = mod.DB[sid];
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
      for (let i = 0; i < MID.length; i++) {
        const ne = MID[i], srcMap = srcMaps[ci].get(ne), got = sd.ocm[ci] && sd.ocm[ci][ne];
        if (!got) throw new Error('校验失败：DB.' + sid + '.ocm[' + ci + '].' + ne + ' 缺失');
        const keys = Object.keys(got);
        if (keys.length !== FREQ.length) throw new Error('校验失败：DB.' + sid + '.ocm[' + ci + '].' + ne + ' 频点数 ' + keys.length);
        for (let f = 0; f < FREQ.length; f++) {
          const freq = FREQ[f];
          const arr = got[freq];
          if (!arr || arr.length !== 9) throw new Error('校验失败：DB.' + sid + '.ocm[' + ci + '].' + ne + '[' + freq + ']');
          for (let k = 0; k < 9; k++) {
            const expect = srcMap && srcMap.get(freq) ? numOrNull(srcMap.get(freq)[k]) : null;
            if (!checkVal(arr[k], expect)) throw new Error('校验失败：OCM CH ' + data.channels[ci] + ' ' + sid + ' ' + ne + ' ' + freq + '[' + k + ']');
          }
        }
      }
    }
  }
  return mod;
}

/* ================= 主流程 ================= */

function pad2(n) { return n < 10 ? '0' + n : String(n); }

function stampNow() {
  const d = new Date();
  return String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
    pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}

function pickLatestXlsx() {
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
  if (files.length > 1) {
    console.log('提示：src/data/latest 中有 ' + files.length + ' 份表格，已选择最新加入的一份：' + files[0].name);
    for (let i = 1; i < files.length; i++) console.log('      忽略：' + files[i].name);
  }
  return files[0];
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
  const picked = pickLatestXlsx();
  console.log('  使用表格：' + picked.name);

  const wb = readXlsx(picked.path);
  console.log('  工作表：' + wb.sheets.map(function (s) { return s.name + '(' + s.rows.length + ')'; }).join(' | '));
  const targetSheet = pickSheet(wb.sheets, 'target');
  const simSheet = pickSheet(wb.sheets, 'sim');
  if (!targetSheet || !simSheet) throw new Error('未找到 target / sim 数据表');

  const stamp = stampNow();
  const sourceRel = path.relative(ROOT, picked.path).replace(/\\/g, '/');
  const data = buildDemoData(sourceRel, { targetSheet: targetSheet, simSheet: simSheet }, stamp);

  console.log('  信道频率（' + data.nCh + '）：' + data.channels.map(function (f) { return f + ' (' + (f / 1e6).toFixed(2) + ' THz)'; }).join(', '));
  console.log('  解析结果：target ' + data.targetTotal + ' 行（' + data.targetNonOcm + ' 非 OCM + ' + data.targetOcm + ' OCM），sim ' +
    data.simTotal + ' 行（' + data.simNonOcm + ' 非 OCM + ' + data.simOcm + ' OCM），合并 ' + data.rows.length + ' 行 × ' + data.nCh + ' 信道逐行数据');

  const oldText = fs.readFileSync(DEMO_JS, 'utf8');
  const newText = renderDemoFile(oldText, data);
  fs.writeFileSync(DEMO_JS, newText.replace(/\r\n/g, '\n'), 'utf8');

  try {
    await verifyDemo(data);
  } catch (e) {
    fs.writeFileSync(DEMO_JS, oldText, 'utf8');
    throw e;
  }
  console.log('✔ 已更新 src/data/demo.js（ROWS / CHS / OT / O8 / DBV=' + data.dbv + '）');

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
