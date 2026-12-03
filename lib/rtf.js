#!/usr/bin/env node
/*
 * RTF import without LibreOffice: a small tokenizer that keeps paragraph
 * breaks, tabs, bold/italic emphasis and \uN escapes, then hands Markdown to
 * the block model.
 */
'use strict';

const CP1252 = {
  0x91: '\u2018', 0x92: '\u2019', 0x93: '\u201c', 0x94: '\u201d', 0x96: '\u2013', 0x97: '\u2014', 0x85: '\u2026',
};

function toMarkdown(bytes) {
  const src = Buffer.isBuffer(bytes) ? bytes.toString('latin1') : Buffer.from(bytes).toString('latin1');
  let i = 0;
  const out = [];
  let line = '';
  const stack = [];
  let bold = 0, italic = 0, underline = 0;
  let ucSkip = 0, pendingSkip = 0;
  let inFonttbl = 0;

  const pushLine = () => { out.push(line); line = ''; };

  while (i < src.length) {
    const ch = src[i];
    if (ch === '{') { stack.push({ bold, italic, underline }); i++; continue; }
    if (ch === '}') {
      const s = stack.pop();
      if (s) { bold = s.bold; italic = s.italic; underline = s.underline; }
      if (inFonttbl) inFonttbl--;
      i++; continue;
    }
    if (ch === '\\') {
      const next = src[i + 1];
      if (next === '\\' || next === '{' || next === '}') { line += next; i += 2; continue; }
      if (next === "'") {
        const hex = src.slice(i + 2, i + 4);
        const code = parseInt(hex, 16);
        line += CP1252[code] || String.fromCharCode(code);
        i += 4; continue;
      }
      if (next === '*') { i += 2; continue; }
      const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(src.slice(i));
      if (!m) { i++; continue; }
      const word = m[1];
      const arg = m[2] != null ? parseInt(m[2], 10) : null;
      i += m[0].length;
      if (word === 'fonttbl') { inFonttbl++; continue; }
      if (inFonttbl) continue;
      if (word === 'par' || word === 'line') { pushLine(); continue; }
      if (word === 'tab') { line += '\t'; continue; }
      if (word === 'b') { bold += arg === 0 ? -1 : 1; if (bold < 0) bold = 0; continue; }
      if (word === 'i') { italic += arg === 0 ? -1 : 1; if (italic < 0) italic = 0; continue; }
      if (word === 'ul') { underline += arg === 0 ? -1 : 1; if (underline < 0) underline = 0; continue; }
      if (word === 'uc') { ucSkip = arg == null ? 1 : arg; continue; }
      if (word === 'u') {
        if (arg != null) line += String.fromCharCode(arg < 0 ? arg + 65536 : arg);
        pendingSkip = ucSkip; continue;
      }
      continue;
    }
    if (ch === '\r' || ch === '\n') { i++; continue; }
    if (pendingSkip > 0) { pendingSkip--; i++; continue; }
    line += ch;
    i++;
  }
  if (line) pushLine();

  const md = out
    .map((l) => l.replace(/\u0000/g, '').trimEnd())
    .filter((l, idx, arr) => l.trim() !== '' || (idx > 0 && arr[idx - 1].trim() !== ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!md) throw new Error('no text found in the RTF');
  return md + '\n';
}

module.exports = { toMarkdown };
