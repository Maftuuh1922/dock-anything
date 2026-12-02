#!/usr/bin/env node
/*
 * Mail merge: one DOCX template with {{field}} placeholders + a CSV (or JSON
 * rows) in, one document per row out. Uses the same engine the editor uses, so
 * every merged file is a normal DOCX with styles and numbering intact.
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

/** Minimal CSV parser: quotes, escaped quotes, comma or semicolon. */
function parseCsv(text) {
  const src = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!src) return [];
  const first = src.split('\n')[0];
  const delim = first.split(';').length > first.split(',').length ? ';' : ',';
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim());
  return rows.slice(1)
    .filter((r) => r.some((c) => c.trim() !== ''))
    .map((r) => {
      const out = {};
      header.forEach((h, i) => { out[h] = (r[i] || '').trim(); });
      return out;
    });
}

function applyRow(text, row) {
  return String(text).replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (all, key) =>
    Object.prototype.hasOwnProperty.call(row, key) ? String(row[key]) : all);
}

/**
 * @param {string} templatePath .docx with {{placeholders}}
 * @param {string|Array<object>} data CSV text or row objects
 * @param {{namePattern?: string}} opts namePattern uses {field} tokens
 * @returns {Promise<Array<{name: string, bytes: Uint8Array, fields: object}>>}
 */
async function merge(templatePath, data, opts = {}) {
  const bytes = new Uint8Array(fs.readFileSync(templatePath));
  const rows = Array.isArray(data) ? data : parseCsv(data);
  if (!rows.length) throw new Error('no data rows (need a header row plus at least one row)');
  const pattern = opts.namePattern || 'merge-{row}.docx';
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const doc = await DK.docx.parseDocx(bytes);
    const row = rows[i];
    for (const key of Object.keys(row)) {
      // replaceInDoc matches literal text, so cover both brace styles.
      for (const token of ['{{' + key + '}}', '{{ ' + key + ' }}']) {
        DK.ops.replaceInDoc(doc, token, row[key], { all: true });
      }
    }
    const name = pattern.replace(/\{(\w+)\}/g, (all, token) =>
      token === 'row' ? String(i + 1) : (row[token] != null ? row[token] : all));
    const merged = await DK.docx.serializeDocx(doc);
    out.push({ name, bytes: merged, fields: row });
  }
  return out;
}

/** Merge and return one zip (entries: document name → bytes). */
async function mergeZip(templatePath, data, opts = {}) {
  const docs = await merge(templatePath, data, opts);
  const entries = new Map();
  const used = new Set();
  for (const d of docs) {
    let name = d.name.replace(/[\\/:*?"<>|]/g, '-');
    if (!/\.docx$/i.test(name)) name += '.docx';
    while (used.has(name)) name = name.replace(/\.docx$/i, '-2.docx');
    used.add(name);
    entries.set(name, d.bytes);
  }
  const zip = await DK.zip.writeZip(entries);
  return { zip: Buffer.from(zip), count: docs.length, names: [...entries.keys()] };
}

module.exports = { merge, mergeZip, parseCsv, applyRow };
