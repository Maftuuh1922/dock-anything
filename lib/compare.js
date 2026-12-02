#!/usr/bin/env node
/*
 * Document comparison — the WordCraft "document comparison" feature, built on
 * the block model we already parse.
 *
 * Compares two DOCX files block by block (paragraph text, list items, table
 * cells) with a longest-common-subsequence pass, so unchanged blocks stay
 * aligned and edits are reported as delete/insert/replace. Output is a JSON
 * report plus a short human summary; no new dependency.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

function loadEngine() {
  const root = path.join(__dirname, '..');
  if (!globalThis.DockAnything) {
    for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
      new Function(fs.readFileSync(path.join(root, 'engine', f), 'utf8'))();
    }
  }
  return globalThis.DockAnything;
}

const DK = loadEngine();

function blockText(b) {
  if (!b) return '';
  if (b.type === 'table') {
    return (b.rows || []).map((row) => row.map((cell) =>
      (cell.blocks || []).map((x) => (x.runs || []).map((r) => r.text || '').join('')).join(' ').trim()).join(' | ')).join('\n');
  }
  return (b.runs || []).map((r) => r.text || '').join('');
}

/** Blocks in reading order, tagged with a stable label. */
function blocks(doc) {
  return (doc.blocks || []).map((b, i) => ({
    index: i,
    id: b.id,
    type: b.type,
    style: b.style || null,
    text: blockText(b),
  }));
}

function lcs(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push([i, j]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return out;
}

/**
 * Compare two parsed documents.
 * Returns { equal, stats, changes: [{op, before?, after?}], outline }.
 */
function compareDocs(a, b) {
  const A = blocks(a), B = blocks(b);
  const pairs = lcs(A.map((x) => x.text), B.map((x) => x.text));
  const changes = [];
  let ai = 0, bi = 0;

  const flush = (aFrom, aTo, bFrom, bTo) => {
    const del = A.slice(aFrom, aTo);
    const ins = B.slice(bFrom, bTo);
    const n = Math.max(del.length, ins.length);
    for (let k = 0; k < n; k++) {
      const before = del[k];
      const after = ins[k];
      if (before && after) changes.push({ op: 'replace', before: pick(before), after: pick(after) });
      else if (before) changes.push({ op: 'delete', before: pick(before) });
      else if (after) changes.push({ op: 'insert', after: pick(after) });
    }
  };

  for (const [pa, pb] of pairs) {
    if (pa > ai || pb > bi) flush(ai, pa, bi, pb);
    ai = pa + 1; bi = pb + 1;
  }
  if (ai < A.length || bi < B.length) flush(ai, A.length, bi, B.length);

  const count = (op) => changes.filter((c) => c.op === op).length;
  return {
    equal: changes.length === 0,
    stats: {
      blocksA: A.length,
      blocksB: B.length,
      unchanged: pairs.length,
      inserted: count('insert'),
      deleted: count('delete'),
      replaced: count('replace'),
    },
    changes: changes.slice(0, 500),
    truncated: changes.length > 500,
  };
}

function pick(b) { return { index: b.index, id: b.id, type: b.type, style: b.style, text: b.text }; }

async function readDocx(file) {
  const bytes = new Uint8Array(fs.readFileSync(file));
  return DK.docx.parseDocx(bytes);
}

/** Compare two DOCX paths. */
async function compareFiles(fileA, fileB) {
  if (!fs.existsSync(fileA)) throw new Error('file not found: ' + fileA);
  if (!fs.existsSync(fileB)) throw new Error('file not found: ' + fileB);
  const a = await readDocx(fileA);
  const b = await readDocx(fileB);
  return Object.assign({ a: path.resolve(fileA), b: path.resolve(fileB) }, compareDocs(a, b));
}

/** Markdown-ish report for humans. */
function toText(report) {
  const s = report.stats;
  const lines = [
    `compare ${path.basename(report.a)} → ${path.basename(report.b)}`,
    `${s.blocksA} → ${s.blocksB} blok · ${s.unchanged} sama · +${s.inserted} / -${s.deleted} / ~${s.replaced}`,
    '',
  ];
  for (const c of report.changes) {
    if (c.op === 'replace') lines.push(`~ [${c.before.index}] ${c.before.text.slice(0, 90)}\n  → ${c.after.text.slice(0, 90)}`);
    else if (c.op === 'insert') lines.push(`+ [${c.after.index}] ${c.after.text.slice(0, 90)}`);
    else lines.push(`- [${c.before.index}] ${c.before.text.slice(0, 90)}`);
  }
  if (report.truncated) lines.push('… daftar dipotong di 500 perubahan');
  return lines.join('\n');
}

module.exports = { compareFiles, compareDocs, toText, blocks, blockText };
