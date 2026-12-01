/*
 * Engine round-trip + operations test.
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

// Load the browser-style engine files into this process.
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  const src = fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8');
  new Function(src)();
}
const DK = globalThis.DockAnything;

const SAMPLE = process.argv[2] || '/data/home/superdoc-embed/examples/shared/sample.docx';

// --- 1. parse real DOCX -------------------------------------------------------
const bytes = new Uint8Array(fs.readFileSync(SAMPLE));
const doc = await DK.docx.parseDocx(bytes);
check('parse real DOCX', doc.blocks.length > 0, `${doc.blocks.length} top-level blocks`);

const text1 = DK.ops.docText(doc);
check('text extracted', text1.length > 500, `${text1.length} chars`);
const paras = DK.ops.allParagraphs(doc);
check('paragraphs found', paras.length > 10, `${paras.length} paragraphs`);
const tables = doc.blocks.filter((b) => b.type === 'table');
console.log(`  info: ${tables.length} tables, sectPr=${doc.sectPr ? 'yes' : 'no'}, ` +
  `${paras.filter((e) => e.block.style).length} styled paragraphs`);

// --- 2. serialize unchanged -> reparse -> identical text ----------------------
const out1 = await DK.docx.serializeDocx(doc);
const doc2 = await DK.docx.parseDocx(out1);
const text2 = DK.ops.docText(doc2);
check('round-trip preserves text', text1 === text2,
  text1 === text2 ? `${text1.length} chars identical` : `len ${text1.length} vs ${text2.length}`);

const paras2 = DK.ops.allParagraphs(doc2);
check('round-trip preserves paragraph count', paras.length === paras2.length,
  `${paras.length} vs ${paras2.length}`);

const boldCount = (d) => DK.ops.allParagraphs(d).reduce(
  (n, e) => n + e.block.runs.filter((r) => r.bold).length, 0);
check('round-trip preserves bold runs', boldCount(doc) === boldCount(doc2),
  `${boldCount(doc)} vs ${boldCount(doc2)}`);

const tableCount = (d) => d.blocks.filter((b) => b.type === 'table').length;
check('round-trip preserves tables', tableCount(doc) === tableCount(doc2),
  `${tableCount(doc)} vs ${tableCount(doc2)}`);

// --- 3. output is a valid zip + well-formed XML (Python cross-check) ----------
const outFile = '/tmp/dock-rt.docx';
fs.writeFileSync(outFile, Buffer.from(out1));
const pyCheck = `
import zipfile, xml.dom.minidom, sys
z = zipfile.ZipFile(sys.argv[1])
bad = z.testzip()
assert bad is None, 'corrupt entry: %s' % bad
doc_xml = z.read('word/document.xml')
xml.dom.minidom.parseString(doc_xml)
print('zip ok, %d entries, document.xml %d bytes' % (len(z.namelist()), len(doc_xml)))
`;
try {
  const stdout = execFileSync('python3', ['-c', pyCheck, outFile], { encoding: 'utf8' }).trim();
  check('python zipfile + XML validation', true, stdout);
} catch (e) {
  check('python zipfile + XML validation', false, String(e.stdout || e.message).slice(0, 200));
}

// --- 4. replace operation ----------------------------------------------------
const doc3 = await DK.docx.parseDocx(bytes);
const replaced = DK.ops.replaceInDoc(doc3, 'Agreement', 'CONTRACT', { all: false });
check('replace: first hit only when all=false', replaced === 1, `${replaced} replacement(s)`);
const out3 = await DK.docx.serializeDocx(doc3);
const doc3b = await DK.docx.parseDocx(out3);
check('replace survives serialize', DK.ops.docText(doc3b).includes('CONTRACT'));

const doc3c = await DK.docx.parseDocx(bytes);
const replacedAll = DK.ops.replaceInDoc(doc3c, 'Agreement', 'CONTRACT', { all: true });
check('replace: all=true hits every paragraph', replacedAll > 1, `${replacedAll} replacements`);

// --- 5. tracked change (insert + delete with author) -------------------------
const doc4 = await DK.docx.parseDocx(bytes);
const n = DK.ops.replaceInDoc(doc4, 'Agreement', 'DEAL', {
  all: false, trackInsert: true, trackDelete: true, author: 'AI-Agent',
});
check('tracked replace applied', n === 1, `${n}`);
const out4 = await DK.docx.serializeDocx(doc4);
const xml4 = new TextDecoder().decode(
  (await DK.zip.readZip(out4)).get('word/document.xml').data);
check('w:ins/w:del markup present', xml4.includes('<w:ins ') && xml4.includes('<w:del '));
check('author recorded', xml4.includes('w:author="AI-Agent"'));

DK.ops.acceptChanges(doc4);
const out5 = await DK.docx.serializeDocx(doc4);
const doc5 = await DK.docx.parseDocx(out5);
const xml5 = new TextDecoder().decode(
  (await DK.zip.readZip(out5)).get('word/document.xml').data);
check('accept removes w:del', !xml5.includes('<w:del '));
check('accept keeps inserted text', DK.ops.docText(doc5).includes('DEAL'));

const doc6 = await DK.docx.parseDocx(bytes);
DK.ops.replaceInDoc(doc6, 'Agreement', 'DEAL', {
  all: false, trackInsert: true, trackDelete: true, author: 'AI-Agent',
});
DK.ops.rejectChanges(doc6);
const out6 = await DK.docx.serializeDocx(doc6);
const doc6b = await DK.docx.parseDocx(out6);
check('reject restores original', DK.ops.docText(doc6b).includes('Agreement') &&
  !DK.ops.docText(doc6b).includes('DEAL'));

// --- 6. insert / delete block -------------------------------------------------
const doc7 = await DK.docx.parseDocx(bytes);
const first = doc7.blocks.find((b) => b.type === 'paragraph');
const np = DK.ops.insertParagraph(doc7, first.id, 'PARAGRAPH-BARU', 'Heading1');
const out7 = await DK.docx.serializeDocx(doc7);
const doc7b = await DK.docx.parseDocx(out7);
check('insert paragraph persists', DK.ops.docText(doc7b).includes('PARAGRAPH-BARU'));
DK.ops.deleteBlock(doc7, np.id);
const doc7c = await DK.docx.parseDocx(await DK.docx.serializeDocx(doc7));
check('delete block persists', !DK.ops.docText(doc7c).includes('PARAGRAPH-BARU'));

// --- 7. formatting a range ---------------------------------------------------
const doc8 = await DK.docx.parseDocx(bytes);
const p0 = DK.ops.allParagraphs(doc8)[0].block;
if (DK.ops.paragraphText(p0).length >= 5) {
  DK.ops.formatRange(p0, 0, 5, { bold: true, color: 'FF0000' });
  const out8 = await DK.docx.serializeDocx(doc8);
  const xml8 = new TextDecoder().decode(
    (await DK.zip.readZip(out8)).get('word/document.xml').data);
  check('formatRange writes w:b + color', xml8.includes('<w:b/>') && xml8.includes('w:val="FF0000"'));
} else {
  check('formatRange writes w:b + color', false, 'first paragraph too short');
}

const failed = results.filter((r) => !r.ok);
console.log(`=== ENGINE: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);
