#!/usr/bin/env node
/*
 * Minimal PDF text extractor (no external tools).
 *
 * Reads every content stream, inflates FlateDecode, walks the text operators
 * (Tj/TJ/'/") while tracking the text matrix, and rebuilds lines from the
 * glyph positions. Good enough to keep the reading order and rough layout of
 * a text PDF: columns come out in x-order, pages stay separate.
 */
'use strict';

const zlib = require('node:zlib');

function unescapePdfString(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') { out += c; continue; }
    const n = s[++i];
    if (n === 'n') out += '\n';
    else if (n === 'r') out += '\r';
    else if (n === 't') out += '\t';
    else if (n === 'b') out += '\b';
    else if (n === 'f') out += '\f';
    else if (n === '(' || n === ')' || n === '\\') out += n;
    else if (n >= '0' && n <= '7') {
      let oct = n;
      for (let k = 0; k < 2 && s[i + 1] >= '0' && s[i + 1] <= '7'; k++) oct += s[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else if (n === '\n') { /* line continuation */ }
    else if (n != null) out += n;
  }
  return out;
}

function decodeString(raw) {
  if (raw.startsWith('<') && raw.endsWith('>')) {
    const hex = raw.slice(1, -1).replace(/[^0-9a-fA-F]/g, '');
    let out = '';
    for (let i = 0; i + 1 < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
    return out;
  }
  return unescapePdfString(raw.slice(1, -1));
}

function tokenize(content) {
  const tokens = [];
  let i = 0;
  const n = content.length;
  while (i < n) {
    const ch = content[i];
    if (ch === '%') { while (i < n && content[i] !== '\n') i++; continue; }
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '(') {
      let depth = 1, j = i + 1, raw = '(';
      while (j < n && depth > 0) {
        const c = content[j];
        if (c === '\\') { raw += c + (content[j + 1] || ''); j += 2; continue; }
        if (c === '(') depth++;
        else if (c === ')') { depth--; if (depth === 0) { raw += ')'; j++; break; } }
        raw += c; j++;
      }
      tokens.push({ t: 'str', v: decodeString(raw) });
      i = j; continue;
    }
    if (ch === '<' && content[i + 1] === '<') { i += 2; tokens.push({ t: 'op', v: '<<' }); continue; }
    if (ch === '>' && content[i + 1] === '>') { i += 2; tokens.push({ t: 'op', v: '>>' }); continue; }
    if (ch === '<') {
      let j = content.indexOf('>', i);
      if (j === -1) j = n;
      tokens.push({ t: 'str', v: decodeString(content.slice(i, j + 1)) });
      i = j + 1; continue;
    }
    if (ch === '[' || ch === ']') { tokens.push({ t: 'op', v: ch }); i++; continue; }
    if (ch === '/') {
      let j = i + 1;
      while (j < n && !/[\s\/\[\]<>()]/.test(content[j])) j++;
      tokens.push({ t: 'name', v: content.slice(i + 1, j) });
      i = j; continue;
    }
    if (/[+-]?[0-9.]+/.test(content.slice(i, i + 2)) && /[0-9.+-]/.test(ch)) {
      let j = i;
      while (j < n && /[0-9.+-]/.test(content[j])) j++;
      tokens.push({ t: 'num', v: parseFloat(content.slice(i, j)) });
      i = j; continue;
    }
    let j = i;
    while (j < n && !/[\s\/\[\]<>()]/.test(content[j])) j++;
    tokens.push({ t: 'op', v: content.slice(i, j) });
    i = j;
  }
  return tokens;
}

function extractPageText(content) {
  const tokens = tokenize(content);
  const pieces = [];
  let x = 0, y = 0, lead = 0;
  const stack = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.t === 'num') { stack.push(tok.v); continue; }
    if (tok.t !== 'op') { stack.push(tok.v); continue; }
    const op = tok.v;
    if (op === 'BT') { x = 0; y = 0; stack.length = 0; continue; }
    if (op === 'ET') { stack.length = 0; continue; }
    if (op === 'Td' || op === 'TD') {
      const tx = stack[stack.length - 2], ty = stack[stack.length - 1];
      if (typeof tx === 'number' && typeof ty === 'number') { x += tx; y += ty; if (op === 'TD') lead = -ty; }
      stack.length = 0; continue;
    }
    if (op === 'Tm') {
      const a = stack.slice(-6);
      if (a.length === 6 && a.every((v) => typeof v === 'number')) { x = a[4]; y = a[5]; }
      stack.length = 0; continue;
    }
    if (op === 'T*') { y -= lead || 12; stack.length = 0; continue; }
    if (op === 'TL') { const v = stack[stack.length - 1]; if (typeof v === 'number') lead = v; stack.length = 0; continue; }
    if (op === 'Tj' || op === "'" || op === '"') {
      const s = stack.filter((v) => typeof v === 'string').pop();
      if (s) pieces.push({ x, y, text: s });
      if (op !== 'Tj') y -= lead || 12;
      stack.length = 0; continue;
    }
    if (op === 'TJ') {
      let text = '';
      for (const v of stack) {
        if (typeof v === 'string') text += v;
        else if (typeof v === 'number' && v < -120 && !text.endsWith(' ')) text += ' ';
      }
      if (text) pieces.push({ x, y, text });
      stack.length = 0; continue;
    }
    if (op === '[') { stack.push('['); continue; }
    stack.length = 0;
  }
  // Group into lines by y (rounded), then order by x.
  const lines = new Map();
  for (const p of pieces) {
    const key = Math.round(p.y / 3) * 3;
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key).push(p);
  }
  const allRows = [...lines.entries()].sort((a, b) => b[0] - a[0]);
  // Two-column pages: split by the x of the first glyph when both sides hold
  // enough lines. Left column is read fully before the right one.
  const starts = allRows.map(([, parts]) => parts.slice().sort((a, b) => a.x - b.x)[0].x);
  const minX = Math.min(...starts);
  const maxX = Math.max(...starts);
  let order = allRows;
  if (maxX - minX > 280) {
    const mid = (minX + maxX) / 2;
    const left = [];
    const right = [];
    allRows.forEach((row) => {
      const x = row[1].slice().sort((a, b) => a.x - b.x)[0].x;
      (x < mid ? left : right).push(row);
    });
    if (left.length >= 3 && right.length >= 3) order = left.concat(right);
  }
  const out = [];
  order.forEach(([, parts]) => {
    parts.sort((a, b) => a.x - b.x);
    let text = '';
    let prevEnd = null;
    for (const part of parts) {
      if (prevEnd != null && part.x - prevEnd > 2 && !text.endsWith(' ')) text += ' ';
      text += part.text;
      prevEnd = part.x + part.text.length * 4.5;
    }
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean) out.push(clean);
  });
  return out;
}

