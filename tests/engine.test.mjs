/*
 * Engine test: DOCX round-trip + Word-level features.
 * Run: node tests/engine.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  const src = fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8');
  new Function(src)();
}
const DK = globalThis.DockAnything;
const SAMPLE = process.argv[2] || path.join(ROOT, 'demo', 'sample.docx');

const xmlOf = async (doc) => {
  const bytes = await DK.docx.serializeDocx(doc);
  const entries = await DK.zip.readZip(bytes);
  const dec = new TextDecoder();
  const out = {};
  entries.forEach((v, k) => { out[k] = dec.decode(v.data); });
  return { bytes, entries: out };
};

const pyValidate = (file, script) => {
  try {
    return execFileSync('python3', ['-c', script, file], { encoding: 'utf8' }).trim();
  } catch (e) {
    return 'ERR: ' + String(e.stdout || e.message).slice(0, 300);
  }
};

// --- 1. parse ---------------------------------------------------------------
const bytes = new Uint8Array(fs.readFileSync(SAMPLE));
const doc = await DK.docx.parseDocx(bytes);
check('parse real DOCX', doc.blocks.length > 0, `${doc.blocks.length} blocks`);
const text1 = DK.ops.docText(doc);
check('text extracted', text1.length > 500, `${text1.length} chars`);
check('page geometry parsed', doc.page && doc.page.w > 5000 && doc.page.h > 5000,
  `w=${doc.page.w} h=${doc.page.h} orient=${doc.page.orient}`);
check('margins parsed', doc.page.left > 0 && doc.page.top > 0,
  `t=${doc.page.top} l=${doc.page.left}`);

// --- 2. round-trip ---------------------------------------------------------
const rt = await xmlOf(doc);
const doc2 = await DK.docx.parseDocx(rt.bytes);
check('round-trip preserves text', DK.ops.docText(doc2) === text1, `${text1.length} chars`);
check('round-trip preserves paragraphs',
  DK.ops.allParagraphs(doc2).length === DK.ops.allParagraphs(doc).length);
const boldCount = (d) => DK.ops.allParagraphs(d).reduce(
  (n, e) => n + e.block.runs.filter((r) => r.bold).length, 0);
check('round-trip preserves bold runs', boldCount(doc2) === boldCount(doc),
  `${boldCount(doc)}`);
check('round-trip keeps tables',
  doc2.blocks.filter((b) => b.type === 'table').length ===
  doc.blocks.filter((b) => b.type === 'table').length);

fs.writeFileSync('/tmp/dock-rt2.docx', Buffer.from(rt.bytes));
const py = pyValidate('/tmp/dock-rt2.docx', `
import zipfile, sys, xml.dom.minidom
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
xml.dom.minidom.parseString(z.read('word/document.xml'))
print('zip ok, %d entries' % len(z.namelist()))
`);
check('output validates as zip+xml (python)', py.startsWith('zip ok'), py);

// --- 3. font family --------------------------------------------------------
const d3 = await DK.docx.parseDocx(bytes);
const p3 = DK.ops.allParagraphs(d3).find((e) => DK.ops.paragraphText(e.block).length > 5).block;
const len3 = DK.ops.paragraphText(p3).length;
DK.ops.formatRange(p3, 0, Math.min(5, len3), { font: 'Georgia' });
const x3 = await xmlOf(d3);
check('font family written as w:rFonts', x3.entries['word/document.xml'].includes('w:ascii="Georgia"'),
  'rFonts');
const d3b = await DK.docx.parseDocx(x3.bytes);
const p3b = DK.ops.allParagraphs(d3b).find((e) => e.block.runs.some((r) => r.font));
check('font family re-parsed', !!p3b && p3b.block.runs.some((r) => r.font === 'Georgia'));

// --- 4. paragraph alignment + spacing + indent ------------------------------
const d4 = await DK.docx.parseDocx(bytes);
const p4 = DK.ops.allParagraphs(d4)[1].block;
DK.ops.setParagraphFormat(d4, p4.id, { jc: 'center', spacing: { line: 360, lineRule: 'auto' }, ind: { left: 720 } });
const x4 = await xmlOf(d4);
const doc4xml = x4.entries['word/document.xml'];
check('alignment serialized', doc4xml.includes('<w:jc w:val="center"/>'));
check('line spacing serialized', doc4xml.includes('w:line="360"') && doc4xml.includes('w:lineRule="auto"'));
check('indent serialized', doc4xml.includes('w:left="720"'));
const d4b = await DK.docx.parseDocx(x4.bytes);
const p4b = DK.ops.allParagraphs(d4b)[1].block;
check('paragraph format re-parsed',
  p4b.jc === 'center' && p4b.spacing && p4b.spacing.line === 360 && p4b.ind && p4b.ind.left === 720,
  `jc=${p4b.jc} line=${p4b.spacing && p4b.spacing.line} left=${p4b.ind && p4b.ind.left}`);

// --- 5. bullets (numbering.xml injection) -----------------------------------
const d5 = await DK.docx.parseDocx(bytes);
const p5 = DK.ops.allParagraphs(d5)[2].block;
const numId = DK.ops.toggleList(d5, p5.id, 'bullet');
check('toggleList assigns a numId', !!numId, `numId=${numId}`);
const x5 = await xmlOf(d5);
check('document.xml has numPr', x5.entries['word/document.xml'].includes('<w:numPr>'));
check('numbering.xml added', !!x5.entries['word/numbering.xml']);
check('content types declares numbering',
  (x5.entries['[Content_Types].xml'] || '').includes('/word/numbering.xml'));
check('rels link numbering',
  (x5.entries['word/_rels/document.xml.rels'] || '').includes('numbering.xml'));
const labels = DK.ops.listLabels(d5);
check('list label computed', !!labels[p5.id], JSON.stringify(labels[p5.id]));
fs.writeFileSync('/tmp/dock-list.docx', Buffer.from(x5.bytes));
const py5 = pyValidate('/tmp/dock-list.docx', `
import zipfile, sys
from xml.dom import minidom
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
for part in ('word/document.xml', 'word/numbering.xml', '[Content_Types].xml', 'word/_rels/document.xml.rels'):
    minidom.parseString(z.read(part))
d = z.read('word/document.xml').decode()
assert '<w:numPr>' in d
print('numbering part valid, numPr present')
`);
check('list DOCX valid with numbering part (python)', py5.startsWith('numbering part valid'), py5);

// --- 6. numbered list label sequence ----------------------------------------
const d6 = await DK.docx.parseDocx(bytes);
const paras6 = DK.ops.allParagraphs(d6).slice(0, 3).map((e) => e.block);
paras6.forEach((p) => DK.ops.toggleList(d6, p.id, 'number'));
const labels6 = DK.ops.listLabels(d6);
const seq = paras6.map((p) => labels6[p.id]);
check('numbered labels count up', seq[0] === '1.' && seq[1] === '2.' && seq[2] === '3.', seq.join(' '));

// --- 7. table insertion -----------------------------------------------------
const d7 = await DK.docx.parseDocx(bytes);
const firstId = d7.blocks[0].id;
const table = DK.ops.insertTable(d7, firstId, 2, 3);
const x7 = await xmlOf(d7);
const tcs = (x7.entries['word/document.xml'].match(/<w:tc>/g) || []).length;
check('insertTable creates 6 cells', tcs >= 6, `${tcs} w:tc`);
fs.writeFileSync('/tmp/dock-table.docx', Buffer.from(x7.bytes));
const py7 = pyValidate('/tmp/dock-table.docx', `
import zipfile, sys, xml.dom.minidom
z = zipfile.ZipFile(sys.argv[1])
xml.dom.minidom.parseString(z.read('word/document.xml'))
print('ok entries=%d' % len(z.namelist()))
`);
check('table DOCX valid (python)', py7.startsWith('ok'), py7);
const d7b = await DK.docx.parseDocx(x7.bytes);
check('table re-parsed with rows', d7b.blocks.some((b) => b.type === 'table' && b.rows.length === 2),
  `${table.rows.length} rows`);

// --- 8. page setup ----------------------------------------------------------
const d8 = await DK.docx.parseDocx(bytes);
DK.ops.setPage(d8, { top: 720, right: 720, bottom: 720, left: 720 });
const x8 = await xmlOf(d8);
check('margins serialized to sectPr',
  x8.entries['word/document.xml'].includes('w:left="720"') &&
  x8.entries['word/document.xml'].includes('<w:pgMar'));
DK.ops.setPage(d8, { orientation: 'landscape' });
check('orientation swaps page size', d8.page.w > d8.page.h,
  `w=${d8.page.w} h=${d8.page.h}`);

// --- 9. word count ----------------------------------------------------------
const wc = DK.ops.wordCount(doc);
check('word count computed', wc.words > 100 && wc.chars > 400, `${wc.words} words, ${wc.chars} chars`);

// --- 10. tracked changes still work -----------------------------------------
const d10 = await DK.docx.parseDocx(bytes);
DK.ops.replaceInDoc(d10, 'Agreement', 'DEAL', {
  all: false, trackInsert: true, trackDelete: true, author: 'DockTest',
});
const x10 = await xmlOf(d10);
check('tracked change markup',
  x10.entries['word/document.xml'].includes('<w:ins ') &&
  x10.entries['word/document.xml'].includes('<w:del '));
DK.ops.acceptChanges(d10);
const x10b = await xmlOf(d10);
check('accept removes w:del', !x10b.entries['word/document.xml'].includes('<w:del '));

// --- 11. find + replaceRange (Search: next/prev, replace current) -----------
const d11 = await DK.docx.parseDocx(bytes);
const hits = DK.ops.findInDoc(d11, 'Agreement');
check('findInDoc finds every occurrence', hits.length === 6, `${hits.length} hits`);
check('findInDoc reports block + offsets + global position',
  hits.every((h) => h.blockId && h.start >= 0 && h.end > h.start && h.pos >= 0),
  JSON.stringify(hits[0]));
check('findInDoc is case-insensitive',
  DK.ops.findInDoc(d11, 'agreement').length === hits.length);
check('findInDoc: no match returns an empty list',
  DK.ops.findInDoc(d11, 'zzzz-not-there').length === 0);
check('findInDoc: positions increase in document order',
  hits.every((h, i) => i === 0 || h.pos > hits[i - 1].pos));
const second = hits[1];
const before11 = DK.ops.docText(d11);
const replaced = DK.ops.replaceRange(d11, second.blockId, second.start, second.end, 'DEAL');
const after11 = DK.ops.docText(d11);
check('replaceRange replaces the chosen occurrence', replaced === true);
check('replaceRange replaces only one occurrence',
  after11.split('DEAL').length - 1 === 1, `${after11.split('DEAL').length - 1} DEAL(s)`);
check('replaceRange keeps the other occurrences',
  after11.split('Agreement').length - 1 === 3, `${after11.split('Agreement').length - 1} Agreement(s) left`);
check('replaceRange: doc text otherwise unchanged',
  after11.replace('DEAL', 'Agreement') === before11);
check('replaceRange returns false for an unknown block',
  DK.ops.replaceRange(d11, 'no-such-block', 0, 1, 'X') === false);
check('replaceRange returns false for an out-of-range span',
  DK.ops.replaceRange(d11, second.blockId, 0, 99999, 'X') === false);

// Tracked replace: the replacement is marked inserted, the replaced text
// is kept as a tracked deletion, and Find sees only the new text.
const d11t = await DK.docx.parseDocx(bytes);
// The sample already contains one (lowercase) 'deal' substring; count it
// first so the assertion is about the replacement, not the fixture.
const dealBefore = DK.ops.findInDoc(d11t, 'DEAL').length;
const hit0 = DK.ops.findInDoc(d11t, 'Agreement')[0];
const trackedOk = DK.ops.replaceRange(d11t, hit0.blockId, hit0.start, hit0.end, 'DEAL', {
  trackInsert: true, trackDelete: true, author: 'Raja',
});
const trackedBlock = DK.ops.allParagraphs(d11t)
  .find((e) => e.block.id === hit0.blockId).block;
check('replaceRange with tracking returns true', trackedOk === true);
check('replaceRange with tracking marks the insertion',
  trackedBlock.runs.some((r) => r.text === 'DEAL' && r.insAuthor === 'Raja'),
  JSON.stringify(trackedBlock.runs.map((r) => [r.text, r.insAuthor, r.delAuthor])));
check('replaceRange with tracking keeps the deletion',
  trackedBlock.runs.some((r) => r.text === 'Agreement' && r.delAuthor === 'Raja'),
  JSON.stringify(trackedBlock.runs.map((r) => [r.text, r.insAuthor, r.delAuthor])));
check('replaceRange with tracking hides the deletion from Find',
  DK.ops.findInDoc(d11t, 'Agreement').length === 5 &&
  DK.ops.findInDoc(d11t, 'DEAL').length === dealBefore + 1,
  `${DK.ops.findInDoc(d11t, 'Agreement').length} Agreement, ${DK.ops.findInDoc(d11t, 'DEAL').length} DEAL (was ${dealBefore})`);

const failed = results.filter((r) => !r.ok);
console.log(`=== ENGINE: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);