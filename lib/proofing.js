#!/usr/bin/env node
/*
 * Proofing checks without a dictionary (none is installed here): catch the
 * mechanical mistakes a spell checker would never see — doubled words, spacing
 * around punctuation, repeated spaces, unbalanced brackets and quotes, and
 * trailing whitespace. Reports block ids so the caller can jump to the text.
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
      (cell.blocks || []).map((x) => (x.runs || []).map((r) => r.text || '').join('')).join(' ')).join(' | ')).join('\n');
  }
  return (b.runs || []).map((r) => r.text || '').join('');
}

const RULES = [
  { id: 'double-word', re: /\b([A-Za-zÀ-ÿ]{2,})\s+\1\b/gi, message: 'kata berulang' },
  { id: 'space-before-punct', re: /\s+[,.;:!?](?=\s|$)/g, message: 'spasi sebelum tanda baca' },
  { id: 'space-after-punct', re: /[,;:][A-Za-zÀ-ÿ]/g, message: 'tidak ada spasi setelah tanda baca' },
  { id: 'double-space', re: / {2,}/g, message: 'spasi ganda' },
  { id: 'trailing-space', re: /[ \t]+$/g, message: 'spasi di akhir baris' },
];

function checkText(text) {
  const issues = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text)) !== null) {
      issues.push({ rule: rule.id, message: rule.message, at: m.index, sample: text.slice(Math.max(0, m.index - 12), m.index + 24) });
      if (m.index === rule.re.lastIndex) rule.re.lastIndex++;
    }
  }
  const pairs = [['(', ')'], ['[', ']'], ['{', '}']];
  for (const [open, close] of pairs) {
    const o = (text.split(open).length - 1);
    const c = (text.split(close).length - 1);
    if (o !== c) issues.push({ rule: 'unbalanced-bracket', message: `${open}${close} tidak seimbang (${o} vs ${c})`, at: 0, sample: '' });
  }
  const quotes = (text.split('"').length - 1);
  if (quotes % 2 === 1) issues.push({ rule: 'unbalanced-quote', message: 'tanda kutip " tidak seimbang', at: 0, sample: '' });
  return issues.sort((a, b) => a.at - b.at);
}

function checkDoc(doc) {
  const out = [];
  for (const b of doc.blocks || []) {
    if (b.type === 'table') {
      (b.rows || []).forEach((row, r) => row.forEach((cell, c) => {
        const text = (cell.blocks || []).map(blockText).join('\n');
        checkText(text).forEach((i) => out.push(Object.assign({ blockId: b.id, table: `${r + 1}:${c + 1}` }, i)));
      }));
      continue;
    }
    if (b.type !== 'paragraph') continue;
    checkText(blockText(b)).forEach((i) => out.push(Object.assign({ blockId: b.id }, i)));
  }
  return out;
}

async function checkFile(file) {
  const bytes = new Uint8Array(fs.readFileSync(file));
  const doc = await DK.docx.parseDocx(bytes);
  const issues = checkDoc(doc);
  return { file: path.resolve(file), issues, ok: issues.length === 0 };
}

function toText(report) {
  if (report.ok) return `${path.basename(report.file)}: bersih (0 temuan)`;
  const lines = [`${path.basename(report.file)}: ${report.issues.length} temuan`];
  for (const i of report.issues.slice(0, 50)) {
    lines.push('  ' + i.blockId + (i.table ? '[' + i.table + ']' : '') + '  ' + i.message +
      (i.sample ? ' · "' + i.sample.trim() + '"' : ''));
  }
  if (report.issues.length > 50) lines.push(`  … ${report.issues.length - 50} temuan lain`);
  return lines.join('\n');
}

module.exports = { checkDoc, checkFile, checkText, toText };
