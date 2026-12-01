/*
 * DockAnything — document verification checks (extracted from bin/dock.js).
 *
 * Same checks the `dock verify` handler used to run inline:
 *   1. zip + document.xml parses
 *   2. has content (paragraphs or tables)
 *   3. no empty table cells
 *   4. no unresolved "___" placeholders
 *   5. page size resolves
 *
 * Behaviour is unchanged; the CLI handler now calls verifyFile() here.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Load the browser-style engine into this process.
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  // eslint-disable-next-line no-new-func
  new Function(fs.readFileSync(path.join(__dirname, '..', 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

/** Run the content checks (2-5) against an already-parsed doc model. */
function checkDoc(doc) {
  const checks = [];
  const paras = DK.ops.allParagraphs(doc).length;
  const tables = doc.blocks.filter((b) => b.type === 'table');
  let emptyCells = 0;
  for (const t of tables) for (const row of t.rows) for (const cell of row) {
    const txt = (cell.blocks || []).map((b) => (b.runs || []).map((r) => r.text || '').join('')).join('').trim();
    if (!txt) emptyCells++;
  }
  const text = DK.ops.docText(doc);
  const blanks = (text.match(/_{3,}/g) || []).length;
  checks.push({ name: 'has content', ok: paras > 0 || tables.length > 0, detail: `${paras} paragraf, ${tables.length} tabel` });
  checks.push({ name: 'no empty table cells', ok: emptyCells === 0, detail: `${emptyCells} kosong` });
  checks.push({ name: 'no unresolved blanks', ok: blanks === 0, detail: `${blanks} placeholder "___"` });
  checks.push({ name: 'page size resolves', ok: !!(doc.page && doc.page.w && doc.page.h), detail: doc.page ? `${doc.page.w}x${doc.page.h} twips` : 'no sectPr' });
  return checks;
}

/** Verify an already-parsed doc model. `file` is only used for reporting. */
function verifyDoc(doc, file) {
  const checks = checkDoc(doc);
  return { file: file || null, ok: checks.every((c) => c.ok), checks };
}

/** Verify a .docx file on disk: parse check + content checks. */
async function verifyFile(file) {
  const checks = [];
  let doc = null;
  try {
    const bytes = new Uint8Array(fs.readFileSync(file));
    doc = await DK.docx.parseDocx(bytes);
    checks.push({ name: 'zip + document.xml parse', ok: true });
  } catch (e) {
    checks.push({ name: 'zip + document.xml parse', ok: false, detail: e.message });
  }
  if (doc) checks.push(...checkDoc(doc));
  return { file, ok: checks.every((c) => c.ok), checks };
}

module.exports = { verifyFile, verifyDoc, checkDoc };