function jpegSize(buf) {
  let i = 2;
  while (i < buf.length - 9) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return { width: 400, height: 300 };
}

function inflateStream(raw) {
  try { return zlib.inflateSync(raw).toString('latin1'); } catch (e) { /* not deflate */ }
  try { return zlib.inflateRawSync(raw).toString('latin1'); } catch (e) { /* not raw deflate */ }
  return raw.toString('latin1');
}

/** @returns {{pages: string[][]}} lines per page */
function extract(bytes) {
  const images = [];
  const buf = Buffer.from(bytes);
  const s = buf.toString('latin1');
  const pages = [];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endstream', start);
    if (end === -1) break;
    const chunk = buf.subarray(start, end);
    // Image XObject: DCTDecode payload is a complete JPEG, keep it as-is.
    const dict = s.slice(Math.max(0, m.index - 600), m.index);
    if (/\/Subtype\s*\/Image/.test(dict) && /\/DCTDecode/.test(dict)) {
      images.push(Buffer.from(chunk));
      re.lastIndex = end + 9;
      continue;
    }
    const content = inflateStream(chunk);
    if (!/\bTj\b|\bTJ\b|\bTd\b/.test(content)) { re.lastIndex = end + 9; continue; }
    const lines = extractPageText(content);
    if (lines.length) pages.push(lines);
    re.lastIndex = end + 9;
  }
  return { pages, images };
}

/** Turn extracted pages into editor blocks, one paragraph per line. */
function toBlocks(doc, opts = {}) {
  const { pages } = extract(doc);
  const blocks = [];
  const DK = globalThis.DockAnything;
  pages.forEach((lines, pageIndex) => {
    lines.forEach((line, lineIndex) => {
      const runs = [{ text: line }];
      const block = { type: 'paragraph', runs: runs };
      if (pageIndex > 0 && lineIndex === 0) block.pageBreakBefore = true;
      blocks.push(block);
    });
  });
  return blocks;
}

module.exports = { extract, toBlocks };
