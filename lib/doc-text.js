#!/usr/bin/env node
/*
 * Legacy .doc (OLE2) best-effort text extraction without LibreOffice.
 *
 * Word 97 binaries store text either as cp1252 or UTF-16LE runs inside the
 * WordDocument stream; the piece table (CLX) decides which. Parsing the full
 * piece table is out of scope here, so both interpretations are extracted and
 * the richer one wins. Order is preserved; complex layout is not.
 */
'use strict';

function decodeRuns(buf, encoding) {
  const text = encoding === 'utf16' ? buf.toString('utf16le') : buf.toString('latin1');
  const out = [];
  let current = '';
  for (const ch of text) {
    const code = ch.codePointAt(0);
    const printable = code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 0xfffd && code < 0xfff0);
    if (printable) {
      current += ch === '\r' ? '\n' : ch;
    } else if (current) {
      out.push(current);
      current = '';
    }
  }
  if (current) out.push(current);
  return out;
}

function score(lines) {
  let good = 0;
  for (const line of lines) {
    const words = line.match(/[A-Za-zÀ-ÿ]{2,}/g) || [];
    good += words.length;
  }
  return good;
}

function toParagraphs(bytes) {
  const buf = Buffer.from(bytes);
  const candidates = [decodeRuns(buf, 'latin1'), decodeRuns(buf, 'utf16')];
  const best = candidates.sort((a, b) => score(b) - score(a))[0] || [];
  const paragraphs = best
    .join('\n')
    .split('\n')
    .map((l) => l.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim())
    .filter((l) => l.length >= 3 && /[A-Za-zÀ-ÿ]{2,}/.test(l));
  // Deduplicate consecutive repeats produced by overlapping OLE sectors.
  const out = [];
  for (const p of paragraphs) {
    if (out[out.length - 1] !== p) out.push(p);
  }
  return out;
}

module.exports = { toParagraphs };
